import { createHash } from "node:crypto";

/** Maximum length for session prompt cache routing identifiers. */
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

/** Derives a stable per-session prompt cache key from a session identifier. */
export function deriveSessionPromptCacheKey(sessionId: string | undefined): string | undefined {
  const trimmed = sessionId?.trim();
  if (!trimmed) {
    return undefined;
  }

  return normalizePromptCacheKey(`${PROMPT_CACHE_KEY_PREFIX}${trimmed}`);
}
