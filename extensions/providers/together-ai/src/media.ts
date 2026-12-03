import { createTogetherAI } from "@ai-sdk/togetherai";
import { generateImage } from "ai";

import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderGeneratedMediaItem,
  type ProviderImageGenerationCapability,
  type ProviderInstanceContext,
  type ProviderVideoGenerationCapability,
} from "@spiritagent/provider";

interface TogetherVideoCreateResponse {
  id?: string;
}

interface TogetherVideoStatusResponse {
  status?: string;
  error?: { message?: string };
  outputs?: {
    video_url?: string;
  };
}

export interface VideoPollTiming {
  initialDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
}

/** Together AI serves video under `/v2` derived from the OpenAI-compatible `/v1` base URL. */
export function resolveTogetherVideoApiBase(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "Together AI video generation requires a baseUrl.",
    });
  }
  return trimmed.replace(/\/v1\/?$/iu, "/v2").replace(/\/+$/u, "");
}

const DEFAULT_INITIAL_DELAY_MS = 3_000;
const DEFAULT_MAX_DELAY_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 15 * 60_000;

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(
        new ProviderContractError({
          kind: "aborted",
          retryable: false,
          message: "Video generation polling was aborted.",
        }),
      );
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      cleanup();
      reject(
        new ProviderContractError({
          kind: "aborted",
          retryable: false,
          message: "Video generation polling was aborted.",
        }),
      );
    };
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function pollUntil<T>(
  poll: () => Promise<T | undefined>,
  options: VideoPollTiming & { signal?: AbortSignal },
): Promise<T> {
  const startedAt = Date.now();
  let delayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  for (;;) {
    if (options.signal?.aborted) {
      throw new ProviderContractError({
        kind: "aborted",
        retryable: false,
        message: "Video generation polling was aborted.",
      });
    }
    const result = await poll();
    if (result !== undefined) {
      return result;
    }
    if (Date.now() - startedAt >= timeoutMs) {
      throw new ProviderContractError({
        kind: "network",
        retryable: true,
        message: "Together AI video generation timed out while waiting for completion.",
      });
    }
    await sleep(delayMs, options.signal);
    delayMs = Math.min(Math.round(delayMs * 1.5), maxDelayMs);
  }
}

export function createTogetherImageCapability(
  ctx: ProviderInstanceContext,
  options: {
    baseUrl: string;
    requireApiKey: () => Promise<string>;
  },
): ProviderImageGenerationCapability {
  return {
    async generate(request) {
      const apiKey = await options.requireApiKey();
      const client = createTogetherAI({
        apiKey,
        baseURL: options.baseUrl,
        fetch: ctx.fetch,
      });

      const result = await generateImage({
        model: client.image(request.model),
        prompt: request.prompt,
        ...(request.size ? { size: request.size as `${number}x${number}` } : {}),
        ...(request.aspectRatio
          ? { aspectRatio: request.aspectRatio as `${number}:${number}` }
          : {}),
        ...(request.count !== undefined ? { n: request.count } : {}),
        abortSignal: request.signal,
        maxRetries: 0,
      });

      const generatedImages = result.images.length > 0 ? result.images : [result.image];
      const items: ProviderGeneratedMediaItem[] = [];
      for (const img of generatedImages) {
        if (!img) continue;
        const asset = await ctx.assets.save(img.uint8Array, img.mediaType || "image/png");
        items.push({ asset });
      }
      if (items.length === 0) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "Together AI image generation returned no images.",
        });
      }
      return { images: items };
    },
  };
}

export function createTogetherVideoCapability(
  ctx: ProviderInstanceContext,
  options: {
    baseUrl: string;
    requireApiKey: () => Promise<string>;
    pollTiming?: VideoPollTiming;
  },
): ProviderVideoGenerationCapability {
  return {
    async generate(request) {
      const apiKey = await options.requireApiKey();
      const videoBaseUrl = resolveTogetherVideoApiBase(options.baseUrl);
      const createUrl = `${videoBaseUrl}/videos`;

      const createResponse = await ctx.fetch(createUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: request.model,
          prompt: request.prompt,
          ...(request.durationSeconds !== undefined
            ? { seconds: String(request.durationSeconds) }
            : {}),
          ...(request.aspectRatio ? { ratio: request.aspectRatio } : {}),
          ...(request.resolution ? { resolution: request.resolution } : {}),
        }),
        signal: request.signal,
      });

      if (!createResponse.ok) {
        const body = await createResponse.text().catch(() => "");
        const { kind, retryable } = classifyHttpStatus(createResponse.status);
        throw new ProviderContractError({
          kind,
          retryable,
          message:
            body.trim() || `Together AI video task creation failed (${createResponse.status}).`,
          detail: { status: createResponse.status },
        });
      }

      const created = (await createResponse.json()) as TogetherVideoCreateResponse;
      const taskId = created.id?.trim();
      if (!taskId) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "Together AI video task creation returned no task id.",
        });
      }

      const statusUrl = `${videoBaseUrl}/videos/${encodeURIComponent(taskId)}`;
      const completed = await pollUntil(
        async () => {
          const statusResponse = await ctx.fetch(statusUrl, {
            headers: {
              Authorization: `Bearer ${apiKey}`,
            },
            signal: request.signal,
          });
          if (!statusResponse.ok) {
            const body = await statusResponse.text().catch(() => "");
            const { kind, retryable } = classifyHttpStatus(statusResponse.status);
            throw new ProviderContractError({
              kind,
              retryable,
              message:
                body.trim() || `Together AI video task polling failed (${statusResponse.status}).`,
              detail: { status: statusResponse.status },
            });
          }

          const status = (await statusResponse.json()) as TogetherVideoStatusResponse;
          const state = status.status?.toLowerCase();
          if (state === "completed") {
            return status;
          }
          if (state === "failed") {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message:
                status.error?.message ??
                `Together AI video task ended with status: ${status.status}`,
            });
          }
          return undefined;
        },
        { ...options.pollTiming, signal: request.signal },
      );

      const videoUrl = completed.outputs?.video_url?.trim();
      if (!videoUrl) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "Together AI video task completed without a downloadable video URL.",
        });
      }

      const downloadResponse = await ctx.fetch(videoUrl, { signal: request.signal });
      if (!downloadResponse.ok) {
        throw new ProviderContractError({
          kind: "network",
          retryable: true,
          message: `Failed to download Together AI video (${downloadResponse.status}).`,
          detail: { status: downloadResponse.status },
        });
      }

      const mediaType =
        downloadResponse.headers.get("content-type")?.split(";", 1)[0]?.trim() || "video/mp4";
      const data = new Uint8Array(await downloadResponse.arrayBuffer());
      const asset = await ctx.assets.save(data, mediaType);
      return { videos: [{ asset }] };
    },
  };
}
