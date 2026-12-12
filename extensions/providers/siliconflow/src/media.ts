import {
  ProviderContractError,
  type ProviderImageGenerationCapability,
  type ProviderInstanceContext,
  type ProviderVideoGenerationCapability,
} from "@spiritagent/provider";
import {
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
        fetch: ctx.fetch,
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
      const baseUrl = stripTrailingSlashes(options.baseUrl);
      const submitUrl = `${baseUrl}/video/submit`;
      const imageSize = mapSiliconFlowVideoImageSize(request.aspectRatio);

      const created = await fetchProviderJson({
        fetch: ctx.fetch,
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
            fetch: ctx.fetch,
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
