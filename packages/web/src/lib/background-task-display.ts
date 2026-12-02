import { formatExecuteToolSingleLinePreview } from "./execute-tool-display.js";
import type { ToolBlockSnapshot } from "../types.js";

type Translate = (key: string, options?: { task?: string; error?: string }) => string;

export function backgroundTaskSummary(tool: ToolBlockSnapshot, t: Translate) {
  const task = tool.backgroundTask!;
  const headline = t(`tool.backgroundTaskStatus_${task.status}`, {
    task: t(`tool.backgroundTaskName_${task.kind}`),
  });
  return {
    headline,
    detail: formatExecuteToolSingleLinePreview(task.input) ?? "",
  };
}
