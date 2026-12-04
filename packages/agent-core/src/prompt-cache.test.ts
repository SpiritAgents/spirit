import assert from "node:assert/strict";
import { test } from "vitest";

import {
  deriveSessionPromptCacheKey,
  normalizePromptCacheKey,
  PROMPT_CACHE_KEY_MAX_LENGTH,
} from "./prompt-cache.js";

test("normalizePromptCacheKey and deriveSessionPromptCacheKey enforce deterministic <= 64 char keys", () => {
  assert.equal(normalizePromptCacheKey(undefined), undefined);
  assert.equal(normalizePromptCacheKey("   "), undefined);
  assert.equal(
    deriveSessionPromptCacheKey("11111111-2222-3333-4444-555555555555"),
    "spirit:11111111-2222-3333-4444-555555555555",
  );

  const longA = deriveSessionPromptCacheKey(`session-${"a".repeat(80)}`);
  const longB = deriveSessionPromptCacheKey(`session-${"b".repeat(80)}`);
  assert.ok(longA && longB);
  assert.equal(longA.length, PROMPT_CACHE_KEY_MAX_LENGTH);
  assert.equal(longB.length, PROMPT_CACHE_KEY_MAX_LENGTH);
  assert.notEqual(longA, longB);
  assert.equal(longA, deriveSessionPromptCacheKey(`session-${"a".repeat(80)}`));
});
