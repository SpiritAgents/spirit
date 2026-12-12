import { createTogetherAI } from "@ai-sdk/togetherai";
import { generateImage } from "ai";

import {
  ProviderContractError,
  type ProviderGeneratedMediaItem,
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
  return stripTrailingSlashes(trimmed.replace(/\/v1\/?$/iu, "/v2"));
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
          ...(request.durationSeconds !== undefined
            ? { seconds: String(request.durationSeconds) }
            : {}),
          ...(request.aspectRatio ? { ratio: request.aspectRatio } : {}),
          ...(request.resolution ? { resolution: request.resolution } : {}),
        }),
        signal: request.signal,
        label: "Together AI video task creation",
      });

      const taskId = readNonEmptyString(asRecord(created)?.id);
      if (!taskId) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "Together AI video task creation returned no task id.",
        });
      }

      const statusUrl = `${videoBaseUrl}/videos/${encodeURIComponent(taskId)}`;
      const completed = await pollWithBackoff(
        async () => {
          const status = await fetchProviderJson({
            fetch: ctx.fetch,
            url: statusUrl,
            headers: {
              Authorization: `Bearer ${apiKey}`,
            },
            signal: request.signal,
            label: "Together AI video task polling",
          });
          const statusRecord = asRecord(status);
          if (!statusRecord) {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message: "Together AI video task polling returned a non-object payload.",
            });
          }
          const rawState = readNonEmptyString(statusRecord.status);
          const state = rawState?.toLowerCase();
          if (state === "completed") {
            return statusRecord;
          }
          if (state === "failed") {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message:
                readNonEmptyString(asRecord(statusRecord.error)?.message) ??
                `Together AI video task ended with status: ${rawState}`,
            });
          }
          return undefined;
        },
        {
          ...options.pollTiming,
          signal: request.signal,
          abortMessage: "Video generation polling was aborted.",
          timeoutMessage: "Together AI video generation timed out while waiting for completion.",
        },
      );

      const videoUrl = readNonEmptyString(asRecord(completed.outputs)?.video_url);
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
