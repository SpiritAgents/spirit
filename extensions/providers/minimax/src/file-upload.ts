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
  readFiniteNumber,
  readNonEmptyString,
} from "@spiritagent/provider/helpers";

export interface MiniMaxFileUploadOptions {
  uploadUrl: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  assets: ProviderAssetsAccessor;
  signal: AbortSignal;
  cache?: Map<string, string>;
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
    body: Buffer.from(body),
    signal: options.signal,
    label: "MiniMax file upload",
  });

  const rawId = asRecord(asRecord(payload)?.file)?.file_id;
  const fileId =
    readNonEmptyString(rawId) ??
    (readFiniteNumber(rawId) !== undefined ? String(rawId) : undefined);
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

    const record = asRecord(parsed);
    if (!record || !Array.isArray(record.messages)) {
      return baseFetch(input, init);
    }

    let changed = false;
    const rewrittenMessages = record.messages.map((rawMessage) => {
      const message = asRecord(rawMessage);
      if (!message) {
        return rawMessage;
      }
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
        const block = asRecord(rawBlock);
        if (!block) {
          return rawBlock;
        }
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
