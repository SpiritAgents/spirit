import { createHash } from "node:crypto";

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
 * Anthropic merges adjacent user and tool-result blocks into a single turn.
 * Skip assistant messages because thinking blocks cannot carry cache markers.
 */
export function findRecentCacheableTurnTailIndices(
  messages: readonly { role: string; content: unknown }[],
  maxBreakpoints = 2,
): Set<number> {
  if (maxBreakpoints <= 0) {
    return new Set();
  }

  const limit = Math.trunc(maxBreakpoints);
  const turnTails: number[] = [];
  let foundTailInTurn = false;

  // Walking backwards, the first non-empty message in a merged turn is its tail.
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || (message.role !== "user" && message.role !== "tool")) {
      foundTailInTurn = false;
      continue;
    }
    if (!foundTailInTurn && hasNonEmptyCacheableMessageContent(message)) {
      turnTails.push(index);
      if (turnTails.length === limit) break;
      foundTailInTurn = true;
    }
  }

  return new Set(turnTails.reverse());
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
  const indices = findRecentCacheableTurnTailIndices(messages, maxHistoryBreakpoints);
  if (systemIndex !== undefined) indices.add(systemIndex);

  if (indices.size === 0) {
    return [...messages];
  }

  const marked = messages.slice();
  for (const index of indices) {
    const msg = messages[index]!;
    const existingProviderOptions = msg.providerOptions ?? {};
    const existingAnthropic =
      typeof existingProviderOptions.anthropic === "object" &&
      existingProviderOptions.anthropic !== null
        ? (existingProviderOptions.anthropic as Record<string, unknown>)
        : {};
    marked[index] = {
      ...msg,
      providerOptions: {
        ...existingProviderOptions,
        anthropic: {
          ...existingAnthropic,
          cacheControl: ANTHROPIC_EPHEMERAL_CACHE_CONTROL,
        },
      },
    };
  }
  return marked;
}
