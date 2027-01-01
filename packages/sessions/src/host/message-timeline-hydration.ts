import { spreadMessageSender } from "../message-sender.js";
import type {
  ConversationLocalFileAttachmentSnapshot,
  ConversationMessageSnapshot,
  MessageAuxSnapshot,
  ToolBlockSnapshot,
  MessageSender,
} from "@spiritagent/api/types";
import type { ComposerChipNavigateMeta } from "@spiritagent/api/lib/composer-chip-navigate-meta";
import { spreadChipNavigateMeta } from "@spiritagent/api/lib/composer-chip-navigate-meta";
import { normalizeMessageAuxSnapshot } from "./message-ordering.js";
import {
  cloneAux,
  cloneLocalFileAttachments,
  cloneTool,
  isRenderableAssistantRow,
  preserveCompletedResponse,
  ROW_KIND_ORDER,
  ROW_SECTION_ORDER,
  rowCounterFromRowId,
  segmentHasToolRows,
  type DesktopTimelineRow,
  type DesktopTimelineRowKind,
  type DesktopTimelineRowSection,
  type DesktopTimelineRowSnapshot,
  type DesktopTimelineSegment,
  type DesktopTimelineSegmentKind,
  type DesktopTimelineTurn,
  type DesktopTimelineTurnSnapshot,
} from "./message-timeline-projection.js";

export interface DesktopTimelineRowCreateInput {
  messageId?: number;
  startedAtMs?: number;
  turnId: number;
  segmentId?: number;
  kind: DesktopTimelineRowKind;
  section?: DesktopTimelineRowSection;
  content: string;
  pending: boolean;
  canContinue?: boolean;
  localFileAttachments?: ConversationLocalFileAttachmentSnapshot[];
  chipNavigateMeta?: ComposerChipNavigateMeta[];
  sender?: MessageSender;
  tool?: ToolBlockSnapshot;
  aux?: MessageAuxSnapshot;
  createdOrder?: number;
}

export interface DesktopTimelineUserInput {
  messageId?: number;
  startedAtMs?: number;
  pending?: boolean;
  localFileAttachments?: ConversationLocalFileAttachmentSnapshot[];
  chipNavigateMeta?: ComposerChipNavigateMeta[];
  sender?: MessageSender;
}

export interface DesktopTimelineHydrationHost {
  activeTurn(): DesktopTimelineTurn | undefined;
  ensureActiveTurn(): DesktopTimelineTurn;
  activeSegment(): DesktopTimelineSegment | undefined;
  createSegment(
    turn: DesktopTimelineTurn,
    kind: DesktopTimelineSegmentKind,
  ): DesktopTimelineSegment;
  beginUserTurn(content: string, input: DesktopTimelineUserInput): void;
  appendUserSegment(content: string, input: DesktopTimelineUserInput): void;
  createRow(input: DesktopTimelineRowCreateInput): DesktopTimelineRow;
}

export interface HydratedTimelineSnapshotState {
  turns: DesktopTimelineTurn[];
  nextTurnId: number;
  nextSegmentId: number;
  nextCreatedOrder: number;
  nextRowId: number;
  activeTurnId: number | undefined;
  activeSegmentId: number | undefined;
}

export function hydrateMessages(
  host: DesktopTimelineHydrationHost,
  messages: readonly ConversationMessageSnapshot[],
): void {
  let nextIndex = 0;
  for (const [index, message] of messages.entries()) {
    // A batch of delivered messages may share the same assistant response.
    nextIndex = Math.max(nextIndex, index + 1);
    if (message.sender) {
      while (messages[nextIndex]?.sender && !messages[nextIndex]?.turnCompletedAt) nextIndex++;
    }
    hydrateMessage(host, message, messages[index - 1], messages[nextIndex]);
  }
}

