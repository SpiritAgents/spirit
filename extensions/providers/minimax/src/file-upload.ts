import { randomBytes } from "node:crypto";

import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderAssetRef,
  type ProviderAssetsAccessor,
  type ProviderMessage,
} from "@spiritagent/provider";

export interface MiniMaxFileUploadOptions {
  uploadUrl: string;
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
 * Uploads an attachment via MiniMax's per-site `/v1/files/upload` endpoint
 * (`purpose: "video_understanding"`), reading bytes strictly through `ctx.assets.read`, and
 * returns its `mm_file://{id}` URI from `file.file_id`.
 */
export async function uploadMiniMaxAsset(
  assetRef: ProviderAssetRef,
  purpose: string,
  options: MiniMaxFileUploadOptions,
): Promise<string> {
  const endpoint = options.uploadUrl.trim();
  const cacheKey = `${endpoint}\0${purpose}\0${assetRef.id}`;
  const cached = options.cache?.get(cacheKey);
  if (cached) {
    return cached;
  }

  const loaded = await options.assets.read(assetRef);
  const filename = loaded.filename ?? assetRef.filename ?? `${assetRef.id}.bin`;
  const boundary = `----spirit-mm-${randomBytes(12).toString("hex")}`;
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
        message: `MiniMax file upload failed: ${error instanceof Error ? error.message : String(error)}`,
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
      message: text.trim() || `MiniMax file upload failed with HTTP ${response.status}.`,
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
        message: "MiniMax file upload returned non-JSON response.",
      },
      { cause: error },
    );
  }

  const fileObj =
    typeof payload === "object" && payload !== null
      ? (payload as { file?: unknown }).file
      : undefined;
  const rawId =
    typeof fileObj === "object" && fileObj !== null
      ? (fileObj as { file_id?: unknown }).file_id
      : undefined;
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
      message: 'MiniMax file upload response did not contain "file.file_id".',
    });
  }

  const uri = `mm_file://${fileId}`;
  options.cache?.set(cacheKey, uri);
  return uri;
}

export interface PreparedMiniMaxVideoMessages {
  messages: ProviderMessage[];
  videoPlaceholders: Map<string, string>;
}

/**
 * Rewrites user video parts into unique text placeholders backed by uploaded `mm_file://{id}` (or
 * explicit) URLs so `@ai-sdk/anthropic`'s file conversion does not reject `video/*`, paired with
 * `createMiniMaxVideoRewriteFetch` to restore raw Anthropic `video` content blocks on the wire.
 */
export async function prepareMiniMaxVideoMessages(
  messages: readonly ProviderMessage[],
  options: MiniMaxFileUploadOptions,
): Promise<PreparedMiniMaxVideoMessages> {
  const videoPlaceholders = new Map<string, string>();
  const nonce = randomBytes(8).toString("hex");
  let nextIndex = 0;

  const out: ProviderMessage[] = [];
  for (const message of messages) {
    if (message.role !== "user") {
      out.push(message);
      continue;
    }
    const nextParts = await Promise.all(
      message.content.map(async (part) => {
        if (part.type !== "video") {
          return part;
        }
        const url = part.asset
          ? await uploadMiniMaxAsset(part.asset, "video_understanding", options)
          : part.url?.trim();
        if (!url) {
          return part;
        }
        const placeholder = `__SPIRIT_MINIMAX_VIDEO_${nonce}_${nextIndex++}__`;
        videoPlaceholders.set(placeholder, url);
        return {
          type: "text" as const,
          text: placeholder,
        };
      }),
    );
    out.push({
      role: "user",
      content: nextParts,
    });
  }
  return { messages: out, videoPlaceholders };
}

/**
 * Wraps `fetch` to rewrite placeholder text blocks in outgoing Anthropic Messages JSON payloads
 * into MiniMax's raw `{ type: "video", source: { type: "url", url } }` content blocks.
 */
export function createMiniMaxVideoRewriteFetch(
  baseFetch: typeof globalThis.fetch,
  videoPlaceholders: ReadonlyMap<string, string>,
): typeof globalThis.fetch {
  if (videoPlaceholders.size === 0) {
    return baseFetch;
  }
  return async (input, init) => {
    if (init?.method?.toUpperCase() === "GET" || typeof init?.body !== "string") {
      return baseFetch(input, init);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(init.body);
    } catch {
      return baseFetch(input, init);
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return baseFetch(input, init);
    }

    const record = parsed as Record<string, unknown>;
    if (!Array.isArray(record.messages)) {
      return baseFetch(input, init);
    }

    let changed = false;
    const rewrittenMessages = record.messages.map((rawMessage) => {
      if (typeof rawMessage !== "object" || rawMessage === null || Array.isArray(rawMessage)) {
        return rawMessage;
      }
      const message = rawMessage as Record<string, unknown>;
      if (typeof message.content === "string") {
        const videoUrl = videoPlaceholders.get(message.content);
        if (videoUrl !== undefined) {
          changed = true;
          return {
            ...message,
            content: [{ type: "video", source: { type: "url", url: videoUrl } }],
          };
        }
        return rawMessage;
      }
      if (!Array.isArray(message.content)) {
        return rawMessage;
      }
      let messageChanged = false;
      const rewrittenContent = message.content.map((rawBlock) => {
        if (typeof rawBlock !== "object" || rawBlock === null || Array.isArray(rawBlock)) {
          return rawBlock;
        }
        const block = rawBlock as Record<string, unknown>;
        if (block.type === "text" && typeof block.text === "string") {
          const videoUrl = videoPlaceholders.get(block.text);
          if (videoUrl !== undefined) {
            messageChanged = true;
            return {
              type: "video",
              source: {
                type: "url",
                url: videoUrl,
              },
            };
          }
        }
        return rawBlock;
      });
      if (!messageChanged) {
        return rawMessage;
      }
      changed = true;
      return {
        ...message,
        content: rewrittenContent,
      };
    });

    if (!changed) {
      return baseFetch(input, init);
    }

    return baseFetch(input, {
      ...init,
      body: JSON.stringify({ ...record, messages: rewrittenMessages }),
    });
  };
}
