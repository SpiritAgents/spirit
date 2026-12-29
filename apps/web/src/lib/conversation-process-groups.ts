import { groupCompletedWork, type WorkedGroup } from "./conversation-worked-groups.js";
import {
  EXECUTE_TOOL_NAME,
  HIDDEN_TOOL_NAMES,
  aggregateProcessToolCounts,
  isCountableProcessTool,
  isProcessGroupExcludedTool,
} from "@/lib/process-tool-category";
import type { ProcessToolCounts } from "@/lib/process-tool-category";
import {
  collectExecuteChildTools,
  isElidedForegroundExecuteMessage,
  isExecuteGroupChildMessage,
  isBackgroundExecuteGroupTool,
  executeGroupFailed,
  executeGroupIsRunning,
} from "@/lib/execute-tool-group";
import { toolCallPhaseShowsShimmer } from "@spiritagent/sessions/lib/tool-call-shimmer";
import type {
  ConversationMessageSnapshot,
  PendingAssistantAux,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";

export type ConversationProcessGroupRenderItem = {
  kind: "process-group";
  groupId: string;
  messageIndices: number[];
  toolCounts: ProcessToolCounts;
  /** True once assistant body text follows the group in this turn. */
  sealed: boolean;
  /** Message indices of unwrapped foreground execute shells hidden inside the expanded list. */
  elidedMessageIndices?: number[];
  /** True while an active foreground execute or visible tool in this group is still in-flight. */
  running?: boolean;
  /** The tool batch settled, but the model is still working in this group. */
  awaitingModel?: boolean;
  awaitsUser?: boolean;
  /** True when the latest execute failed and has not been superseded by a later run. */
  failed?: boolean;
};

export type ConversationRenderItem = ConversationProcessItem | WorkedGroup;

export type ConversationProcessItem =
  | { kind: "message"; messageIndex: number }
  | ConversationProcessGroupRenderItem;

/** Delivery metadata is retained for history navigation, but never starts a visible turn. */
export function isHiddenConversationMessage(
  message: ConversationMessageSnapshot | undefined,
): boolean {
  return Boolean(
    message?.sender?.kind === "internal" ||
    message?.tool?.taskNotification ||
    (message?.tool && HIDDEN_TOOL_NAMES.has(message.tool.toolName)),
  );
}

export function isAssistantBodyTextMessage(
  message: ConversationMessageSnapshot | undefined,
): boolean {
  return Boolean(message?.role === "assistant" && !message.tool && message.content.trim());
}

export function isProcessEligibleMetaMessage(
  message: ConversationMessageSnapshot | undefined,
  standaloneExecuteChildTools?: ReadonlyMap<string, readonly ToolBlockSnapshot[]>,
  pendingAuxKind?: PendingAssistantAux["kind"],
): boolean {
  if (!message || message.role !== "assistant") {
    return false;
  }
  if (message.content.trim()) {
    return false;
  }
  if (message.tool) {
    // A task notice reports prior work. MCP App cards stay interactive in the stream.
    if (message.tool.taskNotification || message.tool.mcpApp) {
      return false;
    }
    if (message.tool.toolName === EXECUTE_TOOL_NAME) {
      if (isBackgroundExecuteGroupTool(message.tool)) {
        return false;
      }
      const toolCallId = message.tool.toolCallId;
      if (toolCallId && standaloneExecuteChildTools?.has(toolCallId)) {
        return false;
      }
      return true;
    }
    return !isProcessGroupExcludedTool(message.tool);
  }
  // Before the first reasoning chunk the host supplies an empty pending row and a separate status.
  if (message.pending && pendingAuxKind === "compacting") return false;
  if (message.aux?.compaction?.trim()) return !message.pending;
  return Boolean(
    message.aux?.thinking?.trim() || (message.pending && pendingAuxKind === "thinking"),
  );
}

function collectToolCountsForIndices(
  messages: readonly ConversationMessageSnapshot[],
  messageIndices: readonly number[],
): ProcessToolCounts {
  const tools = messageIndices
    .map((index) => messages[index]?.tool)
    .filter(
      (tool): tool is NonNullable<typeof tool> =>
        tool !== undefined && isCountableProcessTool(tool),
    );
  return aggregateProcessToolCounts(tools);
}

export function buildConversationRenderItems(
  messages: readonly ConversationMessageSnapshot[],
  scopeKey: string,
  {
    executeChildTools = collectExecuteChildTools(messages),
    isBusy = false,
    pendingAuxKind,
  }: {
    executeChildTools?: ReadonlyMap<string, readonly ToolBlockSnapshot[]>;
    isBusy?: boolean;
    pendingAuxKind?: PendingAssistantAux["kind"];
  } = {},
): ConversationRenderItem[] {
  // Internal deliveries keep their message ids for rewind, but have no visual boundary.
  const skipped = (message: ConversationMessageSnapshot) =>
    isHiddenConversationMessage(message) || isExecuteGroupChildMessage(message, executeChildTools);

  const hasBodyLater = new Uint8Array(messages.length);
  const parents = new Set<string>();
  const lastChild = new Map<string, number>();
  const active = new Set<number>();
  let seenBody = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    const tool = message.tool;
    if (tool?.parentToolCallId) parents.add(tool.parentToolCallId);
    if (skipped(message)) continue;
    if (message.role === "user") {
      seenBody = false;
      lastChild.clear();
      continue;
    }
    if (isAssistantBodyTextMessage(message)) seenBody = true;
    hasBodyLater[i] = Number(seenBody);
    // An inline card can split a running execute. Animate only its last visible batch.
    if (
      tool?.parentToolCallId &&
      !lastChild.has(tool.parentToolCallId) &&
      isProcessEligibleMetaMessage(message, executeChildTools, pendingAuxKind)
    ) {
      lastChild.set(tool.parentToolCallId, i);
    }
    if (
      tool?.toolName === EXECUTE_TOOL_NAME &&
      !tool.backgroundTask &&
      executeGroupIsRunning(tool)
    ) {
      active.add(lastChild.get(tool.toolCallId ?? "") ?? i);
    }
  }

  const finalizedItems: ConversationProcessItem[] = [];
  let run: number[] = [];
  const flush = () => {
    if (!run.length) return;
    const messageIndices = run;
    run = [];
    const elidedMessageIndices: number[] = [];
    const visible: number[] = [];
    let running = false;
    let awaitsUser = false;
    let failed = false;
    let hasTool = false;
    let hasThought = false;
    for (const i of messageIndices) {
      const message = messages[i]!;
      const tool = message.tool;
      if (active.has(i)) running = true;
      if (tool?.phase === "pending-approval") awaitsUser = true;
      if (tool?.toolName === EXECUTE_TOOL_NAME) failed = executeGroupFailed(tool);
      else if (tool && toolCallPhaseShowsShimmer(tool.phase)) running = true;
      if (isElidedForegroundExecuteMessage(message, parents)) {
        elidedMessageIndices.push(i);
        continue;
      }
      visible.push(i);
      if (tool) hasTool = true;
      if (message.aux?.thinking?.trim()) hasThought = true;
    }
    if (!running && !hasTool && (visible.length < 2 || !hasThought)) {
      for (const messageIndex of visible) finalizedItems.push({ kind: "message", messageIndex });
      return;
    }
    const first = messageIndices[0]!;
    finalizedItems.push({
      kind: "process-group",
      groupId: scopeKey + ":process:" + first,
      messageIndices,
      sealed: Boolean(hasBodyLater[first]),
      toolCounts: collectToolCountsForIndices(messages, messageIndices),
      ...(elidedMessageIndices.length ? { elidedMessageIndices } : {}),
      ...(running ? { running: true } : {}),
      ...(awaitsUser ? { awaitsUser: true } : {}),
      ...(!running && failed ? { failed: true } : {}),
    });
  };

  for (const [index, message] of messages.entries()) {
    if (skipped(message)) continue;
    const previous = run.at(-1);
    const end = previous === undefined ? undefined : messages[previous]?.turnCompletedAt;
    if (end && end !== message.turnCompletedAt) flush();
    if (isProcessEligibleMetaMessage(message, executeChildTools, pendingAuxKind)) {
      run.push(index);
    } else {
      flush();
      finalizedItems.push({ kind: "message", messageIndex: index });
    }
  }
  flush();

  // Queued prompts are appended by the host without starting a new turn. Only the last
  // visible group can bridge the gap between a tool result and the next model event.
  for (let i = finalizedItems.length - 1; i >= 0; i -= 1) {
    const tail = finalizedItems[i]!;
    if (tail.kind === "message" && messages[tail.messageIndex]?.queued) {
      continue;
    }
    if (tail.kind === "process-group" && !tail.running && !tail.sealed) {
      const lastMessage = messages[tail.messageIndices[tail.messageIndices.length - 1]!];
      if (!lastMessage?.turnCompletedAt && (isBusy || lastMessage?.pending)) {
        tail.awaitingModel = true;
      }
    }
    break;
  }

  return groupCompletedWork(messages, finalizedItems, scopeKey);
}

