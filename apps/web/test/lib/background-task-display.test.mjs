import assert from "node:assert/strict";
import { afterEach, test } from "vitest";
import i18n from "../../src/lib/i18n.ts";
import { backgroundTaskSummary } from "../../src/lib/background-task-display.ts";
import {
  formatToolCallSummaryPlainText,
  getToolCallSummaryParts,
  toolHasExpandableContent,
} from "../../src/lib/tool-call-display.ts";

const task = {
  version: 1,
  id: "task_0123456789ab",
  sessionKey: "fixture",
  runtimeId: "main",
  toolCallId: "call-exec",
  kind: "execute",
  input: "const a = 1;\nreturn a + 1;",
  argumentsJson: JSON.stringify({ code: "const a = 1;\nreturn a + 1;" }),
  owner: { id: "fixture", pid: 1 },
  status: "completed",
  background: true,
  outputPath: "/data/sessions/fixture/tasks/execute-task_0123456789ab.log",
  startedAtUnixMs: 100,
  updatedAtUnixMs: 300,
  endedAtUnixMs: 300,
  elapsedMs: 200,
  finalOutputPreview: "2",
  terminalEventId: "task_0123456789ab:completed",
};

function makeExecuteTaskNotice(overrides = {}) {
  const merged = { ...task, ...overrides };
  const tool = {
    toolCallId: `task-notice:${merged.terminalEventId}`,
    toolName: "execute",
    phase: merged.status === "completed" ? "succeeded" : "failed",
    headline: "",
    detailLines: merged.error ? [merged.error] : [],
    argsExcerpt: merged.argumentsJson,
    backgroundTask: merged,
    backgroundTaskOutput: { text: "2\n", truncated: false },
    taskNotification: {
      eventId: merged.terminalEventId,
      origin: "background-task",
      restored: false,
    },
  };
  const summary = backgroundTaskSummary(tool, (key, options) => i18n.t(key, options));
  tool.headline = summary.headline;
  tool.headlineDetail = summary.detail;
  return tool;
}

afterEach(() => i18n.changeLanguage("en-US"));

test("execute task notices retranslate statuses and flatten script code as detail", async () => {
  await i18n.changeLanguage("en-US");
  for (const [status, label] of [
    ["completed", "Completed"],
    ["failed", "Failed"],
    ["stopped", "Stopped"],
    ["interrupted", "Interrupted"],
  ]) {
    const tool = makeExecuteTaskNotice({ status });
    assert.deepEqual(getToolCallSummaryParts(tool), {
      headline: `Execute ${label}`,
      detail: "const a = 1; return a + 1;",
    });
    assert.equal(
      formatToolCallSummaryPlainText(tool),
      `Execute ${label} const a = 1; return a + 1;`,
    );
    assert.equal(toolHasExpandableContent(tool), true);
  }

  const tool = makeExecuteTaskNotice();
  await i18n.changeLanguage("zh-Hans-CN");
  assert.equal(getToolCallSummaryParts(tool).headline, "执行完成");
  assert.equal(
    getToolCallSummaryParts(makeExecuteTaskNotice({ status: "stopped" })).headline,
    "执行停止",
  );
  assert.equal(
    getToolCallSummaryParts(makeExecuteTaskNotice({ status: "interrupted" })).headline,
    "执行中断",
  );
  await i18n.changeLanguage("zh-Hant-TW");
  assert.equal(getToolCallSummaryParts(tool).headline, "執行完成");
  assert.equal(
    getToolCallSummaryParts(makeExecuteTaskNotice({ status: "stopped" })).headline,
    "執行停止",
  );
  assert.equal(
    getToolCallSummaryParts(makeExecuteTaskNotice({ status: "interrupted" })).headline,
    "執行中斷",
  );
});

test("Read labels classify execute task output paths as tool output", async () => {
  await i18n.changeLanguage("en-US");
  const parts = getToolCallSummaryParts({
    toolName: "read_file",
    phase: "succeeded",
    headline: "Read",
    detailLines: [],
    argsExcerpt: JSON.stringify({ path: task.outputPath }),
  });
  assert.equal(parts.detail, "tool output");
});
