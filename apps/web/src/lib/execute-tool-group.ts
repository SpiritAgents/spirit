import {
  EXECUTE_TOOL_NAME,
  HIDDEN_TOOL_NAMES,
  collectProcessCategoryOrder,
  aggregateProcessToolCounts,
  type ProcessToolCategory,
  type ProcessToolCounts,
} from "@/lib/process-tool-category";
import { toolCallPhaseShowsShimmer } from "@spiritagent/sessions/lib/tool-call-shimmer";
import type { ConversationMessageSnapshot, ToolBlockSnapshot } from "@spiritagent/api/types";

export { EXECUTE_TOOL_NAME };

/** Only live background tasks need an independent group for asynchronous child events. */
export function isBackgroundExecuteGroupTool(tool: ToolBlockSnapshot | undefined): boolean {
  return Boolean(
    tool?.toolName === EXECUTE_TOOL_NAME &&
    !tool.taskNotification &&
    tool.backgroundTask &&
    executeGroupIsRunning(tool),
  );
}

function ownsChild(tool: ToolBlockSnapshot): boolean {
  return !tool.artifact && !tool.mcpApp && tool.toolName !== "subagent";
}

export function collectExecuteChildTools(
  messages: readonly ConversationMessageSnapshot[],
): ReadonlyMap<string, readonly ToolBlockSnapshot[]> {
  const children = new Map<string, ToolBlockSnapshot[]>();
  for (const message of messages) {
    const toolCallId = message.tool?.toolCallId;
    if (toolCallId && isBackgroundExecuteGroupTool(message.tool)) {
      children.set(toolCallId, []);
    }
  }
  if (children.size === 0) {
    return children;
  }
  for (const message of messages) {
    const tool = message.tool;
    if (!tool?.parentToolCallId || !ownsChild(tool)) {
      continue;
    }
    children.get(tool.parentToolCallId)?.push(tool);
  }
  return children;
}

export function isExecuteGroupChildMessage(
  message: ConversationMessageSnapshot | undefined,
  executeChildTools: ReadonlyMap<string, readonly ToolBlockSnapshot[]>,
): boolean {
  const tool = message?.tool;
  return Boolean(
    tool?.parentToolCallId && executeChildTools.has(tool.parentToolCallId) && ownsChild(tool),
  );
}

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

export function visibleExecuteGroupChildTools(
  children: readonly ToolBlockSnapshot[],
): ToolBlockSnapshot[] {
  return children.filter((child) => !HIDDEN_TOOL_NAMES.has(child.toolName));
}

export function executeGroupChildCounts(children: readonly ToolBlockSnapshot[]): {
  counts: ProcessToolCounts;
  order: ProcessToolCategory[];
} {
  const visible = visibleExecuteGroupChildTools(children);
  return {
    counts: aggregateProcessToolCounts(visible),
    order: collectProcessCategoryOrder(visible),
  };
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

export function executeGroupAwaitsUser(children: readonly ToolBlockSnapshot[]): boolean {
  return children.some((child) => child.phase === "pending-approval");
}
