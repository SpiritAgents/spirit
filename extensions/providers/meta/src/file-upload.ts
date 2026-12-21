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

export const META_RESPONSES_FILE_UPLOAD_MAX_BYTES = 1_073_741_824;
export const META_UPLOAD_CACHE_MAX_ENTRIES = 256;
const META_UPLOAD_CONCURRENCY = 4;
const META_FILE_URL_PREFIX = "https://meta-file.spirit.invalid/";

export interface MetaFileUploadOptions {
  baseUrl: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  assets: ProviderAssetsAccessor;
  signal: AbortSignal;
  cache?: Map<string, string>;
}

export async function uploadMetaResponsesAsset(
  assetRef: ProviderAssetRef,
  options: MetaFileUploadOptions,
): Promise<string> {
  const endpoint = `${stripTrailingSlashes(options.baseUrl)}/files`;
  const purpose = "user_data";
  const cacheKey = `${endpoint}\0${purpose}\0${assetRef.id}`;
  const cached = getLruCacheEntry(options.cache, cacheKey);
  if (cached) {
    return cached;
  }

  const loaded = await options.assets.read(assetRef);
  if (loaded.bytes.byteLength > META_RESPONSES_FILE_UPLOAD_MAX_BYTES) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: `Meta file upload exceeds the ${META_RESPONSES_FILE_UPLOAD_MAX_BYTES} byte (1 GiB) limit.`,
    });
  }

  const filename = loaded.filename ?? assetRef.filename ?? `${assetRef.id}.bin`;
  const boundary = `----spirit-meta-${randomBytes(12).toString("hex")}`;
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
    label: "Meta file upload",
  });

  const rawId = asRecord(payload)?.id;
  const fileId =
    readNonEmptyString(rawId) ??
    (readFiniteNumber(rawId) !== undefined ? String(rawId) : undefined);
  if (!fileId) {
    throw new ProviderContractError({
      kind: "server",
      retryable: false,
      message: "Meta file upload response did not contain a file id.",
    });
  }

  setLruCacheEntry(options.cache, cacheKey, fileId, META_UPLOAD_CACHE_MAX_ENTRIES);
  return fileId;
}

/**
 * Rewrites user file/audio/video asset attachments to internal placeholder URLs backed by
 * uploaded Meta `/files` IDs (`purpose: "user_data"`), which `createMetaResponsesFileIdFetch`
 * turns into `{ type: "input_file", file_id }` on the wire.
 */
export async function rewriteMetaResponsesAssets(
  messages: readonly ProviderMessage[],
  options: MetaFileUploadOptions,
): Promise<ProviderMessage[]> {
  const uniqueAssets = new Map<string, ProviderAssetRef>();
  for (const message of messages) {
    if (message.role !== "user") {
      continue;
    }
    for (const part of message.content) {
      if (
        (part.type === "file" || part.type === "video" || part.type === "audio") &&
        part.asset &&
        !uniqueAssets.has(part.asset.id)
      ) {
        uniqueAssets.set(part.asset.id, part.asset);
      }
    }
  }

  const uploadedFileIds = new Map<string, string>();
  await runWithBoundedConcurrency(
    [...uniqueAssets.values()],
    META_UPLOAD_CONCURRENCY,
    options.signal,
    async (assetRef, batchSignal) => {
      const fileId = await uploadMetaResponsesAsset(assetRef, { ...options, signal: batchSignal });
      uploadedFileIds.set(assetRef.id, fileId);
    },
  );

  return messages.map((message) => {
    if (message.role !== "user") {
      return message;
    }
    const nextParts = message.content.map((part) => {
      if ((part.type === "file" || part.type === "video" || part.type === "audio") && part.asset) {
        const fileId = uploadedFileIds.get(part.asset.id)!;
        const url = `${META_FILE_URL_PREFIX}${encodeURIComponent(fileId)}`;
        // Meta `/files` already stored the real MIME type; `application/pdf` satisfies
        // `@ai-sdk/openai`'s `supportedUrls` allowlist so AI SDK emits `input_file.file_url`
        // without trying to download the placeholder URL before `createMetaResponsesFileIdFetch`
        // rewrites it into `{ type: "input_file", file_id }`.
        return {
          type: "file" as const,
          url,
          mimeType: "application/pdf",
        };
      }
      return part;
    });
    return {
      role: "user" as const,
      content: nextParts,
    };
  });
}

function rewriteInputFileRefs(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(rewriteInputFileRefs);
  }
  const record = asRecord(node);
  if (!record) {
    return node;
  }
  if (
    record.type === "input_file" &&
    typeof record.file_url === "string" &&
    record.file_url.startsWith(META_FILE_URL_PREFIX)
  ) {
    const fileId = decodeURIComponent(record.file_url.slice(META_FILE_URL_PREFIX.length));
    return {
      type: "input_file",
      file_id: fileId,
    };
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    out[key] = rewriteInputFileRefs(value);
  }
  return out;
}

export function createMetaResponsesFileIdFetch(
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return async (input, init) => {
    if (
      init?.method?.toUpperCase() === "GET" ||
      typeof init?.body !== "string" ||
      !init.body.includes(META_FILE_URL_PREFIX)
    ) {
      return baseFetch(input, init);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(init.body);
    } catch {
      return baseFetch(input, init);
    }
    const rewritten = rewriteInputFileRefs(parsed);
    return baseFetch(input, { ...init, body: JSON.stringify(rewritten) });
  };
}
