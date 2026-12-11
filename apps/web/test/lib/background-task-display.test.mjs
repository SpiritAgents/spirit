import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { backgroundTaskSummary } from "../../src/lib/background-task-display.ts";
import { getToolCallSummaryParts } from "../../src/lib/tool-call-display.ts";
import i18n from "../../src/lib/i18n.ts";

const mockTranslate = (key, options) => {
  if (key === "tool.backgroundTaskName_shell") return "Shell";
  if (key === "tool.backgroundTaskName_execute") return "Execute";
  if (key === "tool.backgroundTaskStatus_completed") return `${options?.task ?? ""} Completed`;
  if (key === "tool.backgroundTaskStatus_failed") return `${options?.task ?? ""} Failed`;
  if (key === "tool.backgroundOutputUnavailable") {
    return `Output unavailable: ${options?.error ?? ""}`;
  }
  return key;
};

describe("background-task-display & tool-call-display resultDetail propagation", () => {
  test("backgroundTaskSummary handles missing backgroundTask safely and preserves outputError", () => {
    const summary = backgroundTaskSummary(
      {
        toolCallId: "task-1",
        toolName: "shell",
        phase: "failed",
        headline: "Shell Failed",
        headlineDetail: "echo hi",
        detailLines: [],
        taskNotification: {
          eventId: "evt-1",
          origin: "background-task",
          restored: false,
          outputError: "EACCES",
        },
      },
      mockTranslate,
    );
    assert.deepEqual(summary, {
      headline: "Shell Failed",
      detail: "echo hi",
      resultDetail: "Output unavailable: EACCES",
      resultDetailTone: "failed",
    });
  });

  test("backgroundTaskSummary trusts snapshot resultDetail when outputError is absent", () => {
    const summary = backgroundTaskSummary(
      {
        toolCallId: "task-2",
        toolName: "shell",
        phase: "succeeded",
        headline: "Shell Completed",
        headlineDetail: "npm test",
        resultDetail: "Snapshot note",
        resultDetailTone: "default",
        detailLines: [],
      },
      mockTranslate,
    );
    assert.deepEqual(summary, {
      headline: "Shell Completed",
      detail: "npm test",
      resultDetail: "Snapshot note",
      resultDetailTone: "default",
    });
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

  test("getToolCallSummaryParts preserves snapshot resultDetail on generic tools", () => {
    const parts = getToolCallSummaryParts({
      toolCallId: "custom-1",
      toolName: "custom_host_tool",
      phase: "failed",
      headline: "Run Custom Tool",
      headlineDetail: "target",
      resultDetail: "Permission denied",
      resultDetailTone: "failed",
      detailLines: [],
    });
    assert.deepEqual(parts, {
      headline: "Run Custom Tool",
      detail: "target",
      resultDetail: "Permission denied",
      resultDetailTone: "failed",
    });
  });
});
