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

export function createOpenRouterVideoCapability(
  ctx: ProviderInstanceContext,
  options: {
    baseUrl: string;
    requireApiKey: () => Promise<string>;
    pollTiming?: VideoPollTiming;
  },
): ProviderVideoGenerationCapability {
  return {
    async generate(request) {
      request.signal.throwIfAborted();
      if (request.referenceImages?.length) {
        throw new ProviderContractError({
          kind: "invalid-request",
          retryable: false,
          message: "OpenRouter video generation does not support reference images.",
        });
      }
      const apiKey = await options.requireApiKey();
      const baseUrl = stripTrailingSlashes(options.baseUrl);
      const createUrl = `${baseUrl}/videos`;
      const authenticatedFetch = withoutRedirects(ctx.fetch);

      const created = await fetchProviderJson({
        fetch: authenticatedFetch,
        url: createUrl,
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: request.model,
          prompt: request.prompt,
          duration: request.durationSeconds ?? 5,
          ...(request.aspectRatio ? { aspect_ratio: request.aspectRatio } : {}),
          ...(request.resolution ? { resolution: request.resolution } : {}),
        }),
        signal: request.signal,
        label: "OpenRouter video task creation",
      });

      const pollingPath = readNonEmptyString(asRecord(created)?.polling_url);
      const pollingUrl = pollingPath ? URL.parse(pollingPath, `${baseUrl}/`) : undefined;
      if (
        !pollingUrl ||
        pollingUrl.origin !== new URL(baseUrl).origin ||
        pollingUrl.username ||
        pollingUrl.password
      ) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message:
            "OpenRouter video task creation requires a polling URL on the configured provider origin.",
        });
      }

      const completed = await pollWithBackoff(
        async () => {
          const status = await fetchProviderJson({
            fetch: authenticatedFetch,
            url: pollingUrl.href,
            headers: {
              Authorization: `Bearer ${apiKey}`,
            },
            signal: request.signal,
            label: "OpenRouter video task polling",
          });
          const statusRecord = asRecord(status);
          if (!statusRecord) {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message: "OpenRouter video task polling returned a non-object payload.",
            });
          }
          const rawState = readNonEmptyString(statusRecord.status);
          const state = rawState?.toLowerCase();
          if (state === "completed") {
            return statusRecord;
          }
          if (
            state === "failed" ||
            state === "error" ||
            state === "cancelled" ||
            state === "canceled"
          ) {
            const message =
              readNonEmptyString(statusRecord.error) ??
              readNonEmptyString(asRecord(statusRecord.error)?.message);
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message: message ?? `OpenRouter video task ended with status: ${rawState}`,
            });
          }
          return undefined;
        },
        {
          ...options.pollTiming,
          signal: request.signal,
          abortMessage: "Video generation polling was aborted.",
          timeoutMessage: "OpenRouter video generation timed out while waiting for completion.",
        },
      );

      const unsignedUrls = Array.isArray(completed.unsigned_urls) ? completed.unsigned_urls : [];
      const videoUrl = unsignedUrls
        .map((entry) => readNonEmptyString(entry))
        .find((entry): entry is string => entry !== undefined);
      if (!videoUrl) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "OpenRouter video task completed without a downloadable video URL.",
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
