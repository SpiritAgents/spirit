import {
  classifyHttpStatus,
  ProviderContractError,
  type ModelCapability,
  type ModelProfile,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";

export const DEFAULT_HUGGING_FACE_HUB_BASE_URL = "https://huggingface.co";

const HUGGING_FACE_HUB_MEDIA_PIPELINE_TAGS = [
  "text-to-image",
  "text-to-video",
  "image-to-video",
] as const;

const HUGGING_FACE_IMAGE_PIPELINE_TAGS = new Set(["text-to-image"]);
const HUGGING_FACE_VIDEO_PIPELINE_TAGS = new Set(["text-to-video", "image-to-video"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalTrimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function readPositiveInteger(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key];
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  return undefined;
}

function readPositiveNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return value;
  }
  if (typeof value === "string" && value.trim().length > 0) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed >= 0) {
      return parsed;
    }
  }
  return undefined;
}

export function resolveHuggingFaceDisplayNameFromId(modelId: string): string {
  const trimmed = modelId.trim();
  const withoutRoutingSuffix = trimmed.includes(":")
    ? trimmed.slice(0, trimmed.lastIndexOf(":"))
    : trimmed;
  const lastSlash = withoutRoutingSuffix.lastIndexOf("/");
  const segment = lastSlash >= 0 ? withoutRoutingSuffix.slice(lastSlash + 1) : withoutRoutingSuffix;
  return segment.trim();
}

function readHuggingFaceModalities(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
}

function pickHuggingFaceRouterProviderRecord(
  providers: unknown,
): Record<string, unknown> | undefined {
  if (!Array.isArray(providers) || providers.length === 0) {
    return undefined;
  }

  const records = providers.filter(isRecord);
  const liveProviders = records.filter(
    (item) => readOptionalTrimmedString(item.status)?.toLowerCase() === "live",
  );
  const candidates = liveProviders.length > 0 ? liveProviders : records;
  if (candidates.length === 0) {
    return undefined;
  }

  return candidates.reduce((best, current) => {
    const bestContext = readPositiveInteger(best, "context_length") ?? 0;
    const currentContext = readPositiveInteger(current, "context_length") ?? 0;
    return currentContext > bestContext ? current : best;
  });
}

