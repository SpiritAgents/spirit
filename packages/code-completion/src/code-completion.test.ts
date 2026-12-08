import assert from "node:assert/strict";
import { test } from "vitest";

import { CodeCompletionEditJournal } from "./edit-journal.js";
import { buildCodeCompletionContextSlices } from "./context.js";

test("CodeCompletionEditJournal formats multi-file diffs and truncates", () => {
  const journal = new CodeCompletionEditJournal();
  journal.recordFileState({
    relativePath: "src/a.ts",
    baselineText: "const a = 1;",
    currentText: "const a = 2;",
  });
  journal.recordFileState({
    relativePath: "src/b.ts",
    baselineText: "old",
    currentText: "new",
  });

  const formatted = journal.formatRecentEdits(10_000);
  assert.match(formatted.text, /src\/a\.ts/);
  assert.match(formatted.text, /src\/b\.ts/);
  assert.equal(formatted.truncated, false);

  const tiny = journal.formatRecentEdits(20);
  assert.equal(tiny.truncated, true);
});

test("buildCodeCompletionContextSlices extracts prefix and suffix around cursor", () => {
  const text = "line1\nline2\nline3";
  const slices = buildCodeCompletionContextSlices({
    documentText: text,
    cursorLine: 2,
    cursorColumn: 3,
  });
  assert.equal(slices.prefix, "line1\nli");
  assert.equal(slices.suffix, "ne2\nline3");
});
