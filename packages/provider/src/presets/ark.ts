import type { ProviderInstanceContext, ProviderVideoGenerationCapability } from "../contract.js";
import { classifyHttpStatus, ProviderContractError } from "../error.js";
import {
  asRecord,
  fetchProviderJson,
  readNonEmptyString,
  readPositiveInteger,
  readStringArray,
  stripTrailingSlashes,
} from "../helpers.js";
import { describeModelFromKnowledge } from "../model-knowledge/profile-from-knowledge.js";
import type { ModelCapability, ModelProfile } from "../profile.js";

const SKIPPED_ARK_MODEL_STATUSES = new Set(["shutdown", "retiring"]);

function readArkInputModalities(record: Record<string, unknown>): string[] {
  const modalities = asRecord(record.modalities);
  return readStringArray(modalities?.input_modalities, { lowercase: true, unique: false }) ?? [];
}

/**
 * Parses Ark `GET /api/v3/models` responses (`domain`, `modalities`, `status`, `token_limits`)
 * and enriches entries with bundled model knowledge.
 */
export function parseArkCatalogPayload(payload: unknown): ModelProfile[] {
  const data = asRecord(payload)?.data;
  if (!Array.isArray(data)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of data) {
    const record = asRecord(item);
    const id = readNonEmptyString(record?.id);
    if (!record || !id || seen.has(id)) {
      continue;
    }

    const status = readNonEmptyString(record.status)?.toLowerCase() ?? "";
    if (status && SKIPPED_ARK_MODEL_STATUSES.has(status)) {
      continue;
    }
    seen.add(id);

    const domain = readNonEmptyString(record.domain) ?? "";
    const displayName = readNonEmptyString(record.name);
    const tokenLimits = asRecord(record.token_limits);
    const contextLength = readPositiveInteger(tokenLimits?.context_window);

    const capabilities: ModelCapability[] = [];
    switch (domain) {
      case "VideoGeneration":
        capabilities.push("videoGeneration");
        break;
      case "ImageGeneration":
        capabilities.push("imageGeneration");
        break;
      case "VLM": {
        capabilities.push("languageModel");
        const inputModalities = readArkInputModalities(record);
        if (inputModalities.includes("image")) {
          capabilities.push("image");
        }
        if (inputModalities.includes("video")) {
          capabilities.push("video");
        }
        break;
      }
      default:
        capabilities.push("languageModel");
        break;
    }

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    profiles.push({
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      ...(displayName && !known?.displayName ? { displayName } : {}),
      capabilities: mergedCapabilities,
      ...(contextLength !== undefined ? { contextLength } : {}),
    });
  }

  return profiles;
}

export interface ArkVideoPollOptions {
  initialDelayMs?: number;
  maxDelayMs?: number;
  timeoutMs?: number;
}

export interface CreateArkVideoCapabilityOptions {
  baseUrl: string;
  requireApiKey: () => Promise<string>;
  pollOptions?: ArkVideoPollOptions;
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

/** Creates a shared Ark asynchronous video generation capability (task create -> poll -> download -> save asset). */
export function createArkVideoCapability(
  ctx: ProviderInstanceContext,
  options: CreateArkVideoCapabilityOptions,
): ProviderVideoGenerationCapability {
  return {
    async generate(request) {
      const apiKey = await options.requireApiKey();
      const baseUrl = stripTrailingSlashes(options.baseUrl);
      const createUrl = `${baseUrl}/contents/generations/tasks`;

      const created = await fetchProviderJson<unknown>({
        fetch: ctx.fetch,
        url: createUrl,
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
        label: "Ark video task creation",
      });

      const taskId = readNonEmptyString(asRecord(created)?.id);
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
          const status = await fetchProviderJson<unknown>({
            fetch: ctx.fetch,
            url: statusUrl,
            method: "GET",
            headers: {
              Authorization: `Bearer ${apiKey}`,
            },
            signal: request.signal,
            label: "Ark video task polling",
          });
          const statusRecord = asRecord(status);
          if (!statusRecord) {
            throw new ProviderContractError({
              kind: "unknown",
              retryable: false,
              message: "Ark video task polling returned a non-object payload.",
            });
          }
          const rawState = readNonEmptyString(statusRecord.status);
          const state = rawState?.toLowerCase();
          if (state === "succeeded") {
            return statusRecord;
          }
          if (state === "failed" || state === "cancelled" || state === "canceled") {
            throw new ProviderContractError({
              kind: "server",
              retryable: false,
              message:
                readNonEmptyString(asRecord(statusRecord.error)?.message) ??
                `Ark video task ended with status: ${rawState}`,
            });
          }
          return undefined;
        },
        request.signal,
        options.pollOptions,
      );

      const videoUrl = readNonEmptyString(asRecord(completed.content)?.video_url);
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
