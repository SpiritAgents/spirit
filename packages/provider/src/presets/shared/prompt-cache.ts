import { createHash } from "node:crypto";

/** Anthropic ephemeral prompt cache control marker. */
export const ANTHROPIC_EPHEMERAL_CACHE_CONTROL = { type: "ephemeral" } as const;

/** Maximum length recommended for OpenAI/Responses `prompt_cache_key` routing identifiers. */
export const PROMPT_CACHE_KEY_MAX_LENGTH = 64;

const PROMPT_CACHE_KEY_PREFIX = "spirit:";

/**
 * Normalizes a caller-supplied prompt cache key into a deterministic, non-empty ASCII routing key
 * within `PROMPT_CACHE_KEY_MAX_LENGTH`.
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

/** Returns true when an AI SDK message carries non-empty cacheable content. */
export function hasNonEmptyCacheableMessageContent(message: {
  role: string;
  content: unknown;
}): boolean {
  const { role, content } = message;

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
  messages: readonly { role: string; content: unknown }[],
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
 * Groups consecutive `user`/`tool` messages into turns (matching Anthropic wire merging of
 * adjacent user/tool-result blocks) and returns the last cacheable message index of up to the last
 * `maxBreakpoints` turns. Skipping `assistant` messages avoids invalid cache markers on thinking /
 * redacted-thinking blocks while ensuring each multi-turn / tool-loop round hits the previous
 * round's tail checkpoint and writes a new checkpoint at the current tail.
 */
export function findRecentCacheableTurnTailIndices(
  messages: readonly { role: string; content: unknown }[],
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

/**
 * Applies Anthropic ephemeral prompt-cache breakpoints on the last leading system message and up
 * to `maxHistoryBreakpoints` (default: 2) recent `user`/`tool` turn tails, skipping `assistant`
 * messages so total breakpoints stay within Anthropic's 4-breakpoint cap (1 system + 1 last tool +
 * up to 2 history tails).
 */
export function applyAnthropicPromptCacheMarkers<
  T extends { role: string; content: unknown; providerOptions?: Record<string, unknown> },
>(messages: readonly T[], maxHistoryBreakpoints = 2): T[] {
  const systemIndex = findLeadingSystemCacheIndex(messages);
  const historyIndices = findRecentCacheableTurnTailIndices(messages, maxHistoryBreakpoints);

  if (systemIndex === undefined && historyIndices.size === 0) {
    return [...messages];
  }

  return messages.map((msg, index) => {
    if (index !== systemIndex && !historyIndices.has(index)) {
      return msg;
    }
    const existingProviderOptions = msg.providerOptions ?? {};
    const existingAnthropic =
      typeof existingProviderOptions.anthropic === "object" &&
      existingProviderOptions.anthropic !== null
        ? (existingProviderOptions.anthropic as Record<string, unknown>)
        : {};
    return {
      ...msg,
      providerOptions: {
        ...existingProviderOptions,
        anthropic: {
          ...existingAnthropic,
          cacheControl: ANTHROPIC_EPHEMERAL_CACHE_CONTROL,
        },
      },
    };
  });
}
