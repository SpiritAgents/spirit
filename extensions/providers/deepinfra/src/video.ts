import { downloadProviderMedia } from "@spiritagent/provider/presets/media-download";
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

/**
 * DeepInfra serves videos at `/v1/videos` (not under `/v1/openai`), so the trailing `/openai`
 * suffix is stripped when deriving the video base URL.
 */
export function resolveDeepInfraVideoApiBase(baseUrl: string): string {
  const trimmed = stripTrailingSlashes(baseUrl.trim());
  if (!trimmed) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "DeepInfra video generation requires a baseUrl.",
    });
  }
  return trimmed.endsWith("/openai") ? trimmed.slice(0, -"/openai".length) : trimmed;
}

function readDeepInfraVideoUrl(payload: Record<string, unknown>): string | undefined {
  if (!Array.isArray(payload.data)) {
    return undefined;
  }
  for (const item of payload.data) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const candidate = readNonEmptyString(record.video_url ?? record.url ?? record.output_url);
    if (candidate) {
      return candidate;
    }
  }
  return undefined;
}

function readDeepInfraVideoError(payload: Record<string, unknown>): string | undefined {
  const error = payload.error;
  const direct = readNonEmptyString(error);
  if (direct) {
    return direct;
  }
  return readNonEmptyString(asRecord(error)?.message);
}

export function createDeepInfraVideoCapability(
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
      const videoBaseUrl = resolveDeepInfraVideoApiBase(options.baseUrl);
      const createUrl = `${videoBaseUrl}/videos`;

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
          ...(request.durationSeconds !== undefined ? { seconds: request.durationSeconds } : {}),
          ...(request.aspectRatio ? { aspect_ratio: request.aspectRatio } : {}),
          ...(request.resolution ? { size: request.resolution } : {}),
        }),
        signal: request.signal,
        label: "DeepInfra video task creation",
      });
      const taskId = readNonEmptyString(asRecord(created)?.id);
      if (!taskId) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "DeepInfra video task creation returned no task id.",
        });
      }

      const statusUrl = `${videoBaseUrl}/videos/${encodeURIComponent(taskId)}`;
      const completed = await pollWithBackoff(
        async () => {
          const status = await fetchProviderJson({
            fetch: withoutRedirects(ctx.fetch),
            url: statusUrl,
            headers: {
              Authorization: `Bearer ${apiKey}`,
            },
            signal: request.signal,
            label: "DeepInfra video task polling",
          });
          const statusRecord = asRecord(status);
          if (!statusRecord) {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message: "DeepInfra video task polling returned a non-object payload.",
            });
          }
          const rawState = readNonEmptyString(statusRecord.status);
          const state = rawState?.toLowerCase();
          if (state === "completed" || state === "succeeded" || state === "success") {
            return statusRecord;
          }
          if (state === "failed" || state === "error") {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message:
                readDeepInfraVideoError(statusRecord) ??
                `DeepInfra video task ended with status: ${rawState}`,
            });
          }
          return undefined;
        },
        {
          ...options.pollTiming,
          signal: request.signal,
          abortMessage: "Video generation polling was aborted.",
          timeoutMessage: "DeepInfra video generation timed out while waiting for completion.",
        },
      );

      const videoUrl = readDeepInfraVideoUrl(completed);
      if (!videoUrl) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "DeepInfra video task completed without a downloadable video URL.",
        });
      }

      const { data, mediaType } = await downloadProviderMedia({
        url: videoUrl,
        baseUrl: videoBaseUrl,
        fetch: ctx.fetch,
        signal: request.signal,
        fallbackMimeType: "video/mp4",
      });
      const asset = await ctx.assets.save(data, mediaType);
      return { videos: [{ asset }] };
    },
  };
}
