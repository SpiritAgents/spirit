import assert from "node:assert/strict";
import { test } from "vitest";

import {
  lineChangeCounts,
  resolveToolLineDeltaForDisplay,
  toolLineDeltaFromArgumentsJson,
  toolLineDeltaFromRequest,
  tryExtractPartialJsonStringValue,
} from "../../src/lib/edit-file-line-delta.ts";

test("lineChangeCounts uses line-level LCS", () => {
  assert.deepEqual(lineChangeCounts("a\nb", "a\nc\nd"), { removed: 1, added: 2 });
  assert.deepEqual(lineChangeCounts("first\r\nsecond", "first\nsecond"), { removed: 0, added: 0 });
});

test("tryExtractPartialJsonStringValue reads in-flight old_text", () => {
  const partial = '{"path":"x.ts","old_text":"line one\\nline two","new_text":"line';
  assert.equal(tryExtractPartialJsonStringValue(partial, "old_text"), "line one\nline two");
  assert.equal(tryExtractPartialJsonStringValue(partial, "new_text"), "line");
});

test("preview skips LCS for large edits; final pass still computes", () => {
  const oldText = Array.from({ length: 300 }, (_, i) => `old ${i}`).join("\n");
  const newText = Array.from({ length: 300 }, (_, i) => `new ${i}`).join("\n");
  const json = JSON.stringify({ path: "x.ts", old_text: oldText, new_text: newText });
  assert.equal(toolLineDeltaFromArgumentsJson("edit_file", json, { preview: true }), undefined);
  assert.deepEqual(toolLineDeltaFromArgumentsJson("edit_file", json), {
    removed: 300,
    added: 300,
  });
});

test("toolLineDeltaFromRequest counts apply_patch marker lines", () => {
  const request = {
    name: "apply_patch",
    operation: {
      type: "update_file",
      path: "m.ts",
      diff: "@@ \n const a = 1;\n-const b = 2;\n+const b = 3;\n+const c = 4;\n*** End Patch",
    },
  };
  assert.deepEqual(toolLineDeltaFromRequest("apply_patch", request), { added: 2, removed: 1 });
  assert.deepEqual(
    toolLineDeltaFromRequest("apply_patch", {
      name: "apply_patch",
      operation: { type: "delete_file", path: "x" },
    }),
    undefined,
  );
});

test("toolLineDeltaFromArgumentsJson reads a streaming apply_patch diff", () => {
  const delta = toolLineDeltaFromArgumentsJson(
    "apply_patch",
    '{"operation":{"type":"update_file","path":"m.ts","diff":"+a\\n+b',
  );
  assert.deepEqual(delta, { added: 2, removed: 0 });
});

test("only successful deletions display the line count captured before deletion", () => {
  const tool = { toolName: "delete_file", editLineDelta: { added: 0, removed: 42 } };
  assert.deepEqual(
    resolveToolLineDeltaForDisplay({ ...tool, phase: "succeeded" }),
    tool.editLineDelta,
  );
  assert.equal(resolveToolLineDeltaForDisplay({ ...tool, phase: "failed" }), undefined);
});