function hydrateMessage(
  host: DesktopTimelineHydrationHost,
  message: ConversationMessageSnapshot,
  prior?: ConversationMessageSnapshot,
  next?: ConversationMessageSnapshot,
): void {
  if (message.role === "user") {
    const turn = host.activeTurn();
    const input = {
      messageId: message.id,
      startedAtMs: message.startedAtMs,
      pending: message.pending,
      localFileAttachments: message.localFileAttachments,
      chipNavigateMeta: message.chipNavigateMeta,
      sender: message.sender,
    };
    const sameResponse =
      !message.turnCompletedAt &&
      (!turn?.completedAt ||
        (next?.turnCompletedAt === turn.completedAt && next?.turnOutcome === turn.outcome));
    const delivered = Boolean(message.sender && sameResponse);
    if (!turn?.userRow || (!delivered && !turnHasInlineUserReplyEligibleContent(turn))) {
      host.beginUserTurn(message.content, input);
    } else if (!message.sender && prior?.tool && sameResponse) {
      // The preceding tool is already the last row. Keep guidance in its tool batch.
      const segment = host.activeSegment()!;
      segment.rows.push(
        host.createRow({
          ...input,
          turnId: turn.turnId,
          segmentId: segment.segmentId,
          kind: "user",
          section: "tools",
          content: message.content,
        }),
      );
    } else {
      // Flat history may contain multiple requests in a single rewind checkpoint. Only
      // guidance is anchored to a tool; other input must follow all preceding output.
      if (!delivered) preserveCompletedResponse(turn);
      host.appendUserSegment(message.content, input);
    }
    if (message.turnCompletedAt?.trim()) {
      const current = host.ensureActiveTurn();
      current.completedAt = message.turnCompletedAt.trim();
      if (message.turnOutcome) current.outcome = message.turnOutcome;
    }
    return;
  }

  const aux = normalizeMessageAuxSnapshot(message.aux);
  const turn = host.ensureActiveTurn();
  if (
    turn.completedAt &&
    (turn.completedAt !== message.turnCompletedAt || turn.outcome !== message.turnOutcome)
  ) {
    preserveCompletedResponse(turn);
  }
  if (typeof message.turnCompletedAt === "string" && message.turnCompletedAt.trim()) {
    turn.completedAt = message.turnCompletedAt.trim();
    if (message.turnOutcome) turn.outcome = message.turnOutcome;
  }
  let segment = host.activeSegment() ?? host.createSegment(turn, "hydrated");
  let target = resolveHydratedMessageTarget(message, aux, segment);
  if (shouldStartNewHydratedSegment(segment, target.section, target.kind)) {
    segment = host.createSegment(turn, "hydrated");
    target = resolveHydratedMessageTarget(message, aux, segment);
  }

  if (target.kind === "tool" && target.tool) {
    segment.rows.push(
      host.createRow({
        messageId: message.id,
        startedAtMs: message.startedAtMs,
        turnId: segment.turnId,
        segmentId: segment.segmentId,
        kind: target.kind,
        section: target.section,
        content: "",
        pending: message.pending,
        canContinue: message.canContinue,
        tool: target.tool,
      }),
    );
    return;
  }

  if (target.kind === "assistant-thinking" && aux?.thinking) {
    segment.rows.push(
      host.createRow({
        messageId: message.id,
        startedAtMs: message.startedAtMs,
        turnId: segment.turnId,
        segmentId: segment.segmentId,
        kind: target.kind,
        section: target.section,
        content: aux.thinking,
        pending: false,
        canContinue: message.canContinue,
        aux: { thinking: aux.thinking },
      }),
    );
    return;
  }

  if (target.kind === "assistant-compaction" && aux?.compaction) {
    segment.rows.push(
      host.createRow({
        messageId: message.id,
        startedAtMs: message.startedAtMs,
        turnId: segment.turnId,
        segmentId: segment.segmentId,
        kind: target.kind,
        section: target.section,
        content: aux.compaction,
        pending: false,
        canContinue: message.canContinue,
        aux: {
          compaction: aux.compaction,
          ...(aux.manualCompaction ? { manualCompaction: true } : {}),
        },
      }),
    );
    return;
  }

  const row = host.createRow({
    messageId: message.id,
    startedAtMs: message.startedAtMs,
    turnId: segment.turnId,
    segmentId: segment.segmentId,
    kind: target.kind,
    section: target.section,
    content: message.content,
    pending: message.pending,
    canContinue: message.canContinue,
    aux,
  });
  segment.rows.push(row);
  if (message.pending) {
    segment.activeAssistantTextRowId = row.rowId;
  }
}

