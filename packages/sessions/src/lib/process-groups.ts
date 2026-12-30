import {
  EXECUTE_TOOL_NAME,
  HIDDEN_TOOL_NAMES,
  aggregateProcessToolCounts,
  isCountableProcessTool,
  isProcessGroupExcludedTool,
} from "./process-tool-category.js";
import type { ProcessToolCounts } from "./process-tool-category.js";
import {
  collectExecuteChildTools,
  isElidedForegroundExecuteMessage,
  isExecuteGroupChildMessage,
  isBackgroundExecuteGroupTool,
  executeGroupFailed,
  executeGroupIsRunning,
} from "./execute-tool-group.js";
import { toolCallPhaseShowsShimmer } from "./tool-call-shimmer.js";
import type {
  ConversationMessageSnapshot,
  ConversationSnapshot,
  PendingAssistantAux,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";

export type ConversationProcessGroupRenderItem = {
  kind: "process-group";
  groupId: string;
  messageIndices: number[];
  toolCounts: ProcessToolCounts;
  title?: string;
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

function applyProcessTitles(
  messages: readonly ConversationMessageSnapshot[],
  items: ConversationProcessItem[],
  titles: NonNullable<ConversationSnapshot["processGroupTitles"]>,
) {
  // Providers can reuse a call ID in later turns. The renderer has timeline order, not
  // rewind sequences. Wait for an unambiguous pairing before replacing the tool counts.
  const byAnchor = new Map<
    string,
    {
      labels: typeof titles;
      groups: ConversationProcessGroupRenderItem[];
      reusedInsideGroup: boolean;
    }
  >();
  for (const label of titles) {
    const bucket = byAnchor.get(label.firstCallId);
    if (bucket) bucket.labels.push(label);
    else byAnchor.set(label.firstCallId, { labels: [label], groups: [], reusedInsideGroup: false });
  }
  for (const item of items) {
    if (item.kind !== "process-group") continue;
    for (const [index, call] of processGroupCalls(messages, item.messageIndices).entries()) {
      const bucket = byAnchor.get(call.toolCallId!);
      if (!bucket) continue;
      if (index === 0) bucket.groups.push(item);
      else bucket.reusedInsideGroup = true;
    }
  }
  for (const { labels, groups, reusedInsideGroup } of byAnchor.values()) {
    // File edits can advance the sequence between revisions of one group. Only the
    // timeline can confirm that the anchor is unique and every revision fits.
    if (groups.length === 1 && labels.length > 1 && !reusedInsideGroup) {
      const group = groups[0]!;
      const ids = new Set(group.messageIndices.map((i) => messages[i]?.tool?.toolCallId));
      if (labels.every((label) => ids.has(label.throughCallId))) {
        group.title = labels.reduce((a, b) => (a.sequence > b.sequence ? a : b)).title;
      }
      continue;
    }
    if (labels.length !== groups.length) continue;
    if (labels.length > 1) labels.sort((a, b) => a.sequence - b.sequence);
    for (const [index, group] of groups.entries()) {
      const label = labels[index]!;
      if (group.messageIndices.some((i) => messages[i]?.tool?.toolCallId === label.throughCallId))
        group.title = label.title;
    }
  }
}

export function buildProcessItems(
  messages: readonly ConversationMessageSnapshot[],
  scopeKey: string,
  {
    executeChildTools = collectExecuteChildTools(messages),
    isBusy = false,
    pendingAuxKind,
    titles,
  }: {
    executeChildTools?: ReadonlyMap<string, readonly ToolBlockSnapshot[]>;
    isBusy?: boolean;
    pendingAuxKind?: PendingAssistantAux["kind"];
    titles?: ConversationSnapshot["processGroupTitles"];
  } = {},
): ConversationProcessItem[] {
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
  if (titles?.length) applyProcessTitles(messages, finalizedItems, titles);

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

  return finalizedItems;
}

/** Only concrete actions anchor a label. The execute wrapper can disappear as children arrive. */
export function processGroupCalls(
  messages: readonly ConversationMessageSnapshot[],
  indices: readonly number[],
) {
  return indices.flatMap((index) => {
    const tool = messages[index]?.tool;
    return tool?.toolCallId && tool.toolName !== EXECUTE_TOOL_NAME && tool.phase !== "preview"
      ? [tool]
      : [];
  });
}
