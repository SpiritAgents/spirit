import { randomBytes } from "node:crypto";

import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderAssetRef,
  type ProviderAssetsAccessor,
  type ProviderMessage,
} from "@spiritagent/provider";

export const META_RESPONSES_FILE_UPLOAD_MAX_BYTES = 1_073_741_824;
const META_FILE_URL_PREFIX = "https://meta-file.spirit.invalid/";

export interface MetaFileUploadOptions {
  baseUrl: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  assets: ProviderAssetsAccessor;
  signal: AbortSignal;
  cache?: Map<string, string>;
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
 * Uploads an attachment via Meta's Responses `/files` endpoint (`purpose: "user_data"`, 1 GiB
 * limit), reading bytes strictly through `ctx.assets.read`, and returns the raw file `{id}`.
 */
export async function uploadMetaResponsesAsset(
  assetRef: ProviderAssetRef,
  options: MetaFileUploadOptions,
): Promise<string> {
  const endpoint = `${options.baseUrl.replace(/\/+$/u, "")}/files`;
  const purpose = "user_data";
  const cacheKey = `${endpoint}\0${purpose}\0${assetRef.id}`;
  const cached = options.cache?.get(cacheKey);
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
  const body = encodeMultipartFormData({
    boundary,
    filename,
    mimeType: loaded.mimeType,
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
        message: `Meta file upload failed: ${error instanceof Error ? error.message : String(error)}`,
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
      message: text.trim() || `Meta file upload failed with HTTP ${response.status}.`,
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
        message: "Meta file upload returned non-JSON response.",
      },
      { cause: error },
    );
  }

  const rawId =
    typeof payload === "object" && payload !== null ? (payload as { id?: unknown }).id : undefined;
  const fileId =
    typeof rawId === "string" && rawId.trim().length > 0
      ? rawId.trim()
      : typeof rawId === "number" && Number.isFinite(rawId)
        ? String(rawId)
        : undefined;
  if (!fileId) {
    throw new ProviderContractError({
      kind: "server",
      retryable: false,
      message: "Meta file upload response did not contain a file id.",
    });
  }

  options.cache?.set(cacheKey, fileId);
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
  const out: ProviderMessage[] = [];
  for (const message of messages) {
    if (message.role !== "user") {
      out.push(message);
      continue;
    }
    const nextParts = await Promise.all(
      message.content.map(async (part) => {
        if (
          (part.type === "file" || part.type === "video" || part.type === "audio") &&
          part.asset
        ) {
          const fileId = await uploadMetaResponsesAsset(part.asset, options);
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
      }),
    );
    out.push({
      role: "user",
      content: nextParts,
    });
  }
  return out;
}

function rewriteInputFileRefs(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(rewriteInputFileRefs);
  }
  if (typeof node !== "object" || node === null) {
    return node;
  }
  const record = node as Record<string, unknown>;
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