export function hydrateSnapshot(
  snapshot: DesktopTimelineTurnSnapshot[],
  reserveMessageId?: (messageId: number) => void,
): HydratedTimelineSnapshotState {
  const turns: DesktopTimelineTurn[] = [];
  let maxTurnId = 0;
  let maxSegmentId = 0;
  let maxCreatedOrder = 0;
  let maxRowCounter = 0;

  for (const turnSnapshot of snapshot) {
    const completedAt =
      typeof turnSnapshot.completedAt === "string" && turnSnapshot.completedAt.trim()
        ? turnSnapshot.completedAt.trim()
        : undefined;
    const turn: DesktopTimelineTurn = {
      turnId: turnSnapshot.turnId,
      createdOrder: turnSnapshot.createdOrder,
      ...(completedAt ? { completedAt } : {}),
      ...(turnSnapshot.outcome ? { outcome: turnSnapshot.outcome } : {}),
      segments: [],
    };
    maxTurnId = Math.max(maxTurnId, turn.turnId);
    maxCreatedOrder = Math.max(maxCreatedOrder, turn.createdOrder);

    if (turnSnapshot.userRow) {
      const userRow = restoreRowSnapshot(turnSnapshot.userRow, reserveMessageId);
      turn.userRow = userRow;
      maxCreatedOrder = Math.max(maxCreatedOrder, userRow.createdOrder);
      maxRowCounter = Math.max(maxRowCounter, rowCounterFromRowId(userRow.rowId));
    }

    for (const segmentSnapshot of turnSnapshot.segments) {
      const segment: DesktopTimelineSegment = {
        segmentId: segmentSnapshot.segmentId,
        turnId: turn.turnId,
        kind: segmentSnapshot.kind,
        status: segmentSnapshot.status,
        createdOrder: segmentSnapshot.createdOrder,
        rows: [],
      };
      maxSegmentId = Math.max(maxSegmentId, segment.segmentId);
      maxCreatedOrder = Math.max(maxCreatedOrder, segment.createdOrder);

      for (const rowSnapshot of segmentSnapshot.rows) {
        const row = restoreRowSnapshot(rowSnapshot, reserveMessageId);
        segment.rows.push(row);
        if (row.kind === "assistant-text" && row.pending) {
          segment.activeAssistantTextRowId = row.rowId;
        }
        maxCreatedOrder = Math.max(maxCreatedOrder, row.createdOrder);
        maxRowCounter = Math.max(maxRowCounter, rowCounterFromRowId(row.rowId));
      }

      restoreDisplacedOpening(segment.rows);
      turn.segments.push(segment);
    }

    turns.push(turn);
  }

  const lastTurn = turns[turns.length - 1];
  return {
    turns,
    nextTurnId: maxTurnId + 1,
    nextSegmentId: maxSegmentId + 1,
    nextCreatedOrder: maxCreatedOrder + 1,
    nextRowId: maxRowCounter + 1,
    activeTurnId: lastTurn?.turnId,
    activeSegmentId: lastRestorableActiveSegmentId(lastTurn),
  };
}

// A tool inserted ahead of an earlier, nonempty before-tools body indicates
// that the body's deferred thought was only split off at response completion.
// Leave genuine reasoning after progress text in place in all other rounds.
function restoreDisplacedOpening(rows: DesktopTimelineRow[]): void {
  const thought = rows.at(-1);
  if (thought?.kind !== "assistant-thinking" || thought.section !== "after-tools") return;
  const firstTool = rows.findIndex((row) => row.kind === "tool");
  if (firstTool < 0) return;
  const opening = rows.findIndex(
    (row, index) =>
      index > firstTool &&
      row.kind === "assistant-text" &&
      row.section === "before-tools" &&
      row.createdOrder < rows[firstTool]!.createdOrder &&
      row.content.trim(),
  );
  if (opening < 0) return;
  rows.pop();
  thought.section = "before-tools";
  const [body] = rows.splice(opening, 1);
  rows.splice(firstTool, 0, thought, body!);
}

