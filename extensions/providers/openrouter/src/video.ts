import {
  ProviderContractError,
  type ProviderInstanceContext,
  type ProviderVideoGenerationCapability,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readNonEmptyString,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";

export interface VideoPollTiming {
  initialDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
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
        message: "OpenRouter video generation timed out while waiting for completion.",
      });
    }
    await sleep(delayMs, options.signal);
    delayMs = Math.min(Math.round(delayMs * 1.5), maxDelayMs);
  }
}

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
      const apiKey = await options.requireApiKey();
      const baseUrl = stripTrailingSlashes(options.baseUrl);
      const createUrl = `${baseUrl}/videos`;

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
          ...(request.durationSeconds !== undefined ? { duration: request.durationSeconds } : {}),
          ...(request.aspectRatio ? { aspect_ratio: request.aspectRatio } : {}),
          ...(request.resolution ? { resolution: request.resolution } : {}),
        }),
        signal: request.signal,
        label: "OpenRouter video task creation",
      });

      const pollingUrl = readNonEmptyString(asRecord(created)?.polling_url);
      if (!pollingUrl) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "OpenRouter video task creation returned no polling_url.",
        });
      }

      const completed = await pollUntil(
        async () => {
          const status = await fetchProviderJson({
            fetch: ctx.fetch,
            url: pollingUrl,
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
          if (state === "failed" || state === "error") {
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
        { ...options.pollTiming, signal: request.signal },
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

      const downloadResponse = await ctx.fetch(videoUrl, { signal: request.signal });
      if (!downloadResponse.ok) {
        throw new ProviderContractError({
          kind: "network",
          retryable: true,
          message: `Failed to download OpenRouter video (${downloadResponse.status}).`,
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
