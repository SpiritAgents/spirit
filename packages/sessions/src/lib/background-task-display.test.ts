import { describe, expect, it } from "vitest";
import type { BackgroundTaskNotification } from "@spiritagent/agent-core";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

import {
  appendBackgroundTaskOutput,
  backgroundTaskNotificationTool,
  backgroundTaskSummary,
  flattenExecuteCodeLine,
} from "./background-task-display.js";

const mockTranslate = (key: string, options?: { task?: string; error?: string }): string => {
  if (key === "tool.backgroundTaskName_execute") return "Execute";
  if (key === "tool.backgroundTaskName_shell") return "Shell";
  if (key === "tool.backgroundTaskStatus_completed") return `${options?.task ?? ""} Completed`;
  if (key === "tool.backgroundTaskStatus_failed") return `${options?.task ?? ""} Failed`;
  if (key === "tool.backgroundTaskStatus_stopped") return `${options?.task ?? ""} Stopped`;
  if (key === "tool.backgroundOutputUnavailable") {
    return `Output unavailable: ${options?.error ?? ""}`;
  }
  return key;
};

function sampleNotification(
  overrides: Partial<BackgroundTaskNotification> = {},
): BackgroundTaskNotification {
  return {
    task: {
      version: 1,
      id: "task-1",
      runtimeId: "main",
      toolCallId: "exec-1",
      kind: "execute",
      input: "const x = 1;\nconsole.log(x);",
      argumentsJson: JSON.stringify({ code: "const x = 1;\nconsole.log(x);" }),
      owner: { id: "owner-1", pid: 42 },
      ownerSessionId: "sess-1",
      status: "completed",
      background: true,
      outputPath: "/workspace/.spirit/bg-1.log",
      startedAtUnixMs: 1000,
      updatedAtUnixMs: 2000,
      elapsedMs: 1000,
      terminalEventId: "evt-1",
    },
    content: "Background task completed.",
    restored: false,
    output: { text: "1\n", truncated: false },
    ...overrides,
  };
}

describe("background-task-display", () => {
  it("preserves resultDetail and resultDetailTone on ToolBlockSnapshot when outputError is set", () => {
    const tool = backgroundTaskNotificationTool(
      sampleNotification({ outputError: "log file missing" }),
      mockTranslate,
    );

    expect(tool.headline).toBe("Execute Completed");
    expect(tool.headlineDetail).toBe("const x = 1; console.log(x);");
    expect(tool.resultDetail).toBe("Output unavailable: log file missing");
    expect(tool.resultDetailTone).toBe("failed");
    expect(tool.taskNotification?.outputError).toBe("log file missing");
  });

  it("omits resultDetail and resultDetailTone when outputError is absent", () => {
    const tool = backgroundTaskNotificationTool(sampleNotification(), mockTranslate);

    expect(tool.headline).toBe("Execute Completed");
    expect(tool.resultDetail).toBeUndefined();
    expect(tool.resultDetailTone).toBeUndefined();
  });

  it("handles missing backgroundTask in backgroundTaskSummary safely without throwing", () => {
    const tool: ToolBlockSnapshot = {
      toolCallId: "call-1",
      toolName: "shell",
      phase: "failed",
      headline: "Shell Failed",
      headlineDetail: "echo hi",
      detailLines: [],
      taskNotification: {
        eventId: "evt-2",
        origin: "background-task",
        restored: false,
        outputError: "EACCES",
      },
    };

    const summary = backgroundTaskSummary(tool, mockTranslate);
    expect(summary).toEqual({
      headline: "Shell Failed",
      detail: "echo hi",
      resultDetail: "Output unavailable: EACCES",
      resultDetailTone: "failed",
    });
  });

  it("flattens multiline code and caps appended background task output at 16 KiB", () => {
    expect(flattenExecuteCodeLine("  line 1\r\n\n  line 2  \n")).toBe("line 1 line 2");

    const base: ToolBlockSnapshot = {
      toolCallId: "call-2",
      toolName: "shell",
      phase: "running",
      headline: "Shell",
      detailLines: [],
      backgroundTaskOutput: { text: "a".repeat(16_000), truncated: false },
    };
    const next = appendBackgroundTaskOutput(base, "b".repeat(1_000));
    expect(next.text.length).toBe(16_384);
    expect(next.text.endsWith("b".repeat(1_000))).toBe(true);
    expect(next.truncated).toBe(true);
  });
});
