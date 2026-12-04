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
import { createChatCompletionsPreset } from "@spiritagent/provider/presets/chat-completions";

import { resolveAlibabaBaseUrl } from "./endpoints.js";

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

const ALIBABA_EPHEMERAL_CACHE_CONTROL = { type: "ephemeral" } as const;

function hasCacheableMessageContent(message: Record<string, unknown>): boolean {
  const role = message.role;
  const content = message.content;
  if (role === "system") {
    if (typeof content === "string") {
      return content.trim().length > 0;
    }
    return Array.isArray(content) && content.length > 0;
  }
  if (role === "tool") {
    if (typeof content === "string") {
      return content.length > 0;
    }
    return Array.isArray(content) && content.length > 0;
  }
  if (role === "user") {
    if (typeof content === "string") {
      return content.trim().length > 0;
    }
    if (!Array.isArray(content)) {
      return false;
    }
    return content.some((part) => {
      if (typeof part !== "object" || part === null) {
        return false;
      }
      const typed = part as Record<string, unknown>;
      if (typed.type === "text") {
        return typeof typed.text === "string" && typed.text.trim().length > 0;
      }
      return true;
    });
  }
  return false;
}

function attachCacheControlToWireMessage(
  message: Record<string, unknown>,
): Record<string, unknown> {
  const content = message.content;
  if (typeof content === "string") {
    return {
      ...message,
      content: [
        {
          type: "text",
          text: content,
          cache_control: ALIBABA_EPHEMERAL_CACHE_CONTROL,
        },
      ],
    };
  }
  if (Array.isArray(content) && content.length > 0) {
    const lastIdx = content.length - 1;
    const lastPart = content[lastIdx];
    if (typeof lastPart === "object" && lastPart !== null && !Array.isArray(lastPart)) {
      const nextContent = [...content];
      nextContent[lastIdx] = {
        ...(lastPart as Record<string, unknown>),
        cache_control: ALIBABA_EPHEMERAL_CACHE_CONTROL,
      };
      return {
        ...message,
        content: nextContent,
      };
    }
  }
  return message;
}

/**
 * Applies DashScope explicit prompt-cache breakpoints (`cache_control: { type: "ephemeral" }`) to
 * the last leading non-empty `system` message and up to the last two recent `user`/`tool` turn
 * tails (skipping `assistant` messages), matching `@ai-sdk/alibaba`'s wire encoding.
 */
export function applyAlibabaPromptCacheToMessages(messages: readonly unknown[]): unknown[] {
  let systemIndex: number | undefined;
  for (let i = 0; i < messages.length; i += 1) {
    const item = messages[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      break;
    }
    const rec = item as Record<string, unknown>;
    if (rec.role !== "system") {
      break;
    }
    if (hasCacheableMessageContent(rec)) {
      systemIndex = i;
    }
  }

  const turnTails: number[] = [];
  let inUserOrToolTurn = false;
  let currentTurnTail: number | undefined;
  for (let i = 0; i < messages.length; i += 1) {
    const item = messages[i];
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      continue;
    }
    const rec = item as Record<string, unknown>;
    if (rec.role === "user" || rec.role === "tool") {
      inUserOrToolTurn = true;
      if (hasCacheableMessageContent(rec)) {
        currentTurnTail = i;
      }
      continue;
    }
    if (inUserOrToolTurn) {
      if (currentTurnTail !== undefined) {
        turnTails.push(currentTurnTail);
      }
      inUserOrToolTurn = false;
      currentTurnTail = undefined;
    }
  }
  if (inUserOrToolTurn && currentTurnTail !== undefined) {
    turnTails.push(currentTurnTail);
  }

  const historyIndices = new Set(turnTails.slice(-2));
  if (systemIndex === undefined && historyIndices.size === 0) {
    return [...messages];
  }

  return messages.map((item, idx) => {
    if (idx !== systemIndex && !historyIndices.has(idx)) {
      return item;
    }
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return item;
    }
    return attachCacheControlToWireMessage(item as Record<string, unknown>);
  });
}

/**
 * Wraps `fetch` to attach DashScope explicit `cache_control: { type: "ephemeral" }` breakpoints
 * to outgoing Chat Completions JSON request bodies.
 */
export function createAlibabaPromptCacheFetch(
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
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
    if (!Array.isArray(record.messages)) {
      return baseFetch(input, init);
    }

    const patched = {
      ...record,
      messages: applyAlibabaPromptCacheToMessages(record.messages),
    };
    return baseFetch(input, { ...init, body: JSON.stringify(patched) });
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
  const baseUrl = resolveAlibabaBaseUrl(ctx.config);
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

  const buildFacets = (fetchImpl: typeof globalThis.fetch) =>
    createChatCompletionsPreset(ctx, {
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

  const plainFacets = buildFacets(ctx.fetch);
  const cachedFetch = createAlibabaPromptCacheFetch(ctx.fetch);
  const cachedFacets = buildFacets(cachedFetch);
  const agentFacets =
    flags.webSearchEnabled || flags.codeInterpreterEnabled
      ? buildFacets(createAlibabaBodyFlagsFetch(cachedFetch, flags))
      : cachedFacets;

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    let response: Response;
    try {
      response = await ctx.fetch(`${baseUrl}/models`, {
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
        const active =
          request.purpose === "code-completion"
            ? plainFacets
            : request.purpose === "agent"
              ? agentFacets
              : cachedFacets;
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
};

export function activate() {
  return {
    providers: {
      [ALIBABA_PROVIDER_ID]: alibabaProvider,
    },
  };
}
