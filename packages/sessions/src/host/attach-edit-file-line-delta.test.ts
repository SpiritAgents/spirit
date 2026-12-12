import assert from "node:assert/strict";
import { describe, test } from "vitest";

import type { ToolBlockSnapshot } from "@spiritagent/api/types";

import {
  attachEditFileLineDelta,
  preserveDeleteFileBaseline,
  preserveDeleteFileLineDelta,
} from "./attach-edit-file-line-delta.js";

function makeTool(overrides: Partial<ToolBlockSnapshot>): ToolBlockSnapshot {
  return {
    toolCallId: "t1",
    toolName: "edit_file",
    phase: "running",
    headline: "Editing",
    detailLines: [],
    ...overrides,
  };
}

describe("attachEditFileLineDelta", () => {
  test("computes CRLF/LF normalized line delta from post-execution apply_patch fileChangeDiff", () => {
    const tool = makeTool({
      toolName: "apply_patch",
      phase: "succeeded",
      fileChangeDiff: {
        path: "src/app.ts",
        before: "a\r\nb\r\nc",
        after: "a\nb\nd\ne",
      },
    });
    const attached = attachEditFileLineDelta(tool, {});
    assert.deepEqual(attached.editLineDelta, { added: 2, removed: 1 });
  });

  test("resolves delete_file line delta and baseline from host callbacks, including streaming args", () => {
    const tool = makeTool({ toolName: "delete_file", phase: "preview" });
    const attached = attachEditFileLineDelta(tool, {
      argumentsJson: '{"path":"src/old.ts',
      resolveDeleteFileLines: (p) => (p === "src/old.ts" ? { added: 0, removed: 12 } : undefined),
      resolveDeleteFileBaseline: (p) => (p === "src/old.ts" ? "line1\nline2" : undefined),
    });
    assert.deepEqual(attached.editLineDelta, { added: 0, removed: 12 });
    assert.equal(attached.deleteFileBaselineText, "line1\nline2");
  });

  test("resolves apply_patch delete_file path from streaming arguments", () => {
    const tool = makeTool({ toolName: "apply_patch", phase: "preview" });
    const attached = attachEditFileLineDelta(tool, {
      argumentsJson: '{"operation":{"type":"delete_file","path":"src/removed.ts',
      resolveDeleteFileLines: (p) =>
        p === "src/removed.ts" ? { added: 0, removed: 5 } : undefined,
      resolveDeleteFileBaseline: (p) => (p === "src/removed.ts" ? "a\nb\nc\nd\ne" : undefined),
    });
    assert.deepEqual(attached.editLineDelta, { added: 0, removed: 5 });
    assert.equal(attached.deleteFileBaselineText, "a\nb\nc\nd\ne");
  });

  test("preserves prior delete_file delta and baseline after file removal", () => {
    const postDelete = makeTool({ toolName: "delete_file", phase: "succeeded" });
    const withDelta = preserveDeleteFileLineDelta("delete_file", postDelete, {
      added: 0,
      removed: 9,
    });
    const withBaseline = preserveDeleteFileBaseline("delete_file", withDelta, "old text");
    assert.deepEqual(withBaseline.editLineDelta, { added: 0, removed: 9 });
    assert.equal(withBaseline.deleteFileBaselineText, "old text");
  });
});
