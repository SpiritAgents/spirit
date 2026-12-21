import { randomBytes } from "node:crypto";

import {
  ProviderContractError,
  type ProviderAssetRef,
  type ProviderAssetsAccessor,
  type ProviderMessage,
} from "@spiritagent/provider";
import {
  asRecord,
  encodeMultipartFileFormData,
  fetchProviderJson,
  getLruCacheEntry,
  readFiniteNumber,
  readNonEmptyString,
  runWithBoundedConcurrency,
  setLruCacheEntry,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";

export const STEPFUN_FILE_UPLOAD_MAX_BYTES = 134_217_728;
export const STEPFUN_UPLOAD_CACHE_MAX_ENTRIES = 256;
const STEPFUN_UPLOAD_CONCURRENCY = 4;

export interface StepFunFileUploadOptions {
  baseUrl: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  assets: ProviderAssetsAccessor;
  signal: AbortSignal;
  cache?: Map<string, string>;
  mimeTypeCache?: Map<string, string>;
}

export async function uploadStepFunAsset(
  assetRef: ProviderAssetRef,
  purpose: string,
  options: StepFunFileUploadOptions,
): Promise<string> {
  const endpoint = `${stripTrailingSlashes(options.baseUrl)}/files`;
  const cacheKey = `${endpoint}\0${purpose}\0${assetRef.id}`;
  const cached = getLruCacheEntry(options.cache, cacheKey);
  if (cached) {
    getLruCacheEntry(options.mimeTypeCache, assetRef.id);
    return cached;
  }

  const loaded = await options.assets.read(assetRef);
  if (loaded.mimeType) {
    setLruCacheEntry(
      options.mimeTypeCache,
      assetRef.id,
      loaded.mimeType,
      STEPFUN_UPLOAD_CACHE_MAX_ENTRIES,
    );
  }
  if (loaded.bytes.byteLength > STEPFUN_FILE_UPLOAD_MAX_BYTES) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: `StepFun file upload exceeds the ${STEPFUN_FILE_UPLOAD_MAX_BYTES} byte (128 MiB) limit.`,
    });
  }

  const filename = loaded.filename ?? assetRef.filename ?? `${assetRef.id}.bin`;
  const boundary = `----spirit-sf-${randomBytes(12).toString("hex")}`;
  const body = encodeMultipartFileFormData({
    boundary,
    fields: { purpose },
    filename,
    mimeType: loaded.mimeType,
    bytes: loaded.bytes,
  });

  const payload = await fetchProviderJson<unknown>({
    fetch: options.fetch,
    url: endpoint,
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
    label: "StepFun file upload",
  });

  const rawId = asRecord(payload)?.id;
  const fileId =
    readNonEmptyString(rawId) ??
    (readFiniteNumber(rawId) !== undefined ? String(rawId) : undefined);
  if (!fileId) {
    throw new ProviderContractError({
      kind: "server",
      retryable: false,
      message: "StepFun file upload response did not contain a file id.",
    });
  }

  const uri = `stepfile://${fileId}`;
  setLruCacheEntry(options.cache, cacheKey, uri, STEPFUN_UPLOAD_CACHE_MAX_ENTRIES);
  return uri;
}

export async function rewriteStepFunVideoAssets(
  messages: readonly ProviderMessage[],
  options: StepFunFileUploadOptions,
): Promise<ProviderMessage[]> {
  const mimeTypeCache = options.mimeTypeCache ?? new Map<string, string>();
  const uploadOptions: StepFunFileUploadOptions = { ...options, mimeTypeCache };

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

  const uploadedUris = new Map<string, string>();
  await runWithBoundedConcurrency(
    [...uniqueAssets.values()],
    STEPFUN_UPLOAD_CONCURRENCY,
    options.signal,
    async (assetRef, batchSignal) => {
      const uri = await uploadStepFunAsset(assetRef, "storage", {
        ...uploadOptions,
        signal: batchSignal,
      });
      uploadedUris.set(assetRef.id, uri);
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
      const uri = uploadedUris.get(part.asset.id)!;
      const mimeType =
        part.mimeType ??
        part.asset.mimeType ??
        getLruCacheEntry(mimeTypeCache, part.asset.id) ??
        "video/mp4";
      return {
        type: "video" as const,
        url: uri,
        mimeType,
      };
    });
    return {
      role: "user" as const,
      content: nextParts,
    };
  });
}
