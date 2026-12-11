import type {
  ConversationLocalFileAttachmentSnapshot,
  ConversationMessageSnapshot,
  MessageAuxSnapshot,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";
import type { ComposerChipNavigateMeta } from "@spiritagent/api/lib/composer-chip-navigate-meta";
import { spreadChipNavigateMeta } from "@spiritagent/api/lib/composer-chip-navigate-meta";
import { formatTurnErrorRetryProgress } from "../lib/conversation-turn-error-ui.js";
import {
  messageOrderDebugLevel,
  normalizeMessageAuxSnapshot,
  normalizeToolBlockSnapshot,
  stripRedundantThinkingFromMessageAux,
  stripThinkingFromAux,
  truncateOneLineForDebug,
} from "./message-ordering.js";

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

export interface DesktopMessageTimelineOptions {
  allocateMessageId: () => number;
  reserveMessageId?: (messageId: number) => void;
}

interface DesktopTimelineRow extends DesktopTimelineRowSnapshot {}

interface DesktopTimelineSegment {
  segmentId: number;
  turnId: number;
  kind: DesktopTimelineSegmentKind;
  status: DesktopTimelineSegmentStatus;
  createdOrder: number;
  rows: DesktopTimelineRow[];
  activeAssistantTextRowId?: string;
}

interface DesktopTimelineTurn {
  turnId: number;
  createdOrder: number;
  completedAt?: string;
  userRow?: DesktopTimelineRow;
  segments: DesktopTimelineSegment[];
}

const ROW_SECTION_ORDER: Record<DesktopTimelineRowSection, number> = {
  "before-tools": 0,
  tools: 1,
  "after-tools": 2,
};

const ROW_KIND_ORDER: Record<DesktopTimelineRowKind, number> = {
  user: 0,
  "assistant-thinking": 1,
  "assistant-compaction": 2,
  "standalone-subagent-status": 3,
  "assistant-text": 4,
  tool: 5,
};

export class DesktopMessageTimeline {
  private turns: DesktopTimelineTurn[] = [];
  private nextTurnId = 1;
  private nextSegmentId = 1;
  private nextRowId = 1;
  private nextCreatedOrder = 1;
  private activeTurnId: number | undefined;
  private activeSegmentId: number | undefined;
  private lastSegmentRowsLogSignature: string | undefined;
  private pendingSegmentRowsLogMsByKey = new Map<string, number>();
  /** Structural revision: incremented at the start of every public mutator; the toMessages projection is cached by revision. */
  private revisionCounter = 1;
  private toMessagesCache:
    | { revision: number; messages: ConversationMessageSnapshot[] }
    | undefined;
  /** Per-turn projection caches preserving structural sharing across streaming ticks for settled turns. */
  private turnMessagesCache = new WeakMap<DesktopTimelineTurn, ConversationMessageSnapshot[]>();
  private turnSnapshotCache = new WeakMap<DesktopTimelineTurn, DesktopTimelineTurnSnapshot>();
  private turnErrorRetryRowId: string | undefined;

  constructor(private readonly options: DesktopMessageTimelineOptions) {}

  static fromMessages(
    messages: ConversationMessageSnapshot[],
    options: DesktopMessageTimelineOptions,
  ): DesktopMessageTimeline {
    const timeline = new DesktopMessageTimeline(options);
    for (const message of messages) {
      timeline.hydrateMessage(message);
    }
    timeline.finalizeHydratedSegments();
    return timeline;
  }

  static fromSnapshot(
    snapshot: DesktopTimelineTurnSnapshot[],
    options: DesktopMessageTimelineOptions,
  ): DesktopMessageTimeline {
    const timeline = new DesktopMessageTimeline(options);
    timeline.hydrateSnapshot(snapshot);
    return timeline;
  }

  snapshot(): DesktopTimelineTurnSnapshot[] {
    return this.turns.map((turn) => {
      const cached = this.turnSnapshotCache.get(turn);
      if (cached) {
        return cached;
      }
      const next: DesktopTimelineTurnSnapshot = {
        turnId: turn.turnId,
        createdOrder: turn.createdOrder,
        ...(turn.completedAt ? { completedAt: turn.completedAt } : {}),
        ...(turn.userRow ? { userRow: cloneRow(turn.userRow) } : {}),
        segments: this.orderedSegments(turn).map((segment) => ({
          segmentId: segment.segmentId,
          turnId: segment.turnId,
          kind: segment.kind,
          status: segment.status,
          createdOrder: segment.createdOrder,
          rows: this.orderedSegmentRows(segment).map(cloneRow),
        })),
      };
      this.turnSnapshotCache.set(turn, next);
      return next;
    });
  }

  /** Current structural revision; bumped by every public mutator. */
  revision(): number {
    return this.revisionCounter;
  }

  /** Must be called at the start of any mutator that can affect arbitrary turns. */
  private markMutated(): void {
    this.revisionCounter += 1;
    this.turnMessagesCache = new WeakMap();
    this.turnSnapshotCache = new WeakMap();
  }

  /** Invalidates only the specified turn's cached projections so settled turns preserve object identity. */
  private markTurnMutated(turn: DesktopTimelineTurn | undefined): void {
    if (!turn) {
      this.markMutated();
      return;
    }
    this.revisionCounter += 1;
    this.turnMessagesCache.delete(turn);
    this.turnSnapshotCache.delete(turn);
  }

  private turnById(turnId: number): DesktopTimelineTurn | undefined {
    return this.turns.find((candidate) => candidate.turnId === turnId);
  }

  toMessages(): ConversationMessageSnapshot[] {
    if (this.toMessagesCache?.revision === this.revisionCounter) {
      // Return a shallow copy: callers push/pop on the array must not pollute the cache; message objects are still shared
      return [...this.toMessagesCache.messages];
    }
    const messages: ConversationMessageSnapshot[] = [];
    for (const turn of this.orderedTurns()) {
      let turnMessages = this.turnMessagesCache.get(turn);
      if (!turnMessages) {
        turnMessages = [];
        if (turn.userRow) {
          turnMessages.push(rowToMessage(turn.userRow));
        }
        for (const segment of this.orderedSegments(turn)) {
          for (const row of this.orderedSegmentRows(segment)) {
            turnMessages.push(rowToMessage(row, turn.completedAt));
          }
        }
        this.turnMessagesCache.set(turn, turnMessages);
      }
      for (const message of turnMessages) {
        messages.push(message);
      }
    }
    this.toMessagesCache = { revision: this.revisionCounter, messages };
    return [...messages];
  }

  beginUserTurn(
    content: string,
    input: {
      messageId?: number;
      pending?: boolean;
      localFileAttachments?: ConversationLocalFileAttachmentSnapshot[];
      chipNavigateMeta?: ComposerChipNavigateMeta[];
    } = {},
  ): ConversationMessageSnapshot {
    this.clearContinuationMarkers();
    this.revisionCounter += 1;
    const turn: DesktopTimelineTurn = {
      turnId: this.nextTurnId++,
      createdOrder: this.nextCreatedOrder++,
      segments: [],
    };
    const row = this.createRow({
      messageId: input.messageId,
      turnId: turn.turnId,
      kind: "user",
      content,
      pending: input.pending ?? false,
      ...(input.localFileAttachments?.length
        ? { localFileAttachments: cloneLocalFileAttachments(input.localFileAttachments) }
        : {}),
      ...spreadChipNavigateMeta(input.chipNavigateMeta),
    });
    turn.userRow = row;
    this.turns.push(turn);
    this.activeTurnId = turn.turnId;
    this.activeSegmentId = undefined;
    return rowToMessage(row);
  }

  beginAssistantSegment(kind: DesktopTimelineSegmentKind = "initial"): ConversationMessageSnapshot {
    const prior = this.activeSegment();
    if (prior?.status === "streaming") {
      this.completeActiveAssistantSegment();
    }
    const turn = this.ensureActiveTurn();
    this.markTurnMutated(turn);
    if (kind === "continuation") {
      delete turn.completedAt;
    }
    const segment = this.createSegment(turn, kind);
    const row = this.createAssistantTextRow(segment, "before-tools", true);
    segment.activeAssistantTextRowId = row.rowId;
    this.activeSegmentId = segment.segmentId;
    return rowToMessage(row);
  }

  setAssistantTextContent(messageId: number, content: string): boolean {
    for (const turn of this.turns) {
      for (const segment of turn.segments) {
        for (const row of segment.rows) {
          if (row.messageId !== messageId || row.kind !== "assistant-text") {
            continue;
          }
          row.content = content;
          row.pending = false;
          this.markTurnMutated(turn);
          return true;
        }
      }
    }
    return false;
  }

  appendAssistantTextChunk(chunk: string): ConversationMessageSnapshot {
    const segment = this.ensureActiveSegment();
    this.markTurnMutated(this.turnById(segment.turnId));
    const hasTools = segmentHasToolRows(segment);
    if (hasTools) {
      const existingAfterToolsText = segment.rows.some(
        (candidate) =>
          candidate.kind === "assistant-text" &&
          candidate.section === "after-tools" &&
          candidate.content.trim(),
      );
      if (!existingAfterToolsText) {
        this.settlePendingThinkingBeforeAssistantText(segment);
      }
    }
    // Tool-less: do not split the after-stream thinking into its own row; keep the thinking aux and body
    // on the same assistant row so the UI can transition from expanded to collapsed within one AnimatedCollapse instance.
    const row = hasTools
      ? this.ensureStreamingAssistantTextRowAfterTools(segment)
      : this.ensureActiveAssistantTextRow("text");
    row.content += chunk;
    row.pending = true;
    return rowToMessage(row);
  }

  replaceAssistantText(text: string): ConversationMessageSnapshot {
    const segment = this.ensureActiveSegment();
    this.markTurnMutated(this.turnById(segment.turnId));
    const row = segmentHasToolRows(segment)
      ? this.ensureStreamingAssistantTextRowAfterTools(segment)
      : this.ensureActiveAssistantTextRow("text");
    row.content = text;
    row.pending = true;
    return rowToMessage(row);
  }

  updatePendingAssistantAux(
    kind: "thinking" | "compacting",
    text: string,
  ): ConversationMessageSnapshot {
    const segment = this.ensureActiveSegment();
    this.markTurnMutated(this.turnById(segment.turnId));
    const row = this.ensureActiveAssistantTextRow("aux");
    const normalized = text.trim();
    const aux = {
      ...(row.aux?.thinking ? { thinking: row.aux.thinking } : {}),
      ...(row.aux?.compaction ? { compaction: row.aux.compaction } : {}),
      ...(row.aux?.finishTaskNotice ? { finishTaskNotice: row.aux.finishTaskNotice } : {}),
      ...(kind === "thinking" && normalized ? { thinking: text } : {}),
      ...(kind === "compacting" && normalized ? { compaction: text } : {}),
    } satisfies MessageAuxSnapshot;
    if (!normalized) {
      if (kind === "thinking") {
        delete aux.thinking;
      } else {
        delete aux.compaction;
      }
    }
    const nextAux = normalizeMessageAuxSnapshot(aux);
    if (nextAux) {
      row.aux = nextAux;
    } else {
      delete row.aux;
    }
    if (kind === "thinking") {
      this.pruneEmptyAssistantTextRows(segment);
    }
    this.logSegmentRows(`update-pending-${kind}`, segment);
    return rowToMessage(row);
  }

  /**
   * Returns unfinalized pending aux (thinking/compaction) from the active assistant row,
   * dropping thinking if a standalone thinking row already exists in the active turn.
   */
  takeLatestPendingAux(): MessageAuxSnapshot | undefined {
    const segment = this.activeSegment();
    const row = segment ? this.activeAssistantTextRow(segment) : undefined;
    const current = normalizeMessageAuxSnapshot(row?.aux);
    if (!current) {
      return undefined;
    }
    if (current.thinking && this.activeTurnHasStandaloneThinkingRow()) {
      return stripThinkingFromAux(current);
    }
    return current;
  }

  findToolSnapshot(toolCallId: string | undefined): ToolBlockSnapshot | undefined {
    if (!toolCallId) {
      return undefined;
    }
    const row = this.findToolRow(toolCallId);
    return row?.tool ? cloneTool(row.tool) : undefined;
  }

  private activeTurnHasStandaloneThinkingRow(): boolean {
    const turn = this.activeTurn();
    if (!turn) {
      return false;
    }
    return turn.segments.some((segment) =>
      segment.rows.some((row) => row.kind === "assistant-thinking" && row.content.trim()),
    );
  }

  hasFinalizedAuxInActiveSegment(kind: "thinking" | "compacting", text: string): boolean {
    const segment = this.activeSegment();
    const normalized = text.trim();
    if (!segment || !normalized) {
      return false;
    }
    return segment.rows.some((row) => {
      if (kind === "thinking") {
        return row.kind === "assistant-thinking" && row.content.trim() === normalized;
      }
      return row.kind === "assistant-compaction" && row.content.trim() === normalized;
    });
  }

  hasPendingThinkingAuxInActiveSegment(text: string): boolean {
    const segment = this.activeSegment();
    const normalized = text.trim();
    if (!segment || !normalized) {
      return false;
    }
    return segment.rows.some(
      (row) =>
        row.kind === "assistant-text" && row.pending && row.aux?.thinking?.trim() === normalized,
    );
  }

  finalizeThinkingSegment(
    text: string,
    placement?: DesktopThinkingSegmentPlacement,
  ): ConversationMessageSnapshot | undefined {
    if (!text.trim()) {
      return undefined;
    }
    this.markMutated();
    const segment = this.ensureActiveSegment();
    if (this.hasFinalizedAuxInActiveSegment("thinking", text)) {
      this.stripSegmentAuxKind(segment, "thinking", text);
      this.pruneEmptyAssistantTextRows(segment);
      return undefined;
    }
    const section = resolveThinkingRowSection(segment, placement);
    this.stripSegmentAuxKind(segment, "thinking", text);
    this.pruneEmptyAssistantTextRows(segment);
    const row = this.createRow({
      turnId: segment.turnId,
      segmentId: segment.segmentId,
      kind: "assistant-thinking",
      section,
      content: text,
      pending: false,
      aux: { thinking: text },
    });
    this.insertFinalizedThinkingRow(segment, row, placement);
    this.logSegmentRows("finalize-thinking", segment);
    return rowToMessage(row);
  }

  private insertFinalizedThinkingRow(
    segment: DesktopTimelineSegment,
    row: DesktopTimelineRow,
    placement?: DesktopThinkingSegmentPlacement,
  ): void {
    const insertAfterTools =
      placement === "before-next-tool" ||
      (placement === "after-stream" &&
        segmentHasToolRows(segment) &&
        !segmentHasPostToolAssistantAnswer(segment));
    if (!insertAfterTools) {
      segment.rows.push(row);
      return;
    }
    let lastToolIndex = -1;
    for (let index = 0; index < segment.rows.length; index += 1) {
      if (segment.rows[index]?.kind === "tool") {
        lastToolIndex = index;
      }
    }
    if (lastToolIndex >= 0) {
      segment.rows.splice(lastToolIndex + 1, 0, row);
      return;
    }
    segment.rows.push(row);
  }

  /** Whether the active segment already has tool rows (used to decide thinking-row placement). */
  activeSegmentHasToolRows(): boolean {
    const segment = this.activeSegment();
    return segment ? segmentHasToolRows(segment) : false;
  }

  /** Any segment in the active turn already has tool rows (continuation segments included). */
  activeTurnHasToolRows(): boolean {
    const turn = this.activeTurn();
    if (!turn) {
      return false;
    }
    return turn.segments.some((segment) => segmentHasToolRows(segment));
  }

  /** Active segment already has pre-tool assistant body (do not defer after-stream thinking to aux). */
  activeSegmentHasPreToolAssistantBody(): boolean {
    const segment = this.activeSegment();
    if (!segment) {
      return false;
    }
    return segment.rows.some(
      (row) => row.kind === "assistant-text" && row.section !== "after-tools" && row.content.trim(),
    );
  }

  finalizeCompactionSegment(text: string): ConversationMessageSnapshot | undefined {
    if (!text.trim()) {
      return undefined;
    }
    this.markMutated();
    const segment = this.ensureActiveSegment();
    this.stripSegmentAuxKind(segment, "compaction", text);
    const row = this.createRow({
      turnId: segment.turnId,
      segmentId: segment.segmentId,
      kind: "assistant-compaction",
      section: resolveThinkingRowSection(segment, "after-stream"),
      content: text,
      pending: false,
      aux: { compaction: text },
    });
    segment.rows.push(row);
    return rowToMessage(row);
  }

  upsertToolMessage(toolCallId: string, tool: ToolBlockSnapshot): ConversationMessageSnapshot {
    const existing = this.findToolRow(toolCallId);
    if (existing) {
      this.markTurnMutated(this.turnById(existing.turnId));
      // The parent link is fixed when the row is created; later lifecycle snapshots (approval,
      // completion) are rebuilt from runtime events that do not repeat it.
      const parentToolCallId = existing.tool?.parentToolCallId;
      const normalizedTool = cloneTool(parentToolCallId ? { ...tool, parentToolCallId } : tool);
      existing.tool = normalizedTool;
      existing.content = "";
      existing.pending = false;
      const segment =
        existing.segmentId !== undefined
          ? this.activeTurn()?.segments.find(
              (candidate) => candidate.segmentId === existing.segmentId,
            )
          : undefined;
      if (segment) {
        this.logSegmentRows(`upsert-tool-${normalizedTool.phase}`, segment);
      }
      return rowToMessage(existing);
    }

    const normalizedTool = cloneTool(tool);
    if (normalizedTool.parentToolCallId) {
      const childRow = this.insertChildToolRow(normalizedTool.parentToolCallId, normalizedTool);
      if (childRow) {
        this.markTurnMutated(this.turnById(childRow.turnId));
        return rowToMessage(childRow);
      }
    }

    // A completion notice arrives after the original tool/response, not inside its tool batch.
    if (tool.taskNotification) {
      this.completeActiveAssistantSegment();
      this.createSegment(this.ensureActiveTurn(), "initial");
    }
    const segment = this.ensureActiveSegment();
    this.markTurnMutated(this.turnById(segment.turnId));
    const activeText = this.activeAssistantTextRow(segment);
    if (activeText?.content.trim()) {
      activeText.pending = false;
    }
    if (normalizedTool.phase === "preview" || normalizedTool.phase === "running") {
      this.clearPrematureAfterToolsThinkingPlaceholder(segment);
    }
    const row = this.createRow({
      turnId: segment.turnId,
      segmentId: segment.segmentId,
      kind: "tool",
      section: "tools",
      content: "",
      pending: false,
      tool: normalizedTool,
    });
    const insertBeforeActiveText =
      (normalizedTool.phase === "preview" || normalizedTool.phase === "running") &&
      Boolean(activeText?.pending || activeText?.aux?.thinking?.trim());
    if (insertBeforeActiveText && activeText) {
      const activeIndex = segment.rows.findIndex(
        (candidate) => candidate.rowId === activeText.rowId,
      );
      if (activeIndex >= 0) {
        segment.rows.splice(activeIndex, 0, row);
      } else {
        segment.rows.push(row);
      }
    } else {
      segment.rows.push(row);
    }
    this.logSegmentRows(`upsert-tool-${normalizedTool.phase}`, segment);
    return rowToMessage(row);
  }

  removeToolMessage(toolCallId: string): boolean {
    this.markMutated();
    for (const segment of this.orderedTurns().flatMap((turn) => this.orderedSegments(turn))) {
      const index = segment.rows.findIndex(
        (row) => row.kind === "tool" && row.tool?.toolCallId === toolCallId,
      );
      if (index >= 0) {
        segment.rows.splice(index, 1);
        return true;
      }
    }
    return false;
  }

  /** Inline user reply during an in-flight turn (approval guidance). Keeps the active turn unchanged. */
  insertApprovalGuidanceUserReply(
    content: string,
    afterToolCallId?: string,
    messageId?: number,
  ): ConversationMessageSnapshot | undefined {
    const trimmed = content.trim();
    if (!trimmed) {
      return undefined;
    }
    this.markMutated();

    let targetSegment: DesktopTimelineSegment | undefined;
    let insertAfterToolIndex = -1;

    if (afterToolCallId) {
      for (const turn of this.orderedTurns()) {
        for (const segment of this.orderedSegments(turn)) {
          const toolIndex = segment.rows.findIndex(
            (row) => row.kind === "tool" && row.tool?.toolCallId === afterToolCallId,
          );
          if (toolIndex >= 0) {
            targetSegment = segment;
            insertAfterToolIndex = toolIndex;
            break;
          }
        }
        if (targetSegment) {
          break;
        }
      }
    }

    if (!targetSegment) {
      const turn = this.activeTurn() ?? this.turns[this.turns.length - 1];
      if (!turn) {
        return undefined;
      }
      targetSegment = this.activeSegment() ?? turn.segments[turn.segments.length - 1];
      if (!targetSegment) {
        targetSegment = this.createSegment(turn, "hydrated");
      }
      for (let index = targetSegment.rows.length - 1; index >= 0; index -= 1) {
        if (targetSegment.rows[index]?.kind === "tool") {
          insertAfterToolIndex = index;
          break;
        }
      }
    }

    if (!targetSegment) {
      return undefined;
    }

    const anchorToolIndex =
      insertAfterToolIndex >= 0
        ? insertAfterToolIndex
        : targetSegment.rows.findIndex((row) => row.kind === "tool");
    const anchorRow = anchorToolIndex >= 0 ? targetSegment.rows[anchorToolIndex] : undefined;
    const insertOrder = anchorRow ? anchorRow.createdOrder + 1 : this.nextCreatedOrder;
    const row = this.createRow({
      messageId,
      turnId: targetSegment.turnId,
      segmentId: targetSegment.segmentId,
      kind: "user",
      section: anchorRow?.section ?? "after-tools",
      content: trimmed,
      pending: false,
      createdOrder: insertOrder,
    });
    const physicalInsertAt = anchorToolIndex >= 0 ? anchorToolIndex + 1 : targetSegment.rows.length;
    targetSegment.rows.splice(physicalInsertAt, 0, row);
    return rowToMessage(row);
  }

  insertAssistantPrefix(content: string): ConversationMessageSnapshot | undefined {
    if (!content.trim()) {
      return undefined;
    }
    this.markMutated();
    const segment = this.ensureActiveSegment();
    const existing = segment.rows.find(
      (row) =>
        row.kind === "assistant-text" &&
        row.section === "before-tools" &&
        row.content.trim() === content.trim(),
    );
    if (existing) {
      existing.pending = false;
      return rowToMessage(existing);
    }

    const activeText = this.activeAssistantTextRow(segment);
    if (
      activeText &&
      activeText.section === "before-tools" &&
      !activeText.content.trim() &&
      !normalizeMessageAuxSnapshot(activeText.aux)
    ) {
      activeText.content = content;
      activeText.pending = false;
      segment.activeAssistantTextRowId = undefined;
      return rowToMessage(activeText);
    }

    const row = this.createAssistantTextRow(segment, "before-tools", false);
    row.content = content;
    return rowToMessage(row);
  }

  materializeCompletedAssistantText(
    content: string,
    aux?: MessageAuxSnapshot,
  ): ConversationMessageSnapshot | undefined {
    if (!content.trim() && !normalizeMessageAuxSnapshot(aux)) {
      return undefined;
    }
    this.markMutated();
    const segment = this.ensureActiveSegment();
    let row = this.activeAssistantTextRow(segment);
    let materializeContent = content;
    let normalizedContent = content.trim();
    // Streaming already wrote the pre-tool preamble to before-tools; the turn-completion assistantText is often "preamble + answer".
    // Materializing the whole thing again into after-tools would stack a duplicated body on top of before-tools.
    if (segmentHasToolRows(segment)) {
      const beforeRow = this.findLastBeforeToolsAssistantTextRow(segment);
      const beforeText = beforeRow?.content.trim() ?? "";
      if (beforeRow && beforeText && normalizedContent.startsWith(beforeText)) {
        const suffix = normalizedContent.slice(beforeText.length).replace(/^\s+/, "");
        if (!suffix) {
          beforeRow.pending = false;
          const nextAux = normalizeMessageAuxSnapshot(aux);
          if (nextAux) {
            beforeRow.aux = nextAux;
          }
          segment.status = "completed";
          segment.activeAssistantTextRowId = undefined;
          this.logCompletedAssistantMaterialization(segment, beforeRow, true, beforeRow.content);
          this.logSegmentRows("complete-text", segment);
          return rowToMessage(beforeRow);
        }
        materializeContent = suffix;
        normalizedContent = suffix;
      }
    }
    if (!row) {
      row = this.findReusableCompletedAssistantTextRow(segment, normalizedContent);
    }
    // completeActiveAssistantSegment clears active; prefer reusing the existing after-tools row to avoid inserting another merged-full-text row.
    if (!row && segmentHasToolRows(segment)) {
      row = this.findAfterToolsAssistantTextRow(segment, { afterLastTool: true });
    }
    if (
      row &&
      row.content.trim() &&
      row.content.trim() !== normalizedContent &&
      row.section === "before-tools" &&
      segmentHasToolRows(segment)
    ) {
      row.pending = false;
      row = undefined;
    }
    const reused = row !== undefined;
    if (!row) {
      row = this.createAssistantTextRow(
        segment,
        segmentHasToolRows(segment) ? "after-tools" : "before-tools",
        false,
      );
    }

    row.content = materializeContent;
    row.pending = false;
    const nextAux = normalizeMessageAuxSnapshot(aux);
    if (nextAux) {
      row.aux = nextAux;
    } else {
      delete row.aux;
    }
    segment.status = "completed";
    segment.activeAssistantTextRowId = undefined;
    this.logCompletedAssistantMaterialization(segment, row, reused, materializeContent);
    this.logSegmentRows("complete-text", segment);
    return rowToMessage(row);
  }

  upsertTurnErrorRetryMessage(
    retry: NonNullable<MessageAuxSnapshot["turnErrorRetry"]>,
  ): ConversationMessageSnapshot | undefined {
    this.markMutated();
    const segment = this.ensureActiveSegment();
    const aux = normalizeMessageAuxSnapshot({
      turnError: true,
      turnErrorRetry: retry,
    });
    const content = formatTurnErrorRetryProgress(retry);
    let row = this.turnErrorRetryRowId
      ? segment.rows.find((candidate) => candidate.rowId === this.turnErrorRetryRowId)
      : undefined;
    if (!row) {
      row = this.createAssistantTextRow(
        segment,
        segmentHasToolRows(segment) ? "after-tools" : "before-tools",
        false,
      );
      this.turnErrorRetryRowId = row.rowId;
    }
    row.content = content;
    row.pending = false;
    row.aux = aux;
    return rowToMessage(row);
  }

  removeTurnErrorRetryMessage(): void {
    if (!this.turnErrorRetryRowId) {
      return;
    }
    this.markMutated();
    const segment = this.activeSegment();
    if (!segment) {
      this.turnErrorRetryRowId = undefined;
      return;
    }
    segment.rows = segment.rows.filter((row) => row.rowId !== this.turnErrorRetryRowId);
    this.turnErrorRetryRowId = undefined;
  }

  materializeTurnErrorFailureMessage(
    content: string,
    aux?: MessageAuxSnapshot,
  ): ConversationMessageSnapshot | undefined {
    if (!content.trim() && !normalizeMessageAuxSnapshot(aux)) {
      return undefined;
    }
    this.markMutated();
    const segment = this.ensureActiveSegment();
    const retryRowId = this.turnErrorRetryRowId;
    let row = retryRowId
      ? segment.rows.find((candidate) => candidate.rowId === retryRowId)
      : undefined;
    if (!row) {
      return this.materializeCompletedAssistantText(content, aux);
    }

    row.content = content;
    row.pending = false;
    const nextAux = normalizeMessageAuxSnapshot(aux);
    if (nextAux) {
      row.aux = nextAux;
    } else {
      delete row.aux;
    }
    this.turnErrorRetryRowId = undefined;
    segment.status = "completed";
    segment.activeAssistantTextRowId = undefined;
    this.logCompletedAssistantMaterialization(segment, row, true, content);
    this.logSegmentRows("complete-text", segment);
    return rowToMessage(row);
  }

  materializeFinishTaskNotice(
    notice: string,
    completionText: string,
  ): ConversationMessageSnapshot | undefined {
    const normalizedNotice = notice.trim();
    if (!normalizedNotice) {
      return undefined;
    }

    this.markMutated();
    const segment = this.activeSegment() ?? this.lastSegmentOfActiveTurn();
    if (!segment) {
      return undefined;
    }

    const normalizedCompletion = completionText.trim();
    const hasTools = segmentHasToolRows(segment);
    let target: DesktopTimelineRow | undefined;
    if (hasTools) {
      target = this.findAfterToolsAssistantTextRow(segment, { afterLastTool: true });
      if (target && normalizedCompletion && target.content.trim() === normalizedCompletion) {
        target.content = "";
      }
    } else {
      target = this.findAssistantTextRowWithContent(segment, normalizedCompletion);
      if (target) {
        target.content = "";
      } else {
        target = this.findLastAssistantTextRow(segment);
      }
    }
    if (!target) {
      target = this.createAssistantTextRow(
        segment,
        hasTools ? "after-tools" : "before-tools",
        false,
      );
    }

    const normalizedAux = normalizeMessageAuxSnapshot({
      ...(target.aux?.thinking ? { thinking: target.aux.thinking } : {}),
      ...(target.aux?.compaction ? { compaction: target.aux.compaction } : {}),
      finishTaskNotice: normalizedNotice,
    });

    target.pending = false;
    target.aux = normalizedAux;
    segment.status = "completed";
    segment.activeAssistantTextRowId = undefined;
    this.logCompletedAssistantMaterialization(segment, target, true, "");
    this.logSegmentRows("finish-task-notice", segment);
    return rowToMessage(target);
  }

  completeActiveAssistantSegment(): void {
    this.markMutated();
    const segment = this.activeSegment();
    if (!segment) {
      return;
    }
    const row = this.activeAssistantTextRow(segment);
    if (row) {
      row.pending = false;
      const nextAux = stripRedundantThinkingFromMessageAux(row.content, row.aux);
      if (nextAux) {
        row.aux = nextAux;
      } else {
        delete row.aux;
      }
    }
    segment.status = "completed";
    segment.activeAssistantTextRowId = undefined;
  }

  abortActiveAssistantSegment(): void {
    this.markMutated();
    const segment = this.activeSegment();
    if (!segment) {
      return;
    }
    const row = this.activeAssistantTextRow(segment);
    if (row) {
      row.pending = false;
    }
    segment.status = "aborted";
    segment.activeAssistantTextRowId = undefined;
  }

  markActiveTurnCompleted(completedAt: string = new Date().toISOString()): void {
    const turn = this.activeTurn();
    const trimmed = completedAt.trim();
    if (!turn || !trimmed) {
      return;
    }
    this.markTurnMutated(turn);
    turn.completedAt = trimmed;
  }

  removePendingAssistantText(): void {
    this.markMutated();
    const segment = this.activeSegment();
    if (!segment) {
      return;
    }
    const row = this.activeAssistantTextRow(segment);
    if (!row) {
      return;
    }
    if (!row.content.trim() && !normalizeMessageAuxSnapshot(row.aux)) {
      segment.rows = segment.rows.filter((candidate) => candidate.rowId !== row.rowId);
    } else {
      row.pending = false;
    }
    segment.activeAssistantTextRowId = undefined;
  }

  /**
   * Gateway provider-search resume: between remove-pending and the next thinking-chunk,
   * pre-seed an after-tools pending row for the Thinking placeholder UI to attach to.
   */
  ensureAfterToolsThinkingPlaceholderRow(): ConversationMessageSnapshot | undefined {
    this.markMutated();
    const segment = this.activeSegment();
    if (!segment || !segmentHasToolRows(segment) || !segmentAllToolsTerminal(segment)) {
      return undefined;
    }
    this.removeStaleBeforeToolsEmptyPendingRows(segment);
    const existing = this.findAfterToolsAssistantTextRow(segment, { afterLastTool: true });
    if (existing) {
      if (!existing.content.trim() && !hasRowAux(existing)) {
        existing.pending = true;
        segment.activeAssistantTextRowId = existing.rowId;
        return rowToMessage(existing);
      }
      return rowToMessage(existing);
    }
    const row = this.createAssistantTextRow(segment, "after-tools", true);
    segment.activeAssistantTextRowId = row.rowId;
    return rowToMessage(row);
  }

  clearContinuationMarkers(): void {
    let anyChanged = false;
    for (const turn of this.turns) {
      let turnChanged = false;
      if (turn.userRow?.canContinue) {
        delete turn.userRow.canContinue;
        turnChanged = true;
      }
      for (const segment of turn.segments) {
        for (const row of segment.rows) {
          if (row.canContinue) {
            delete row.canContinue;
            turnChanged = true;
          }
        }
      }
      if (turnChanged) {
        anyChanged = true;
        this.turnMessagesCache.delete(turn);
        this.turnSnapshotCache.delete(turn);
      }
    }
    if (anyChanged) {
      this.revisionCounter += 1;
    }
  }

  markRowContinuable(messageId: number): boolean {
    this.clearContinuationMarkers();
    for (const turn of this.turns) {
      for (const row of this.rowsForTurn(turn)) {
        if (row.messageId !== messageId) {
          continue;
        }
        if (!isRenderableAssistantRow(row)) {
          return false;
        }
        row.canContinue = true;
        this.markTurnMutated(turn);
        return true;
      }
    }
    return false;
  }

  markLatestRenderableAssistantRowContinuableInActiveTurn():
    | ConversationMessageSnapshot
    | undefined {
    const turn = this.activeTurn();
    if (!turn) {
      return undefined;
    }
    return this.markLatestRenderableAssistantRowContinuableFromRows(this.rowsForTurn(turn));
  }

  markLatestRenderableAssistantRowContinuable(
    input: { content?: string } = {},
  ): ConversationMessageSnapshot | undefined {
    return this.markLatestRenderableAssistantRowContinuableFromRows(this.allRows(), input);
  }

  private markLatestRenderableAssistantRowContinuableFromRows(
    rows: DesktopTimelineRow[],
    input: { content?: string } = {},
  ): ConversationMessageSnapshot | undefined {
    this.clearContinuationMarkers();
    // clearContinuationMarkers already called markMutated; this method only appends the row.canContinue marker
    const normalized = input.content?.trim() ?? "";
    const candidates = rows.filter((row) => {
      if (!isRenderableAssistantRow(row)) {
        return false;
      }
      if (!normalized) {
        return true;
      }
      return row.kind === "assistant-text" && row.content.trim() === normalized;
    });
    const row = candidates[candidates.length - 1];
    if (!row) {
      return undefined;
    }
    row.canContinue = true;
    this.markTurnMutated(this.turnById(row.turnId));
    return rowToMessage(row);
  }

  latestContinuableAssistantMessage(): ConversationMessageSnapshot | undefined {
    const rows = this.allRows().filter((row) => row.canContinue && isRenderableAssistantRow(row));
    const row = rows[rows.length - 1];
    return row ? rowToMessage(row) : undefined;
  }

  private hydrateMessage(message: ConversationMessageSnapshot): void {
    if (message.role === "user") {
      const activeTurn = this.activeTurn();
      if (activeTurn?.userRow && this.turnHasInlineUserReplyEligibleContent(activeTurn)) {
        this.insertHydratedInlineUserReply(message);
        return;
      }
      this.beginUserTurn(message.content, {
        messageId: message.id,
        pending: message.pending,
        ...(message.localFileAttachments?.length
          ? { localFileAttachments: message.localFileAttachments }
          : {}),
        ...spreadChipNavigateMeta(message.chipNavigateMeta),
      });
      return;
    }

    const aux = normalizeMessageAuxSnapshot(message.aux);
    const turn = this.ensureActiveTurn();
    if (typeof message.turnCompletedAt === "string" && message.turnCompletedAt.trim()) {
      turn.completedAt = message.turnCompletedAt.trim();
    }
    let segment = this.activeSegment() ?? this.createSegment(turn, "hydrated");
    let target = this.resolveHydratedMessageTarget(message, aux, segment);
    if (this.shouldStartNewHydratedSegment(segment, target.section, target.kind)) {
      segment = this.createSegment(turn, "hydrated");
      target = this.resolveHydratedMessageTarget(message, aux, segment);
    }

    if (target.kind === "tool" && target.tool) {
      segment.rows.push(
        this.createRow({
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
        this.createRow({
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
        this.createRow({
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

    const row = this.createRow({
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

  private turnHasInlineUserReplyEligibleContent(turn: DesktopTimelineTurn): boolean {
    return turn.segments.some((segment) =>
      segment.rows.some(
        (row) => row.kind === "tool" || isRenderableAssistantRow(row) || row.kind === "user",
      ),
    );
  }

  private insertHydratedInlineUserReply(message: ConversationMessageSnapshot): void {
    const turn = this.ensureActiveTurn();
    let targetSegment = this.activeSegment() ?? turn.segments[turn.segments.length - 1];
    if (!targetSegment) {
      targetSegment = this.createSegment(turn, "hydrated");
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
    const insertOrder = anchorRow ? anchorRow.createdOrder + 1 : this.nextCreatedOrder;
    const row = this.createRow({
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
    });
    const physicalInsertAt =
      insertAfterToolIndex >= 0 ? insertAfterToolIndex + 1 : targetSegment.rows.length;
    targetSegment.rows.splice(physicalInsertAt, 0, row);
  }

  private hydrateSnapshot(snapshot: DesktopTimelineTurnSnapshot[]): void {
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
        const userRow = this.restoreRowSnapshot(turnSnapshot.userRow);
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
          const row = this.restoreRowSnapshot(rowSnapshot);
          segment.rows.push(row);
          if (row.kind === "assistant-text" && row.pending) {
            segment.activeAssistantTextRowId = row.rowId;
          }
          maxCreatedOrder = Math.max(maxCreatedOrder, row.createdOrder);
          maxRowCounter = Math.max(maxRowCounter, rowCounterFromRowId(row.rowId));
        }

        turn.segments.push(segment);
      }

      this.turns.push(turn);
    }

    this.nextTurnId = maxTurnId + 1;
    this.nextSegmentId = maxSegmentId + 1;
    this.nextCreatedOrder = maxCreatedOrder + 1;
    this.nextRowId = maxRowCounter + 1;

    const lastTurn = this.turns[this.turns.length - 1];
    this.activeTurnId = lastTurn?.turnId;
    this.activeSegmentId = this.lastRestorableActiveSegmentId(lastTurn);
  }

  private restoreRowSnapshot(snapshot: DesktopTimelineRowSnapshot): DesktopTimelineRow {
    this.options.reserveMessageId?.(snapshot.messageId);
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
      ...(snapshot.tool ? { tool: cloneTool(snapshot.tool) } : {}),
      ...(snapshot.aux ? { aux: cloneAux(snapshot.aux) } : {}),
    };
  }

  private lastRestorableActiveSegmentId(turn: DesktopTimelineTurn | undefined): number | undefined {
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

  private resolveHydratedMessageTarget(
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

  private shouldStartNewHydratedSegment(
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

  private finalizeHydratedSegments(): void {
    for (const turn of this.turns) {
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

  private ensureActiveTurn(): DesktopTimelineTurn {
    const existing = this.activeTurn();
    if (existing) {
      return existing;
    }
    const turn: DesktopTimelineTurn = {
      turnId: this.nextTurnId++,
      createdOrder: this.nextCreatedOrder++,
      segments: [],
    };
    this.turns.push(turn);
    this.activeTurnId = turn.turnId;
    return turn;
  }

  private activeTurn(): DesktopTimelineTurn | undefined {
    return this.turns.find((turn) => turn.turnId === this.activeTurnId);
  }

  private ensureActiveSegment(): DesktopTimelineSegment {
    const existing = this.activeSegment();
    if (existing) {
      return existing;
    }
    return this.createSegment(this.ensureActiveTurn(), "initial");
  }

  private activeSegment(): DesktopTimelineSegment | undefined {
    const turn = this.activeTurn();
    return turn?.segments.find((segment) => segment.segmentId === this.activeSegmentId);
  }

  private createSegment(
    turn: DesktopTimelineTurn,
    kind: DesktopTimelineSegmentKind,
  ): DesktopTimelineSegment {
    const segment: DesktopTimelineSegment = {
      segmentId: this.nextSegmentId++,
      turnId: turn.turnId,
      kind,
      status: "streaming",
      createdOrder: this.nextCreatedOrder++,
      rows: [],
    };
    turn.segments.push(segment);
    this.activeTurnId = turn.turnId;
    this.activeSegmentId = segment.segmentId;
    return segment;
  }

  /** Parent wrap-up text after tool rows — never reuse a polluted before-tools row. */
  private ensureStreamingAssistantTextRowAfterTools(
    segment: DesktopTimelineSegment,
  ): DesktopTimelineRow {
    const existing = this.findAfterToolsAssistantTextRow(segment, { afterLastTool: true });
    if (existing) {
      segment.activeAssistantTextRowId = existing.rowId;
      return existing;
    }
    const row = this.createAssistantTextRow(segment, "after-tools", true);
    segment.activeAssistantTextRowId = row.rowId;
    return row;
  }

  private removeStaleBeforeToolsEmptyPendingRows(segment: DesktopTimelineSegment): void {
    segment.rows = segment.rows.filter((row) => {
      if (row.kind !== "assistant-text" || row.section !== "before-tools") {
        return true;
      }
      return Boolean(row.content.trim() || hasRowAux(row));
    });
  }

  /** Gateway multi-search: drop empty after-tools placeholder seeded before the next tool preview. */
  private clearPrematureAfterToolsThinkingPlaceholder(segment: DesktopTimelineSegment): void {
    const afterToolsRow = this.findAfterToolsAssistantTextRow(segment, { afterLastTool: true });
    if (!afterToolsRow?.pending || afterToolsRow.content.trim() || hasRowAux(afterToolsRow)) {
      return;
    }
    segment.rows = segment.rows.filter((row) => row.rowId !== afterToolsRow.rowId);
    if (segment.activeAssistantTextRowId === afterToolsRow.rowId) {
      segment.activeAssistantTextRowId = undefined;
    }
  }

  private lastToolRowIndex(segment: DesktopTimelineSegment): number {
    let lastIndex = -1;
    for (let index = 0; index < segment.rows.length; index += 1) {
      if (segment.rows[index]?.kind === "tool") {
        lastIndex = index;
      }
    }
    return lastIndex;
  }

  private segmentRowsNeedInsertionOrder(segment: DesktopTimelineSegment): boolean {
    let lastAfterToolsTextIndex = -1;
    for (let index = 0; index < segment.rows.length; index += 1) {
      const row = segment.rows[index];
      if (row?.kind === "assistant-text" && row.section === "after-tools" && row.content.trim()) {
        lastAfterToolsTextIndex = index;
      }
      if (lastAfterToolsTextIndex >= 0 && row?.kind === "tool" && index > lastAfterToolsTextIndex) {
        return true;
      }
    }
    return false;
  }

  private findAfterToolsAssistantTextRow(
    segment: DesktopTimelineSegment,
    options: { afterLastTool?: boolean } = {},
  ): DesktopTimelineRow | undefined {
    const minIndex = options.afterLastTool ? this.lastToolRowIndex(segment) : -1;
    for (let index = segment.rows.length - 1; index > minIndex; index -= 1) {
      const row = segment.rows[index];
      if (row?.kind === "assistant-text" && row.section === "after-tools") {
        return row;
      }
    }
    return undefined;
  }

  private findLastBeforeToolsAssistantTextRow(
    segment: DesktopTimelineSegment,
  ): DesktopTimelineRow | undefined {
    for (let index = segment.rows.length - 1; index >= 0; index -= 1) {
      const row = segment.rows[index];
      if (row?.kind === "assistant-text" && row.section === "before-tools" && row.content.trim()) {
        return row;
      }
    }
    return undefined;
  }

  private ensureActiveAssistantTextRow(mode: "text" | "aux"): DesktopTimelineRow {
    const segment = this.ensureActiveSegment();
    const existing = this.activeAssistantTextRow(segment);
    if (existing) {
      if (segmentHasToolRows(segment) && existing.section === "before-tools") {
        if (mode === "text") {
          if (existing.content.trim() || hasRowAux(existing)) {
            const row = this.createAssistantTextRow(segment, "after-tools", true);
            segment.activeAssistantTextRowId = row.rowId;
            return row;
          }
          existing.section = "after-tools";
        } else if (mode === "aux") {
          if (existing.content.trim() && segmentAllToolsTerminal(segment)) {
            // Gateway provider-search resume: the pre-tool prefix already landed on the before-tools row, so the synthesized thinking after all tools complete must go to after-tools.
            const afterToolsRow =
              this.findAfterToolsAssistantTextRow(segment, { afterLastTool: true }) ??
              this.createAssistantTextRow(segment, "after-tools", true);
            segment.activeAssistantTextRowId = afterToolsRow.rowId;
            return afterToolsRow;
          }
          if (!existing.content.trim()) {
            if (hasRowAux(existing)) {
              const row = this.createAssistantTextRow(segment, "tools", true);
              segment.activeAssistantTextRowId = row.rowId;
              return row;
            }
            existing.section = "tools";
          }
        }
        return existing;
      }
      return existing;
    }
    const section: DesktopTimelineRowSection =
      mode === "text" && segmentHasToolRows(segment)
        ? "after-tools"
        : mode === "aux" && segmentHasToolRows(segment)
          ? "tools"
          : "before-tools";
    const row = this.createAssistantTextRow(segment, section, true);
    segment.activeAssistantTextRowId = row.rowId;
    return row;
  }

  private activeAssistantTextRow(segment: DesktopTimelineSegment): DesktopTimelineRow | undefined {
    if (!segment.activeAssistantTextRowId) {
      return undefined;
    }
    return segment.rows.find(
      (row) => row.rowId === segment.activeAssistantTextRowId && row.kind === "assistant-text",
    );
  }

  private lastSegmentOfActiveTurn(): DesktopTimelineSegment | undefined {
    const turn = this.activeTurn();
    if (!turn || turn.segments.length === 0) {
      return undefined;
    }
    return turn.segments[turn.segments.length - 1];
  }

  private findLastAssistantTextRow(
    segment: DesktopTimelineSegment,
  ): DesktopTimelineRow | undefined {
    for (let index = segment.rows.length - 1; index >= 0; index -= 1) {
      const row = segment.rows[index];
      if (row?.kind === "assistant-text") {
        return row;
      }
    }
    return undefined;
  }

  private findAssistantTextRowWithContent(
    segment: DesktopTimelineSegment,
    content: string,
  ): DesktopTimelineRow | undefined {
    const normalized = content.trim();
    if (!normalized) {
      return undefined;
    }
    for (let index = segment.rows.length - 1; index >= 0; index -= 1) {
      const row = segment.rows[index];
      if (row?.kind === "assistant-text" && row.content.trim() === normalized) {
        return row;
      }
    }
    return undefined;
  }

  private findReusableCompletedAssistantTextRow(
    segment: DesktopTimelineSegment,
    normalizedContent: string,
  ): DesktopTimelineRow | undefined {
    let emptyRow: DesktopTimelineRow | undefined;
    for (let index = segment.rows.length - 1; index >= 0; index -= 1) {
      const row = segment.rows[index];
      if (row?.kind !== "assistant-text") {
        continue;
      }
      if (normalizedContent && row.content.trim() === normalizedContent) {
        return row;
      }
      if (!row.content.trim() && !emptyRow) {
        emptyRow = row;
      }
    }
    return emptyRow;
  }

  private createAssistantTextRow(
    segment: DesktopTimelineSegment,
    section: DesktopTimelineRowSection,
    pending: boolean,
  ): DesktopTimelineRow {
    const row = this.createRow({
      turnId: segment.turnId,
      segmentId: segment.segmentId,
      kind: "assistant-text",
      section,
      content: "",
      pending,
    });
    segment.rows.push(row);
    return row;
  }

  private createRow(input: {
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
    tool?: ToolBlockSnapshot;
    aux?: MessageAuxSnapshot;
    createdOrder?: number;
  }): DesktopTimelineRow {
    const messageId = input.messageId ?? this.options.allocateMessageId();
    if (input.messageId !== undefined) {
      this.options.reserveMessageId?.(input.messageId);
    }
    let createdOrder: number;
    if (input.createdOrder !== undefined) {
      createdOrder = input.createdOrder;
      this.reserveCreatedOrderInsert(createdOrder);
      if (this.nextCreatedOrder <= createdOrder) {
        this.nextCreatedOrder = createdOrder + 1;
      }
    } else {
      createdOrder = this.nextCreatedOrder++;
    }
    return {
      rowId: `row-${this.nextRowId++}`,
      messageId,
      turnId: input.turnId,
      ...(input.segmentId !== undefined ? { segmentId: input.segmentId } : {}),
      kind: input.kind,
      ...(input.section ? { section: input.section } : {}),
      createdOrder,
      content: input.content,
      pending: input.pending,
      ...(input.canContinue ? { canContinue: true } : {}),
      ...(input.localFileAttachments?.length
        ? { localFileAttachments: cloneLocalFileAttachments(input.localFileAttachments) }
        : {}),
      ...spreadChipNavigateMeta(input.chipNavigateMeta),
      ...(input.tool ? { tool: cloneTool(input.tool) } : {}),
      ...(input.aux ? { aux: cloneAux(input.aux) } : {}),
    };
  }

  private reserveCreatedOrderInsert(insertOrder: number): void {
    for (const row of this.allRows()) {
      if (row.createdOrder >= insertOrder) {
        row.createdOrder += 1;
      }
    }
  }

  /**
   * Places a Code Mode inner tool row right after its `execute` row and earlier siblings, in the
   * parent's segment. A backgrounded execute keeps producing inner calls after later turns start;
   * those rows still belong to the execute group rather than the turn that happens to be active.
   */
  private insertChildToolRow(
    parentToolCallId: string,
    tool: ToolBlockSnapshot,
  ): DesktopTimelineRow | undefined {
    for (const turn of this.turns) {
      for (const segment of turn.segments) {
        const parentIndex = segment.rows.findIndex(
          (row) =>
            row.kind === "tool" &&
            row.tool?.toolCallId === parentToolCallId &&
            !row.tool.taskNotification,
        );
        if (parentIndex < 0) {
          continue;
        }
        let anchorIndex = parentIndex;
        for (let index = 0; index < segment.rows.length; index += 1) {
          const row = segment.rows[index];
          if (
            row?.kind === "tool" &&
            row.tool?.parentToolCallId === parentToolCallId &&
            row.createdOrder > segment.rows[anchorIndex]!.createdOrder
          ) {
            anchorIndex = index;
          }
        }
        const anchorRow = segment.rows[anchorIndex]!;
        const row = this.createRow({
          turnId: segment.turnId,
          segmentId: segment.segmentId,
          kind: "tool",
          section: anchorRow.section ?? "tools",
          content: "",
          pending: false,
          tool,
          createdOrder: anchorRow.createdOrder + 1,
        });
        segment.rows.splice(anchorIndex + 1, 0, row);
        return row;
      }
    }
    return undefined;
  }

  private findToolRow(toolCallId: string): DesktopTimelineRow | undefined {
    const stable = isStableTimelineToolCallId(toolCallId);
    const activeTurnId = this.activeTurn()?.turnId;
    const candidates = stable ? this.allRows() : (this.activeSegment()?.rows ?? []);
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      const row = candidates[index];
      if (row?.kind === "tool" && row.tool?.toolCallId === toolCallId) {
        if (
          stable &&
          activeTurnId !== undefined &&
          row.turnId !== activeTurnId &&
          !canReuseToolMessageAcrossTurns(row.tool)
        ) {
          break;
        }
        return row;
      }
    }
    return undefined;
  }

  private pruneEmptyAssistantTextRows(segment: DesktopTimelineSegment): void {
    const activeRowId = segment.activeAssistantTextRowId;
    segment.rows = segment.rows.filter((row) => {
      if (row.kind !== "assistant-text") {
        return true;
      }
      const keep = Boolean(row.content.trim() || hasRowAux(row));
      if (!keep && row.rowId === activeRowId) {
        segment.activeAssistantTextRowId = undefined;
      }
      return keep;
    });
  }

  private stripSegmentAuxKind(
    segment: DesktopTimelineSegment,
    kind: "thinking" | "compaction",
    text: string,
  ): void {
    const cleared: number[] = [];
    for (const row of segment.rows) {
      if (row.kind !== "assistant-text" || !row.aux) {
        continue;
      }
      const current = kind === "thinking" ? row.aux.thinking : row.aux.compaction;
      if (!current?.trim() || current.trim() !== text.trim()) {
        continue;
      }
      if (kind === "thinking") {
        delete row.aux.thinking;
      } else {
        delete row.aux.compaction;
      }
      const normalized = normalizeMessageAuxSnapshot(row.aux);
      if (normalized) {
        row.aux = normalized;
      } else {
        delete row.aux;
      }
      if (!row.content.trim()) {
        row.pending = false;
      }
      cleared.push(row.messageId);
    }
    this.logStripSegmentAux(kind, segment, text, cleared);
  }

  /** Finalize or drop in-flight thinking aux once answer text starts (after tools). */
  private settlePendingThinkingBeforeAssistantText(segment: DesktopTimelineSegment): void {
    for (const row of segment.rows) {
      if (row.kind !== "assistant-text") {
        continue;
      }
      const pendingThinking = row.aux?.thinking?.trim();
      if (!pendingThinking || row.content.trim()) {
        continue;
      }
      if (!this.hasFinalizedAuxInActiveSegment("thinking", pendingThinking)) {
        this.finalizeThinkingSegment(pendingThinking, "after-stream");
      } else {
        this.stripSegmentAuxKind(segment, "thinking", pendingThinking);
        this.pruneEmptyAssistantTextRows(segment);
      }
      break;
    }
  }

  private orderedTurns(): DesktopTimelineTurn[] {
    return [...this.turns].sort((left, right) => left.createdOrder - right.createdOrder);
  }

  private orderedSegments(turn: DesktopTimelineTurn): DesktopTimelineSegment[] {
    return [...turn.segments].sort((left, right) => left.createdOrder - right.createdOrder);
  }

  private orderedSegmentRows(segment: DesktopTimelineSegment): DesktopTimelineRow[] {
    if (this.segmentRowsNeedInsertionOrder(segment)) {
      return [...segment.rows];
    }
    return [...segment.rows].sort((left, right) => {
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

  private rowsForTurn(turn: DesktopTimelineTurn): DesktopTimelineRow[] {
    const rows: DesktopTimelineRow[] = [];
    if (turn.userRow) {
      rows.push(turn.userRow);
    }
    for (const segment of this.orderedSegments(turn)) {
      rows.push(...this.orderedSegmentRows(segment));
    }
    return rows;
  }

  private allRows(): DesktopTimelineRow[] {
    return this.orderedTurns().flatMap((turn) => this.rowsForTurn(turn));
  }

  private logCompletedAssistantMaterialization(
    segment: DesktopTimelineSegment,
    row: DesktopTimelineRow,
    reused: boolean,
    content: string,
  ): void {
    if (messageOrderDebugLevel() === "off") {
      return;
    }
    console.warn(
      `[desktop-host][timeline] complete-text ${reused ? "reuse" : "create"} turn=${segment.turnId} segment=${segment.segmentId} msg=${row.messageId} text≈${truncateOneLineForDebug(content, 48)}`,
    );
  }

  private logStripSegmentAux(
    kind: "thinking" | "compaction",
    segment: DesktopTimelineSegment,
    text: string,
    cleared: number[],
  ): void {
    if (messageOrderDebugLevel() === "off") {
      return;
    }
    console.warn(
      `[desktop-host][timeline] strip-segment-aux kind=${kind} turn=${segment.turnId} segment=${segment.segmentId} cleared=${cleared.join(",") || "∅"} final≈${truncateOneLineForDebug(text, 48)}`,
    );
  }

  private logSegmentRows(stage: string, segment: DesktopTimelineSegment): void {
    if (messageOrderDebugLevel() !== "verbose") {
      return;
    }
    const rows = this.orderedSegmentRows(segment)
      .map((row) => {
        const section = row.section ?? "none";
        const text = row.tool
          ? row.tool.headline
          : (row.aux?.thinking ?? row.aux?.compaction ?? row.content);
        const clipped = text.trim() ? truncateOneLineForDebug(text, 42) : "∅";
        return `${section}:${row.kind}#${row.messageId}≈${clipped}`;
      })
      .join("«");
    const signature = `${stage}|${segment.turnId}|${segment.segmentId}|${rows || "∅"}`;
    if (signature === this.lastSegmentRowsLogSignature) {
      return;
    }

    const pendingStageKey = isPendingSegmentRowsLogStage(stage)
      ? `${stage}:${segment.turnId}:${segment.segmentId}`
      : undefined;
    const now = Date.now();
    if (pendingStageKey) {
      const lastLoggedAt = this.pendingSegmentRowsLogMsByKey.get(pendingStageKey) ?? 0;
      if (now - lastLoggedAt < 1200) {
        return;
      }
    }

    console.warn(
      `[desktop-host][timeline] segment-rows stage=${stage} turn=${segment.turnId} segment=${segment.segmentId} rows=${rows || "∅"}`,
    );
    this.lastSegmentRowsLogSignature = signature;
    if (pendingStageKey) {
      this.pendingSegmentRowsLogMsByKey.set(pendingStageKey, now);
      trimPendingSegmentRowsLogMsByKey(this.pendingSegmentRowsLogMsByKey, 32);
    }
  }
}

function isStableTimelineToolCallId(toolCallId: string): boolean {
  return !toolCallId.startsWith("pending:") && !toolCallId.startsWith("tool:");
}

function canReuseToolMessageAcrossTurns(tool: ToolBlockSnapshot | undefined): boolean {
  return (
    tool?.phase === "preview" || tool?.phase === "pending-approval" || tool?.phase === "running"
  );
}

function segmentHasToolRows(segment: DesktopTimelineSegment): boolean {
  return segment.rows.some((row) => row.kind === "tool");
}

function segmentAllToolsTerminal(segment: DesktopTimelineSegment): boolean {
  const toolRows = segment.rows.filter((row) => row.kind === "tool");
  if (toolRows.length === 0) {
    return false;
  }
  return toolRows.every((row) => {
    const phase = row.tool?.phase;
    return phase === "succeeded" || phase === "failed";
  });
}

function segmentHasPostToolAssistantAnswer(segment: DesktopTimelineSegment): boolean {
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

function resolveThinkingRowSection(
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

function hasRowAux(row: DesktopTimelineRow): boolean {
  return Boolean(normalizeMessageAuxSnapshot(row.aux));
}

function isPendingSegmentRowsLogStage(stage: string): boolean {
  return stage === "update-pending-thinking" || stage === "update-pending-compacting";
}

function trimPendingSegmentRowsLogMsByKey(map: Map<string, number>, maxEntries: number): void {
  while (map.size > maxEntries) {
    const oldestKey = map.keys().next().value;
    if (oldestKey === undefined) {
      return;
    }
    map.delete(oldestKey);
  }
}

function isRenderableAssistantRow(row: DesktopTimelineRow): boolean {
  if (row.kind === "user" || row.pending) {
    return false;
  }
  return Boolean(
    row.kind === "tool" ||
    row.content.trim() ||
    row.aux?.thinking?.trim() ||
    row.aux?.compaction?.trim() ||
    row.aux?.finishTaskNotice?.trim(),
  );
}

function rowToMessage(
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

function cloneLocalFileAttachments(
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
    ...(row.tool ? { tool: cloneTool(row.tool) } : {}),
    ...(row.aux ? { aux: cloneAux(row.aux) } : {}),
  };
}

function cloneTool(tool: ToolBlockSnapshot): ToolBlockSnapshot {
  const normalized = normalizeToolBlockSnapshot(tool) ?? tool;
  return {
    ...normalized,
    detailLines: [...normalized.detailLines],
    ...(normalized.imagePaths ? { imagePaths: [...normalized.imagePaths] } : {}),
    ...(normalized.videoPaths ? { videoPaths: [...normalized.videoPaths] } : {}),
  };
}

function cloneAux(aux: MessageAuxSnapshot): MessageAuxSnapshot {
  return {
    ...(aux.thinking ? { thinking: aux.thinking } : {}),
    ...(aux.compaction ? { compaction: aux.compaction } : {}),
    ...(aux.finishTaskNotice ? { finishTaskNotice: aux.finishTaskNotice } : {}),
    ...(aux.turnError ? { turnError: true } : {}),
    ...(aux.turnErrorDetail ? { turnErrorDetail: { ...aux.turnErrorDetail } } : {}),
    ...(aux.turnErrorRetry ? { turnErrorRetry: { ...aux.turnErrorRetry } } : {}),
  };
}

function rowCounterFromRowId(rowId: string): number {
  const match = /^row-(\d+)$/.exec(rowId);
  return match ? Number.parseInt(match[1], 10) : 0;
}
