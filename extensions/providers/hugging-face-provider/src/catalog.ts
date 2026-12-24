import {
  ProviderContractError,
  type ModelCapability,
  type ModelProfile,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readCatalogArray,
  readCatalogArrayField,
  readNonEmptyString,
  readNonNegativeNumber,
  readPositiveInteger,
  readStringArray,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";

export const DEFAULT_HUGGING_FACE_HUB_BASE_URL = "https://huggingface.co";

const HUGGING_FACE_HUB_MEDIA_PIPELINE_TAGS = ["text-to-image", "text-to-video"] as const;

const HUGGING_FACE_IMAGE_PIPELINE_TAGS = new Set(["text-to-image"]);
const HUGGING_FACE_VIDEO_PIPELINE_TAGS = new Set(["text-to-video"]);

function readNonNegativePrice(value: unknown): number | undefined {
  const direct = readNonNegativeNumber(value);
  if (direct !== undefined) {
    return direct;
  }
  const text = readNonEmptyString(value);
  if (text !== undefined) {
    return readNonNegativeNumber(Number(text));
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

function pickHuggingFaceRouterProviderRecord(
  providers: unknown,
): Record<string, unknown> | undefined {
  if (!Array.isArray(providers) || providers.length === 0) {
    return undefined;
  }

  const records = providers
    .map(asRecord)
    .filter((entry): entry is Record<string, unknown> => entry !== undefined);
  const liveProviders = records.filter(
    (item) => readNonEmptyString(item.status)?.toLowerCase() === "live",
  );
  const candidates = liveProviders.length > 0 ? liveProviders : records;
  if (candidates.length === 0) {
    return undefined;
  }

  return candidates.reduce((best, current) => {
    const bestContext = readPositiveInteger(best.context_length) ?? 0;
    const currentContext = readPositiveInteger(current.context_length) ?? 0;
    return currentContext > bestContext ? current : best;
  });
}

function readHuggingFaceRouterPricing(
  providerRecord: Record<string, unknown>,
): Record<string, string> | undefined {
  const pricing = asRecord(providerRecord.pricing);
  if (!pricing) {
    return undefined;
  }
  const inputPerMillion = readNonNegativePrice(pricing.input);
  const outputPerMillion = readNonNegativePrice(pricing.output);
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
  const data = readCatalogArrayField(body, "data", "Hugging Face Router catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of data) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = readNonEmptyString(record.id);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const capabilities: ModelCapability[] = ["languageModel"];
    const architecture = asRecord(record.architecture);
    if (architecture) {
      const inputModalities =
        readStringArray(architecture.input_modalities, { lowercase: true }) ?? [];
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

    const providerRecord = pickHuggingFaceRouterProviderRecord(record.providers);
    const contextLength = providerRecord
      ? readPositiveInteger(providerRecord.context_length)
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
  const items = readCatalogArray(body, "Hugging Face Hub media catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of items) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const id = readNonEmptyString(record.id);
    const pipelineTag = readNonEmptyString(record.pipeline_tag)?.toLowerCase();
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
  return fetchProviderJson({
    fetch: (input, init) => options.fetch(input, { ...init, redirect: "error" }),
    url: `${options.baseUrl}/models`,
    headers: { Authorization: `Bearer ${options.apiKey}` },
    signal: options.signal,
    label: "Hugging Face models request",
  });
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
  const origin = new URL(options.hubBaseUrl).origin;
  const seenUrls = new Set<string>([new URL(nextUrl).href]);

  while (nextUrl) {
    let linkHeader: string | null = null;
    const json = await fetchProviderJson({
      fetch: async (input, init) => {
        const response = await options.fetch(input, { ...init, redirect: "error" });
        linkHeader = response.headers.get("link");
        return response;
      },
      url: nextUrl,
      headers: {
        Authorization: `Bearer ${options.apiKey}`,
      },
      signal: options.signal,
      label: "Hugging Face Hub media models request",
    });
    all.push(...parseHuggingFaceHubMediaCatalogPayload(json));
    const link = parseHuggingFaceLinkHeaderNextUrl(linkHeader);
    if (!link) break;
    const next: URL = new URL(link, nextUrl);
    next.hash = "";
    if (next.origin !== origin || next.username || next.password) {
      throw new ProviderContractError({
        kind: "server",
        retryable: false,
        message: "The Hub catalog returned an invalid pagination URL.",
      });
    }
    if (seenUrls.has(next.href)) {
      throw new ProviderContractError({
        kind: "server",
        retryable: false,
        message: "Hugging Face Hub media catalog pagination URL is repeated.",
      });
    }
    seenUrls.add(next.href);
    nextUrl = next.href;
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
  if (!options.hubBaseUrl) {
    const routerPayload = await fetchHuggingFaceRouterModelsPayload({
      baseUrl: options.baseUrl,
      apiKey: options.apiKey,
      fetch: options.fetch,
      signal: options.signal,
    });
    return mergeHuggingFaceCatalogProfiles(parseHuggingFaceRouterCatalogPayload(routerPayload));
  }

  const hubAbortController = new AbortController();
  const onOuterAbort = () => {
    hubAbortController.abort(options.signal.reason);
  };
  if (options.signal.aborted) {
    hubAbortController.abort(options.signal.reason);
  } else {
    options.signal.addEventListener("abort", onOuterAbort, { once: true });
  }

  const hubBaseUrl = options.hubBaseUrl;
  const routerPromise = fetchHuggingFaceRouterModelsPayload({
    baseUrl: options.baseUrl,
    apiKey: options.apiKey,
    fetch: options.fetch,
    signal: options.signal,
  })
    .then(parseHuggingFaceRouterCatalogPayload)
    .catch((error) => {
      // Cancel in-flight Hub pagination if the primary Router request fails.
      hubAbortController.abort();
      throw error;
    });

  const hubPromises = HUGGING_FACE_HUB_MEDIA_PIPELINE_TAGS.map((pipelineTag) =>
    listHubMediaModelsForPipelineTag({
      hubBaseUrl,
      pipelineTag,
      apiKey: options.apiKey,
      fetch: options.fetch,
      signal: hubAbortController.signal,
    }).catch((error) => {
      if (options.signal.aborted) {
        throw error;
      }
      return [] as ModelProfile[];
    }),
  );

  try {
    const [routerModels, ...hubLists] = await Promise.all([routerPromise, ...hubPromises]);
    return mergeHuggingFaceCatalogProfiles([...routerModels, ...hubLists.flat()]);
  } finally {
    options.signal.removeEventListener("abort", onOuterAbort);
  }
}
