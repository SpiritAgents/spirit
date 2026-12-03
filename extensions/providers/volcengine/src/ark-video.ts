import {
  classifyHttpStatus,
  ProviderContractError,
  type ProviderInstanceContext,
  type ProviderVideoGenerationCapability,
} from "@spiritagent/provider";

interface ArkTaskCreateResponse {
  id?: string;
}

interface ArkTaskStatusResponse {
  status?: string;
  error?: { message?: string };
  content?: {
    video_url?: string;
  };
}

export interface ArkVideoPollOptions {
  initialDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
}

const DEFAULT_INITIAL_DELAY_MS = 3_000;
const DEFAULT_MAX_DELAY_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 15 * 60_000;

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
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
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(
        new ProviderContractError({
          kind: "aborted",
          retryable: false,
          message: "Video generation polling was aborted.",
        }),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function pollUntil<T>(
  poll: () => Promise<T | undefined>,
  signal: AbortSignal,
  options: ArkVideoPollOptions = {},
): Promise<T> {
  const startedAt = Date.now();
  let delayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  const maxDelayMs = options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;

  while (true) {
    if (signal.aborted) {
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
        message: "Video generation timed out while waiting for provider completion.",
      });
    }

    await sleepWithAbort(delayMs, signal);
    delayMs = Math.min(Math.round(delayMs * 1.5), maxDelayMs);
  }
}

export function createArkVideoCapability(
  ctx: ProviderInstanceContext,
  options: {
    baseUrl: string;
    requireApiKey: () => Promise<string>;
    pollOptions?: ArkVideoPollOptions;
  },
): ProviderVideoGenerationCapability {
  return {
    async generate(request) {
      const apiKey = await options.requireApiKey();
      const baseUrl = options.baseUrl.replace(/\/+$/u, "");
      const createUrl = `${baseUrl}/contents/generations/tasks`;

      let createResponse: Response;
      try {
        createResponse = await ctx.fetch(createUrl, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: request.model,
            content: [{ type: "text", text: request.prompt }],
            ...(request.durationSeconds !== undefined ? { duration: request.durationSeconds } : {}),
            ...(request.aspectRatio ? { ratio: request.aspectRatio } : {}),
            ...(request.resolution ? { resolution: request.resolution } : {}),
          }),
          signal: request.signal,
        });
      } catch (error) {
        throw new ProviderContractError(
          {
            kind: request.signal.aborted ? "aborted" : "network",
            retryable: !request.signal.aborted,
            message: `Ark video task creation failed: ${error instanceof Error ? error.message : String(error)}`,
          },
          { cause: error },
        );
      }

      if (!createResponse.ok) {
        const body = await createResponse.text().catch(() => "");
        const { kind, retryable } = classifyHttpStatus(createResponse.status);
        throw new ProviderContractError({
          kind,
          retryable,
          message:
            body.trim() || `Ark video task creation failed with HTTP ${createResponse.status}.`,
          detail: { status: createResponse.status },
        });
      }

      const created = (await createResponse.json()) as ArkTaskCreateResponse;
      const taskId = created.id?.trim();
      if (!taskId) {
        throw new ProviderContractError({
          kind: "unknown",
          retryable: false,
          message: "Ark video task creation returned no task id.",
        });
      }

      const statusUrl = `${baseUrl}/contents/generations/tasks/${encodeURIComponent(taskId)}`;
      const completed = await pollUntil(
        async () => {
          let statusResponse: Response;
          try {
            statusResponse = await ctx.fetch(statusUrl, {
              method: "GET",
              headers: {
                Authorization: `Bearer ${apiKey}`,
              },
              signal: request.signal,
            });
          } catch (error) {
            throw new ProviderContractError(
              {
                kind: request.signal.aborted ? "aborted" : "network",
                retryable: !request.signal.aborted,
                message: `Ark video task polling failed: ${error instanceof Error ? error.message : String(error)}`,
              },
              { cause: error },
            );
          }

          if (!statusResponse.ok) {
            const body = await statusResponse.text().catch(() => "");
            const { kind, retryable } = classifyHttpStatus(statusResponse.status);
            throw new ProviderContractError({
              kind,
              retryable,
              message:
                body.trim() || `Ark video task polling failed with HTTP ${statusResponse.status}.`,
              detail: { status: statusResponse.status },
            });
          }

          const status = (await statusResponse.json()) as ArkTaskStatusResponse;
          const state = status.status?.toLowerCase();
          if (state === "succeeded") {
            return status;
          }
          if (state === "failed" || state === "cancelled" || state === "canceled") {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message:
                status.error?.message ?? `Ark video task ended with status: ${status.status}`,
            });
          }
          return undefined;
        },
        request.signal,
        options.pollOptions,
      );

      const videoUrl = completed.content?.video_url?.trim();
      if (!videoUrl) {
        throw new ProviderContractError({
          kind: "unknown",
          retryable: false,
          message: "Ark video task succeeded without a video_url.",
        });
      }

      let downloadResponse: Response;
      try {
        downloadResponse = await ctx.fetch(videoUrl, { signal: request.signal });
      } catch (error) {
        throw new ProviderContractError(
          {
            kind: request.signal.aborted ? "aborted" : "network",
            retryable: !request.signal.aborted,
            message: `Failed to download Ark video: ${error instanceof Error ? error.message : String(error)}`,
          },
          { cause: error },
        );
      }
      if (!downloadResponse.ok) {
        const { kind, retryable } = classifyHttpStatus(downloadResponse.status);
        throw new ProviderContractError({
          kind,
          retryable,
          message: `Failed to download Ark video with HTTP ${downloadResponse.status}.`,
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
