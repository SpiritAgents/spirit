import assert from "node:assert/strict";
import { test } from "vitest";

import { normalizeMarkdownWhitespace } from "./extract-markdown.js";

test("web_fetch trims line endings while preserving indentation and fixed-width columns", () => {
  const row = "    build" + " ".repeat(128) + "complete";
  const text = [
    "# Report\t",
    "\u00a0",
    "\t ",
    "\ufeff" + row + "\t \u3000",
    "    next\u2028\u2029",
    "\t",
    "end",
  ].join("\r\n");
  assert.equal(normalizeMarkdownWhitespace(text), `# Report\n\n${row}\n    next\n\nend`);
});
