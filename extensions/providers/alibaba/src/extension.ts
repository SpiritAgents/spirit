import { createAlibaba } from "@ai-sdk/alibaba";

import {
  classifyHttpStatus,
  ProviderContractError,
  type JsonObject,
  type ModelCapability,
  type ModelProfile,
  type ProviderImplementation,
  type ProviderInstance,
  type ProviderInstanceContext,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import { createMessagesPreset } from "@spiritagent/provider/presets/messages";
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";
import { createResponsesPreset } from "@spiritagent/provider/presets/responses";

import {
  migrateLegacyAlibabaConfig,
  readAlibabaProtocol,
  resolveAlibabaBaseUrl,
  resolveAlibabaOpenAiBaseUrl,
} from "./migrate.js";

export const ALIBABA_PROVIDER_ID = "alibaba";

export interface AlibabaToolFlags {
  webSearchEnabled: boolean;
  codeInterpreterEnabled: boolean;
}

export function readAlibabaToolFlags(config: JsonObject): AlibabaToolFlags {
  return {
    webSearchEnabled: typeof config.webSearchEnabled === "boolean" ? config.webSearchEnabled : true,
    codeInterpreterEnabled:
      typeof config.codeInterpreterEnabled === "boolean" ? config.codeInterpreterEnabled : false,
  };
}

/**
 * Wraps `fetch` to inject Alibaba in-band body flags (`enable_search`, `search_options`,
 * `enable_code_interpreter`) into model request JSON bodies on agent turns.
 */
export function createAlibabaBodyFlagsFetch(
  baseFetch: typeof globalThis.fetch,
  flags: AlibabaToolFlags,
): typeof globalThis.fetch {
  if (!flags.webSearchEnabled && !flags.codeInterpreterEnabled) {
    return baseFetch;
  }

  return async (input, init) => {
    if (init?.method?.toUpperCase() === "GET" || typeof init?.body !== "string") {
      return baseFetch(input, init);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(init.body);
    } catch {
      return baseFetch(input, init);
    }

    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return baseFetch(input, init);
    }

    const record = parsed as Record<string, unknown>;
    const isModelRequest =
      Array.isArray(record.messages) || Array.isArray(record.input) || Array.isArray(record.prompt);
    if (!isModelRequest) {
      return baseFetch(input, init);
    }

    const patched: Record<string, unknown> = { ...record };
    if (flags.webSearchEnabled) {
      patched.enable_search = true;
      patched.search_options = {
        ...(typeof record.search_options === "object" && record.search_options !== null
          ? (record.search_options as Record<string, unknown>)
          : {}),
        search_strategy: "agent_max",
      };
    }
    if (flags.codeInterpreterEnabled) {
      patched.enable_code_interpreter = true;
    }

    return baseFetch(input, { ...init, body: JSON.stringify(patched) });
  };
}

export function parseAlibabaCatalogPayload(payload: unknown): ModelProfile[] {
  if (typeof payload !== "object" || payload === null) {
    return [];
  }
  const raw = (payload as { data?: unknown }).data;
  if (!Array.isArray(raw)) {
    return [];
  }

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) {
      continue;
    }
    const rawId = (item as { id?: unknown }).id;
    if (typeof rawId !== "string") {
      continue;
    }
    const id = rawId.trim();
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const capabilities: ModelCapability[] = ["languageModel"];
    const known = describeModelFromKnowledge(id, capabilities);
    profiles.push(known ?? { name: id, capabilities });
  }
  return profiles;
}

function createAlibabaInstance(ctx: ProviderInstanceContext): ProviderInstance {
  const protocol = readAlibabaProtocol(ctx.config);
  const baseUrl = resolveAlibabaBaseUrl(ctx.config);
  const openAiBaseUrl = resolveAlibabaOpenAiBaseUrl(ctx.config);
  const flags = readAlibabaToolFlags(ctx.config);

  const requireApiKey = async (): Promise<string> => {
    const key = (await ctx.credentials.get("apiKey"))?.trim();
    if (!key) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Alibaba API key is not configured.",
      });
    }
    return key;
  };

  const buildFacets = (fetchImpl: typeof globalThis.fetch) => {
    if (protocol === "messages") {
      return createMessagesPreset(ctx, {
        baseUrl,
        apiKey: requireApiKey,
        fetch: fetchImpl,
      });
    }
    if (protocol === "responses") {
      return createResponsesPreset(ctx, {
        baseUrl,
        apiKey: requireApiKey,
        fetch: fetchImpl,
        storedState: true,
        reasoningSummary: "auto",
      });
    }
    return createChatCompletionsPreset(ctx, {
      name: "alibaba",
      baseUrl,
      apiKey: requireApiKey,
      fetch: fetchImpl,
      createModel: ({ modelName, apiKey, fetch }) => {
        const client = createAlibaba({
          baseURL: baseUrl,
          ...(apiKey !== undefined ? { apiKey } : {}),
          fetch,
        });
        return client.chatModel(modelName);
      },
      buildProviderOptions: (request) => {
        const alibabaOpts: Record<string, unknown> = {};
        if (request.purpose === "code-completion") {
          alibabaOpts.enableThinking = false;
        } else if (request.knobs.thinking !== undefined) {
          alibabaOpts.enableThinking = request.knobs.thinking;
        }
        return Object.keys(alibabaOpts).length > 0 ? { alibaba: alibabaOpts } : undefined;
      },
    });
  };

  const plainFacets = buildFacets(ctx.fetch);
  const agentFacets =
    flags.webSearchEnabled || flags.codeInterpreterEnabled
      ? buildFacets(createAlibabaBodyFlagsFetch(ctx.fetch, flags))
      : plainFacets;

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    let response: Response;
    try {
      response = await ctx.fetch(`${openAiBaseUrl}/models`, {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal,
      });
    } catch (error) {
      throw new ProviderContractError(
        {
          kind: signal.aborted ? "aborted" : "network",
          retryable: !signal.aborted,
          message: `Failed to reach Alibaba models endpoint: ${error instanceof Error ? error.message : String(error)}`,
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
        message: body.trim() || `Alibaba models request failed with HTTP ${response.status}.`,
        detail: { status: response.status },
      });
    }
    return response.json();
  }

  return {
    chat: {
      async *streamTurn(request) {
        const active = request.purpose === "agent" ? agentFacets : plainFacets;
        yield* active.chat.streamTurn(request);
      },
    },
    jsonSchema: plainFacets.jsonSchema,
    catalog: {
      async list(signal) {
        const payload = await fetchModelsPayload(signal);
        return parseAlibabaCatalogPayload(payload);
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

export const alibabaProvider: ProviderImplementation = {
  createInstance(ctx) {
    return createAlibabaInstance(ctx);
  },
  migrateLegacyConfig(input) {
    return migrateLegacyAlibabaConfig(input);
  },
};

export function activate() {
  return {
    providers: {
      [ALIBABA_PROVIDER_ID]: alibabaProvider,
    },
  };
}
