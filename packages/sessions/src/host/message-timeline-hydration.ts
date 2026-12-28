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

export interface DesktopTimelineHydrationHost {
  readonly nextCreatedOrder: number;
  activeTurn(): DesktopTimelineTurn | undefined;
  ensureActiveTurn(): DesktopTimelineTurn;
  activeSegment(): DesktopTimelineSegment | undefined;
  createSegment(
    turn: DesktopTimelineTurn,
    kind: DesktopTimelineSegmentKind,
  ): DesktopTimelineSegment;
  beginUserTurn(
    content: string,
    input?: {
      messageId?: number;
      pending?: boolean;
      localFileAttachments?: ConversationLocalFileAttachmentSnapshot[];
      chipNavigateMeta?: ComposerChipNavigateMeta[];
      sender?: MessageSender;
    },
  ): ConversationMessageSnapshot;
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

export function hydrateMessage(
  host: DesktopTimelineHydrationHost,
  message: ConversationMessageSnapshot,
): void {
  if (message.role === "user") {
    const activeTurn = host.activeTurn();
    if (activeTurn?.userRow && turnHasInlineUserReplyEligibleContent(activeTurn)) {
      insertHydratedInlineUserReply(host, message);
      return;
    }
    host.beginUserTurn(message.content, {
      messageId: message.id,
      pending: message.pending,
      ...(message.localFileAttachments?.length
        ? { localFileAttachments: message.localFileAttachments }
        : {}),
      ...spreadChipNavigateMeta(message.chipNavigateMeta),
      ...spreadMessageSender(message.sender),
    });
    return;
  }

  const aux = normalizeMessageAuxSnapshot(message.aux);
  const turn = host.ensureActiveTurn();
  if (typeof message.turnCompletedAt === "string" && message.turnCompletedAt.trim()) {
    turn.completedAt = message.turnCompletedAt.trim();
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
        turnId: segment.turnId,
        segmentId: segment.segmentId,
        kind: target.kind,
        section: target.section,
        content: aux.compaction,
        pending: false,
        canContinue: message.canContinue,
        aux: { compaction: aux.compaction },
      }),
    );
    return;
  }

  const row = host.createRow({
    messageId: message.id,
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

function insertHydratedInlineUserReply(
  host: DesktopTimelineHydrationHost,
  message: ConversationMessageSnapshot,
): void {
  const turn = host.ensureActiveTurn();
  let targetSegment = host.activeSegment() ?? turn.segments[turn.segments.length - 1];
  if (!targetSegment) {
    targetSegment = host.createSegment(turn, "hydrated");
  }

  let insertAfterToolIndex = -1;
  for (let index = targetSegment.rows.length - 1; index >= 0; index -= 1) {
    if (targetSegment.rows[index]?.kind === "tool") {
      insertAfterToolIndex = index;
      break;
    }
  }

  const anchorRow =
    insertAfterToolIndex >= 0 ? targetSegment.rows[insertAfterToolIndex] : undefined;
  const insertOrder = anchorRow ? anchorRow.createdOrder + 1 : host.nextCreatedOrder;
  const row = host.createRow({
    messageId: message.id,
    turnId: targetSegment.turnId,
    segmentId: targetSegment.segmentId,
    kind: "user",
    section: anchorRow?.section ?? "after-tools",
    content: message.content,
    pending: message.pending,
    createdOrder: insertOrder,
    ...(message.localFileAttachments?.length
      ? { localFileAttachments: message.localFileAttachments }
      : {}),
    ...spreadChipNavigateMeta(message.chipNavigateMeta),
    ...spreadMessageSender(message.sender),
  });
  const physicalInsertAt =
    insertAfterToolIndex >= 0 ? insertAfterToolIndex + 1 : targetSegment.rows.length;
  targetSegment.rows.splice(physicalInsertAt, 0, row);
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
