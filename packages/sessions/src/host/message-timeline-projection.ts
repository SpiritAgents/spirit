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
import { normalizeMessageAuxSnapshot, normalizeToolBlockSnapshot } from "./message-ordering.js";

export type DesktopTimelineRowKind =
  | "user"
  | "assistant-text"
  | "assistant-thinking"
  | "assistant-compaction"
  | "tool"
  | "standalone-subagent-status";

export type DesktopTimelineSegmentKind = "initial" | "continuation" | "hydrated";
export type DesktopTimelineSegmentStatus = "streaming" | "completed" | "aborted";
export type DesktopTimelineRowSection = "before-tools" | "tools" | "after-tools";

export type DesktopThinkingSegmentPlacement = "before-next-tool" | "after-stream";

export interface DesktopTimelineRowSnapshot {
  rowId: string;
  messageId: number;
  turnId: number;
  segmentId?: number;
  kind: DesktopTimelineRowKind;
  section?: DesktopTimelineRowSection;
  createdOrder: number;
  content: string;
  pending: boolean;
  canContinue?: boolean;
  localFileAttachments?: ConversationLocalFileAttachmentSnapshot[];
  chipNavigateMeta?: ComposerChipNavigateMeta[];
  sender?: MessageSender;
  tool?: ToolBlockSnapshot;
  aux?: MessageAuxSnapshot;
}

export interface DesktopTimelineSegmentSnapshot {
  segmentId: number;
  turnId: number;
  kind: DesktopTimelineSegmentKind;
  status: DesktopTimelineSegmentStatus;
  createdOrder: number;
  rows: DesktopTimelineRowSnapshot[];
}

export interface DesktopTimelineTurnSnapshot {
  turnId: number;
  createdOrder: number;
  completedAt?: string;
  userRow?: DesktopTimelineRowSnapshot;
  segments: DesktopTimelineSegmentSnapshot[];
}

export interface DesktopTimelineRow extends DesktopTimelineRowSnapshot {}

export interface DesktopTimelineSegment {
  segmentId: number;
  turnId: number;
  kind: DesktopTimelineSegmentKind;
  status: DesktopTimelineSegmentStatus;
  createdOrder: number;
  rows: DesktopTimelineRow[];
  activeAssistantTextRowId?: string;
}

export interface DesktopTimelineTurn {
  turnId: number;
  createdOrder: number;
  completedAt?: string;
  userRow?: DesktopTimelineRow;
  segments: DesktopTimelineSegment[];
}

export const ROW_SECTION_ORDER: Record<DesktopTimelineRowSection, number> = {
  "before-tools": 0,
  tools: 1,
  "after-tools": 2,
};

export const ROW_KIND_ORDER: Record<DesktopTimelineRowKind, number> = {
  user: 0,
  "assistant-thinking": 1,
  "assistant-compaction": 2,
  "standalone-subagent-status": 3,
  "assistant-text": 4,
  tool: 5,
};

export function orderedTurns(
  turns: readonly DesktopTimelineTurn[],
): readonly DesktopTimelineTurn[] {
  for (let index = 1; index < turns.length; index += 1) {
    if (turns[index - 1]!.createdOrder > turns[index]!.createdOrder) {
      return [...turns].sort((left, right) => left.createdOrder - right.createdOrder);
    }
  }
  return turns;
}

export function orderedSegments(turn: DesktopTimelineTurn): readonly DesktopTimelineSegment[] {
  const { segments } = turn;
  for (let index = 1; index < segments.length; index += 1) {
    if (segments[index - 1]!.createdOrder > segments[index]!.createdOrder) {
      return [...segments].sort((left, right) => left.createdOrder - right.createdOrder);
    }
  }
  return segments;
}

export function orderedSegmentRows(segment: DesktopTimelineSegment): DesktopTimelineRow[] {
  // A background summary stays where it completed. Order the rows on each
  // side independently so late-finalized thinking keeps its section.
  const ordered: DesktopTimelineRow[] = [];
  let start = 0;
  for (const [index, row] of segment.rows.entries()) {
    if (row.kind !== "assistant-compaction" || row.section) continue;
    ordered.push(...orderRowSpan(segment.rows.slice(start, index)), row);
    start = index + 1;
  }
  const tail = orderRowSpan(segment.rows.slice(start));
  return start === 0 ? tail : ordered.concat(tail);
}

