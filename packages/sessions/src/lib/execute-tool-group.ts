import { EXECUTE_TOOL_NAME } from "./process-tool-category.js";
import { toolCallPhaseShowsShimmer } from "./tool-call-shimmer.js";
import type { ConversationMessageSnapshot, ToolBlockSnapshot } from "@spiritagent/api/types";

export { EXECUTE_TOOL_NAME };

export function executeToolHasExpandableOutput(tool: ToolBlockSnapshot): boolean {
  return (
    Boolean(tool.taskNotification?.outputError) ||
    (tool.backgroundTask
      ? Boolean(tool.backgroundTask.outputPath || tool.backgroundTaskOutput?.text)
      : Boolean(tool.outputExcerpt?.trim()))
  );
}

/**
 * True when an unwrapped foreground execute shell should not render its own tool card inside an
 * expanded process group (its inner tools render flat in timeline order instead).
 */
export function isElidedForegroundExecuteMessage(
  message: ConversationMessageSnapshot | undefined,
  foregroundExecuteIdsWithChildren: ReadonlySet<string>,
): boolean {
  const tool = message?.tool;
  if (tool?.toolName !== EXECUTE_TOOL_NAME || tool.backgroundTask || tool.taskNotification) {
    return false;
  }
  if (tool.phase === "failed") {
    return false;
  }
  if (tool.toolCallId && foregroundExecuteIdsWithChildren.has(tool.toolCallId)) {
    return true;
  }
  if (toolCallPhaseShowsShimmer(tool.phase)) {
    return true;
  }
  return !executeToolHasExpandableOutput(tool);
}

export function executeGroupIsRunning(tool: ToolBlockSnapshot): boolean {
  if (tool.backgroundTask) {
    const { status, endedAtUnixMs } = tool.backgroundTask;
    return (
      endedAtUnixMs === undefined &&
      status !== "completed" &&
      status !== "failed" &&
      status !== "stopped" &&
      status !== "interrupted"
    );
  }
  return toolCallPhaseShowsShimmer(tool.phase);
}

/** A backgrounded execute keeps its handoff phase; the task record carries the real outcome. */
export function executeGroupFailed(tool: ToolBlockSnapshot): boolean {
  return tool.phase === "failed" || tool.backgroundTask?.status === "failed";
}
