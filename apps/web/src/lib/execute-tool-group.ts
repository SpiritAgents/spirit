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

/** Execute cards detached to a background task (loops may outlive the main turn). */
export function isBackgroundExecuteGroupTool(tool: ToolBlockSnapshot | undefined): boolean {
  return (
    tool?.toolName === EXECUTE_TOOL_NAME && !tool.taskNotification && Boolean(tool.backgroundTask)
  );
}

/** Execute cards running synchronously in the foreground timeline (not backgrounded). */
export function isForegroundExecuteTool(tool: ToolBlockSnapshot | undefined): boolean {
  return tool?.toolName === EXECUTE_TOOL_NAME && !tool.taskNotification && !tool.backgroundTask;
}

/** Foreground execute that is still in-flight. */
export function isRunningForegroundExecuteTool(tool: ToolBlockSnapshot | undefined): boolean {
  return isForegroundExecuteTool(tool) && toolCallPhaseShowsShimmer(tool!.phase);
}

/**
 * When two or more foreground executes run concurrently, keep each running execute standalone so
 * each owns an unambiguous Move to Background control.
 */
export function collectConcurrentRunningForegroundExecuteIds(
  messages: readonly ConversationMessageSnapshot[],
): ReadonlySet<string> {
  const runningIds: string[] = [];
  for (const message of messages) {
    const tool = message.tool;
    if (tool?.toolCallId && isRunningForegroundExecuteTool(tool)) {
      runningIds.push(tool.toolCallId);
    }
  }
  return runningIds.length >= 2 ? new Set(runningIds) : new Set();
}

/**
 * Execute cards that own their inner tool calls as standalone groups outside the linear stream:
 * backgrounded executes and concurrently running foreground executes.
 */
export function isStandaloneExecuteGroupTool(
  tool: ToolBlockSnapshot | undefined,
  concurrentRunningForegroundIds?: ReadonlySet<string>,
): boolean {
  if (!tool || tool.toolName !== EXECUTE_TOOL_NAME || tool.taskNotification) {
    return false;
  }
  if (tool.backgroundTask) {
    return true;
  }
  return Boolean(tool.toolCallId && concurrentRunningForegroundIds?.has(tool.toolCallId));
}

/** Inner tool calls keyed by their standalone outer execute call, in timeline order. */
export function collectExecuteChildTools(
  messages: readonly ConversationMessageSnapshot[],
): ReadonlyMap<string, readonly ToolBlockSnapshot[]> {
  const concurrentRunningIds = collectConcurrentRunningForegroundExecuteIds(messages);
  const children = new Map<string, ToolBlockSnapshot[]>();
  for (const message of messages) {
    const toolCallId = message.tool?.toolCallId;
    if (toolCallId && isStandaloneExecuteGroupTool(message.tool, concurrentRunningIds)) {
      children.set(toolCallId, []);
    }
  }
  if (children.size === 0) {
    return children;
  }
  for (const message of messages) {
    const parentId = message.tool?.parentToolCallId;
    if (!parentId) {
      continue;
    }
    const list = children.get(parentId);
    if (list) {
      list.push(message.tool!);
    }
  }
  return children;
}

/** True when the message renders inside a standalone execute group rather than in the top-level stream. */
export function isExecuteGroupChildMessage(
  message: ConversationMessageSnapshot | undefined,
  executeChildTools: ReadonlyMap<string, readonly ToolBlockSnapshot[]>,
): boolean {
  const parentId = message?.tool?.parentToolCallId;
  return Boolean(parentId && executeChildTools.has(parentId));
}

/** True when `ExecuteToolExpandedBody` has output or an error panel to render for an execute tool. */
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
  if (!tool || !isForegroundExecuteTool(tool)) {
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

/** Foreground execution, or a background run that has not ended yet. */
export function executeGroupIsRunning(tool: ToolBlockSnapshot): boolean {
  if (tool.backgroundTask) {
    return tool.backgroundTask.endedAtUnixMs === undefined;
  }
  return toolCallPhaseShowsShimmer(tool.phase);
}

/** A backgrounded execute keeps its handoff phase; the task record carries the real outcome. */
export function executeGroupFailed(tool: ToolBlockSnapshot): boolean {
  return tool.phase === "failed" || tool.backgroundTask?.status === "failed";
}

/** An inner call is waiting on the user (approval or questions) — the group opens to show it. */
export function executeGroupAwaitsUser(children: readonly ToolBlockSnapshot[]): boolean {
  return children.some((child) => child.phase === "pending-approval");
}
