import type { ModelCapability, ModelProfile } from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";

const SKIPPED_ARK_MODEL_STATUSES = new Set(["shutdown", "retiring"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readArkModalities(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const modalities: string[] = [];
  for (const item of value) {
    if (typeof item === "string" && item.trim().length > 0) {
      modalities.push(item.trim().toLowerCase());
    }
  }
  return modalities;
}

function readArkInputModalities(record: Record<string, unknown>): string[] {
  const modalities = isRecord(record.modalities) ? record.modalities : undefined;
  return readArkModalities(modalities?.input_modalities);
}

/**
 * Parses Ark `GET /api/v3/models` responses (`domain`, `modalities`, `status`, `token_limits`)
 * and enriches entries with model knowledge.
 */
export function parseArkCatalogPayload(payload: unknown): ModelProfile[] {
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of payload.data) {
    if (!isRecord(item)) {
      continue;
    }
    const rawId = item.id;
    if (typeof rawId !== "string" || rawId.trim().length === 0) {
      continue;
    }
    const id = rawId.trim();
    if (seen.has(id)) {
      continue;
    }

    const status = typeof item.status === "string" ? item.status.trim().toLowerCase() : "";
    if (status && SKIPPED_ARK_MODEL_STATUSES.has(status)) {
      continue;
    }
    seen.add(id);

    const domain = typeof item.domain === "string" ? item.domain.trim() : "";
    const displayName =
      typeof item.name === "string" && item.name.trim().length > 0 ? item.name.trim() : undefined;

    const tokenLimits = isRecord(item.token_limits) ? item.token_limits : undefined;
    const rawContext = tokenLimits?.context_window;
    const contextLength =
      typeof rawContext === "number" && Number.isFinite(rawContext) && rawContext > 0
        ? Math.floor(rawContext)
        : undefined;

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
        const inputModalities = readArkInputModalities(item);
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