function readHuggingFaceRouterPricing(
  providerRecord: Record<string, unknown>,
): Record<string, string> | undefined {
  const pricing = isRecord(providerRecord.pricing) ? providerRecord.pricing : undefined;
  if (!pricing) {
    return undefined;
  }
  const inputPerMillion = readPositiveNumber(pricing.input);
  const outputPerMillion = readPositiveNumber(pricing.output);
  const result: Record<string, string> = {};
  if (inputPerMillion !== undefined) {
    result.inputPerTokenUsd = String(inputPerMillion / 1_000_000);
  }
  if (outputPerMillion !== undefined) {
    result.outputPerTokenUsd = String(outputPerMillion / 1_000_000);
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

export function parseHuggingFaceRouterCatalogPayload(body: unknown): ModelProfile[] {
  if (!isRecord(body) || !Array.isArray(body.data)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of body.data) {
    if (!isRecord(item)) {
      continue;
    }
    const id = readOptionalTrimmedString(item.id);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const capabilities: ModelCapability[] = ["languageModel"];
    const architecture = isRecord(item.architecture) ? item.architecture : undefined;
    if (architecture) {
      const inputModalities = readHuggingFaceModalities(architecture.input_modalities);
      if (inputModalities.includes("image")) {
        capabilities.push("image");
      }
      if (inputModalities.includes("video")) {
        capabilities.push("video");
      }
      if (inputModalities.includes("audio")) {
        capabilities.push("audio");
      }
    }

    const providerRecord = pickHuggingFaceRouterProviderRecord(item.providers);
    const contextLength = providerRecord
      ? readPositiveInteger(providerRecord, "context_length")
      : undefined;
    const pricing = providerRecord ? readHuggingFaceRouterPricing(providerRecord) : undefined;

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    profiles.push({
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      displayName: known?.displayName ?? resolveHuggingFaceDisplayNameFromId(id),
      capabilities: mergedCapabilities,
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(pricing ? { pricing } : {}),
    });
  }

  return profiles;
}

export function parseHuggingFaceHubMediaCatalogPayload(body: unknown): ModelProfile[] {
  if (!Array.isArray(body)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of body) {
    if (!isRecord(item)) {
      continue;
    }
    const id = readOptionalTrimmedString(item.id);
    const pipelineTag = readOptionalTrimmedString(item.pipeline_tag)?.toLowerCase();
    if (!id || !pipelineTag || seen.has(id)) {
      continue;
    }
    const capabilities: ModelCapability[] = [];
    if (HUGGING_FACE_IMAGE_PIPELINE_TAGS.has(pipelineTag)) {
      capabilities.push("imageGeneration");
    }
    if (HUGGING_FACE_VIDEO_PIPELINE_TAGS.has(pipelineTag)) {
      capabilities.push("videoGeneration");
    }
    if (capabilities.length === 0) {
      continue;
    }
    seen.add(id);
    profiles.push({
      name: id,
      displayName: resolveHuggingFaceDisplayNameFromId(id),
      capabilities,
    });
  }

  return profiles;
}

export function parseHuggingFaceLinkHeaderNextUrl(linkHeader: string | null): string | undefined {
  if (!linkHeader) {
    return undefined;
  }
  for (const part of linkHeader.split(",")) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="next"/iu);
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  return undefined;
}

export function mergeHuggingFaceCatalogProfiles(profiles: readonly ModelProfile[]): ModelProfile[] {
  const byName = new Map<string, ModelProfile>();
  for (const entry of profiles) {
    const existing = byName.get(entry.name);
    if (!existing) {
      byName.set(entry.name, { ...entry, capabilities: [...entry.capabilities] });
      continue;
    }
    byName.set(entry.name, {
      ...existing,
      ...entry,
      displayName: existing.displayName ?? entry.displayName,
      capabilities: [
        ...new Set<ModelCapability>([...existing.capabilities, ...entry.capabilities]),
      ],
      ...(existing.contextLength !== undefined || entry.contextLength !== undefined
        ? { contextLength: existing.contextLength ?? entry.contextLength }
        : {}),
      ...(existing.pricing !== undefined || entry.pricing !== undefined
        ? { pricing: existing.pricing ?? entry.pricing }
        : {}),
    });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export async function fetchHuggingFaceRouterModelsPayload(options: {
  baseUrl: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  signal: AbortSignal;
}): Promise<unknown> {
  let response: Response;
  try {
    response = await options.fetch(`${options.baseUrl}/models`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${options.apiKey}`,
      },
      signal: options.signal,
    });
  } catch (error) {
    throw new ProviderContractError(
      {
        kind: options.signal.aborted ? "aborted" : "network",
        retryable: !options.signal.aborted,
        message: `Failed to reach Hugging Face models endpoint: ${error instanceof Error ? error.message : String(error)}`,
      },
      { cause: error },
    );
  }

  if (!response.ok) {
    const body = await response.text().catch(() => "");
    const { kind, retryable } = classifyHttpStatus(response.status);
    throw new ProviderContractError({
      kind,
      retryable,
      message: body.trim() || `Hugging Face models request failed with HTTP ${response.status}.`,
      detail: { status: response.status },
    });
  }

  return response.json();
}

async function listHubMediaModelsForPipelineTag(options: {
  hubBaseUrl: string;
  pipelineTag: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  signal: AbortSignal;
}): Promise<ModelProfile[]> {
  const all: ModelProfile[] = [];
  let nextUrl: string | undefined =
    `${options.hubBaseUrl}/api/models?inference_provider=all&pipeline_tag=${encodeURIComponent(options.pipelineTag)}`;

  while (nextUrl) {
    const response = await options.fetch(nextUrl, {
      method: "GET",
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${options.apiKey}`,
      },
      signal: options.signal,
    });
    if (!response.ok) {
      throw new Error(`Hub media listing failed (HTTP ${response.status}).`);
    }
    const json = await response.json();
    all.push(...parseHuggingFaceHubMediaCatalogPayload(json));
    nextUrl = parseHuggingFaceLinkHeaderNextUrl(response.headers.get("link"));
  }

  return all;
}

export async function listHuggingFaceCatalog(options: {
  baseUrl: string;
  hubBaseUrl?: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  signal: AbortSignal;
}): Promise<ModelProfile[]> {
  const routerPayload = await fetchHuggingFaceRouterModelsPayload({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    fetch: options.fetch,
    signal: options.signal,
  });
  const routerModels = parseHuggingFaceRouterCatalogPayload(routerPayload);

  if (!options.hubBaseUrl) {
    return mergeHuggingFaceCatalogProfiles(routerModels);
  }

  const hubLists = await Promise.all(
    HUGGING_FACE_HUB_MEDIA_PIPELINE_TAGS.map((pipelineTag) =>
      listHubMediaModelsForPipelineTag({
        hubBaseUrl: options.hubBaseUrl!,
        pipelineTag,
        apiKey: options.apiKey,
        fetch: options.fetch,
        signal: options.signal,
      }).catch(() => [] as ModelProfile[]),
    ),
  );

  return mergeHuggingFaceCatalogProfiles([...routerModels, ...hubLists.flat()]);
}