function messageIndexInSealedProcessGroup(
  renderItems: readonly ConversationRenderItem[],
  messageIndex: number,
): ConversationRenderItem | undefined {
  return renderItems.find(
    (item) => item.kind !== "message" && item.messageIndices.includes(messageIndex),
  );
}

export function isMessageHiddenByProcessGroup(
  renderItems: readonly ConversationRenderItem[],
  messageIndex: number,
): boolean {
  return messageIndexInSealedProcessGroup(renderItems, messageIndex) !== undefined;
}

/** Map a message id to the virtualizer render index (process-group rows consume multiple messages). */
export function findRenderIndexForMessageId(
  messages: readonly { id: number }[],
  renderItems: readonly ConversationRenderItem[],
  messageId: number,
): {
  renderIndex: number;
  processGroupId?: string;
  workedGroupId?: string;
  childIndex?: number;
} | null {
  const messageIndex = messages.findIndex((message) => message.id === messageId);
  if (messageIndex < 0) {
    return null;
  }
  for (let renderIndex = 0; renderIndex < renderItems.length; renderIndex += 1) {
    const item = renderItems[renderIndex];
    if (!item) {
      continue;
    }
    if (item.kind === "message" && item.messageIndex === messageIndex) {
      return { renderIndex };
    }
    if (item.kind === "worked-group" && item.messageIndices.includes(messageIndex)) {
      const childIndex = item.children.findIndex((child) =>
        child.kind === "message"
          ? child.messageIndex === messageIndex
          : child.messageIndices.includes(messageIndex),
      );
      const child = item.children[childIndex];
      return {
        renderIndex,
        workedGroupId: item.groupId,
        childIndex,
        ...(child?.kind === "process-group" ? { processGroupId: child.groupId } : {}),
      };
    }
    if (item.kind === "process-group" && item.messageIndices.includes(messageIndex)) {
      return { renderIndex, processGroupId: item.groupId };
    }
  }
  return null;
}

export function resolveMessageForRenderSpacing(
  item: ConversationRenderItem | undefined,
  messages: readonly ConversationMessageSnapshot[],
): ConversationMessageSnapshot | undefined {
  if (!item) {
    return undefined;
  }
  if (item.kind === "message") {
    return messages[item.messageIndex];
  }
  const lastIndex = item.messageIndices[item.messageIndices.length - 1];
  return lastIndex === undefined ? undefined : messages[lastIndex];
}
