import assert from "node:assert/strict";
import { test } from "vitest";

import { resolveFileToolDiffSource } from "../../src/lib/file-tool-diff-source.ts";

test("resolveFileToolDiffSource reconstructs an apply_patch update diff from its args", () => {
  const tool = {
    toolName: "apply_patch",
    phase: "succeeded",
    headline: "Edited",
    detailLines: [],
    argsExcerpt: JSON.stringify({
      operation: {
        type: "update_file",
        path: "m.ts",
        diff: "@@ \n const a = 1;\n-const b = 2;\n+const b = 3;\n*** End Patch",
      },
    }),
  };
  const result = resolveFileToolDiffSource(tool, { open: true });
  assert.deepEqual(result, {
    relativePath: "m.ts",
    languageId: "typescript",
    original: "const a = 1;\nconst b = 2;",
    modified: "const a = 1;\nconst b = 3;",
  });
});

test("resolveFileToolDiffSource renders an apply_patch delete from the frozen baseline", () => {
  const tool = {
    toolName: "apply_patch",
    phase: "succeeded",
    headline: "Deleted",
    detailLines: [],
    argsExcerpt: JSON.stringify({ operation: { type: "delete_file", path: "gone.txt" } }),
    deleteFileBaselineText: "doomed\ncontent",
  };
  assert.deepEqual(resolveFileToolDiffSource(tool, { open: true }), {
    relativePath: "gone.txt",
    languageId: "plaintext",
    original: "doomed\ncontent",
    modified: "",
  });
});

test("resolveFileToolDiffSource prefers the executor fileChangeDiff pair over the patch snippet", () => {
  const tool = {
    toolName: "apply_patch",
    phase: "succeeded",
    headline: "Edited",
    detailLines: [],
    argsExcerpt: JSON.stringify({
      operation: { type: "update_file", path: "m.ts", diff: "@@ \n-a\n+b\n*** End Patch" },
    }),
    fileChangeDiff: { path: "m.ts", before: "x\na\ny", after: "x\nb\ny" },
  };
  assert.deepEqual(resolveFileToolDiffSource(tool, { open: true }), {
    relativePath: "m.ts",
    languageId: "typescript",
    original: "x\na\ny",
    modified: "x\nb\ny",
  });
});

test("resolveFileToolDiffSource renders an executor delete diff for apply_patch", () => {
  const tool = {
    toolName: "apply_patch",
    phase: "succeeded",
    headline: "Deleted",
    detailLines: [],
    argsExcerpt: JSON.stringify({ operation: { type: "delete_file", path: "gone.txt" } }),
    fileChangeDiff: { path: "gone.txt", before: "doomed\ncontent", after: "" },
  };
  assert.deepEqual(resolveFileToolDiffSource(tool, { open: true }), {
    relativePath: "gone.txt",
    languageId: "plaintext",
    original: "doomed\ncontent",
    modified: "",
  });
});

test("resolveFileToolDiffSource uses planBaselineText for create_plan overwrite", () => {
  const tool = {
    toolName: "create_plan",
    phase: "running",
    headline: "Plan",
    detailLines: [],
    argsExcerpt: '{"name":"my-plan","content":"# New"}',
  };
  const result = resolveFileToolDiffSource(tool, {
    open: true,
    planBaselineText: "# Old\n",
  });
  assert.equal(result.original, "# Old\n");
  assert.equal(result.modified, "# New");
});

test("resolveFileToolDiffSource reports truncated argsExcerpt", () => {
  const tool = {
    toolName: "create_file",
    phase: "succeeded",
    headline: "Create",
    detailLines: [],
    argsExcerpt: '{"path":"big.ts","content":"unclosed',
  };
  assert.equal(resolveFileToolDiffSource(tool, { open: true }), "truncated");
});

test("resolveFileToolDiffSource uses fileToolDiffArgumentsJson when argsExcerpt truncated", () => {
  const content = "x".repeat(5000);
  const request = { path: "test-messy.txt", content };
  const tool = {
    toolName: "create_file",
    phase: "succeeded",
    headline: "Create",
    detailLines: [],
    argsExcerpt: `${JSON.stringify(request).slice(0, 4000)}...<truncated>`,
    fileToolDiffArgumentsJson: JSON.stringify(request),
  };
  const result = resolveFileToolDiffSource(tool, { open: true });
  assert.ok(result && typeof result === "object" && "modified" in result);
  assert.equal(result.modified, content);
  assert.equal(result.relativePath, "test-messy.txt");
});

test("resolveFileToolDiffSource resolves create_plan from host request plan_name", () => {
  const request = {
    name: "create_plan",
    plan_name: "my-plan",
    content: "# Plan body",
  };
  const tool = {
    toolName: "create_plan",
    phase: "pending-approval",
    headline: "Plan",
    detailLines: [],
    argsExcerpt: '{"name":"create_plan","plan_name":"my-plan"...<truncated>',
    fileToolDiffArgumentsJson: JSON.stringify(request),
  };
  const result = resolveFileToolDiffSource(tool, { open: true });
  assert.ok(result && typeof result === "object" && "modified" in result);
  assert.equal(result.relativePath, "plans/my-plan.md");
  assert.equal(result.modified, "# Plan body");
});
