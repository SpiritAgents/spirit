import type { BackgroundTaskNotification } from "@spiritagent/agent-core";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

type Translate = (key: string, options?: { task?: string; error?: string }) => string;

/** Flatten multi-line Code Mode script source into a single-line preview for headlines and task notices. */
export function flattenExecuteCodeLine(code: string): string {
  return code
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
}

export type BackgroundTaskSummary = {
  headline: string;
  detail: string;
  resultDetail?: string;
  resultDetailTone?: "default" | "failed";
};

export function backgroundTaskSummary(
  tool: ToolBlockSnapshot,
  t: Translate,
): BackgroundTaskSummary {
  const task = tool.backgroundTask;
  const resultDetail = tool.taskNotification?.outputError
    ? {
        resultDetail: t("tool.backgroundOutputUnavailable", {
          error: tool.taskNotification.outputError,
        }),
        resultDetailTone: "failed" as const,
      }
    : {};
  if (!task) {
    return {
      headline: tool.headline,
      detail: tool.headlineDetail ?? "",
      ...resultDetail,
    };
  }
  const headline = t(`tool.backgroundTaskStatus_${task.status}`, {
    task: t(`tool.backgroundTaskName_${task.kind}`),
  });
  return {
    headline,
    detail: flattenExecuteCodeLine(task.input),
    ...resultDetail,
  };
}

export function backgroundTaskNotificationTool(
  notification: BackgroundTaskNotification,
  t: Translate,
): ToolBlockSnapshot {
  const { task } = notification;
  if (!task.terminalEventId) throw new Error("Task notification has no terminal event ID.");
  const tool: ToolBlockSnapshot = {
    toolCallId: `task-notice:${task.terminalEventId}`,
    toolName: task.kind,
    phase: task.status === "completed" ? "succeeded" : "failed",
    headline: "",
    detailLines: task.error ? [task.error] : [],
    argsExcerpt: task.argumentsJson,
    backgroundTask: structuredClone(task),
    backgroundTaskOutput: notification.output,
    taskNotification: {
      eventId: task.terminalEventId,
      origin: "background-task",
      restored: notification.restored,
      ...(notification.outputError ? { outputError: notification.outputError } : {}),
    },
  };
  const summary = backgroundTaskSummary(tool, t);
  tool.headline = summary.headline;
  tool.headlineDetail = summary.detail;
  if (summary.resultDetail) {
    tool.resultDetail = summary.resultDetail;
    tool.resultDetailTone = summary.resultDetailTone;
  }
  return tool;
}

export function appendBackgroundTaskOutput(tool: ToolBlockSnapshot, chunk: string) {
  const text = `${tool.backgroundTaskOutput?.text ?? ""}${chunk}`;
  return {
    text: text.slice(-16_384),
    truncated: tool.backgroundTaskOutput?.truncated === true || text.length > 16_384,
  };
}
