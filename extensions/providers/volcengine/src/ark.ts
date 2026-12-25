import { downloadProviderMedia } from "@spiritagent/provider/presets/media-download";
import { type ProviderVideoGenerationCapability } from "@spiritagent/video-generate/provider";
import type { ProviderInstanceContext } from "@spiritagent/provider";
import { ProviderContractError } from "@spiritagent/provider";
import {
  withoutRedirects,
  asRecord,
  fetchProviderJson,
  type PollBackoffOptions,
  pollWithBackoff,
  readCatalogArrayField,
  readNonEmptyString,
  readPositiveInteger,
  readStringArray,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import type { ModelCapability, ModelProfile } from "@spiritagent/provider";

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
  const data = readCatalogArrayField(payload, "data", "Ark catalog response");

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

export type ArkVideoPollOptions = Pick<
  PollBackoffOptions,
  "initialDelayMs" | "maxDelayMs" | "timeoutMs"
>;

export interface CreateArkVideoCapabilityOptions {
  baseUrl: string;
  requireApiKey: () => Promise<string>;
  pollOptions?: ArkVideoPollOptions;
}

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
        fetch: withoutRedirects(ctx.fetch),
        url: createUrl,
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: request.model,
          content: [{ type: "text", text: request.prompt }],
          duration: request.durationSeconds ?? 5,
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
      const completed = await pollWithBackoff(
        async () => {
          const status = await fetchProviderJson<unknown>({
            fetch: withoutRedirects(ctx.fetch),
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
        {
          ...options.pollOptions,
          signal: request.signal,
          abortMessage: "Video generation polling was aborted.",
          timeoutMessage: "Video generation timed out while waiting for provider completion.",
        },
      );

      const videoUrl = readNonEmptyString(asRecord(completed.content)?.video_url);
      if (!videoUrl) {
        throw new ProviderContractError({
          kind: "unknown",
          retryable: false,
          message: "Ark video task succeeded without a video_url.",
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
