import assert from "node:assert/strict";
import { test } from "vitest";

import { normalizeGeneratedSessionTitle, SESSION_TITLE_MAX_LENGTH } from "./session-title.js";

test("normalizeGeneratedSessionTitle preserves an emoji at the truncation boundary", () => {
  const title = `${"x".repeat(SESSION_TITLE_MAX_LENGTH - 1)}😀`;
  assert.equal(normalizeGeneratedSessionTitle(title, "seed title"), title);
  assert.equal(normalizeGeneratedSessionTitle(`${title}x`, "seed title"), `${title}…`);
});
