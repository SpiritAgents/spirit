import { isBackgroundTaskTerminal } from "@spiritagent/agent-core";
import { spreadMessageSender } from "../message-sender.js";
import type {
  ConversationMessageSnapshot,
  MessageAuxSnapshot,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";
import { spreadChipNavigateMeta } from "@spiritagent/api/lib/composer-chip-navigate-meta";
import { formatTurnErrorRetryProgress } from "../lib/conversation-turn-error-ui.js";
import {
  messageOrderDebugLevel,
  normalizeMessageAuxSnapshot,
  stripRedundantThinkingFromMessageAux,
  stripThinkingFromAux,
  truncateOneLineForDebug,
} from "./message-ordering.js";
import {
  finalizeHydratedSegments as finalizeHydratedSegmentsInternal,
  hydrateMessages,
  hydrateSnapshot as hydrateSnapshotInternal,
  type DesktopTimelineHydrationHost,
  type DesktopTimelineRowCreateInput,
  type DesktopTimelineUserInput,
} from "./message-timeline-hydration.js";
import {
  allTimelineRows,
  canReuseToolMessageAcrossTurns,
  cloneAux,
  cloneLocalFileAttachments,
  cloneTool,
  hasRowAux,
  isPersistableTimelineRow,
  isRenderableAssistantRow,
  isStableTimelineToolCallId,
  orderedSegmentRows,
  orderedSegments,
  orderedTurns,
  preserveCompletedResponse,
  projectTurnMessages,
  projectTurnSnapshot,
  resolveThinkingRowSection,
  rowsForTurn,
  rowToMessage,
  segmentAllToolsTerminal,
  segmentHasPostToolAssistantAnswer,
  segmentHasToolRows,
  type DesktopThinkingSegmentPlacement,
  type DesktopTimelineRow,
  type DesktopTimelineRowKind,
  type DesktopTimelineRowSection,
  type DesktopTimelineRowSnapshot,
  type DesktopTimelineSegment,
  type DesktopTimelineSegmentKind,
  type DesktopTimelineSegmentSnapshot,
  type DesktopTimelineSegmentStatus,
  type DesktopTimelineTurn,
  type DesktopTimelineTurnSnapshot,
} from "./message-timeline-projection.js";

export type {
  DesktopThinkingSegmentPlacement,
  DesktopTimelineRowKind,
  DesktopTimelineRowSection,
  DesktopTimelineRowSnapshot,
  DesktopTimelineSegmentKind,
  DesktopTimelineSegmentSnapshot,
  DesktopTimelineSegmentStatus,
  DesktopTimelineTurnSnapshot,
};

export interface DesktopMessageTimelineOptions {
  allocateMessageId: () => number;
  reserveMessageId?: (messageId: number) => void;
}

export class DesktopMessageTimeline {
  private turns: DesktopTimelineTurn[] = [];
  private nextTurnId = 1;
  private nextSegmentId = 1;
  private nextRowId = 1;
  private nextCreatedOrder = 1;
  private precedingTurns: { count: number; throughOrder: number } | undefined;
  private activeTurnId: number | undefined;
  private activeSegmentId: number | undefined;
  private lastSegmentRowsLogSignature: string | undefined;
  private pendingSegmentRowsLogMsByKey = new Map<string, number>();
  /** Structural revision: incremented at the start of every public mutator; the toMessages projection is cached by revision. */
  private revisionCounter = 1;
  private replaying = false;
  private toMessagesCache:
    | { revision: number; messages: ConversationMessageSnapshot[] }
    | undefined;
  /** Per-turn projection caches preserving structural sharing across streaming ticks for settled turns. */
  private turnMessagesCache = new WeakMap<DesktopTimelineTurn, ConversationMessageSnapshot[]>();
  private turnSnapshotCache = new WeakMap<DesktopTimelineTurn, DesktopTimelineTurnSnapshot>();
  /** Latest tool row per toolCallId (matching reverse `allTimelineRows` order) for O(1) lookups. */
  private toolRowByCallId = new Map<string, DesktopTimelineRow>();
  private turnErrorRetryRowId: string | undefined;

  constructor(private readonly options: DesktopMessageTimelineOptions) {}

  static fromMessages(
    messages: ConversationMessageSnapshot[],
    options: DesktopMessageTimelineOptions,
  ): DesktopMessageTimeline {
    const timeline = new DesktopMessageTimeline(options);
    timeline.replay(() =>
      hydrateMessages(DesktopMessageTimeline.buildHydrationHost(timeline), messages),
    );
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

  /** Replaying an untimed presentation journal must not date historical work at reconnect. */
  replay(apply: () => void): void {
    const previous = this.replaying;
    this.replaying = true;
    try {
      apply();
    } finally {
      this.replaying = previous;
    }
  }

  private startedAtMs(): number | undefined {
    return this.replaying ? undefined : Date.now();
  }

  private recordBodyStart(row: DesktopTimelineRow, text: string): void {
    if (!this.replaying && row.startedAtMs === undefined && !row.content.trim() && text.trim()) {
      row.startedAtMs = Date.now();
    }
  }

  snapshot(): DesktopTimelineTurnSnapshot[] {
    return this.turns.map((turn) => {
      const cached = this.turnSnapshotCache.get(turn);
      if (cached) {
        return cached;
      }
      const next = projectTurnSnapshot(turn);
      this.turnSnapshotCache.set(turn, next);
      return next;
    });
  }

  /** Current structural revision; bumped by every public mutator. */
  revision(): number {
    return this.revisionCounter;
  }

  /** Counts turns that survive persistence normalization without allocating or cloning snapshots. */
  persistableTurnCount(): number {
    let count = 0;
    for (const turn of this.turns) {
      if (turn.userRow && isPersistableTimelineRow(turn.userRow)) {
        count += 1;
        continue;
      }
      let hasPersistableRow = false;
      for (const segment of turn.segments) {
        for (const row of segment.rows) {
          if (isPersistableTimelineRow(row)) {
            hasPersistableRow = true;
            break;
          }
        }
        if (hasPersistableRow) {
          break;
        }
      }
      if (hasPersistableRow) {
        count += 1;
      }
    }
    return count;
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
    for (let index = this.turns.length - 1; index >= 0; index -= 1) {
      const candidate = this.turns[index]!;
      if (candidate.turnId === turnId) {
        return candidate;
      }
    }
    return undefined;
  }

  toMessages(): ConversationMessageSnapshot[] {
    if (this.toMessagesCache?.revision === this.revisionCounter) {
      // Return a shallow copy: callers push/pop on the array must not pollute the cache; message objects are still shared
      return [...this.toMessagesCache.messages];
    }
    const messages: ConversationMessageSnapshot[] = [];
    for (const turn of orderedTurns(this.turns)) {
      let turnMessages = this.turnMessagesCache.get(turn);
      if (!turnMessages) {
        turnMessages = projectTurnMessages(turn);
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
    input: DesktopTimelineUserInput = {},
  ): ConversationMessageSnapshot {
    this.clearContinuationMarkers();
    this.revisionCounter += 1;
    const turn: DesktopTimelineTurn = {
      turnId: this.nextTurnId++,
      createdOrder: this.nextCreatedOrder++,
      segments: [],
    };
    const row = this.createUserRow(turn, content, input);
    turn.userRow = row;
    this.turns.push(turn);
    this.activeTurnId = turn.turnId;
    this.activeSegmentId = undefined;
    return rowToMessage(row);
  }

  /** A delivered thread message is an ordering boundary, not a rewind checkpoint. */
  insertInTurnUserMessage(
    content: string,
    input: DesktopTimelineUserInput = {},
  ): ConversationMessageSnapshot {
    const prior = this.activeSegment();
    if (prior?.status === "streaming") {
      this.completeActiveAssistantSegment();
      this.pruneEmptyAssistantTextRows(prior);
    }
    return this.appendUserSegment(content, input, "initial");
  }

  private appendUserSegment(
    content: string,
    input: DesktopTimelineUserInput,
    kind: "initial" | "hydrated",
  ): ConversationMessageSnapshot {
    const turn = this.ensureActiveTurn();
    this.markTurnMutated(turn);
    const segment = this.createSegment(turn, kind);
    const row = this.createUserRow(turn, content, input, segment);
    segment.rows.push(row);
    return rowToMessage(row);
  }

  private createUserRow(
    turn: DesktopTimelineTurn,
    content: string,
    input: DesktopTimelineUserInput,
    segment?: DesktopTimelineSegment,
  ): DesktopTimelineRow {
    return this.createRow({
      ...input,
      startedAtMs: input.startedAtMs ?? this.startedAtMs(),
      turnId: turn.turnId,
      ...(segment ? { segmentId: segment.segmentId, section: "before-tools" } : {}),
      kind: "user",
      content,
      pending: input.pending ?? false,
    });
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
      delete turn.outcome;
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
          this.recordBodyStart(row, content);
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
    this.recordBodyStart(row, chunk);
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
    if (text.trim()) this.recordBodyStart(row, text);
    else delete row.startedAtMs;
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

  /** A single runtime result can span multiple turns created by internal deliveries. */
  completedToolIdsBeforeInternalDeliveries(): Set<string> {
    const ids = new Set<string>();
    for (let index = this.turns.length - 1; index > 0; index--) {
      if (this.turns[index]?.userRow?.sender?.kind !== "internal") break;
      const turn = this.turns[index - 1]!;
      if (turn.completedAt) break;
      for (const segment of turn.segments) {
        for (const { tool, previousResponse } of segment.rows) {
          if (
            !previousResponse &&
            tool?.toolCallId &&
            isStableTimelineToolCallId(tool.toolCallId) &&
            (tool.phase === "succeeded" || tool.phase === "failed")
          ) {
            ids.add(tool.toolCallId);
          }
        }
      }
    }
    return ids;
  }

  /** The handoff is already terminal as a tool call. Only its matching task can update it. */
  updateBackgroundTask(
    task: NonNullable<ToolBlockSnapshot["backgroundTask"]>,
    output?: (tool: ToolBlockSnapshot) => ToolBlockSnapshot["backgroundTaskOutput"],
  ): void {
    const row = this.toolRowByCallId.get(task.toolCallId);
    const existing = row?.tool;
    if (!row || !existing?.backgroundTask || existing.backgroundTask.id !== task.id) return;
    if (
      isBackgroundTaskTerminal(existing.backgroundTask.status) &&
      !isBackgroundTaskTerminal(task.status)
    )
      return;
    this.markTurnMutated(this.turnById(row.turnId));
    row.tool = cloneTool({
      ...existing,
      backgroundTask: task,
      ...(output ? { backgroundTaskOutput: output(existing) } : {}),
    });
  }

  findToolSnapshot(toolCallId: string | undefined): ToolBlockSnapshot | undefined {
    if (!toolCallId) {
      return undefined;
    }
    const row = this.findToolRow(toolCallId);
    return row?.tool ? cloneTool(row.tool) : undefined;
  }

  /** Zero-allocation phase lookup for an existing tool row. */
  toolPhase(toolCallId: string | undefined): ToolBlockSnapshot["phase"] | undefined {
    if (!toolCallId) {
      return undefined;
    }
    return this.findToolRow(toolCallId)?.tool?.phase;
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
    const segment = this.ensureActiveSegment();
    this.markTurnMutated(this.turnById(segment.turnId));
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
    // Later tool rounds preserve physical order. Keep a deferred opening
    // thought at the body it came from even when section sorting stops.
    if (row.section === "before-tools") {
      const body = this.activeAssistantTextRow(segment);
      if (body?.section === "before-tools" && body.content.trim()) {
        segment.rows.splice(segment.rows.indexOf(body), 0, row);
        return;
      }
    }
    const hasAfterToolsBodyAfterLastTool = Boolean(
      this.findAfterToolsAssistantTextRow(segment, { afterLastTool: true })?.content.trim(),
    );
    const insertAfterTools =
      !hasAfterToolsBodyAfterLastTool &&
      (placement === "before-next-tool" ||
        (placement === "after-stream" &&
          segmentHasToolRows(segment) &&
          !segmentHasPostToolAssistantAnswer(segment)));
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

  // A late summary belongs to the latest turn. Never reopen a completed
  // segment or clear the active response's pending auxiliary state.
  appendBackgroundCompaction(text: string): void {
    if (!text.trim()) return;
    const segment = this.turns.at(-1)?.segments.at(-1) ?? this.ensureActiveSegment();
    this.markTurnMutated(this.turnById(segment.turnId));
    segment.rows.push(
      this.createRow({
        turnId: segment.turnId,
        segmentId: segment.segmentId,
        kind: "assistant-compaction",
        content: text,
        pending: false,
        aux: { compaction: text },
      }),
    );
  }

  finalizeCompactionSegment(
    text: string,
    manualCompletedAt?: string,
  ): ConversationMessageSnapshot | undefined {
    if (!text.trim()) {
      return undefined;
    }
    const segment = this.ensureActiveSegment();
    this.markTurnMutated(this.turnById(segment.turnId));
    this.stripSegmentAuxKind(segment, "compaction", text);
    const row = this.createRow({
      turnId: segment.turnId,
      segmentId: segment.segmentId,
      kind: "assistant-compaction",
      section: resolveThinkingRowSection(segment, "after-stream"),
      content: text,
      pending: false,
      aux: { compaction: text, ...(manualCompletedAt ? { manualCompaction: true } : {}) },
    });
    segment.rows.push(row);
    if (manualCompletedAt) this.markActiveTurnCompleted(manualCompletedAt, "completed");
    return rowToMessage(row);
  }

  upsertToolMessage(toolCallId: string, tool: ToolBlockSnapshot): ConversationMessageSnapshot {
    const existing = this.findToolRow(toolCallId);
    if (existing) {
      this.markTurnMutated(this.turnById(existing.turnId));
      // The parent link is fixed when the row is created; later lifecycle snapshots (approval,
      // completion) are rebuilt from runtime events that do not repeat it.
      const parentToolCallId = existing.tool?.parentToolCallId;
      const previousCallId = existing.tool?.toolCallId;
      const normalizedTool = cloneTool(parentToolCallId ? { ...tool, parentToolCallId } : tool);
      existing.tool = normalizedTool;
      existing.content = "";
      existing.pending = false;
      const nextCallId = existing.tool?.toolCallId;
      if (previousCallId !== nextCallId) {
        if (previousCallId && this.toolRowByCallId.get(previousCallId) === existing) {
          this.reindexToolCallId(previousCallId);
        }
        if (nextCallId) {
          this.indexToolRow(existing);
        }
      }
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
      const turn = this.ensureActiveTurn();
      if (turn.completedAt) preserveCompletedResponse(turn);
      this.createSegment(turn, "initial");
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
      startedAtMs: this.startedAtMs(),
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
    if (!this.toolRowByCallId.has(toolCallId)) {
      return false;
    }
    for (const turn of orderedTurns(this.turns)) {
      for (const segment of orderedSegments(turn)) {
        const index = segment.rows.findIndex(
          (row) => row.kind === "tool" && row.tool?.toolCallId === toolCallId,
        );
        if (index >= 0) {
          const [removed] = segment.rows.splice(index, 1);
          this.markTurnMutated(turn);
          if (removed && this.toolRowByCallId.get(toolCallId) === removed) {
            this.reindexToolCallId(toolCallId);
          }
          return true;
        }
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

    let targetSegment: DesktopTimelineSegment | undefined;
    let insertAfterToolIndex = -1;

    if (afterToolCallId) {
      for (const turn of orderedTurns(this.turns)) {
        for (const segment of orderedSegments(turn)) {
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

    this.markTurnMutated(this.turnById(targetSegment.turnId));
    const anchorToolIndex =
      insertAfterToolIndex >= 0
        ? insertAfterToolIndex
        : targetSegment.rows.findIndex((row) => row.kind === "tool");
    const anchorRow = anchorToolIndex >= 0 ? targetSegment.rows[anchorToolIndex] : undefined;
    const insertOrder = anchorRow ? anchorRow.createdOrder + 1 : this.nextCreatedOrder;
    const row = this.createRow({
      messageId,
      startedAtMs: this.startedAtMs(),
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
    const segment = this.ensureActiveSegment();
    this.markTurnMutated(this.turnById(segment.turnId));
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
      this.recordBodyStart(activeText, content);
      activeText.content = content;
      activeText.pending = false;
      segment.activeAssistantTextRowId = undefined;
      return rowToMessage(activeText);
    }

    const row = this.createAssistantTextRow(segment, "before-tools", false);
    this.recordBodyStart(row, content);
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
    const segment = this.ensureActiveSegment();
    this.markTurnMutated(this.turnById(segment.turnId));
    let row = this.activeAssistantTextRow(segment);
    let materializeContent = content;
    let normalizedContent = content.trim();
    // Streaming already wrote pre-tool and mid-turn assistant bodies to earlier rows; the turn-completion
    // assistantText often concatenates every text segment from the turn. Only strip when no post-barrier
    // row already matches verbatim and every pre-barrier assistant text row matches in display order.
    if (segmentHasToolRows(segment)) {
      const existingPostBarrier = this.findAfterToolsAssistantTextRow(segment, {
        afterLastTool: true,
      });
      const alreadyMatchesPostBarrier =
        Boolean(existingPostBarrier) && existingPostBarrier!.content.trim() === normalizedContent;
      if (!alreadyMatchesPostBarrier) {
        const displayRows = orderedSegmentRows(segment);
        let displayBarrierIndex = -1;
        for (let index = 0; index < displayRows.length; index += 1) {
          if (this.isAfterToolsTextBarrier(displayRows[index])) {
            displayBarrierIndex = index;
          }
        }
        const preBarrierTexts: DesktopTimelineRow[] = [];
        for (let index = 0; index < displayBarrierIndex; index += 1) {
          const candidate = displayRows[index];
          if (candidate?.kind === "assistant-text" && candidate.content.trim()) {
            preBarrierTexts.push(candidate);
          }
        }
        if (preBarrierTexts.length > 0) {
          let remaining = normalizedContent;
          let allMatched = true;
          for (const candidate of preBarrierTexts) {
            const candidateText = candidate.content.trim();
            if (!remaining.startsWith(candidateText)) {
              allMatched = false;
              break;
            }
            remaining = remaining.slice(candidateText.length).replace(/^\s+/, "");
          }
          if (allMatched) {
            const matchedLastRow = preBarrierTexts[preBarrierTexts.length - 1]!;
            if (!remaining) {
              matchedLastRow.pending = false;
              const nextAux = normalizeMessageAuxSnapshot(aux);
              if (nextAux) {
                matchedLastRow.aux = nextAux;
              }
              this.pruneEmptyAssistantTextRows(segment);
              segment.status = "completed";
              segment.activeAssistantTextRowId = undefined;
              this.logCompletedAssistantMaterialization(
                segment,
                matchedLastRow,
                true,
                matchedLastRow.content,
              );
              this.logSegmentRows("complete-text", segment);
              return rowToMessage(matchedLastRow);
            }
            materializeContent = remaining;
            normalizedContent = remaining;
          }
        }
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

    if (!aux?.turnError) this.recordBodyStart(row, materializeContent);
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
    const segment = this.ensureActiveSegment();
    this.markTurnMutated(this.turnById(segment.turnId));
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
    const segment = this.activeSegment();
    if (!segment) {
      this.turnErrorRetryRowId = undefined;
      return;
    }
    this.markTurnMutated(this.turnById(segment.turnId));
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
    const segment = this.ensureActiveSegment();
    const retryRowId = this.turnErrorRetryRowId;
    let row = retryRowId
      ? segment.rows.find((candidate) => candidate.rowId === retryRowId)
      : undefined;
    if (!row) {
      return this.materializeCompletedAssistantText(content, aux);
    }

    this.markTurnMutated(this.turnById(segment.turnId));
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

  completeActiveAssistantSegment(): void {
    const segment = this.activeSegment();
    if (!segment) {
      return;
    }
    this.markTurnMutated(this.turnById(segment.turnId));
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
    const segment = this.activeSegment();
    if (!segment) {
      return;
    }
    this.markTurnMutated(this.turnById(segment.turnId));
    const row = this.activeAssistantTextRow(segment);
    if (row) {
      row.pending = false;
    }
    segment.status = "aborted";
    segment.activeAssistantTextRowId = undefined;
  }

  /** A standalone operation can finish independently of the preceding response. */
  preserveCompletedResponse(): void {
    const turn = this.activeTurn();
    if (!turn) return;
    if (
      !turn.completedAt &&
      !turn.segments.some((segment) =>
        segment.rows.some((row) => !row.previousResponse && isRenderableAssistantRow(row)),
      )
    )
      return;
    this.markTurnMutated(turn);
    preserveCompletedResponse(turn);
  }

  clearActiveTurnCompletion(): void {
    const turn = this.activeTurn();
    if (!turn?.completedAt && !turn?.outcome) return;
    this.markTurnMutated(turn);
    delete turn.completedAt;
    delete turn.outcome;
  }

  markActiveTurnCompleted(
    completedAt: string = new Date(Date.now()).toISOString(),
    outcome?: ConversationMessageSnapshot["turnOutcome"],
  ): void {
    const turn = this.activeTurn();
    const trimmed = completedAt.trim();
    if (!turn || !trimmed) {
      return;
    }
    this.markTurnMutated(turn);
    turn.completedAt = trimmed;
    if (outcome) turn.outcome = outcome;
    else delete turn.outcome;
  }

  removePendingAssistantText(): void {
    const segment = this.activeSegment();
    if (!segment) {
      return;
    }
    const row = this.activeAssistantTextRow(segment);
    if (!row) {
      return;
    }
    this.markTurnMutated(this.turnById(segment.turnId));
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
    const segment = this.activeSegment();
    if (!segment || !segmentHasToolRows(segment) || !segmentAllToolsTerminal(segment)) {
      return undefined;
    }
    this.markTurnMutated(this.turnById(segment.turnId));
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
      for (const row of rowsForTurn(turn)) {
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
    return this.markLatestRenderableAssistantRowContinuableFromRows(rowsForTurn(turn));
  }

  markLatestRenderableAssistantRowContinuable(
    input: { content?: string } = {},
  ): ConversationMessageSnapshot | undefined {
    return this.markLatestRenderableAssistantRowContinuableFromRows(
      allTimelineRows(this.turns),
      input,
    );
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
    const rows = allTimelineRows(this.turns).filter(
      (row) => row.canContinue && isRenderableAssistantRow(row),
    );
    const row = rows[rows.length - 1];
    return row ? rowToMessage(row) : undefined;
  }

  private static buildHydrationHost(
    timeline: DesktopMessageTimeline,
  ): DesktopTimelineHydrationHost {
    return {
      activeTurn: () => timeline.activeTurn(),
      ensureActiveTurn: () => timeline.ensureActiveTurn(),
      activeSegment: () => timeline.activeSegment(),
      createSegment: (turn, kind) => timeline.createSegment(turn, kind),
      beginUserTurn: (content, input) => timeline.beginUserTurn(content, input),
      appendUserSegment: (content, input) => timeline.appendUserSegment(content, input, "hydrated"),
      createRow: (input) => timeline.createRow(input),
    };
  }

  private hydrateSnapshot(snapshot: DesktopTimelineTurnSnapshot[]): void {
    const reserveMessageId = this.options.reserveMessageId
      ? (messageId: number) => this.options.reserveMessageId?.(messageId)
      : undefined;
    const restored = hydrateSnapshotInternal(snapshot, reserveMessageId);
    this.turns = restored.turns;
    this.nextTurnId = restored.nextTurnId;
    this.nextSegmentId = restored.nextSegmentId;
    this.nextCreatedOrder = restored.nextCreatedOrder;
    this.nextRowId = restored.nextRowId;
    this.activeTurnId = restored.activeTurnId;
    this.activeSegmentId = restored.activeSegmentId;
    this.rebuildToolRowIndex();
  }

  private finalizeHydratedSegments(): void {
    finalizeHydratedSegmentsInternal(this.turns);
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
    if (this.activeTurnId === undefined) {
      return undefined;
    }
    return this.turnById(this.activeTurnId);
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

  private isAfterToolsTextBarrier(row: DesktopTimelineRow | undefined): boolean {
    return (
      row?.kind === "tool" ||
      row?.kind === "assistant-thinking" ||
      row?.kind === "assistant-compaction" ||
      row?.kind === "user"
    );
  }

  private lastAfterToolsBarrierIndex(segment: DesktopTimelineSegment): number {
    let lastIndex = -1;
    for (let index = 0; index < segment.rows.length; index += 1) {
      if (this.isAfterToolsTextBarrier(segment.rows[index])) {
        lastIndex = index;
      }
    }
    return lastIndex;
  }

  private findAfterToolsAssistantTextRow(
    segment: DesktopTimelineSegment,
    options: { afterLastTool?: boolean } = {},
  ): DesktopTimelineRow | undefined {
    const minIndex = options.afterLastTool ? this.lastAfterToolsBarrierIndex(segment) : -1;
    for (let index = segment.rows.length - 1; index > minIndex; index -= 1) {
      const row = segment.rows[index];
      if (row?.kind === "assistant-text" && row.section === "after-tools") {
        return row;
      }
    }
    return undefined;
  }

  private ensureActiveAssistantTextRow(mode: "text" | "aux"): DesktopTimelineRow {
    const segment = this.ensureActiveSegment();
    const existing = this.activeAssistantTextRow(segment);
    if (existing) {
      if (
        mode === "aux" &&
        existing.content.trim() &&
        (existing.section === "after-tools" || segmentAllToolsTerminal(segment))
      ) {
        // Post-tool thinking arriving after non-empty assistant text belongs after that text,
        // never attached above it as its own thinking header.
        existing.pending = false;
        const row = this.createAssistantTextRow(segment, "after-tools", true);
        segment.activeAssistantTextRowId = row.rowId;
        return row;
      }
      if (segmentHasToolRows(segment) && existing.section === "before-tools") {
        if (mode === "text") {
          if (existing.content.trim() || hasRowAux(existing)) {
            const row = this.createAssistantTextRow(segment, "after-tools", true);
            segment.activeAssistantTextRowId = row.rowId;
            return row;
          }
          existing.section = "after-tools";
        } else if (mode === "aux") {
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

  private createRow(input: DesktopTimelineRowCreateInput): DesktopTimelineRow {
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
      // An ordinary row can still be appended to a previously checked turn.
      this.precedingTurns = undefined;
      createdOrder = this.nextCreatedOrder++;
    }
    const row: DesktopTimelineRow = {
      rowId: `row-${this.nextRowId++}`,
      messageId,
      turnId: input.turnId,
      ...(input.segmentId !== undefined ? { segmentId: input.segmentId } : {}),
      kind: input.kind,
      ...(input.section ? { section: input.section } : {}),
      createdOrder,
      ...(input.startedAtMs !== undefined ? { startedAtMs: input.startedAtMs } : {}),
      content: input.content,
      pending: input.pending,
      ...(input.canContinue ? { canContinue: true } : {}),
      ...(input.localFileAttachments?.length
        ? { localFileAttachments: cloneLocalFileAttachments(input.localFileAttachments) }
        : {}),
      ...spreadChipNavigateMeta(input.chipNavigateMeta),
      ...spreadMessageSender(input.sender),
      ...(input.tool ? { tool: cloneTool(input.tool) } : {}),
      ...(input.aux ? { aux: cloneAux(input.aux) } : {}),
    };
    if (row.kind === "tool" && row.tool?.toolCallId) {
      this.indexToolRow(row);
    }
    return row;
  }

  private reserveCreatedOrderInsert(insertOrder: number): void {
    // Successive execute children advance past their earlier siblings. Turns before
    // the first displacement contain no later rows, even for a background execute.
    // The inserted row itself can land in that prefix, so require a strict advance.
    const safeOrder = Number.isSafeInteger(insertOrder);
    const prefix = this.precedingTurns;
    const start = safeOrder && prefix && insertOrder > prefix.throughOrder ? prefix.count : 0;
    let precedingCount = this.turns.length;
    for (let index = start; index < this.turns.length; index += 1) {
      const turn = this.turns[index]!;
      let turnModified = false;
      if (turn.userRow && turn.userRow.createdOrder >= insertOrder) {
        turn.userRow.createdOrder += 1;
        turnModified = true;
      }
      for (const segment of turn.segments) {
        for (const row of segment.rows) {
          if (row.createdOrder >= insertOrder) {
            row.createdOrder += 1;
            turnModified = true;
          }
        }
      }
      if (turnModified) {
        precedingCount = Math.min(precedingCount, index);
        this.turnMessagesCache.delete(turn);
        this.turnSnapshotCache.delete(turn);
      }
    }
    this.precedingTurns = safeOrder
      ? { count: precedingCount, throughOrder: insertOrder }
      : undefined;
  }

  private indexToolRow(row: DesktopTimelineRow): void {
    const callId = row.tool?.toolCallId;
    if (row.kind !== "tool" || !callId) {
      return;
    }
    const existing = this.toolRowByCallId.get(callId);
    if (!existing || existing === row) {
      this.toolRowByCallId.set(callId, row);
      return;
    }
    const existingTurn = this.turnById(existing.turnId);
    const nextTurn = this.turnById(row.turnId);
    if (existingTurn && nextTurn && existingTurn.createdOrder !== nextTurn.createdOrder) {
      if (nextTurn.createdOrder > existingTurn.createdOrder) {
        this.toolRowByCallId.set(callId, row);
      }
      return;
    }
    const existingSegment =
      existingTurn && existing.segmentId !== undefined
        ? existingTurn.segments.find((candidate) => candidate.segmentId === existing.segmentId)
        : undefined;
    const nextSegment =
      nextTurn && row.segmentId !== undefined
        ? nextTurn.segments.find((candidate) => candidate.segmentId === row.segmentId)
        : undefined;
    if (
      existingSegment &&
      nextSegment &&
      existingSegment.createdOrder !== nextSegment.createdOrder
    ) {
      if (nextSegment.createdOrder > existingSegment.createdOrder) {
        this.toolRowByCallId.set(callId, row);
      }
      return;
    }
    if (row.createdOrder >= existing.createdOrder) {
      this.toolRowByCallId.set(callId, row);
    }
  }

  private reindexToolCallId(toolCallId: string): void {
    const turns = orderedTurns(this.turns);
    for (let turnIdx = turns.length - 1; turnIdx >= 0; turnIdx -= 1) {
      const segments = orderedSegments(turns[turnIdx]!);
      for (let segIdx = segments.length - 1; segIdx >= 0; segIdx -= 1) {
        const rows = orderedSegmentRows(segments[segIdx]!);
        for (let rowIdx = rows.length - 1; rowIdx >= 0; rowIdx -= 1) {
          const row = rows[rowIdx]!;
          if (row.kind === "tool" && row.tool?.toolCallId === toolCallId) {
            this.toolRowByCallId.set(toolCallId, row);
            return;
          }
        }
      }
    }
    this.toolRowByCallId.delete(toolCallId);
  }

  private rebuildToolRowIndex(): void {
    this.toolRowByCallId.clear();
    for (const turn of orderedTurns(this.turns)) {
      for (const segment of orderedSegments(turn)) {
        for (const row of orderedSegmentRows(segment)) {
          if (row.kind === "tool" && row.tool?.toolCallId) {
            this.toolRowByCallId.set(row.tool.toolCallId, row);
          }
        }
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
    const insertIntoSegment = (
      segment: DesktopTimelineSegment,
      parentIndex: number,
    ): DesktopTimelineRow => {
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
        startedAtMs: this.startedAtMs(),
        section: anchorRow.section ?? "tools",
        content: "",
        pending: false,
        tool,
        createdOrder: anchorRow.createdOrder + 1,
      });
      // A detached parent may still emit children after a background wake-up.
      if (anchorRow.previousResponse) row.previousResponse = anchorRow.previousResponse;
      segment.rows.splice(anchorIndex + 1, 0, row);
      return row;
    };

    const indexedParent = this.toolRowByCallId.get(parentToolCallId);
    if (indexedParent && !indexedParent.tool?.taskNotification) {
      const parentTurn = this.turnById(indexedParent.turnId);
      const parentSegment = parentTurn?.segments.find(
        (candidate) => candidate.segmentId === indexedParent.segmentId,
      );
      if (parentSegment) {
        const parentIndex = parentSegment.rows.indexOf(indexedParent);
        if (parentIndex >= 0) {
          return insertIntoSegment(parentSegment, parentIndex);
        }
      }
    }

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
        return insertIntoSegment(segment, parentIndex);
      }
    }
    return undefined;
  }

  private findToolRow(toolCallId: string): DesktopTimelineRow | undefined {
    if (!isStableTimelineToolCallId(toolCallId)) {
      const candidates = this.activeSegment()?.rows ?? [];
      for (let index = candidates.length - 1; index >= 0; index -= 1) {
        const row = candidates[index];
        if (row?.kind === "tool" && row.tool?.toolCallId === toolCallId) {
          return row;
        }
      }
      return undefined;
    }

    const row = this.toolRowByCallId.get(toolCallId);
    if (!row) {
      return undefined;
    }
    const activeTurnId = this.activeTurn()?.turnId;
    if (
      activeTurnId !== undefined &&
      row.turnId !== activeTurnId &&
      !canReuseToolMessageAcrossTurns(row.tool)
    ) {
      return undefined;
    }
    return row;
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
    const rows = orderedSegmentRows(segment)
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
