import assert from "node:assert/strict";
import { test } from "vitest";

import {
  resolveReadFileEditorTarget,
  resolveReadFileTargetFromTool,
} from "../../src/lib/read-file-tool-navigation.ts";

test("resolveReadFileEditorTarget: absolute path under workspace becomes relative", () => {
  assert.deepEqual(resolveReadFileEditorTarget("D:\\Spirit\\README.md", "D:\\Spirit"), {
    scope: "workspace",
    relativePath: "README.md",
    viewMode: "preview",
  });
});

test("resolveReadFileEditorTarget: path outside workspace uses external scope", () => {
  assert.deepEqual(resolveReadFileEditorTarget("C:\\outside\\note.txt", "D:\\Spirit"), {
    scope: "external",
    absolutePath: "C:\\outside\\note.txt",
    viewMode: "edit",
  });
});

test("resolveReadFileTargetFromTool parses args excerpt", () => {
  assert.deepEqual(
    resolveReadFileTargetFromTool(
      {
        headline: "Read",
        detailLines: [],
        argsExcerpt: '{"path":"apps/desktop/package.json"}',
      },
      "D:\\Spirit",
    ),
    {
      scope: "workspace",
      relativePath: "apps/desktop/package.json",
      viewMode: "edit",
    },
  );
});
