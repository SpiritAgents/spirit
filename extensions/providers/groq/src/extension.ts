import { createGroq } from "@ai-sdk/groq";

import {
  type EffortToken,
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import {
  asRecord,
  fetchProviderJson,
  readBaseUrl,
  readNonEmptyString,
  readPositiveInteger,
  requireCredential,
} from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

export const GROQ_PROVIDER_ID = "groq";
export const DEFAULT_GROQ_BASE_URL = "https://api.groq.com/openai/v1";

const GROQ_NON_CHAT_PATTERNS = [/^whisper-/iu, /^distil-whisper-/iu, /^playai-tts/iu] as const;

const GROQ_VISION_MODEL_IDS = new Set([
  "qwen/qwen3.6-27b",
  "meta-llama/llama-4-scout-17b-16e-instruct",
  "meta-llama/llama-4-maverick-17b-128e-instruct",
]);

const GROQ_GPT_OSS_REASONING_MODEL_IDS = new Set([
  "openai/gpt-oss-20b",
  "openai/gpt-oss-120b",
  "openai/gpt-oss-safeguard-20b",
]);

const GROQ_QWEN_REASONING_MODEL_IDS = new Set(["qwen/qwen3.6-27b"]);

const CASING_OVERRIDES: Readonly<Record<string, string>> = {
  ai: "AI",
  gpt: "GPT",
  openai: "OpenAI",
  oss: "OSS",
};

export interface GroqProviderConfig {
  baseUrl: string;
}

export function readGroqProviderConfig(config: JsonObject): GroqProviderConfig {
  return {
    baseUrl: readBaseUrl(config, DEFAULT_GROQ_BASE_URL),
  };
}

function isGroqNonChatModelId(id: string): boolean {
  return GROQ_NON_CHAT_PATTERNS.some((pattern) => pattern.test(id));
}

function groqSupportedReasoningEfforts(id: string): EffortToken[] | undefined {
  if (GROQ_GPT_OSS_REASONING_MODEL_IDS.has(id)) {
    return ["low", "medium", "high"];
  }
  if (GROQ_QWEN_REASONING_MODEL_IDS.has(id)) {
    return ["none", "default"];
  }
  return undefined;
}

function formatGroqDisplayName(modelId: string): string {
  const bare = modelId.includes("/") ? modelId.slice(modelId.lastIndexOf("/") + 1) : modelId;
  const tokens = bare
    .replace(/[-:/_@]/gu, " ")
    .split(/\s+/u)
    .filter(Boolean);
  if (tokens.length === 0) {
    return modelId;
  }
  const cased = tokens.map((token) => {
    const override = CASING_OVERRIDES[token.toLowerCase()];
    return override ?? token.charAt(0).toUpperCase() + token.slice(1);
  });
  const merged: string[] = [];
  for (let i = 0; i < cased.length; i += 1) {
    const curr = cased[i];
    const next = cased[i + 1];
    if (curr && next && /^\d+$/u.test(curr) && /^\d+$/u.test(next)) {
      merged.push(`${curr}.${next}`);
      i += 1;
      continue;
    }
    if (curr) {
      merged.push(curr);
    }
  }
  return merged.join(" ");
}

export function parseGroqCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = Array.isArray(payload)
    ? payload
    : Array.isArray(asRecord(payload)?.data)
      ? (asRecord(payload)?.data as unknown[])
      : [];

  const byId = new Map<string, ModelProfile>();
  for (const item of raw) {
    const record = asRecord(item);
    if (!record) {
      continue;
    }
    const objectType = readNonEmptyString(record.object)?.toLowerCase();
    if (objectType !== "model" || record.active !== true) {
      continue;
    }
    const id = readNonEmptyString(record.id);
    if (!id || isGroqNonChatModelId(id) || byId.has(id)) {
      continue;
    }

    const contextLength = readPositiveInteger(record.context_window);
    const outputLimit = readPositiveInteger(record.max_completion_tokens);
    const capabilities: ModelCapability[] = ["languageModel"];
    if (GROQ_VISION_MODEL_IDS.has(id)) {
      capabilities.push("image");
    }

    const known = describeModelFromKnowledge(id, capabilities);
    const mergedCapabilities = known
      ? [...new Set<ModelCapability>([...known.capabilities, ...capabilities])]
      : capabilities;

    const derivedEfforts = groqSupportedReasoningEfforts(id);
    const effort = derivedEfforts ? { values: derivedEfforts } : known?.effort;

    byId.set(id, {
      ...(known ?? { name: id, capabilities: mergedCapabilities }),
      name: id,
      displayName: known?.displayName ?? formatGroqDisplayName(id),
      capabilities: mergedCapabilities,
      ...(contextLength !== undefined ? { contextLength } : {}),
      ...(outputLimit !== undefined ? { outputLimit } : {}),
      ...(effort ? { effort } : {}),
    });
  }

  return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
}

function createGroqInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const { baseUrl } = readGroqProviderConfig(ctx.config);

  const requireApiKey = () => requireCredential(ctx, "apiKey", "Groq API key is not configured.");

  const preset = createChatCompletionsPreset(ctx, {
    name: "groq",
    baseUrl,
    apiKey: requireApiKey,
    createModel: ({ modelName, apiKey, fetch }) =>
      createGroq({
        baseURL: baseUrl,
        ...(apiKey !== undefined ? { apiKey } : {}),
        fetch,
      })(modelName),
    buildProviderOptions: (request) => {
      const modelName = request.model.name;
      const supportedEfforts =
        request.model.profile?.effort?.values ?? groqSupportedReasoningEfforts(modelName);
      const isGptOss =
        GROQ_GPT_OSS_REASONING_MODEL_IDS.has(modelName) || modelName.startsWith("openai/gpt-oss-");

      if (request.purpose === "code-completion") {
        if (isGptOss) {
          return { groq: { reasoningEffort: "low" } };
        }
        if (supportedEfforts?.includes("none")) {
          return { groq: { reasoningEffort: "none" } };
        }
        return { groq: { reasoningEffort: undefined } };
      }

      // "default" is wire-neutral on Groq (omits reasoning_effort).
      if ((request.knobs.effort as string | undefined) === "default") {
        return { groq: { reasoningEffort: undefined } };
      }

      return undefined;
    },
  });

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${baseUrl}/models`,
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
      label: "Groq models request",
    });
  }

  return {
    chat: preset.chat,
    jsonSchema: preset.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseGroqCatalogPayload(payload);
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

export const groqProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createGroqInstance(ctx);
  },
};

export function activate() {
  return {
    providers: {
      [GROQ_PROVIDER_ID]: groqProvider,
    },
  };
}