export function finalizeHydratedSegments(turns: readonly DesktopTimelineTurn[]): void {
  for (const turn of turns) {
    for (const segment of turn.segments) {
      if (segment.kind !== "hydrated") {
        continue;
      }
      const hasPendingRow = segment.rows.some((row) => row.pending);
      segment.status = hasPendingRow ? "streaming" : "completed";
      if (!hasPendingRow) {
        segment.activeAssistantTextRowId = undefined;
      }
    }
  }
}

function turnHasInlineUserReplyEligibleContent(turn: DesktopTimelineTurn): boolean {
  return turn.segments.some((segment) =>
    segment.rows.some(
      (row) => row.kind === "tool" || isRenderableAssistantRow(row) || row.kind === "user",
    ),
  );
}

function restoreRowSnapshot(
  snapshot: DesktopTimelineRowSnapshot,
  reserveMessageId?: (messageId: number) => void,
): DesktopTimelineRow {
  reserveMessageId?.(snapshot.messageId);
  return {
    rowId: snapshot.rowId,
    messageId: snapshot.messageId,
    turnId: snapshot.turnId,
    ...(snapshot.segmentId !== undefined ? { segmentId: snapshot.segmentId } : {}),
    kind: snapshot.kind,
    ...(snapshot.section ? { section: snapshot.section } : {}),
    createdOrder: snapshot.createdOrder,
    ...(snapshot.startedAtMs !== undefined ? { startedAtMs: snapshot.startedAtMs } : {}),
    ...(snapshot.previousResponse ? { previousResponse: { ...snapshot.previousResponse } } : {}),
    content: snapshot.content,
    pending: snapshot.pending,
    ...(snapshot.canContinue ? { canContinue: true } : {}),
    ...(snapshot.localFileAttachments?.length
      ? { localFileAttachments: cloneLocalFileAttachments(snapshot.localFileAttachments) }
      : {}),
    ...spreadChipNavigateMeta(snapshot.chipNavigateMeta),
    ...spreadMessageSender(snapshot.sender),
    ...(snapshot.tool ? { tool: cloneTool(snapshot.tool) } : {}),
    ...(snapshot.aux ? { aux: cloneAux(snapshot.aux) } : {}),
  };
}

function lastRestorableActiveSegmentId(turn: DesktopTimelineTurn | undefined): number | undefined {
  if (!turn) {
    return undefined;
  }
  for (let index = turn.segments.length - 1; index >= 0; index -= 1) {
    const segment = turn.segments[index];
    if (segment.activeAssistantTextRowId || segment.status === "streaming") {
      return segment.segmentId;
    }
  }
  return turn.segments[turn.segments.length - 1]?.segmentId;
}

function resolveHydratedMessageTarget(
  message: ConversationMessageSnapshot,
  aux: MessageAuxSnapshot | undefined,
  segment: DesktopTimelineSegment,
): {
  kind: DesktopTimelineRowKind;
  section: DesktopTimelineRowSection;
  tool?: ToolBlockSnapshot;
} {
  if (message.tool) {
    return {
      kind: "tool",
      section: "tools",
      tool: cloneTool(message.tool),
    };
  }
  if (!message.content.trim() && aux?.thinking) {
    return {
      kind: "assistant-thinking",
      section: "before-tools",
    };
  }
  if (!message.content.trim() && aux?.compaction) {
    return {
      kind: "assistant-compaction",
      section: "before-tools",
    };
  }
  return {
    kind: "assistant-text",
    section: segmentHasToolRows(segment) ? "after-tools" : "before-tools",
  };
}

function shouldStartNewHydratedSegment(
  segment: DesktopTimelineSegment,
  section: DesktopTimelineRowSection,
  kind: DesktopTimelineRowKind,
): boolean {
  const lastRow = segment.rows[segment.rows.length - 1];
  if (!lastRow) {
    return false;
  }
  const lastSectionOrder = lastRow.section ? ROW_SECTION_ORDER[lastRow.section] : 0;
  const nextSectionOrder = ROW_SECTION_ORDER[section];
  if (nextSectionOrder < lastSectionOrder) {
    return true;
  }
  if (nextSectionOrder > lastSectionOrder) {
    return false;
  }
  const lastKindOrder = ROW_KIND_ORDER[lastRow.kind] ?? 99;
  const nextKindOrder = ROW_KIND_ORDER[kind] ?? 99;
  return nextKindOrder < lastKindOrder;
}
