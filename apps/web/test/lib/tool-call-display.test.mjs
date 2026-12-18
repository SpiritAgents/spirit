import assert from "node:assert/strict";
import { test } from "vitest";

import { getToolCallSummaryParts } from "../../src/lib/tool-call-display.ts";
import { resolveLazyMcpToolCallInputJson } from "../../src/lib/lazy-mcp-tool-display.ts";
import {
  aggregateProcessToolCounts,
  collectProcessCategoryOrder,
} from "../../src/lib/process-tool-category.ts";
import i18n from "../../src/lib/i18n.ts";
import { phaseToVerbContext } from "../../src/lib/tool-verb-context.ts";

function toolHeadline(key, phase) {
  const context = phase ? phaseToVerbContext(phase) : undefined;
  return i18n.t(key, context ? { context } : {});
}

test("MCP progress uses native localized phases and grouping while exposing the original input", async () => {
  const input = { body: "Draft\nSecond line", section: { index: 4 } };
  const tool = {
    toolName: "tool_call",
    headline: "创建",
    mcpToolAction: "create",
    headlineDetail: "Draft",
    resultDetail: "Back 04",
    mcpToolDetails: { es: "Reverso 04" },
    argsExcerpt: JSON.stringify({
      provider: "mcp",
      server: "drafts",
      tool: "create_document",
      arguments: input,
    }),
    detailLines: [],
  };
  const originalLocale = i18n.language;
  await i18n.changeLanguage("en-US");
  try {
    for (const phase of ["pending-approval", "running", "succeeded", "failed"]) {
      assert.deepEqual(getToolCallSummaryParts({ ...tool, phase }), {
        headline: toolHeadline("tool.create", phase),
        detail: "Draft",
        resultDetail: "Back 04",
      });
    }
    await i18n.changeLanguage("es");
    assert.deepEqual(getToolCallSummaryParts({ ...tool, phase: "succeeded" }), {
      headline: toolHeadline("tool.create", "succeeded"),
      detail: "Draft",
      resultDetail: "Reverso 04",
    });
    assert.deepEqual(JSON.parse(resolveLazyMcpToolCallInputJson(tool.argsExcerpt)), input);
    assert.equal(aggregateProcessToolCounts([tool]).create, 1);
    assert.deepEqual(collectProcessCategoryOrder([tool]), ["create"]);
  } finally {
    await i18n.changeLanguage(originalLocale);
  }
});

test("getToolCallSummaryParts: read_file SKILL.md prefers frontmatter name from output", async () => {
  await i18n.changeLanguage("en-US");
  try {
    assert.deepEqual(
      getToolCallSummaryParts({
        toolName: "read_file",
        phase: "succeeded",
        headline: "Used",
        headlineDetail: "wrong-folder",
        argsExcerpt: '{"path":"skills/wrong-folder/SKILL.md"}',
        outputExcerpt: "---\nname: llm-debug\ndescription: Developer debug access\n---\n# Body",
        detailLines: [],
      }),
      { headline: "Used", detail: "llm-debug" },
    );
  } finally {
    await i18n.changeLanguage("zh-Hans-CN");
  }
});

test("getToolCallSummaryParts: read_file SKILL.md omits detail until frontmatter output is available", async () => {
  await i18n.changeLanguage("en-US");
  try {
    assert.deepEqual(
      getToolCallSummaryParts({
        toolName: "read_file",
        phase: "running",
        headline: "使用",
        headlineDetail: "foo",
        argsExcerpt: '{"path":"skills/foo/SKILL.md"}',
        detailLines: [],
      }),
      { headline: "Using" },
    );
    assert.deepEqual(
      getToolCallSummaryParts({
        toolName: "read_file",
        phase: "succeeded",
        headline: "使用",
        headlineDetail: "git-commit",
        argsExcerpt: '{"path":"skills/git-commit/SKILL.md"}',
        detailLines: [],
      }),
      { headline: "Used" },
    );
  } finally {
    await i18n.changeLanguage("zh-Hans-CN");
  }
});

test("getToolCallSummaryParts: get_diagnostics sums issues across multiple files", () => {
  const output = [
    "No errors or warnings reported for src/a.ts.",
    "",
    "Diagnostics for src/b.ts (2 shown):",
    "error src/b.ts:1:1: Type mismatch",
    "warning src/b.ts:2:3: Unused variable",
    "",
    "Diagnostics for src/c.ts (3 shown, 1 more omitted):",
    "error src/c.ts:4:1: Missing return",
  ].join("\n");
  assert.deepEqual(
    getToolCallSummaryParts({
      toolName: "get_diagnostics",
      phase: "succeeded",
      headline: "检查完成",
      headlineDetail: "a.ts +2",
      outputExcerpt: output,
      detailLines: [],
    }),
    {
      headline: toolHeadline("tool.diagnosticsCheck", "succeeded"),
      detail: "a.ts +2",
      resultDetail: i18n.t("tool.diagnosticsIssueCount", { count: 6 }),
    },
  );
});

test("getToolCallSummaryParts preserves outputError resultDetail on background task notifications", async () => {
  await i18n.changeLanguage("en-US");
  try {
    const parts = getToolCallSummaryParts({
      toolCallId: "task-3",
      toolName: "shell",
      phase: "failed",
      headline: "Shell Failed",
      headlineDetail: "sleep 10",
      detailLines: [],
      taskNotification: {
        eventId: "evt-3",
        origin: "background-task",
        restored: false,
        outputError: "log file missing",
      },
    });
    assert.equal(parts.headline, "Shell Failed");
    assert.equal(parts.detail, "sleep 10");
    assert.equal(
      parts.resultDetail,
      i18n.t("tool.backgroundOutputUnavailable", { error: "log file missing" }),
    );
    assert.equal(parts.resultDetailTone, "failed");
  } finally {
    await i18n.changeLanguage("zh-Hans-CN");
  }
});
