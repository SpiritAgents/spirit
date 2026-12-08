import assert from "node:assert/strict";
import { test } from "vitest";

import { createToolExecutionTextOutput } from "@spiritagent/agent-core";
import { LspDisabledError, LspTimeoutError } from "./errors.js";
import { appendLspDiagnosticsAfterWriteIfNeeded } from "./write-append.js";
import type { LspService } from "./service.js";

type WriteAppendLspMock = Pick<
  LspService,
  "enabled" | "workspaceRoot" | "hasReadyProviderForPath" | "getDiagnosticsForPath"
>;

function writeAppendLspMock(
  mock: Omit<WriteAppendLspMock, "hasReadyProviderForPath"> & {
    hasReadyProviderForPath?: WriteAppendLspMock["hasReadyProviderForPath"];
  },
): LspService {
  return {
    hasReadyProviderForPath: () => true,
    ...mock,
  } as unknown as LspService;
}

test("appendLspDiagnosticsAfterWriteIfNeeded attaches hostUi for write tools", async () => {
  const lsp = writeAppendLspMock({
    enabled: true,
    workspaceRoot: "D:\\Spirit",
    getDiagnosticsForPath: async () => ({
      relativePath: "packages/agent-core/src/a.py",
      diagnostics: [
        {
          severity: 1,
          message: "Type mismatch",
          range: { start: { line: 0, character: 4 }, end: { line: 0, character: 8 } },
          source: "pyright",
          code: "reportAssignmentType",
        },
        {
          severity: 2,
          message: "Unused",
          range: { start: { line: 2, character: 0 }, end: { line: 2, character: 3 } },
        },
      ],
      formatted: "ignored",
    }),
  });

  const output = createToolExecutionTextOutput("[write]\naction: edit_file");
  const result = await appendLspDiagnosticsAfterWriteIfNeeded(
    lsp,
    { name: "edit_file", path: "packages/agent-core/src/a.py" },
    output,
  );

  assert.match(result.summaryText, /\[lsp\]/);
  assert.equal(result.hostUi?.lspWriteDiagnostics?.relativePath, "packages/agent-core/src/a.py");
  assert.equal(result.hostUi?.lspWriteDiagnostics?.items.length, 2);
  assert.equal(result.hostUi?.lspWriteDiagnostics?.items[0]?.severity, "error");
  assert.equal(result.hostUi?.lspWriteDiagnostics?.items[0]?.line, 1);
});

test("appendLspDiagnosticsAfterWriteIfNeeded appends pending note only on timeout", async () => {
  const lsp = writeAppendLspMock({
    enabled: true,
    workspaceRoot: "D:\\Spirit",
    getDiagnosticsForPath: async () => {
      throw new LspTimeoutError("diagnostics timed out");
    },
  });

  const result = await appendLspDiagnosticsAfterWriteIfNeeded(
    lsp,
    { name: "edit_file", path: "packages/agent-core/src/a.py" },
    createToolExecutionTextOutput("ok"),
  );
  assert.match(result.summaryText, /diagnostics pending or timed out/);
});

test("appendLspDiagnosticsAfterWriteIfNeeded leaves output unchanged on disabled provider errors", async () => {
  const lsp = writeAppendLspMock({
    enabled: true,
    workspaceRoot: "D:\\Spirit",
    getDiagnosticsForPath: async () => {
      throw new LspDisabledError("no language server is available for .py files");
    },
  });

  const result = await appendLspDiagnosticsAfterWriteIfNeeded(
    lsp,
    { name: "edit_file", path: "main.py" },
    createToolExecutionTextOutput("ok"),
  );
  assert.equal(result.summaryText, "ok");
});

test("appendLspDiagnosticsAfterWriteIfNeeded merges into an existing hostUi payload", async () => {
  const lsp = writeAppendLspMock({
    enabled: true,
    workspaceRoot: "D:\\Spirit",
    getDiagnosticsForPath: async () => ({
      relativePath: "packages/agent-core/src/a.py",
      diagnostics: [
        {
          severity: 1,
          message: "Type mismatch",
          range: { start: { line: 0, character: 4 }, end: { line: 0, character: 8 } },
          source: "pyright",
          code: "reportAssignmentType",
        },
      ],
      formatted: "ignored",
    }),
  });

  const fileChangeDiff = { path: "packages/agent-core/src/a.py", before: "a", after: "b" };
  const output = {
    ...createToolExecutionTextOutput("[write]\naction: apply_patch"),
    hostUi: { fileChangeDiff },
  };
  const result = await appendLspDiagnosticsAfterWriteIfNeeded(
    lsp,
    {
      name: "apply_patch",
      operation: { type: "update_file", path: "packages/agent-core/src/a.py" },
    },
    output,
  );

  // The executor's fileChangeDiff survives; the diagnostics badge joins alongside.
  assert.deepEqual(result.hostUi?.fileChangeDiff, fileChangeDiff);
  assert.equal(result.hostUi?.lspWriteDiagnostics?.relativePath, "packages/agent-core/src/a.py");
});

test("appendLspDiagnosticsAfterWriteIfNeeded merges diagnostics into JSON write outputs", async () => {
  const lsp = writeAppendLspMock({
    enabled: true,
    workspaceRoot: "D:\\Spirit",
    getDiagnosticsForPath: async () => ({
      relativePath: "packages/agent-core/src/a.py",
      diagnostics: [
        {
          severity: 1,
          message: "Type mismatch",
          range: { start: { line: 0, character: 4 }, end: { line: 0, character: 8 } },
          source: "pyright",
          code: "reportAssignmentType",
        },
      ],
      formatted: "ignored",
    }),
  });

  const output = createToolExecutionTextOutput(
    JSON.stringify({
      action: "edit_file",
      path: "D:\\Spirit\\packages\\agent-core\\src\\a.py",
      replacedOnce: true,
      oldChars: 5,
      newChars: 6,
    }),
  );
  const result = await appendLspDiagnosticsAfterWriteIfNeeded(
    lsp,
    { name: "edit_file", path: "packages/agent-core/src/a.py" },
    output,
  );

  const parsed = JSON.parse(result.summaryText) as {
    action: string;
    diagnostics?: { path: string; items: unknown[]; summary: string };
  };
  assert.equal(parsed.action, "edit_file");
  assert.equal(parsed.diagnostics?.path, "packages/agent-core/src/a.py");
  assert.equal(parsed.diagnostics?.items.length, 1);
  assert.match(parsed.diagnostics?.summary ?? "", /Type mismatch/u);
});
