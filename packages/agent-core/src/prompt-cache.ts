import { createHash } from "node:crypto";

import type { JsonObject } from "./ports.js";
import type { LlmTransportConfig } from "./provider-config.js";

/** Anthropic / Alibaba ephemeral prompt cache control marker. */
export const ANTHROPIC_EPHEMERAL_CACHE_CONTROL = { type: "ephemeral" } as const;

/** Amazon Bedrock Converse prompt cache checkpoint marker. */
export const BEDROCK_DEFAULT_CACHE_POINT = { type: "default" } as const;

/** Maximum length recommended for OpenAI/Responses `prompt_cache_key` routing identifiers. */
export const PROMPT_CACHE_KEY_MAX_LENGTH = 64;

const PROMPT_CACHE_KEY_PREFIX = "spirit:";

/**
 * Normalizes a caller-supplied prompt cache key into a deterministic, non-empty ASCII routing key
 * within `PROMPT_CACHE_KEY_MAX_LENGTH`. Longer keys are hashed deterministically rather than
 * truncated so distinct sessions never collide on a shared prefix.
 */
export function normalizePromptCacheKey(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) {
    return undefined;
  }

  if (trimmed.length <= PROMPT_CACHE_KEY_MAX_LENGTH) {
    return trimmed;
  }

  const digest = createHash("sha256")
    .update(trimmed)
    .digest("hex")
    .slice(0, PROMPT_CACHE_KEY_MAX_LENGTH - PROMPT_CACHE_KEY_PREFIX.length);
  return `${PROMPT_CACHE_KEY_PREFIX}${digest}`;
}

/** Derives a stable per-session `prompt_cache_key` from a session identifier. */
export function deriveSessionPromptCacheKey(sessionId: string | undefined): string | undefined {
  const trimmed = sessionId?.trim();
  if (!trimmed) {
    return undefined;
  }

  return normalizePromptCacheKey(`${PROMPT_CACHE_KEY_PREFIX}${trimmed}`);
}

/** Runtime-only prompt cache routing key shared by OpenAI-family transports. */
export function getTransportConfigPromptCacheKey(config: LlmTransportConfig): string | undefined {
  if (
    config.transportKind === undefined ||
    config.transportKind === "openai-compatible" ||
    config.transportKind === "open-responses"
  ) {
    return normalizePromptCacheKey(config.promptCacheKey);
  }
  return undefined;
}

/** Attaches a runtime-only session prompt cache key without mutating persisted configuration. */
export function setTransportConfigPromptCacheKey(
  config: LlmTransportConfig,
  promptCacheKey: string | undefined,
): void {
  if (
    config.transportKind === undefined ||
    config.transportKind === "openai-compatible" ||
    config.transportKind === "open-responses"
  ) {
    const normalized = normalizePromptCacheKey(promptCacheKey);
    if (normalized === undefined) {
      delete config.promptCacheKey;
    } else {
      config.promptCacheKey = normalized;
    }
  }
}

/** Returns true when an AI SDK message carries non-empty cacheable content. */
export function hasNonEmptyCacheableMessageContent(message: Record<string, unknown>): boolean {
  const role = message.role;
  const content = message.content;

  if (role === "system") {
    return typeof content === "string" && content.trim().length > 0;
  }

  if (role === "tool") {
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

/**
 * Finds the index of the last leading non-empty `system` message (before any non-system message).
 * Marking only that single system message guarantees at most one system cache breakpoint.
 */
export function findLeadingSystemCacheIndex(
  messages: readonly Record<string, unknown>[],
): number | undefined {
  let candidate: number | undefined;
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message || message.role !== "system") {
      break;
    }
    if (hasNonEmptyCacheableMessageContent(message)) {
      candidate = index;
    }
  }
  return candidate;
}

/**
 * Groups consecutive `user`/`tool` messages into turns (matching Anthropic/Bedrock wire merging of
 * adjacent user/tool-result blocks) and returns the last cacheable message index of up to the last
 * `maxBreakpoints` turns. Skipping `assistant` messages avoids invalid cache markers on thinking /
 * redacted-thinking blocks while ensuring each multi-turn / tool-loop round hits the previous
 * round's tail checkpoint and writes a new checkpoint at the current tail.
 */
export function findRecentCacheableTurnTailIndices(
  messages: readonly Record<string, unknown>[],
  maxBreakpoints = 2,
): Set<number> {
  if (maxBreakpoints <= 0) {
    return new Set();
  }

  const turnTails: number[] = [];
  let inUserOrToolTurn = false;
  let currentTurnTail: number | undefined;

  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    const role = message?.role;
    if (message && (role === "user" || role === "tool")) {
      inUserOrToolTurn = true;
      if (hasNonEmptyCacheableMessageContent(message)) {
        currentTurnTail = index;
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

  return new Set(turnTails.slice(-maxBreakpoints));
}

/** Shallow-merges `options` into `message.providerOptions[namespace]` without mutating the input. */
export function withMessageProviderOptions(
  message: Record<string, unknown>,
  namespace: string,
  options: JsonObject,
): Record<string, unknown> {
  const existingProviderOptions =
    typeof message.providerOptions === "object" &&
    message.providerOptions !== null &&
    !Array.isArray(message.providerOptions)
      ? (message.providerOptions as Record<string, unknown>)
      : undefined;
  const existingNamespace =
    existingProviderOptions &&
    typeof existingProviderOptions[namespace] === "object" &&
    existingProviderOptions[namespace] !== null &&
    !Array.isArray(existingProviderOptions[namespace])
      ? (existingProviderOptions[namespace] as Record<string, unknown>)
      : undefined;

  return {
    ...message,
    providerOptions: {
      ...existingProviderOptions,
      [namespace]: {
        ...existingNamespace,
        ...options,
      },
    },
  };
}

/**
 * Applies a message-level prompt cache marker to the leading system message and up to
 * `maxHistoryBreakpoints` recent user/tool turn tails.
 */
export function applyMessagePromptCacheMarkers(
  messages: readonly Record<string, unknown>[],
  namespace: string,
  markerOptions: JsonObject,
  maxHistoryBreakpoints = 2,
): Array<Record<string, unknown>> {
  const systemIndex = findLeadingSystemCacheIndex(messages);
  const historyIndices = findRecentCacheableTurnTailIndices(messages, maxHistoryBreakpoints);

  if (systemIndex === undefined && historyIndices.size === 0) {
    return [...messages];
  }

  return messages.map((message, index) => {
    if (index === systemIndex || historyIndices.has(index)) {
      return withMessageProviderOptions(message, namespace, markerOptions);
    }
    return message;
  });
}
