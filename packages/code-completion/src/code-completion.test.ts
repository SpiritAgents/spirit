import assert from "node:assert/strict";
import { test } from "vitest";

import { CodeCompletionEditJournal } from "./edit-journal.js";
import { buildCodeCompletionContextSlices } from "./context.js";
import {
  buildCodeCompletionIdentityPrompt,
  buildCodeCompletionSystemSections,
  buildCodeCompletionTaskPrompt,
  buildCodeCompletionUserPrompt,
} from "./prompts.js";
import { applyCodeCompletionOperations } from "./core/apply.js";
import { codeCompletionOperationToInlineItemAtCursor } from "./core/to-monaco.js";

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

test("accepting a multiline inline insert preserves the text after the cursor", () => {
  const lineText = "  finish();";
  const operation = {
    kind: "insert" as const,
    startLine: 1,
    startColumn: 3,
    endLine: 1,
    endColumn: 3,
    text: "prepare();\n  ",
  };
  const item = codeCompletionOperationToInlineItemAtCursor(operation, {
    lineText,
    cursorLine: 1,
    cursorColumn: 3,
  });
  assert.ok(item);

  const edit = {
    kind: "replace" as const,
    startLine: item.startLineNumber,
    startColumn: item.startColumn,
    endLine: item.endLineNumber,
    endColumn: item.endColumn,
    text: item.insertText,
  };
  assert.equal(applyCodeCompletionOperations(lineText, [edit]), "  prepare();\n  finish();");
});

test("buildCodeCompletionIdentityPrompt formats model/provider and falls back for blank values", () => {
  const configured = buildCodeCompletionIdentityPrompt("demo-model", "demo-provider");
  assert.match(configured, /demo-model from demo-provider/);

  const unconfigured = buildCodeCompletionIdentityPrompt("   ", " ");
  assert.match(unconfigured, /\(not configured\) from \(not configured\)/);
});

test("buildCodeCompletionSystemSections combines identity and task prompts", () => {
  const sections = buildCodeCompletionSystemSections("demo-model", "demo-provider");
  assert.equal(sections.length, 2);
  assert.equal(sections[0], buildCodeCompletionIdentityPrompt("demo-model", "demo-provider"));
  assert.equal(sections[1], buildCodeCompletionTaskPrompt());
  assert.match(sections[1] ?? "", /code_completion schema/);
});

test("buildCodeCompletionUserPrompt renders file, cursor, prefix, suffix, recent edits, and related snippets", () => {
  const prompt = buildCodeCompletionUserPrompt({
    context: {
      workspaceRoot: "/workspace",
      relativePath: "src/index.ts",
      languageId: "typescript",
      documentText: "const x = 1;\n",
      cursorLine: 1,
      cursorColumn: 11,
      relatedSnippets: [{ relativePath: "src/types.ts", content: "export type T = number;" }],
    },
    recentEditsText: "diff --git a/src/index.ts",
    recentEditsTruncated: true,
  });

  assert.match(prompt, /\[file\]\nrelativePath: src\/index\.ts\nlanguageId: typescript/);
  assert.match(prompt, /\[cursor\]\nline: 1\ncolumn: 11/);
  assert.match(prompt, /\[prefix\]\nconst x = /);
  assert.match(prompt, /\[suffix\]\n1;/);
  assert.match(prompt, /truncated: true/);
  assert.match(prompt, /\[related\]\n--- src\/types\.ts ---\nexport type T = number;/);
});
