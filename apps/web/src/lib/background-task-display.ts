import { EXECUTE_TOOL_NAME } from "./execute-tool-group.js";
import type { ToolBlockSnapshot } from "../types.js";

type Translate = (key: string, options?: { task?: string; error?: string }) => string;

function formatTaskInputPreview(input: string | undefined): string | undefined {
  if (!input) return undefined;
  const flattened = input
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(" ");
  return flattened || undefined;
}

export function backgroundTaskSummary(tool: ToolBlockSnapshot, t: Translate) {
  const task = tool.backgroundTask!;
  const headline = t(`tool.backgroundTaskStatus_${task.status}`, {
    task: t(`tool.backgroundTaskName_${task.kind}`),
  });
  const detail = task.kind === EXECUTE_TOOL_NAME ? undefined : formatTaskInputPreview(task.input);
  return {
    headline,
    ...(detail ? { detail } : {}),
  };
}
