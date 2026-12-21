import { randomBytes } from "node:crypto";

import type { ProviderAssetsAccessor } from "../contract.js";
import { classifyHttpStatus, ProviderContractError } from "../error.js";
import {
  asRecord,
  encodeMultipartFileFormData,
  getLruCacheEntry,
  readNonEmptyString,
  runWithBoundedConcurrency,
  setLruCacheEntry,
  stripTrailingSlashes,
} from "../helpers.js";
import type { ProviderAssetRef, ProviderMessage } from "../types.js";

export const MOONSHOT_UPLOAD_CACHE_MAX_ENTRIES = 256;
const MOONSHOT_UPLOAD_CONCURRENCY = 4;

export interface MoonshotUploadedAsset {
  uri: string;
  mimeType: string;
}

export interface MoonshotFileUploadOptions {
  baseUrl: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  assets: ProviderAssetsAccessor;
  signal: AbortSignal;
  cache?: Map<string, string>;
  mimeTypeCache?: Map<string, string>;
  /** Optional multipart boundary prefix (defaults to `"----spirit-ms-"`). */
  boundaryPrefix?: string;
  /** Optional label used in error messages (defaults to `"Moonshot"`). */
  providerLabel?: string;
}

/**
 * Uploads an attachment via a Moonshot-compatible `/files` endpoint, reading bytes strictly
 * through `ctx.assets.read`, and returns its `ms://{id}` URI alongside the resolved MIME type.
 */
export async function uploadMoonshotAssetWithMeta(
  assetRef: ProviderAssetRef,
  purpose: string,
  options: MoonshotFileUploadOptions,
): Promise<MoonshotUploadedAsset> {
  const label = options.providerLabel ?? "Moonshot";
  const endpoint = `${stripTrailingSlashes(options.baseUrl)}/files`;
  const cacheKey = `${endpoint}\0${purpose}\0${assetRef.id}`;
  const fallbackMimeType = purpose === "video" ? "video/mp4" : "application/octet-stream";
  const cachedUri = getLruCacheEntry(options.cache, cacheKey);
  if (cachedUri) {
    const cachedMime =
      getLruCacheEntry(options.mimeTypeCache, cacheKey) ??
      getLruCacheEntry(options.mimeTypeCache, assetRef.id) ??
      assetRef.mimeType;
    return {
      uri: cachedUri,
      mimeType: readNonEmptyString(cachedMime) ?? fallbackMimeType,
    };
  }

  const loaded = await options.assets.read(assetRef);
  const resolvedMimeType =
    readNonEmptyString(loaded.mimeType) ??
    readNonEmptyString(assetRef.mimeType) ??
    fallbackMimeType;
  const filename = loaded.filename ?? assetRef.filename ?? `${assetRef.id}.bin`;
  const boundaryPrefix = options.boundaryPrefix ?? "----spirit-ms-";
  const boundary = `${boundaryPrefix}${randomBytes(12).toString("hex")}`;
  const body = encodeMultipartFileFormData({
    boundary,
    fields: { purpose },
    filename,
    mimeType: resolvedMimeType,
    bytes: loaded.bytes,
  });

  let response: Response;
  try {
    response = await options.fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.apiKey.trim()}`,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
      body:
        body.buffer instanceof ArrayBuffer
          ? Buffer.from(body.buffer, body.byteOffset, body.byteLength)
          : Buffer.from(body),
      signal: options.signal,
    });
  } catch (error) {
    throw new ProviderContractError(
      {
        kind: options.signal.aborted ? "aborted" : "network",
        retryable: !options.signal.aborted,
        message: `${label} file upload failed: ${error instanceof Error ? error.message : String(error)}`,
      },
      { cause: error },
    );
  }

  if (!response.ok) {
    const text = await response.text().catch(() => "");
    const { kind, retryable } = classifyHttpStatus(response.status);
    throw new ProviderContractError({
      kind,
      retryable,
      message: text.trim() || `${label} file upload failed with HTTP ${response.status}.`,
      detail: { status: response.status },
    });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    throw new ProviderContractError(
      {
        kind: "server",
        retryable: true,
        message: `${label} file upload returned non-JSON response.`,
      },
      { cause: error },
    );
  }

  const rawId = asRecord(payload)?.id;
  const fileId =
    readNonEmptyString(rawId) ??
    (typeof rawId === "number" && Number.isFinite(rawId) ? String(rawId) : undefined);
  if (!fileId) {
    throw new ProviderContractError({
      kind: "server",
      retryable: false,
      message: `${label} file upload response did not contain a file id.`,
    });
  }

  const uri = `ms://${fileId}`;
  setLruCacheEntry(options.cache, cacheKey, uri, MOONSHOT_UPLOAD_CACHE_MAX_ENTRIES);
  setLruCacheEntry(
    options.mimeTypeCache,
    cacheKey,
    resolvedMimeType,
    MOONSHOT_UPLOAD_CACHE_MAX_ENTRIES,
  );
  return { uri, mimeType: resolvedMimeType };
}

/**
 * Uploads an attachment via a Moonshot-compatible `/files` endpoint and returns its `ms://{id}` URI.
 */
export async function uploadMoonshotAsset(
  assetRef: ProviderAssetRef,
  purpose: string,
  options: MoonshotFileUploadOptions,
): Promise<string> {
  const uploaded = await uploadMoonshotAssetWithMeta(assetRef, purpose, options);
  return uploaded.uri;
}

/**
 * Rewrites user video attachments backed by host assets into `ms://{id}` references uploaded via
 * `/files` (`purpose: "video"`), preserving a valid `video/*` MIME type.
 */
export async function rewriteMoonshotVideoAssets(
  messages: readonly ProviderMessage[],
  options: MoonshotFileUploadOptions,
): Promise<ProviderMessage[]> {
  const uniqueAssets = new Map<string, ProviderAssetRef>();
  for (const message of messages) {
    if (message.role !== "user") {
      continue;
    }
    for (const part of message.content) {
      if (part.type === "video" && part.asset && !uniqueAssets.has(part.asset.id)) {
        uniqueAssets.set(part.asset.id, part.asset);
      }
    }
  }

  const uploadedByAssetId = new Map<string, MoonshotUploadedAsset>();
  await runWithBoundedConcurrency(
    [...uniqueAssets.values()],
    MOONSHOT_UPLOAD_CONCURRENCY,
    options.signal,
    async (assetRef, batchSignal) => {
      const uploaded = await uploadMoonshotAssetWithMeta(assetRef, "video", {
        ...options,
        signal: batchSignal,
      });
      uploadedByAssetId.set(assetRef.id, uploaded);
    },
  );

  return messages.map((message) => {
    if (message.role !== "user") {
      return message;
    }
    const nextParts = message.content.map((part) => {
      if (part.type !== "video" || !part.asset) {
        return part;
      }
      const uploaded = uploadedByAssetId.get(part.asset.id)!;
      const candidateMime =
        readNonEmptyString(part.mimeType) ??
        readNonEmptyString(part.asset.mimeType) ??
        uploaded.mimeType;
      const mimeType = candidateMime.toLowerCase().startsWith("video/")
        ? candidateMime
        : "video/mp4";
      return {
        type: "video" as const,
        url: uploaded.uri,
        mimeType,
      };
    });
    return {
      role: "user" as const,
      content: nextParts,
    };
  });
}
