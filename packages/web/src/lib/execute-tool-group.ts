import {
  collectProcessCategoryOrder,
  aggregateProcessToolCounts,
  type ProcessToolCategory,
  type ProcessToolCounts,
} from "@/lib/process-tool-category";
import { toolCallPhaseShowsShimmer } from "@/lib/tool-call-shimmer";
import type { ConversationMessageSnapshot, ToolBlockSnapshot } from "@/types";

export const EXECUTE_TOOL_NAME = "execute";

/** Inner tool calls that update other surfaces (the TODO panel) instead of showing a card in the group. */
const EXECUTE_GROUP_HIDDEN_CHILD_TOOL_NAMES = new Set(["todo_write", "finish_task"]);

/** Execute cards that own inner tool calls; task notices only report a finished background run. */
export function isExecuteGroupTool(tool: ToolBlockSnapshot | undefined): boolean {
  return tool?.toolName === EXECUTE_TOOL_NAME && !tool.taskNotification;
}

/** Inner tool calls keyed by their outer execute call, in timeline order. */
export function collectExecuteChildTools(
  messages: readonly ConversationMessageSnapshot[],
): ReadonlyMap<string, readonly ToolBlockSnapshot[]> {
  const parentIds = new Set<string>();
  for (const message of messages) {
    const toolCallId = message.tool?.toolCallId;
    if (toolCallId && isExecuteGroupTool(message.tool)) {
      parentIds.add(toolCallId);
    }
  }
  const children = new Map<string, ToolBlockSnapshot[]>();
  if (parentIds.size === 0) {
    return children;
  }
  for (const message of messages) {
    const parentId = message.tool?.parentToolCallId;
    if (!parentId || !parentIds.has(parentId)) {
      continue;
    }
    const list = children.get(parentId);
    if (list) {
      list.push(message.tool!);
    } else {
      children.set(parentId, [message.tool!]);
    }
  }
  return children;
}

/** True when the message renders inside its execute group rather than in the top-level stream. */
export function isExecuteGroupChildMessage(
  message: ConversationMessageSnapshot | undefined,
  executeChildTools: ReadonlyMap<string, readonly ToolBlockSnapshot[]>,
): boolean {
  const parentId = message?.tool?.parentToolCallId;
  return Boolean(parentId && executeChildTools.has(parentId));
}

export function visibleExecuteGroupChildTools(
  children: readonly ToolBlockSnapshot[],
): ToolBlockSnapshot[] {
  return children.filter((child) => !EXECUTE_GROUP_HIDDEN_CHILD_TOOL_NAMES.has(child.toolName));
}

export function executeGroupChildCounts(children: readonly ToolBlockSnapshot[]): {
  counts: ProcessToolCounts;
  order: ProcessToolCategory[];
} {
  return {
    counts: aggregateProcessToolCounts(children),
    order: collectProcessCategoryOrder(children),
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
