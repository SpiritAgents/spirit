import { EXECUTE_TOOL_NAME } from "@spiritagent/sessions/lib/execute-tool-group";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";

type Translate = (key: string, options?: { task?: string; error?: string }) => string;

export type BackgroundTaskSummary = {
  headline: string;
  detail?: string;
  resultDetail?: string;
  resultDetailTone?: "default" | "failed";
};

function formatTaskInputPreview(input: string | undefined): string | undefined {
  if (!input) return undefined;
  const flattened = input
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
  return flattened || undefined;
}

export function backgroundTaskSummary(
  tool: ToolBlockSnapshot,
  t: Translate,
): BackgroundTaskSummary {
  const resultDetail = tool.taskNotification?.outputError
    ? {
        resultDetail: t("tool.backgroundOutputUnavailable", {
          error: tool.taskNotification.outputError,
        }),
        resultDetailTone: "failed" as const,
      }
    : tool.resultDetail
      ? {
          resultDetail: tool.resultDetail,
          ...(tool.resultDetailTone ? { resultDetailTone: tool.resultDetailTone } : {}),
        }
      : {};

  const task = tool.backgroundTask;
  if (!task) {
    const detail = tool.headlineDetail?.trim();
    return {
      headline: tool.headline,
      ...(detail ? { detail } : {}),
      ...resultDetail,
    };
  }

  const headline = t(`tool.backgroundTaskStatus_${task.status}`, {
    task: t(`tool.backgroundTaskName_${task.kind}`),
  });
  const detail =
    task.kind === EXECUTE_TOOL_NAME
      ? undefined
      : (formatTaskInputPreview(task.input) ?? (tool.headlineDetail?.trim() || undefined));
  return {
    headline,
    ...(detail ? { detail } : {}),
    ...resultDetail,
  };
}
