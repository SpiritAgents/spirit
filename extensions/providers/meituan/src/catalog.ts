import {
  classifyHttpStatus,
  ProviderContractError,
  type ModelCapability,
  type ModelProfile,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";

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

function readMeituanModalities(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().toLowerCase())
    .filter((item) => item.length > 0);
}

function readMeituanSupportedParameters(record: Record<string, unknown>): string[] {
  const raw = record.supported_parameters;
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function readPricingField(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === "string" && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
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
  const pricing = isRecord(record.pricing) ? record.pricing : undefined;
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
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    return [];
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of payload.data) {
    if (!isRecord(item)) {
      continue;
    }
    const id = readOptionalTrimmedString(item.id);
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
  if (!isRecord(body)) {
    return undefined;
  }
  const id = readOptionalTrimmedString(body.id);
  if (!id) {
    return undefined;
  }

  const displayName = readOptionalTrimmedString(body.name);
  const contextLength = readPositiveInteger(body, "context_length");

  const architecture = isRecord(body.architecture) ? body.architecture : undefined;
  const inputModalities = readMeituanModalities(architecture?.input_modalities);
  const outputModalities = readMeituanModalities(architecture?.output_modalities);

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

  const supportedParameters = readMeituanSupportedParameters(body);
  const supportsThinkingSwitch = supportedParameters.includes("thinking");
  const pricing = readMeituanPricing(body);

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
  let response: Response;
  try {
    response = await options.fetch(options.url, {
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
        message: `Failed to reach Meituan models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
      message: body.trim() || `Meituan models request failed with HTTP ${response.status}.`,
      detail: { status: response.status },
    });
  }
  return response.json();
}

export async function listMeituanCatalog(options: {
  listingBaseUrl: string;
  apiKey: string;
  fetch: typeof globalThis.fetch;
  signal: AbortSignal;
}): Promise<ModelProfile[]> {
  const base = options.listingBaseUrl.replace(/\/+$/u, "");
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
      } catch {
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
