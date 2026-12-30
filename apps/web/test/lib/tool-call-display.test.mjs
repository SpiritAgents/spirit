import assert from "node:assert/strict";
import { test } from "vitest";

import {
  formatToolCallSummaryPlainText,
  getToolCallSummaryParts,
} from "../../src/lib/tool-call-display.ts";
import { resolveLazyMcpToolCallInputJson } from "../../src/lib/lazy-mcp-tool-display.ts";
import {
  aggregateProcessToolCounts,
  collectProcessCategoryOrder,
} from "@spiritagent/sessions/lib/process-tool-category";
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

test("getToolCallSummaryParts resolves localized toolCardHeadlines by phase and keeps Failed out of the header", async () => {
  const headlines = {
    "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
    "zh-Hans-CN": { default: "搜索" },
  };
  await i18n.changeLanguage("en-US");
  try {
    assert.deepEqual(
      getToolCallSummaryParts({
        toolName: "web_search",
        phase: "running",
        headline: "Searching",
        headlineDetail: "spirit release",
        toolCardHeadlines: headlines,
        detailLines: [],
      }),
      { headline: "Searching", detail: "spirit release" },
    );
    assert.deepEqual(
      getToolCallSummaryParts({
        toolName: "web_search",
        phase: "succeeded",
        headline: "Searched",
        headlineDetail: "spirit release",
        toolCardHeadlines: headlines,
        detailLines: [],
      }),
      { headline: "Searched", detail: "spirit release" },
    );
    assert.deepEqual(
      getToolCallSummaryParts({
        toolName: "web_search",
        phase: "failed",
        headline: "Search",
        headlineDetail: "spirit release",
        toolCardHeadlines: headlines,
        detailLines: [],
      }),
      { headline: "Search", detail: "spirit release" },
    );
    assert.equal(
      formatToolCallSummaryPlainText({
        toolName: "web_search",
        phase: "failed",
        headline: "Search",
        headlineDetail: "spirit release",
        toolCardHeadlines: headlines,
        detailLines: [],
      }),
      "Search spirit release Failed",
    );

    await i18n.changeLanguage("zh-Hans-CN");
    for (const phase of ["running", "succeeded", "failed"]) {
      assert.deepEqual(
        getToolCallSummaryParts({
          toolName: "web_search",
          phase,
          headline: "Searching",
          headlineDetail: "spirit release",
          toolCardHeadlines: headlines,
          detailLines: [],
        }),
        { headline: "搜索", detail: "spirit release" },
      );
    }
    assert.equal(
      formatToolCallSummaryPlainText({
        toolName: "web_search",
        phase: "failed",
        headline: "Search",
        headlineDetail: "spirit release",
        toolCardHeadlines: headlines,
        detailLines: [],
      }),
      "搜索 spirit release 失败",
    );
  } finally {
    await i18n.changeLanguage("zh-Hans-CN");
  }
});

test("getToolCallSummaryParts formats shell cards with and without reason using tool.run verbs", async () => {
  const originalLocale = i18n.language;
  try {
    await i18n.changeLanguage("en-US");
    assert.deepEqual(
      getToolCallSummaryParts({
        toolName: "shell",
        phase: "preview",
        headline: "Running: shell",
        argsExcerpt: '{"command":"pnpm',
        detailLines: [],
      }),
      { headline: "Running" },
    );
    assert.deepEqual(
      getToolCallSummaryParts({
        toolName: "shell",
        phase: "failed",
        headline: "Tool execution failed: shell",
        detailLines: [],
      }),
      { headline: "Run" },
    );
    assert.deepEqual(
      getToolCallSummaryParts({
        toolName: "shell",
        phase: "running",
        headline: "Run",
        headlineDetail: "pnpm test",
        argsExcerpt: JSON.stringify({ name: "shell", command: "pnpm test", cwd: "/repo" }),
        detailLines: [],
      }),
      { headline: "Running", detail: "pnpm test" },
    );
    assert.deepEqual(
      getToolCallSummaryParts({
        toolName: "shell",
        phase: "succeeded",
        headline: "Check git status",
        headlineDetail: "git status",
        argsExcerpt: JSON.stringify({
          name: "shell",
          command: "git status",
          reason: "Check git status",
        }),
        detailLines: [],
      }),
      {
        headline: "Ran Check git status",
        shellSummary: { verb: "Ran", reason: "Check git status" },
        detail: "git status",
      },
    );
    assert.deepEqual(
      getToolCallSummaryParts({
        toolName: "shell",
        phase: "failed",
        headline: "実行",
        headlineDetail: "pnpm test",
        argsExcerpt: JSON.stringify({ name: "shell", command: "pnpm test", cwd: "/repo" }),
        detailLines: [],
      }),
      { headline: "Run", detail: "pnpm test" },
    );

    await i18n.changeLanguage("zh-Hans-CN");
    for (const phase of ["running", "succeeded", "failed"]) {
      assert.deepEqual(
        getToolCallSummaryParts({
          toolName: "shell",
          phase,
          headline: "Run",
          headlineDetail: "pnpm test",
          argsExcerpt: JSON.stringify({ name: "shell", command: "pnpm test", cwd: "/repo" }),
          detailLines: [],
        }),
        { headline: "运行", detail: "pnpm test" },
      );
    }
  } finally {
    await i18n.changeLanguage(originalLocale);
  }
});