function orderRowSpan(rows: DesktopTimelineRow[]): DesktopTimelineRow[] {
  let hasPostToolAnswer = false;
  for (const row of rows) {
    if (row.kind === "assistant-text" && row.section === "after-tools" && row.content.trim()) {
      hasPostToolAnswer = true;
    }
    if (hasPostToolAnswer && (row.kind === "tool" || row.kind === "assistant-thinking"))
      return rows;
  }
  return rows.sort((left, right) => {
    const leftSection = left.section ? ROW_SECTION_ORDER[left.section] : 0;
    const rightSection = right.section ? ROW_SECTION_ORDER[right.section] : 0;
    if (leftSection !== rightSection) {
      return leftSection - rightSection;
    }
    if (left.section === "tools" && right.section === "tools") {
      return left.createdOrder - right.createdOrder;
    }
    const leftKind = ROW_KIND_ORDER[left.kind] ?? 99;
    const rightKind = ROW_KIND_ORDER[right.kind] ?? 99;
    return leftKind - rightKind || left.createdOrder - right.createdOrder;
  });
}

export function rowsForTurn(turn: DesktopTimelineTurn): DesktopTimelineRow[] {
  const rows: DesktopTimelineRow[] = [];
  if (turn.userRow) {
    rows.push(turn.userRow);
  }
  for (const segment of orderedSegments(turn)) {
    rows.push(...orderedSegmentRows(segment));
  }
  return rows;
}

export function allTimelineRows(turns: readonly DesktopTimelineTurn[]): DesktopTimelineRow[] {
  return orderedTurns(turns).flatMap((turn) => rowsForTurn(turn));
}

export function projectTurnMessages(turn: DesktopTimelineTurn): ConversationMessageSnapshot[] {
  const turnMessages: ConversationMessageSnapshot[] = [];
  if (turn.userRow) {
    turnMessages.push(rowToMessage(turn.userRow));
  }
  for (const segment of orderedSegments(turn)) {
    for (const row of orderedSegmentRows(segment)) {
      turnMessages.push(rowToMessage(row, turn.completedAt));
    }
  }
  return turnMessages;
}

export function projectTurnSnapshot(turn: DesktopTimelineTurn): DesktopTimelineTurnSnapshot {
  return {
    turnId: turn.turnId,
    createdOrder: turn.createdOrder,
    ...(turn.completedAt ? { completedAt: turn.completedAt } : {}),
    ...(turn.userRow ? { userRow: cloneRow(turn.userRow) } : {}),
    segments: orderedSegments(turn).map((segment) => ({
      segmentId: segment.segmentId,
      turnId: segment.turnId,
      kind: segment.kind,
      status: segment.status,
      createdOrder: segment.createdOrder,
      rows: orderedSegmentRows(segment).map(cloneRow),
    })),
  };
}

export function isStableTimelineToolCallId(toolCallId: string): boolean {
  return !toolCallId.startsWith("pending:") && !toolCallId.startsWith("tool:");
}

export function canReuseToolMessageAcrossTurns(tool: ToolBlockSnapshot | undefined): boolean {
  return (
    tool?.phase === "preview" || tool?.phase === "pending-approval" || tool?.phase === "running"
  );
}

export function segmentHasToolRows(segment: DesktopTimelineSegment): boolean {
  return segment.rows.some((row) => row.kind === "tool");
}

export function segmentAllToolsTerminal(segment: DesktopTimelineSegment): boolean {
  const toolRows = segment.rows.filter((row) => row.kind === "tool");
  if (toolRows.length === 0) {
    return false;
  }
  return toolRows.every((row) => {
    const phase = row.tool?.phase;
    return phase === "succeeded" || phase === "failed";
  });
}

export function segmentHasPostToolAssistantAnswer(segment: DesktopTimelineSegment): boolean {
  return segment.rows.some(
    (row) => row.kind === "assistant-text" && row.section === "after-tools" && row.content.trim(),
  );
}

/** Tool preview inserted before a still-pending before-tools row (pre-tool reasoning). */
function segmentHasPendingBeforeToolsRowAfterFirstTool(segment: DesktopTimelineSegment): boolean {
  const firstToolIndex = segment.rows.findIndex((row) => row.kind === "tool");
  if (firstToolIndex < 0) {
    return false;
  }
  return segment.rows.some(
    (row, index) =>
      index > firstToolIndex &&
      row.kind === "assistant-text" &&
      row.section === "before-tools" &&
      !row.content.trim(),
  );
}

export function resolveThinkingRowSection(
  segment: DesktopTimelineSegment,
  placement?: DesktopThinkingSegmentPlacement,
): DesktopTimelineRowSection {
  if (!segmentHasToolRows(segment)) {
    return "before-tools";
  }
  if (placement === "before-next-tool") {
    return segmentHasToolRows(segment) ? "tools" : "before-tools";
  }
  if (placement === "after-stream") {
    if (segmentHasPostToolAssistantAnswer(segment)) {
      return "after-tools";
    }
    if (segmentHasPendingBeforeToolsRowAfterFirstTool(segment)) {
      return "before-tools";
    }
    // Thinking mid-tool-turn (with no post-tool body yet) belongs in the tools segment, not after-tools (which would sort after all tool cards).
    return "tools";
  }
  return "before-tools";
}

