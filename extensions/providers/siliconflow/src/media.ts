import { downloadProviderMedia } from "@spiritagent/provider/presets/media-download";
import { type ProviderImageGenerationCapability } from "@spiritagent/image-generate/provider";
import { type ProviderVideoGenerationCapability } from "@spiritagent/video-generate/provider";
import { ProviderContractError, type ProviderInstanceContext } from "@spiritagent/provider";
import {
  withoutRedirects,
  asRecord,
  fetchProviderJson,
  type PollBackoffOptions,
  pollWithBackoff,
  readNonEmptyString,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";

export type VideoPollTiming = Pick<
  PollBackoffOptions,
  "initialDelayMs" | "maxDelayMs" | "timeoutMs"
>;

const SILICONFLOW_IMAGE_SIZE_VALUES = new Set(["1280x720", "720x1280", "960x960", "1024x1024"]);

export function mapSiliconFlowImageSize(size: string | undefined): string | undefined {
  if (size === undefined) return undefined;
  const normalized = size.trim();
  if (SILICONFLOW_IMAGE_SIZE_VALUES.has(normalized)) return normalized;
  throw new ProviderContractError({
    kind: "invalid-request",
    retryable: false,
    message: `Unsupported image size. Choose one of ${[...SILICONFLOW_IMAGE_SIZE_VALUES].join(", ")}.`,
  });
}

export function mapSiliconFlowVideoImageSize(aspectRatio?: string): string {
  switch (aspectRatio?.trim()) {
    case "9:16":
      return "720x1280";
    case "1:1":
      return "960x960";
    case undefined:
    case "16:9":
      return "1280x720";
    default:
      throw new ProviderContractError({
        kind: "invalid-request",
        retryable: false,
        message: "Unsupported video aspect ratio. Choose 9:16, 1:1 or 16:9.",
      });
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
      const baseUrl = stripTrailingSlashes(options.baseUrl);
      const createUrl = `${baseUrl}/images/generations`;
      const imageSize = mapSiliconFlowImageSize(request.size);

      const created = await fetchProviderJson({
        fetch: withoutRedirects(ctx.fetch),
        url: createUrl,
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
        label: "SiliconFlow image generation",
      });
      const rawImages = asRecord(created)?.images;
      const firstImage = Array.isArray(rawImages) ? asRecord(rawImages[0]) : undefined;
      const imageUrl = readNonEmptyString(firstImage?.url);
      if (!imageUrl) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "SiliconFlow image generation returned no image URL.",
        });
      }

      const { data, mediaType } = await downloadProviderMedia({
        url: imageUrl,
        baseUrl,
        fetch: ctx.fetch,
        signal: request.signal,
        fallbackMimeType: "image/png",
      });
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
      const baseUrl = stripTrailingSlashes(options.baseUrl);
      const submitUrl = `${baseUrl}/video/submit`;
      const imageSize = mapSiliconFlowVideoImageSize(request.aspectRatio);

      const created = await fetchProviderJson({
        fetch: withoutRedirects(ctx.fetch),
        url: submitUrl,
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
        label: "SiliconFlow video submit",
      });

      const requestId = readNonEmptyString(asRecord(created)?.requestId);
      if (!requestId) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "SiliconFlow video submit returned no requestId.",
        });
      }

      const statusUrl = `${baseUrl}/video/status`;
      const completed = await pollWithBackoff(
        async () => {
          const status = await fetchProviderJson({
            fetch: withoutRedirects(ctx.fetch),
            url: statusUrl,
            method: "POST",
            headers: {
              Authorization: `Bearer ${apiKey}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ requestId }),
            signal: request.signal,
            label: "SiliconFlow video status polling",
          });
          const statusRecord = asRecord(status);
          if (!statusRecord) {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message: "SiliconFlow video status polling returned a non-object payload.",
            });
          }
          const state = readNonEmptyString(statusRecord.status);
          if (state === "Succeed") {
            return statusRecord;
          }
          if (state === "Failed") {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message:
                readNonEmptyString(statusRecord.reason) ?? "SiliconFlow video generation failed.",
            });
          }
          return undefined;
        },
        {
          ...options.pollTiming,
          signal: request.signal,
          abortMessage: "Video generation polling was aborted.",
          timeoutMessage: "SiliconFlow video generation timed out while waiting for completion.",
        },
      );

      const rawVideos = asRecord(completed.results)?.videos;
      const firstVideo = Array.isArray(rawVideos) ? asRecord(rawVideos[0]) : undefined;
      const videoUrl = readNonEmptyString(firstVideo?.url);
      if (!videoUrl) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "SiliconFlow video generation succeeded without a video URL.",
        });
      }

      const { data, mediaType } = await downloadProviderMedia({
        url: videoUrl,
        baseUrl,
        fetch: ctx.fetch,
        signal: request.signal,
        fallbackMimeType: "video/mp4",
      });
      const asset = await ctx.assets.save(data, mediaType);
      return { videos: [{ asset }] };
    },
  };
}
