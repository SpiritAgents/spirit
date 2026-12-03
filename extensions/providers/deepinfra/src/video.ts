import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderInstanceContext,
  type ProviderVideoGenerationCapability,
} from "@spiritagent/provider";

interface DeepInfraVideoCreateResponse {
  id?: string;
}

interface DeepInfraVideoStatusResponse {
  status?: string;
  error?: string | { message?: string };
  data?: Array<{
    video_url?: string;
    url?: string;
    output_url?: string;
  }>;
}

export interface VideoPollTiming {
  initialDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
}

/**
 * DeepInfra serves videos at `/v1/videos` (not under `/v1/openai`), so the trailing `/openai`
 * suffix is stripped when deriving the video base URL.
 */
export function resolveDeepInfraVideoApiBase(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/u, "");
  if (!trimmed) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: "DeepInfra video generation requires a baseUrl.",
    });
  }
  return trimmed.endsWith("/openai") ? trimmed.slice(0, -"/openai".length) : trimmed;
}

function readDeepInfraVideoUrl(payload: DeepInfraVideoStatusResponse): string | undefined {
  if (!Array.isArray(payload.data)) {
    return undefined;
  }
  for (const item of payload.data) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const candidate = item.video_url ?? item.url ?? item.output_url;
    if (typeof candidate === "string" && candidate.trim()) {
      return candidate.trim();
    }
  }
  return undefined;
}

function readDeepInfraVideoError(payload: DeepInfraVideoStatusResponse): string | undefined {
  const error = payload.error;
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  if (
    typeof error === "object" &&
    error !== null &&
    typeof error.message === "string" &&
    error.message.trim()
  ) {
    return error.message.trim();
  }
  return undefined;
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
        message: "DeepInfra video generation timed out while waiting for completion.",
      });
    }
    await sleep(delayMs, options.signal);
    delayMs = Math.min(Math.round(delayMs * 1.5), maxDelayMs);
  }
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

      const createResponse = await ctx.fetch(createUrl, {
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
      });

      if (!createResponse.ok) {
        const body = await createResponse.text().catch(() => "");
        const { kind, retryable } = classifyHttpStatus(createResponse.status);
        throw new ProviderContractError({
          kind,
          retryable,
          message:
            body.trim() || `DeepInfra video task creation failed (${createResponse.status}).`,
          detail: { status: createResponse.status },
        });
      }

      const created = (await createResponse.json()) as DeepInfraVideoCreateResponse;
      const taskId = created.id?.trim();
      if (!taskId) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "DeepInfra video task creation returned no task id.",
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
                body.trim() || `DeepInfra video task polling failed (${statusResponse.status}).`,
              detail: { status: statusResponse.status },
            });
          }

          const status = (await statusResponse.json()) as DeepInfraVideoStatusResponse;
          const state = status.status?.toLowerCase();
          if (state === "completed" || state === "succeeded" || state === "success") {
            return status;
          }
          if (state === "failed" || state === "error") {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message:
                readDeepInfraVideoError(status) ??
                `DeepInfra video task ended with status: ${status.status}`,
            });
          }
          return undefined;
        },
        { ...options.pollTiming, signal: request.signal },
      );

      const videoUrl = readDeepInfraVideoUrl(completed);
      if (!videoUrl) {
        throw new ProviderContractError({
          kind: "server",
          retryable: false,
          message: "DeepInfra video task completed without a downloadable video URL.",
        });
      }

      const downloadResponse = await ctx.fetch(videoUrl, { signal: request.signal });
      if (!downloadResponse.ok) {
        throw new ProviderContractError({
          kind: "network",
          retryable: true,
          message: `Failed to download DeepInfra video (${downloadResponse.status}).`,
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
