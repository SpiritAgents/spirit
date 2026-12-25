import { createXai } from "@ai-sdk/xai";
import {
  createDownload,
  experimental_getVideoStatus as getVideoStatus,
  experimental_startVideo as startVideo,
} from "ai";
import { ProviderContractError, type ProviderInstanceContext } from "@spiritagent/provider";
import { withoutRedirects, pollWithBackoff } from "@spiritagent/provider/helpers";
import type { ProviderVideoGenerationCapability } from "@spiritagent/video-generate/provider";
import { toXaiGenerationError } from "./media-errors.js";

const ratios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"] as const;
const resolutions = new Map<string, "480p" | "720p" | "1080p">([
  ["480p", "480p"],
  ["720p", "720p"],
  ["1080p", "1080p"],
  ["640x480", "480p"],
  ["854x480", "480p"],
  ["1280x720", "720p"],
  ["1920x1080", "1080p"],
]);

function invalid(message: string): never {
  throw new ProviderContractError({ kind: "invalid-request", retryable: false, message });
}

export function createXaiVideoGeneration(
  ctx: ProviderInstanceContext,
  options: { baseUrl: string; apiKey: () => Promise<string> },
): ProviderVideoGenerationCapability {
  // The status endpoint returns an untrusted public URL. The SDK's downloader
  // validates it and its redirects independently of the authenticated client.
  const download = createDownload();

  return {
    async generate(request) {
      const { signal, model, prompt, durationSeconds, referenceImages = [] } = request;
      const aspectRatio = ratios.find((ratio) => ratio === request.aspectRatio);
      if (request.aspectRatio && !aspectRatio) invalid("Unsupported SpaceXSI video aspect ratio.");
      const resolution = request.resolution && resolutions.get(request.resolution.toLowerCase());
      if (request.resolution && !resolution)
        invalid("SpaceXSI video supports 480p, 720p or 1080p.");
      if (
        durationSeconds !== undefined &&
        (!Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 15)
      )
        invalid("SpaceXSI video duration must be between 1 and 15 seconds.");
      if (referenceImages.length > 7)
        invalid("SpaceXSI video supports up to seven reference images.");
      // The SDK would silently downgrade 1080p reference generation to 720p.
      if (resolution === "1080p" && (referenceImages.length || model !== "grok-imagine-video-1.5"))
        invalid("1080p requires grok-imagine-video-1.5 without reference images.");

      try {
        signal.throwIfAborted();
        const client = createXai({
          baseURL: options.baseUrl,
          apiKey: await options.apiKey(),
          fetch: withoutRedirects(ctx.fetch),
        });
        const video = client.video(model);
        const inputReferences = await Promise.all(
          referenceImages.map(async (ref) => {
            const { bytes, mimeType } = await ctx.assets.read(ref);
            if (!mimeType.startsWith("image/") || !bytes.length)
              invalid("Expected a nonempty reference image.");
            return { data: bytes, mediaType: mimeType };
          }),
        );
        signal.throwIfAborted();
        const { operation } = await startVideo({
          model: video,
          prompt,
          abortSignal: signal,
          maxRetries: 0,
          ...(aspectRatio ? { aspectRatio } : {}),
          ...(resolution ? { providerOptions: { xai: { resolution } } } : {}),
          ...(durationSeconds !== undefined ? { duration: durationSeconds } : {}),
          ...(inputReferences.length ? { inputReferences } : {}),
        });
        const url = await pollWithBackoff(
          async () => {
            const status = await getVideoStatus(video, {
              operation,
              abortSignal: signal,
              maxRetries: 0,
            });
            if (status.status === "pending") return undefined;
            if (status.status === "error")
              throw new ProviderContractError({
                kind: "server",
                retryable: false,
                message: status.error,
              });
            const output = status.videos[0];
            if (output?.type !== "url") throw new Error("SpaceXSI returned no video URL.");
            return new URL(output.url);
          },
          { signal, timeoutMessage: "SpaceXSI video generation timed out." },
        );
        const { data, mediaType } = await download({ url, abortSignal: signal });
        const mime = mediaType?.split(";", 1)[0]?.trim();
        if (
          !data.length ||
          (mime && mime !== "application/octet-stream" && !mime.startsWith("video/"))
        )
          throw new Error("SpaceXSI returned an invalid video.");
        signal.throwIfAborted();
        const asset = await ctx.assets.save(data, mime?.startsWith("video/") ? mime : "video/mp4");
        return { videos: [{ asset }] };
      } catch (error) {
        throw toXaiGenerationError("video", error, signal);
      }
    },
  };
}
