import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderImageGenerationCapability,
  type ProviderInstanceContext,
  type ProviderVideoGenerationCapability,
} from "@spiritagent/provider";

interface SiliconFlowImageResponse {
  images?: Array<{ url?: string }>;
}

interface SiliconFlowVideoSubmitResponse {
  requestId?: string;
}

interface SiliconFlowVideoStatusResponse {
  status?: string;
  reason?: string;
  results?: {
    videos?: Array<{ url?: string }>;
  };
}

export interface VideoPollTiming {
  initialDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
}

const SILICONFLOW_IMAGE_SIZE_VALUES = new Set(["1280x720", "720x1280", "960x960", "1024x1024"]);

export function mapSiliconFlowImageSize(size: string | undefined): string | undefined {
  if (!size) {
    return undefined;
  }
  const normalized = size.trim();
  return SILICONFLOW_IMAGE_SIZE_VALUES.has(normalized) ? normalized : undefined;
}

export function mapSiliconFlowVideoImageSize(aspectRatio?: string): string {
  switch (aspectRatio?.trim()) {
    case "9:16":
      return "720x1280";
    case "1:1":
      return "960x960";
    case "16:9":
    default:
      return "1280x720";
  }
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
        message: "SiliconFlow video generation timed out while waiting for completion.",
      });
    }
    await sleep(delayMs, options.signal);
    delayMs = Math.min(Math.round(delayMs * 1.5), maxDelayMs);
  }
}

export function createSiliconFlowImageCapability(
  ctx: ProviderInstanceContext,
  options: {
    baseUrl: string;
    requireApiKey: () => Promise<string>;
  },
): ProviderImageGenerationCapability {
  return {
    async generate(request) {
      const apiKey = await options.requireApiKey();
      const baseUrl = options.baseUrl.replace(/\/+$/u, "");
      const createUrl = `${baseUrl}/images/generations`;
      const imageSize = mapSiliconFlowImageSize(request.size);

      const createResponse = await ctx.fetch(createUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: request.model,
          prompt: request.prompt,
          ...(imageSize ? { image_size: imageSize } : {}),
        }),
        signal: request.signal,
      });

      if (!createResponse.ok) {
        const body = await createResponse.text().catch(() => "");
        const { kind, retryable } = classifyHttpStatus(createResponse.status);
        throw new ProviderContractError({
          kind,
          retryable,
          message: body.trim() || `SiliconFlow image generation failed (${createResponse.status}).`,
          detail: { status: createResponse.status },
        });
      }

      const created = (await createResponse.json()) as SiliconFlowImageResponse;
      const imageUrl = created.images?.[0]?.url?.trim();
      if (!imageUrl) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "SiliconFlow image generation returned no image URL.",
        });
      }

      const downloadResponse = await ctx.fetch(imageUrl, { signal: request.signal });
      if (!downloadResponse.ok) {
        throw new ProviderContractError({
          kind: "network",
          retryable: true,
          message: `SiliconFlow image download failed (${downloadResponse.status}).`,
          detail: { status: downloadResponse.status },
        });
      }

      const mediaType =
        downloadResponse.headers.get("content-type")?.split(";")[0]?.trim() || "image/png";
      const data = new Uint8Array(await downloadResponse.arrayBuffer());
      const asset = await ctx.assets.save(data, mediaType);
      return { images: [{ asset }] };
    },
  };
}

export function createSiliconFlowVideoCapability(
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
      const baseUrl = options.baseUrl.replace(/\/+$/u, "");
      const submitUrl = `${baseUrl}/video/submit`;
      const imageSize = mapSiliconFlowVideoImageSize(request.aspectRatio);

      const createResponse = await ctx.fetch(submitUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: request.model,
          prompt: request.prompt,
          image_size: imageSize,
        }),
        signal: request.signal,
      });

      if (!createResponse.ok) {
        const body = await createResponse.text().catch(() => "");
        const { kind, retryable } = classifyHttpStatus(createResponse.status);
        throw new ProviderContractError({
          kind,
          retryable,
          message: body.trim() || `SiliconFlow video submit failed (${createResponse.status}).`,
          detail: { status: createResponse.status },
        });
      }

      const created = (await createResponse.json()) as SiliconFlowVideoSubmitResponse;
      const requestId = created.requestId?.trim();
      if (!requestId) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "SiliconFlow video submit returned no requestId.",
        });
      }

      const statusUrl = `${baseUrl}/video/status`;
      const completed = await pollUntil(
        async () => {
          const statusResponse = await ctx.fetch(statusUrl, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ requestId }),
            signal: request.signal,
          });
          if (!statusResponse.ok) {
            const body = await statusResponse.text().catch(() => "");
            const { kind, retryable } = classifyHttpStatus(statusResponse.status);
            throw new ProviderContractError({
              kind,
              retryable,
              message:
                body.trim() ||
                `SiliconFlow video status polling failed (${statusResponse.status}).`,
              detail: { status: statusResponse.status },
            });
          }

          const status = (await statusResponse.json()) as SiliconFlowVideoStatusResponse;
          const state = status.status?.trim();
          if (state === "Succeed") {
            return status;
          }
          if (state === "Failed") {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message: status.reason ?? "SiliconFlow video generation failed.",
            });
          }
          return undefined;
        },
        { ...options.pollTiming, signal: request.signal },
      );

      const videoUrl = completed.results?.videos?.[0]?.url?.trim();
      if (!videoUrl) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "SiliconFlow video generation succeeded without a video URL.",
        });
      }

      const downloadResponse = await ctx.fetch(videoUrl, { signal: request.signal });
      if (!downloadResponse.ok) {
        throw new ProviderContractError({
          kind: "network",
          retryable: true,
          message: `SiliconFlow video download failed (${downloadResponse.status}).`,
          detail: { status: downloadResponse.status },
        });
      }

      const mediaType =
        downloadResponse.headers.get("content-type")?.split(";")[0]?.trim() || "video/mp4";
      const data = new Uint8Array(await downloadResponse.arrayBuffer());
      const asset = await ctx.assets.save(data, mediaType);
      return { videos: [{ asset }] };
    },
  };
}
