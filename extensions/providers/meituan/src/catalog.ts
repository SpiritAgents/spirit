import type { ModelCapability, ModelProfile } from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readCatalogArrayField,
  readFiniteNumber,
  readNonEmptyString,
  readPositiveInteger,
  readStringArray,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";

function readPricingField(record: Record<string, unknown>, key: string): string | undefined {
  const numeric = readFiniteNumber(record[key]);
  if (numeric !== undefined) {
    return String(numeric);
  }
  return readNonEmptyString(record[key]);
}

/** LongCat pricing fields are USD/M tokens; convert to per-token USD strings for uniform display. */
function convertPerMillionUsdToPerToken(value: string | undefined): string | undefined {
  if (!value) {
    return undefined;
  }
  const perMillion = Number(value);
  if (!Number.isFinite(perMillion)) {
    return undefined;
  }
  return String(perMillion / 1_000_000);
}

function readMeituanPricing(record: Record<string, unknown>): Record<string, string> | undefined {
  const pricing = asRecord(record.pricing);
  if (!pricing) {
    return undefined;
  }
  const inputPerTokenUsd = convertPerMillionUsdToPerToken(readPricingField(pricing, "prompt"));
  const outputPerTokenUsd = convertPerMillionUsdToPerToken(readPricingField(pricing, "completion"));
  const out: Record<string, string> = {};
  if (inputPerTokenUsd) {
    out.inputPerTokenUsd = inputPerTokenUsd;
  }
  if (outputPerTokenUsd) {
    out.outputPerTokenUsd = outputPerTokenUsd;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function parseMeituanModelIdsPayload(payload: unknown): string[] {
  const data = readCatalogArrayField(payload, "data", "Meituan catalog response");
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of data) {
    const record = asRecord(item);
    const id = readNonEmptyString(record?.id);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

/** Parses a Meituan LongCat `GET /models/{id}` detail payload and enriches with model knowledge. */
export function parseMeituanModelDetailPayload(body: unknown): ModelProfile | undefined {
  const record = asRecord(body);
  if (!record) {
    return undefined;
  }
  const id = readNonEmptyString(record.id);
  if (!id) {
    return undefined;
  }

  const displayName = readNonEmptyString(record.name);
  const contextLength = readPositiveInteger(record.context_length);

  const architecture = asRecord(record.architecture);
  const inputModalities =
    readStringArray(architecture?.input_modalities, { lowercase: true }) ?? [];
  const outputModalities =
    readStringArray(architecture?.output_modalities, { lowercase: true }) ?? [];

  const capabilities: ModelCapability[] = [];
  const isImageGenOnly = outputModalities.includes("image") && !outputModalities.includes("text");
  if (isImageGenOnly) {
    capabilities.push("imageGeneration");
  } else {
    capabilities.push("languageModel");
    if (inputModalities.includes("image")) {
      capabilities.push("image");
    }
    if (inputModalities.includes("video")) {
      capabilities.push("video");
    }
  }

  const supportedParameters = readStringArray(record.supported_parameters) ?? [];
  const supportsThinkingSwitch = supportedParameters.includes("thinking");
  const pricing = readMeituanPricing(record);

  const known = describeModelFromKnowledge(id, capabilities);
  const mergedCapabilities = known
    ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
    : capabilities;

  return {
    ...(known ?? { name: id, capabilities: mergedCapabilities }),
    name: id,
    ...(displayName && !known?.displayName ? { displayName } : {}),
    capabilities: mergedCapabilities,
    ...(contextLength !== undefined ? { contextLength } : {}),
    ...(supportsThinkingSwitch && !known?.thinking ? { thinking: { switchable: true } } : {}),
    ...(pricing ? { pricing } : {}),
  };
}

export async function fetchMeituanJson(options: {
  url: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  signal: AbortSignal;
}): Promise<unknown> {
  return fetchProviderJson({
    fetch: options.fetch,
    url: options.url,
    headers: {
      Authorization: `Bearer ${options.apiKey}`,
    },
    signal: options.signal,
    label: "Meituan models request",
  });
}

export async function listMeituanCatalog(options: {
  listingBaseUrl: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  signal: AbortSignal;
}): Promise<ModelProfile[]> {
  const base = stripTrailingSlashes(options.listingBaseUrl);
  const listJson = await fetchMeituanJson({
    url: `${base}/models`,
    apiKey: options.apiKey,
    fetch: options.fetch,
    signal: options.signal,
  });

  const listedIds = parseMeituanModelIdsPayload(listJson);
  if (listedIds.length === 0) {
    return [];
  }

  const profiles = await Promise.all(
    listedIds.map(async (modelId): Promise<ModelProfile> => {
      try {
        const detailJson = await fetchMeituanJson({
          url: `${base}/models/${encodeURIComponent(modelId)}`,
          apiKey: options.apiKey,
          fetch: options.fetch,
          signal: options.signal,
        });
        const parsed = parseMeituanModelDetailPayload(detailJson);
        if (parsed) {
          return parsed;
        }
      } catch (error) {
        if (options.signal.aborted) {
          throw error;
        }
        // Fall back to bare entry enriched with model knowledge.
      }
      return (
        describeModelFromKnowledge(modelId, ["languageModel"]) ?? {
          name: modelId,
          capabilities: ["languageModel"],
        }
      );
    }),
  );

  const seen = new Set<string>();
  return profiles
    .filter((entry) => {
      if (seen.has(entry.name)) {
        return false;
      }
      seen.add(entry.name);
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
