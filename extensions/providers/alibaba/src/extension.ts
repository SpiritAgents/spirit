import { createAlibaba } from "@ai-sdk/alibaba";

import {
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
  readBoolean,
  readCatalogArrayField,
  readNonEmptyString,
  requireCredential,
} from "@spiritagent/provider/helpers";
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
    webSearchEnabled: readBoolean(config.webSearchEnabled) ?? true,
    codeInterpreterEnabled: readBoolean(config.codeInterpreterEnabled) ?? false,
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
function applyAlibabaPromptCacheToMessagesInternal(messages: readonly unknown[]): {
  messages: unknown[];
  changed: boolean;
} {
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
    return { messages: [...messages], changed: false };
  }

  let changed = false;
  const nextMessages = messages.map((item, idx) => {
    if (idx !== systemIndex && !historyIndices.has(idx)) {
      return item;
    }
    if (typeof item !== "object" || item === null || Array.isArray(item)) {
      return item;
    }
    const updated = attachCacheControlToWireMessage(item as Record<string, unknown>);
    if (updated !== item) {
      changed = true;
    }
    return updated;
  });
  return { messages: nextMessages, changed };
}

export function applyAlibabaPromptCacheToMessages(messages: readonly unknown[]): unknown[] {
  return applyAlibabaPromptCacheToMessagesInternal(messages).messages;
}

/**
 * Single-pass JSON request-body transformer that applies DashScope prompt-cache breakpoints and/or
 * in-band body flags (`enable_search`, `search_options`, `enable_code_interpreter`) without
 * stacking multiple full-body `JSON.parse`/`JSON.stringify` passes.
 */
function createAlibabaRequestTransformFetch(
  baseFetch: typeof globalThis.fetch,
  options: {
    promptCache?: boolean;
    flags?: AlibabaToolFlags;
  },
): typeof globalThis.fetch {
  const applyPromptCache = options.promptCache === true;
  const applyWebSearch = options.flags?.webSearchEnabled === true;
  const applyCodeInterpreter = options.flags?.codeInterpreterEnabled === true;
  if (!applyPromptCache && !applyWebSearch && !applyCodeInterpreter) {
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
    let changed = false;

    if (applyPromptCache && Array.isArray(record.messages)) {
      const result = applyAlibabaPromptCacheToMessagesInternal(record.messages);
      if (result.changed) {
        record.messages = result.messages;
        changed = true;
      }
    }

    if (applyWebSearch || applyCodeInterpreter) {
      const isModelRequest =
        Array.isArray(record.messages) ||
        Array.isArray(record.input) ||
        Array.isArray(record.prompt);
      if (isModelRequest) {
        if (applyWebSearch) {
          record.enable_search = true;
          record.search_options = {
            ...(typeof record.search_options === "object" && record.search_options !== null
              ? (record.search_options as Record<string, unknown>)
              : {}),
            search_strategy: "agent_max",
          };
          changed = true;
        }
        if (applyCodeInterpreter) {
          record.enable_code_interpreter = true;
          changed = true;
        }
      }
    }

    if (!changed) {
      return baseFetch(input, init);
    }

    return baseFetch(input, { ...init, body: JSON.stringify(record) });
  };
}

/**
 * Wraps `fetch` to attach DashScope explicit `cache_control: { type: "ephemeral" }` breakpoints
 * to outgoing Chat Completions JSON request bodies.
 */
export function createAlibabaPromptCacheFetch(
  baseFetch: typeof globalThis.fetch,
): typeof globalThis.fetch {
  return createAlibabaRequestTransformFetch(baseFetch, { promptCache: true });
}

/**
 * Wraps `fetch` to inject Alibaba in-band body flags (`enable_search`, `search_options`,
 * `enable_code_interpreter`) into model request JSON bodies on agent turns.
 */
export function createAlibabaBodyFlagsFetch(
  baseFetch: typeof globalThis.fetch,
  flags: AlibabaToolFlags,
): typeof globalThis.fetch {
  return createAlibabaRequestTransformFetch(baseFetch, { flags });
}

export function parseAlibabaCatalogPayload(payload: unknown): ModelProfile[] {
  const raw = readCatalogArrayField(payload, "data", "Alibaba catalog response");

  const seen = new Set<string>();
  const profiles: ModelProfile[] = [];
  for (const item of raw) {
    const record = asRecord(item);
    const id = readNonEmptyString(record?.id);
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

  const requireApiKey = () =>
    requireCredential(ctx, "apiKey", "Alibaba API key is not configured.");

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
        if (request.knobs.thinking !== undefined) {
          alibabaOpts.enableThinking = request.knobs.thinking;
        }
        return Object.keys(alibabaOpts).length > 0 ? { alibaba: alibabaOpts } : undefined;
      },
    });

  const plainFacets = buildFacets(ctx.fetch);
  const cachedFacets = buildFacets(createAlibabaPromptCacheFetch(ctx.fetch));
  const agentFacets =
    flags.webSearchEnabled || flags.codeInterpreterEnabled
      ? buildFacets(
          createAlibabaRequestTransformFetch(ctx.fetch, {
            promptCache: true,
            flags,
          }),
        )
      : cachedFacets;

  async function fetchModelsPayload(signal: AbortSignal): Promise<unknown> {
    const apiKey = await requireApiKey();
    return fetchProviderJson({
      fetch: ctx.fetch,
      url: `${baseUrl}/models`,
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
      label: "Alibaba models request",
    });
  }

  return {
    chat: {
      async *streamTurn(request) {
        const active = request.purpose === "agent" ? agentFacets : cachedFacets;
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
