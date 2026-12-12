import type {
  JsonObject,
  ModelCapability,
  ModelProfile,
  ProviderImplementation,
  ProviderInstance,
  ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readBaseUrl,
  readCatalogArrayField,
  readNonEmptyString,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

export const XIAOMI_PROVIDER_ID = "xiaomi";
export const DEFAULT_XIAOMI_OPENAI_BASE_URL = "https://api.xiaomimimo.com/v1";

/** Xiaomi MiMo upstream `/models` returns no modality fields; multimodal models use a maintained allowlist. */
const XIAOMI_MULTIMODAL_MODEL_IDS = new Set(["mimo-v2.5", "mimo-v2-omni"]);

export interface XiaomiProviderConfig {
  baseUrl: string;
}

export function readXiaomiProviderConfig(config: JsonObject): XiaomiProviderConfig {
  return { baseUrl: readBaseUrl(config, DEFAULT_XIAOMI_OPENAI_BASE_URL) };
}

export function parseXiaomiCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayField(payload, "data", "Xiaomi catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const id = readNonEmptyString(asRecord(item)?.id);
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const capabilities: ModelCapability[] = ["languageModel"];
    if (XIAOMI_MULTIMODAL_MODEL_IDS.has(id)) {
      capabilities.push("image", "video");
    }

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    profiles.push({
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      capabilities: mergedCapabilities,
    });
  }

  return profiles;
}

function createXiaomiInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const parsed = readXiaomiProviderConfig(ctx.config);

  const requireApiKey = (): Promise<string> =>
    requireCredential(ctx, "apiKey", "Xiaomi MiMo API key is not configured.");

  const facets = createChatCompletionsPreset(ctx, {
    name: "xiaomi",
    baseUrl: parsed.baseUrl,
    apiKey: requireApiKey,
    includeUsage: true,
    buildProviderOptions: (request) => {
      const profileThinking = request.model.profile?.thinking;
      const knownThinking = describeModelFromKnowledge(request.model.name)?.thinking;
      const supportsThinkingSwitch =
        (profileThinking !== undefined &&
          "switchable" in profileThinking &&
          profileThinking.switchable === true) ||
        (knownThinking !== undefined &&
          "switchable" in knownThinking &&
          knownThinking.switchable === true);
      const thinkingType: "enabled" | "disabled" | undefined =
        request.purpose === "code-completion"
          ? supportsThinkingSwitch
            ? "disabled"
            : undefined
          : request.knobs.thinking === true
            ? "enabled"
            : request.knobs.thinking === false
              ? "disabled"
              : undefined;
      return thinkingType !== undefined
        ? { xiaomi: { thinking: { type: thinkingType } } }
        : undefined;
    },
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${parsed.baseUrl}/models`,
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
      signal,
      label: "Xiaomi models request",
    });
  }

  return {
    chat: facets.chat,
    jsonSchema: facets.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseXiaomiCatalogPayload(payload);
      },
    },
    describeModel(name: string) {
      return describeModelFromKnowledge(name);
    },
    async testConnection(signal: AbortSignal): Promise<void> {
      await fetchModelsPayload(signal);
    },
  };
}

export const xiaomiProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createXiaomiInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [XIAOMI_PROVIDER_ID]: xiaomiProvider,
    },
  };
}
