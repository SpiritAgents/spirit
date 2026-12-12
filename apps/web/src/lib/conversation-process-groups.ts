import {
  EXECUTE_TOOL_NAME,
  HIDDEN_TOOL_NAMES,
  aggregateProcessToolCounts,
  isCountableProcessTool,
  isProcessGroupExcludedToolName,
} from "@/lib/process-tool-category";
import type { ProcessToolCounts } from "@/lib/process-tool-category";
import {
  collectExecuteChildTools,
  isElidedForegroundExecuteMessage,
  isExecuteGroupChildMessage,
  isForegroundExecuteTool,
  isRunningForegroundExecuteTool,
} from "@/lib/execute-tool-group";
import { toolCallPhaseShowsShimmer } from "@spiritagent/sessions/lib/tool-call-shimmer";
import type { ConversationMessageSnapshot, ToolBlockSnapshot } from "@spiritagent/api/types";

export type ConversationProcessGroupRenderItem = {
  kind: "process-group";
  groupId: string;
  messageIndices: number[];
  toolCounts: ProcessToolCounts;
  /** False for live unsealed Code Mode foreground groups; true once sealed by assistant body text. */
  sealed: boolean;
  /** Message indices of unwrapped foreground execute shells hidden inside the expanded list. */
  elidedMessageIndices?: number[];
  /** True while an active foreground execute or visible tool in this group is still in-flight. */
  running?: boolean;
  /** Active foreground execute toolCallId eligible for Move to Background on this group. */
  activeExecuteToolCallId?: string;
  /** True when an inner tool is waiting for user approval or questions. */
  awaitsUser?: boolean;
  /** True when the group's latest foreground execute failed and is not superseded by a later run. */
  failed?: boolean;
};

export type ConversationRenderItem =
  | { kind: "message"; messageIndex: number }
  | ConversationProcessGroupRenderItem;

export function isAssistantBodyTextMessage(
  message: ConversationMessageSnapshot | undefined,
): boolean {
  return Boolean(message?.role === "assistant" && !message.tool && message.content.trim());
}

export function isProcessEligibleMetaMessage(
  message: ConversationMessageSnapshot | undefined,
  standaloneExecuteChildTools?: ReadonlyMap<string, readonly ToolBlockSnapshot[]>,
): boolean {
  if (!message || message.role !== "assistant") {
    return false;
  }
  if (message.content.trim()) {
    return false;
  }
  if (message.tool) {
    // A task notice reports prior work; MCP App cards stay visible inline rather than collapsing into a process run.
    if (message.tool.taskNotification || message.tool.mcpApp) {
      return false;
    }
    if (message.tool.toolName === EXECUTE_TOOL_NAME) {
      if (message.tool.backgroundTask) {
        return false;
      }
      const toolCallId = message.tool.toolCallId;
      if (toolCallId && standaloneExecuteChildTools?.has(toolCallId)) {
        return false;
      }
      return true;
    }
    return !isProcessGroupExcludedToolName(message.tool.toolName);
  }
  return Boolean(message.aux?.thinking?.trim());
}

function lastUserMessageIndex(messages: readonly ConversationMessageSnapshot[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      return index;
    }
  }
  return -1;
}

function hasAssistantBodyTextBeforeInTurn(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
): boolean {
  const lastUser = lastUserMessageIndex(messages);
  for (let index = Math.max(0, lastUser + 1); index < messageIndex; index += 1) {
    if (isAssistantBodyTextMessage(messages[index])) {
      return true;
    }
  }
  return false;
}

