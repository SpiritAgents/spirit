import { randomBytes } from "node:crypto";

import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderAssetRef,
  type ProviderAssetsAccessor,
  type ProviderMessage,
} from "@spiritagent/provider";

export interface MoonshotFileUploadOptions {
  baseUrl: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  assets: ProviderAssetsAccessor;
  signal: AbortSignal;
  cache?: Map<string, string>;
  mimeTypeCache?: Map<string, string>;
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
 * Uploads an attachment via Moonshot's `/files` endpoint, reading bytes strictly through
 * `ctx.assets.read` (never touching workspace paths directly), and returns its `ms://{id}` URI.
 */
export async function uploadMoonshotAsset(
  assetRef: ProviderAssetRef,
  purpose: string,
  options: MoonshotFileUploadOptions,
): Promise<string> {
  const endpoint = `${options.baseUrl.replace(/\/+$/u, "")}/files`;
  const cacheKey = `${endpoint}\0${purpose}\0${assetRef.id}`;
  const cached = options.cache?.get(cacheKey);
  if (cached) {
    return cached;
  }

  const loaded = await options.assets.read(assetRef);
  if (loaded.mimeType) {
    options.mimeTypeCache?.set(assetRef.id, loaded.mimeType);
  }
  const filename = loaded.filename ?? assetRef.filename ?? `${assetRef.id}.bin`;
  const boundary = `----spirit-ms-${randomBytes(12).toString("hex")}`;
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
        message: `Moonshot file upload failed: ${error instanceof Error ? error.message : String(error)}`,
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
      message: text.trim() || `Moonshot file upload failed with HTTP ${response.status}.`,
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
        message: "Moonshot file upload returned non-JSON response.",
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
      message: "Moonshot file upload response did not contain a file id.",
    });
  }

  const uri = `ms://${fileId}`;
  options.cache?.set(cacheKey, uri);
  return uri;
}

/**
 * Rewrites user video attachments backed by host assets into Moonshot `ms://{id}` references
 * uploaded via `/files` (`purpose: "video"`).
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
        const mimeTypeCache = options.mimeTypeCache ?? new Map<string, string>();
        const uri = await uploadMoonshotAsset(part.asset, "video", {
          ...options,
          mimeTypeCache,
        });
        const mimeType =
          part.mimeType ?? part.asset.mimeType ?? mimeTypeCache.get(part.asset.id) ?? "video/mp4";
        return {
          type: "video" as const,
          url: uri,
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