export function hasRowAux(row: DesktopTimelineRow): boolean {
  return Boolean(normalizeMessageAuxSnapshot(row.aux));
}

export function isRenderableAssistantRow(row: DesktopTimelineRow): boolean {
  if (row.kind === "user" || row.pending) {
    return false;
  }
  return Boolean(
    row.kind === "tool" ||
    row.content.trim() ||
    row.aux?.thinking?.trim() ||
    row.aux?.compaction?.trim(),
  );
}

/** Matches `cloneRowForPersistence` in `chat-schema.ts` without cloning or allocating snapshots. */
export function isPersistableTimelineRow(row: DesktopTimelineRow): boolean {
  switch (row.kind) {
    case "assistant-text":
      if (row.aux?.turnErrorRetry !== undefined) {
        return false;
      }
      return typeof row.content === "string" && row.content.trim().length > 0;
    case "user":
      return (
        (typeof row.content === "string" && row.content.trim().length > 0) ||
        Boolean(row.localFileAttachments?.length)
      );
    case "assistant-thinking":
      return Boolean(row.aux?.thinking?.trim());
    case "assistant-compaction":
      return Boolean(row.aux?.compaction?.trim());
    case "tool":
      return Boolean(row.tool);
    case "standalone-subagent-status":
      return typeof row.content === "string" && row.content.trim().length > 0;
    default:
      return false;
  }
}

export function rowToMessage(
  row: DesktopTimelineRow,
  turnCompletedAt?: string,
): ConversationMessageSnapshot {
  if (row.kind === "user") {
    return {
      id: row.messageId,
      role: "user",
      content: row.content,
      pending: row.pending,
      ...(row.localFileAttachments?.length
        ? { localFileAttachments: cloneLocalFileAttachments(row.localFileAttachments) }
        : {}),
      ...spreadChipNavigateMeta(row.chipNavigateMeta),
      ...spreadMessageSender(row.sender),
      ...(row.canContinue ? { canContinue: true } : {}),
    };
  }

  const tool = row.tool ? cloneTool(row.tool) : undefined;
  const aux = normalizeMessageAuxSnapshot(row.aux);
  return {
    id: row.messageId,
    role: "assistant",
    content:
      row.kind === "assistant-thinking" || row.kind === "assistant-compaction" ? "" : row.content,
    ...(tool ? { tool } : {}),
    ...(aux ? { aux } : {}),
    pending: row.pending,
    ...(turnCompletedAt ? { turnCompletedAt } : {}),
    ...(row.canContinue ? { canContinue: true } : {}),
  };
}

export function cloneLocalFileAttachments(
  attachments: readonly ConversationLocalFileAttachmentSnapshot[],
): ConversationLocalFileAttachmentSnapshot[] {
  return attachments.map((attachment) => ({ ...attachment }));
}

function cloneRow(row: DesktopTimelineRow): DesktopTimelineRowSnapshot {
  return {
    ...row,
    ...(row.localFileAttachments?.length
      ? { localFileAttachments: cloneLocalFileAttachments(row.localFileAttachments) }
      : {}),
    ...spreadChipNavigateMeta(row.chipNavigateMeta),
    ...spreadMessageSender(row.sender),
    ...(row.tool ? { tool: cloneTool(row.tool) } : {}),
    ...(row.aux ? { aux: cloneAux(row.aux) } : {}),
  };
}

export function cloneTool(tool: ToolBlockSnapshot): ToolBlockSnapshot {
  const normalized = normalizeToolBlockSnapshot(tool) ?? tool;
  return {
    ...normalized,
    detailLines: [...normalized.detailLines],
    ...(normalized.imagePaths ? { imagePaths: [...normalized.imagePaths] } : {}),
    ...(normalized.videoPaths ? { videoPaths: [...normalized.videoPaths] } : {}),
  };
}

export function cloneAux(aux: MessageAuxSnapshot): MessageAuxSnapshot {
  return {
    ...(aux.thinking ? { thinking: aux.thinking } : {}),
    ...(aux.compaction ? { compaction: aux.compaction } : {}),
    ...(aux.turnError ? { turnError: true } : {}),
    ...(aux.turnErrorDetail ? { turnErrorDetail: { ...aux.turnErrorDetail } } : {}),
    ...(aux.turnErrorRetry ? { turnErrorRetry: { ...aux.turnErrorRetry } } : {}),
  };
}

export function rowCounterFromRowId(rowId: string): number {
  const match = /^row-(\d+)$/.exec(rowId);
  return match ? Number.parseInt(match[1], 10) : 0;
}