function hasAssistantBodyTextLaterInTurn(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
): boolean {
  for (let index = messageIndex + 1; index < messages.length; index += 1) {
    const candidate = messages[index];
    if (!candidate) {
      continue;
    }
    if (candidate.role === "user") {
      break;
    }
    if (isAssistantBodyTextMessage(candidate)) {
      return true;
    }
  }
  return false;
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

function hasAnyToolCount(counts: ProcessToolCounts): boolean {
  return Object.values(counts).some((count) => count > 0);
}

function shouldExposeLoneThinkingAsMessage(
  messages: readonly ConversationMessageSnapshot[],
  messageIndices: readonly number[],
  runStart: number,
): boolean {
  return (
    messageIndices.length === 1 &&
    !hasAssistantBodyTextBeforeInTurn(messages, runStart) &&
    Boolean(messages[messageIndices[0] ?? -1]?.aux?.thinking?.trim())
  );
}

function nextAssistantBodyIndexInTurn(
  messages: readonly ConversationMessageSnapshot[],
  messageIndex: number,
  isIgnoredToolIndex?: (index: number) => boolean,
): number | undefined {
  for (let index = messageIndex + 1; index < messages.length; index += 1) {
    const candidate = messages[index];
    if (!candidate || candidate.role === "user") {
      break;
    }
    if (isAssistantBodyTextMessage(candidate)) {
      return index;
    }
    if (candidate.tool && !isIgnoredToolIndex?.(index)) {
      return undefined;
    }
  }
  return undefined;
}

/** Continue and similar scenarios: the turn already has body text, and thinking directly precedes the next body segment with no visible tool in between. */
function shouldExposeSandwichedThinkingAsMessage(
  messages: readonly ConversationMessageSnapshot[],
  messageIndices: readonly number[],
  runStart: number,
  isIgnoredToolIndex?: (index: number) => boolean,
): boolean {
  if (messageIndices.length !== 1) {
    return false;
  }
  const message = messages[messageIndices[0] ?? -1];
  if (!message?.aux?.thinking?.trim()) {
    return false;
  }
  if (!hasAssistantBodyTextBeforeInTurn(messages, runStart)) {
    return false;
  }
  return nextAssistantBodyIndexInTurn(messages, runStart, isIgnoredToolIndex) !== undefined;
}

function buildProcessGroupId(scopeKey: string, runStart: number): string {
  return `${scopeKey}:process:${runStart}`;
}

function isPendingAuxOnlyThinkingMessage(
  message: ConversationMessageSnapshot | undefined,
): boolean {
  return Boolean(
    message?.role === "assistant" &&
    !message.tool &&
    !message.content.trim() &&
    message.pending &&
    message.aux?.thinking?.trim(),
  );
}

function collectForegroundExecuteContext(
  messages: readonly ConversationMessageSnapshot[],
  standaloneExecuteChildTools: ReadonlyMap<string, readonly ToolBlockSnapshot[]>,
): {
  unwrappedForegroundExecuteIds: Set<string>;
  foregroundExecuteIdsWithChildren: Set<string>;
  runningForegroundExecuteId: string | undefined;
  runningForegroundExecuteMoveable: boolean;
} {
  const unwrappedForegroundExecuteIds = new Set<string>();
  let runningForegroundExecuteId: string | undefined;
  let runningForegroundExecuteMoveable = false;

  for (const message of messages) {
    const tool = message.tool;
    if (!tool || !isForegroundExecuteTool(tool)) {
      continue;
    }
    const toolCallId = tool.toolCallId?.trim();
    if (!toolCallId || standaloneExecuteChildTools.has(toolCallId)) {
      continue;
    }
    unwrappedForegroundExecuteIds.add(toolCallId);
    if (isRunningForegroundExecuteTool(tool)) {
      runningForegroundExecuteId = toolCallId;
      runningForegroundExecuteMoveable = tool.phase === "running";
    }
  }

  const foregroundExecuteIdsWithChildren = new Set<string>();
  if (unwrappedForegroundExecuteIds.size > 0) {
    for (const message of messages) {
      const parentId = message.tool?.parentToolCallId;
      if (parentId && unwrappedForegroundExecuteIds.has(parentId)) {
        foregroundExecuteIdsWithChildren.add(parentId);
      }
    }
  }

  return {
    unwrappedForegroundExecuteIds,
    foregroundExecuteIdsWithChildren,
    runningForegroundExecuteId,
    runningForegroundExecuteMoveable,
  };
}

export function buildConversationRenderItems(
  messages: readonly ConversationMessageSnapshot[],
  scopeKey: string,
  executeChildTools: ReadonlyMap<string, readonly ToolBlockSnapshot[]> = collectExecuteChildTools(
    messages,
  ),
): ConversationRenderItem[] {
  const {
    unwrappedForegroundExecuteIds,
    foregroundExecuteIdsWithChildren,
    runningForegroundExecuteId,
    runningForegroundExecuteMoveable,
  } = collectForegroundExecuteContext(messages, executeChildTools);

  const isHiddenForegroundExecuteChild = (
    message: ConversationMessageSnapshot | undefined,
  ): boolean => {
    const tool = message?.tool;
    return Boolean(
      tool?.parentToolCallId &&
      unwrappedForegroundExecuteIds.has(tool.parentToolCallId) &&
      HIDDEN_TOOL_NAMES.has(tool.toolName),
    );
  };

  const isSkippedChildMessage = (message: ConversationMessageSnapshot | undefined): boolean =>
    isExecuteGroupChildMessage(message, executeChildTools) ||
    isHiddenForegroundExecuteChild(message);

  const isElidedShellIndex = (messageIndex: number): boolean =>
    isElidedForegroundExecuteMessage(messages[messageIndex], foregroundExecuteIdsWithChildren);

  const isIgnoredToolIndex = (messageIndex: number): boolean =>
    isElidedShellIndex(messageIndex) || isSkippedChildMessage(messages[messageIndex]);

  const runHasCodeModeActivity = (messageIndices: readonly number[]): boolean =>
    messageIndices.some((messageIndex) => {
      const tool = messages[messageIndex]?.tool;
      if (!tool) {
        return false;
      }
      if (isForegroundExecuteTool(tool)) {
        return true;
      }
      return Boolean(
        tool.parentToolCallId && unwrappedForegroundExecuteIds.has(tool.parentToolCallId),
      );
    });

  const runHasNonElidedExecute = (messageIndices: readonly number[]): boolean =>
    messageIndices.some((messageIndex) => {
      const tool = messages[messageIndex]?.tool;
      return Boolean(tool && isForegroundExecuteTool(tool) && !isElidedShellIndex(messageIndex));
    });

  const runContainsRunningForegroundExecute = (messageIndices: readonly number[]): boolean =>
    Boolean(
      runningForegroundExecuteId &&
      messageIndices.some((messageIndex) => {
        const tool = messages[messageIndex]?.tool;
        return (
          tool?.toolCallId === runningForegroundExecuteId ||
          tool?.parentToolCallId === runningForegroundExecuteId
        );
      }),
    );

  const runHasToolActivity = (messageIndices: readonly number[]): boolean =>
    hasAnyToolCount(collectToolCountsForIndices(messages, messageIndices)) ||
    runHasNonElidedExecute(messageIndices) ||
    runContainsRunningForegroundExecute(messageIndices);

  const items: ConversationRenderItem[] = [];
  let pendingAuxIndices: number[] = [];
  let index = 0;

  const pushProcessGroup = (
    messageIndices: readonly number[],
    runStart: number,
    sealed: boolean,
  ) => {
    if (messageIndices.length === 0) {
      return;
    }
    const elidedMessageIndices = messageIndices.filter((messageIndex) =>
      isElidedShellIndex(messageIndex),
    );
    items.push({
      kind: "process-group",
      groupId: buildProcessGroupId(scopeKey, runStart),
      messageIndices: [...messageIndices],
      toolCounts: collectToolCountsForIndices(messages, messageIndices),
      sealed,
      ...(elidedMessageIndices.length > 0 ? { elidedMessageIndices } : {}),
    });
  };

  while (index < messages.length) {
    const message = messages[index];
    // Inner tool calls of standalone (backgrounded / concurrent) executes and hidden inner tools
    // (finish_task / todo_write) never render as top-level stream rows.
    if (isSkippedChildMessage(message)) {
      index += 1;
      continue;
    }
    if (!isProcessEligibleMetaMessage(message, executeChildTools)) {
      // Standalone tool rows (subagent, background execute, …) cannot absorb earlier aux-only runs,
      // so those are flushed in place to keep thoughts in chronological order around them.
      if (message?.tool && pendingAuxIndices.length === 1) {
        // A lone thought has no tool run to fold into, so it keeps its own Thinking row.
        items.push({ kind: "message", messageIndex: pendingAuxIndices[0]! });
        pendingAuxIndices = [];
      } else if (
        (isAssistantBodyTextMessage(message) || message?.tool) &&
        pendingAuxIndices.length > 0
      ) {
        pushProcessGroup(pendingAuxIndices, pendingAuxIndices[0]!, true);
        pendingAuxIndices = [];
      }
      items.push({ kind: "message", messageIndex: index });
      index += 1;
      continue;
    }

    const runStart = index;
    const messageIndices: number[] = [];
    while (index < messages.length) {
      const candidate = messages[index];
      if (isSkippedChildMessage(candidate)) {
        index += 1;
        continue;
      }
      if (!isProcessEligibleMetaMessage(candidate, executeChildTools)) {
        break;
      }
      messageIndices.push(index);
      index += 1;
    }

    const sealed = hasAssistantBodyTextLaterInTurn(messages, runStart);

    if (!sealed) {
      if (!runHasCodeModeActivity(messageIndices)) {
        pendingAuxIndices = [];
        for (const messageIndex of messageIndices) {
          items.push({ kind: "message", messageIndex });
        }
        continue;
      }

      // Keep trailing live-streaming Thinking visible below the active Code Mode group until
      // finalized by a subsequent execute call or assistant body text.
      const trailingPendingThinking: number[] = [];
      while (
        messageIndices.length > 0 &&
        isPendingAuxOnlyThinkingMessage(messages[messageIndices[messageIndices.length - 1]!])
      ) {
        trailingPendingThinking.unshift(messageIndices.pop()!);
      }

      const combinedIndices = [...pendingAuxIndices, ...messageIndices];
      pendingAuxIndices = [];
      if (combinedIndices.length > 0 && runHasToolActivity(combinedIndices)) {
        pushProcessGroup(combinedIndices, combinedIndices[0]!, false);
      } else {
        for (const messageIndex of combinedIndices) {
          if (!isElidedShellIndex(messageIndex)) {
            items.push({ kind: "message", messageIndex });
          }
        }
      }
      for (const messageIndex of trailingPendingThinking) {
        items.push({ kind: "message", messageIndex });
      }
      continue;
    }

    const auxOnly = !runHasToolActivity(messageIndices);

    if (auxOnly) {
      const visibleAuxIndices = messageIndices.filter(
        (messageIndex) => !isElidedShellIndex(messageIndex),
      );
      if (visibleAuxIndices.length === 0) {
        continue;
      }
      if (
        shouldExposeLoneThinkingAsMessage(messages, visibleAuxIndices, visibleAuxIndices[0]!) ||
        shouldExposeSandwichedThinkingAsMessage(
          messages,
          visibleAuxIndices,
          visibleAuxIndices[0]!,
          isIgnoredToolIndex,
        )
      ) {
        items.push({ kind: "message", messageIndex: visibleAuxIndices[0]! });
      } else {
        pendingAuxIndices.push(...visibleAuxIndices);
      }
      continue;
    }

    const combinedIndices = [...pendingAuxIndices, ...messageIndices];
    pendingAuxIndices = [];
    pushProcessGroup(combinedIndices, runStart, true);
  }

  if (
    pendingAuxIndices.length === 1 &&
    shouldExposeLoneThinkingAsMessage(messages, pendingAuxIndices, pendingAuxIndices[0]!)
  ) {
    items.push({ kind: "message", messageIndex: pendingAuxIndices[0]! });
  } else if (pendingAuxIndices.length > 0) {
    pushProcessGroup(pendingAuxIndices, pendingAuxIndices[0]!, true);
  }

  // Assign the unique active foreground execute control to the last process group that belongs to
  // it (a running execute may split around an inline subagent or MCP App), then finalize live
  // metadata and prune any empty shell-only placeholder group.
  let activeExecuteGroupIndex = -1;
  if (runningForegroundExecuteId) {
    for (let itemIndex = items.length - 1; itemIndex >= 0; itemIndex -= 1) {
      const item = items[itemIndex];
      if (
        item?.kind === "process-group" &&
        runContainsRunningForegroundExecute(item.messageIndices)
      ) {
        activeExecuteGroupIndex = itemIndex;
        break;
      }
    }
  }

  const finalizedItems: ConversationRenderItem[] = [];
  for (let itemIndex = 0; itemIndex < items.length; itemIndex += 1) {
    const item = items[itemIndex]!;
    if (item.kind !== "process-group") {
      finalizedItems.push(item);
      continue;
    }

    const ownsActiveExecute = itemIndex === activeExecuteGroupIndex;
    const hasCountableTools = hasAnyToolCount(item.toolCounts);
    const hasNonElidedExec = runHasNonElidedExecute(item.messageIndices);

    if (!ownsActiveExecute && !hasCountableTools && !hasNonElidedExec) {
      const visibleIndices = item.messageIndices.filter(
        (messageIndex) => !isElidedShellIndex(messageIndex),
      );
      if (visibleIndices.length === 0) {
        continue;
      }
      if (
        !item.sealed ||
        shouldExposeLoneThinkingAsMessage(messages, visibleIndices, visibleIndices[0]!) ||
        shouldExposeSandwichedThinkingAsMessage(
          messages,
          visibleIndices,
          visibleIndices[0]!,
          isIgnoredToolIndex,
        )
      ) {
        for (const messageIndex of visibleIndices) {
          finalizedItems.push({ kind: "message", messageIndex });
        }
        continue;
      }
    }

    const hasRunningTool = item.messageIndices.some((messageIndex) => {
      const tool = messages[messageIndex]?.tool;
      return Boolean(tool && isCountableProcessTool(tool) && toolCallPhaseShowsShimmer(tool.phase));
    });
    const running = ownsActiveExecute || hasRunningTool;
    const awaitsUser = item.messageIndices.some(
      (messageIndex) => messages[messageIndex]?.tool?.phase === "pending-approval",
    );

    let lastForegroundExecutePhase: ToolBlockSnapshot["phase"] | undefined;
    for (const messageIndex of item.messageIndices) {
      const tool = messages[messageIndex]?.tool;
      if (tool && isForegroundExecuteTool(tool)) {
        lastForegroundExecutePhase = tool.phase;
      }
    }
    const failed = !running && lastForegroundExecutePhase === "failed";

    finalizedItems.push({
      ...item,
      ...(running ? { running: true } : {}),
      ...(ownsActiveExecute && runningForegroundExecuteMoveable && runningForegroundExecuteId
        ? { activeExecuteToolCallId: runningForegroundExecuteId }
        : {}),
      ...(awaitsUser ? { awaitsUser: true } : {}),
      ...(failed ? { failed: true } : {}),
    });
  }

  return finalizedItems;
}

function messageIndexInSealedProcessGroup(
  renderItems: readonly ConversationRenderItem[],
  messageIndex: number,
): ConversationRenderItem | undefined {
  return renderItems.find(
    (item) => item.kind === "process-group" && item.messageIndices.includes(messageIndex),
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
): { renderIndex: number; processGroupId?: string } | null {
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
