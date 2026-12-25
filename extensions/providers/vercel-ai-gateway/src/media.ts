import { type ProviderImageGenerationCapability } from "@spiritagent/image-generate/provider";
import { type ProviderVideoGenerationCapability } from "@spiritagent/video-generate/provider";
import { createGateway, type GatewayVideoModelId } from "@ai-sdk/gateway";
import { experimental_generateVideo as generateVideo, generateImage } from "ai";

import {
  ProviderContractError,
  type ProviderGeneratedMediaItem,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { withoutRedirects, stripTrailingSlashes } from "@spiritagent/provider/helpers";

const DEFAULT_VIDEO_DURATION_SECONDS = 5;

/** MiniMax H3 text-to-video via Gateway falls back to adaptive when ratio is omitted and fails with 2013. */
export const MINIMAX_H3_GATEWAY_DEFAULT_ASPECT_RATIO = "16:9" as const;

export function isMinimaxH3GatewayVideoModel(model: string): boolean {
  const bareId = model.trim().toLowerCase().split("/").at(-1) ?? "";
  return bareId === "minimax-h3";
}

export function resolveAiGatewayVideoAspectRatio(
  model: string,
  aspectRatio: string | undefined,
): `${number}:${number}` | undefined {
  const trimmed = aspectRatio?.trim();
  if (trimmed) {
    return trimmed as `${number}:${number}`;
  }
  if (isMinimaxH3GatewayVideoModel(model)) {
    return MINIMAX_H3_GATEWAY_DEFAULT_ASPECT_RATIO;
  }
  return undefined;
}

/** Veo text-to-video via Gateway only supports 4/6/8 seconds. */
export const VEO_GATEWAY_SUPPORTED_DURATIONS = [4, 6, 8] as const;

export function isVeoGatewayVideoModel(model: string): boolean {
  return /\/veo[-.]/u.test(model.trim().toLowerCase());
}

export function snapToNearestVeoGatewayDuration(duration: number): number {
  let best: number = VEO_GATEWAY_SUPPORTED_DURATIONS[0];
  let bestDistance = Math.abs(duration - best);

  for (const candidate of VEO_GATEWAY_SUPPORTED_DURATIONS) {
    const distance = Math.abs(duration - candidate);
    if (distance < bestDistance || (distance === bestDistance && candidate > best)) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}

export function resolveAiGatewayVideoDuration(model: string, duration: number | undefined): number {
  const resolved = duration ?? DEFAULT_VIDEO_DURATION_SECONDS;
  if (!isVeoGatewayVideoModel(model)) {
    return resolved;
  }
  if ((VEO_GATEWAY_SUPPORTED_DURATIONS as readonly number[]).includes(resolved)) {
    return resolved;
  }
  return snapToNearestVeoGatewayDuration(resolved);
}

/**
 * Maps a loopback or custom `/v1` gateway base URL to the SDK's `/v3/ai` protocol root.
 * For the official default `https://ai-gateway.vercel.sh/v1`, returns `undefined` so
 * `@ai-sdk/gateway` uses its built-in v3 AI endpoint.
 */
export function resolveGatewaySdkBaseUrl(baseUrl: string | undefined): string | undefined {
  const trimmed = baseUrl?.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const url = new URL(trimmed);
    if (url.hostname === "ai-gateway.vercel.sh" && stripTrailingSlashes(url.pathname) === "/v1") {
      return undefined;
    }
    url.pathname = "/v3/ai";
    return stripTrailingSlashes(url.toString());
  } catch {
    return undefined;
  }
}

export function createVercelGatewayImageCapability(
  ctx: ProviderInstanceContext,
  options: {
    baseUrl: string;
    requireApiKey: () => Promise<string>;
  },
): ProviderImageGenerationCapability {
  const sdkBaseUrl = resolveGatewaySdkBaseUrl(options.baseUrl);

  return {
    async generate(request) {
      const apiKey = await options.requireApiKey();
      const gateway = createGateway({
        apiKey,
        ...(sdkBaseUrl !== undefined ? { baseURL: sdkBaseUrl } : {}),
        fetch: withoutRedirects(ctx.fetch),
      });

      const result = await generateImage({
        model: gateway.image(request.model),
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
          message: "Vercel AI Gateway image generation returned no images.",
        });
      }
      return { images: items };
    },
  };
}

export function createVercelGatewayVideoCapability(
  ctx: ProviderInstanceContext,
  options: {
    baseUrl: string;
    requireApiKey: () => Promise<string>;
  },
): ProviderVideoGenerationCapability {
  const sdkBaseUrl = resolveGatewaySdkBaseUrl(options.baseUrl);

  return {
    async generate(request) {
      const apiKey = await options.requireApiKey();
      const gateway = createGateway({
        apiKey,
        ...(sdkBaseUrl !== undefined ? { baseURL: sdkBaseUrl } : {}),
        fetch: withoutRedirects(ctx.fetch),
      });

      const aspectRatio = resolveAiGatewayVideoAspectRatio(request.model, request.aspectRatio);
      const duration = resolveAiGatewayVideoDuration(request.model, request.durationSeconds);

      const result = await generateVideo({
        model: gateway.video(request.model as GatewayVideoModelId),
        prompt: request.prompt,
        duration,
        ...(aspectRatio ? { aspectRatio } : {}),
        // Gateway video models accept labels like 720p/1080p in addition to WxH.
        ...(request.resolution ? { resolution: request.resolution as never } : {}),
        abortSignal: request.signal,
        maxRetries: 0,
      });

      const videos: ProviderGeneratedMediaItem[] = [];
      for (const video of result.videos) {
        const asset = await ctx.assets.save(video.uint8Array, video.mediaType || "video/mp4");
        videos.push({ asset });
      }
      if (videos.length === 0) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "Vercel AI Gateway video generation returned no video.",
        });
      }
      return { videos };
    },
  };
}
