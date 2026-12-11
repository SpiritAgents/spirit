import { randomBytes } from "node:crypto";

import type { ProviderAssetsAccessor } from "../contract.js";
import { classifyHttpStatus, ProviderContractError } from "../error.js";
import { asRecord, readNonEmptyString, stripTrailingSlashes } from "../helpers.js";
import type { ProviderAssetRef, ProviderMessage } from "../types.js";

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

function encodeMultipartFormData(input: {
  boundary: string;
  filename: string;
  mimeType: string;
  bytes: Uint8Array;
  purpose: string;
}): Uint8Array {
  const encoder = new TextEncoder();
  const safeName = input.filename.replace(/[\r\n"]/gu, "_");
  const safeMime = input.mimeType.replace(/[\r\n]/gu, "") || "application/octet-stream";

  const purposePart = encoder.encode(
    `--${input.boundary}\r\n` +
      `Content-Disposition: form-data; name="purpose"\r\n\r\n` +
      `${input.purpose}\r\n`,
  );
  const fileHeader = encoder.encode(
    `--${input.boundary}\r\n` +
      `Content-Disposition: form-data; name="file"; filename="${safeName}"\r\n` +
      `Content-Type: ${safeMime}\r\n\r\n`,
  );
  const closing = encoder.encode(`\r\n--${input.boundary}--\r\n`);

  const merged = new Uint8Array(
    purposePart.byteLength + fileHeader.byteLength + input.bytes.byteLength + closing.byteLength,
  );
  let offset = 0;
  merged.set(purposePart, offset);
  offset += purposePart.byteLength;
  merged.set(fileHeader, offset);
  offset += fileHeader.byteLength;
  merged.set(input.bytes, offset);
  offset += input.bytes.byteLength;
  merged.set(closing, offset);
  return merged;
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
  const cachedUri = options.cache?.get(cacheKey);
  if (cachedUri) {
    const cachedMime =
      options.mimeTypeCache?.get(cacheKey) ??
      options.mimeTypeCache?.get(assetRef.id) ??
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
  const body = encodeMultipartFormData({
    boundary,
    filename,
    mimeType: resolvedMimeType,
    bytes: loaded.bytes,
    purpose,
  });

  let response: Response;
  try {
    response = await options.fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${options.apiKey.trim()}`,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
      },
      body: Buffer.from(body),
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
  options.cache?.set(cacheKey, uri);
  options.mimeTypeCache?.set(cacheKey, resolvedMimeType);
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
  const out: ProviderMessage[] = [];
  for (const message of messages) {
    if (message.role !== "user") {
      out.push(message);
      continue;
    }
    const nextParts = await Promise.all(
      message.content.map(async (part) => {
        if (part.type !== "video" || !part.asset) {
          return part;
        }
        const uploaded = await uploadMoonshotAssetWithMeta(part.asset, "video", options);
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
      }),
    );
    out.push({
      role: "user",
      content: nextParts,
    });
  }
  return out;
}
