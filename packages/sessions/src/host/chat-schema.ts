import { spreadMessageSender } from "../message-sender.js";
import type {
  ConversationMessageSnapshot,
  MessageAuxSnapshot,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";
import { spreadChipNavigateMeta } from "@spiritagent/api/lib/composer-chip-navigate-meta";
import {
  DesktopMessageTimeline,
  type DesktopTimelineRowKind,
  type DesktopTimelineRowSnapshot,
  type DesktopTimelineSegmentSnapshot,
  type DesktopTimelineTurnSnapshot,
} from "./message-timeline.js";
import { normalizeMessageAuxSnapshot, normalizeToolBlockSnapshot } from "./message-ordering.js";

export class ChatSessionSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatSessionSchemaError";
  }
}

export type PersistedDesktopTimelineRowSnapshot = Omit<DesktopTimelineRowSnapshot, "content"> & {
  content?: string;
};

export type PersistedDesktopTimelineSegmentSnapshot = Omit<
  DesktopTimelineSegmentSnapshot,
  "rows"
> & {
  rows: PersistedDesktopTimelineRowSnapshot[];
};

export type PersistedDesktopTimelineTurnSnapshot = Omit<
  DesktopTimelineTurnSnapshot,
  "userRow" | "segments"
> & {
  userRow?: PersistedDesktopTimelineRowSnapshot;
  segments: PersistedDesktopTimelineSegmentSnapshot[];
};

const ROW_KINDS_WITHOUT_CONTENT: ReadonlySet<DesktopTimelineRowKind> = new Set([
  "assistant-thinking",
  "assistant-compaction",
  "tool",
]);

function rowPath(
  turnIndex: number,
  segmentIndex: number | undefined,
  rowIndex: number | undefined,
): string {
  if (segmentIndex === undefined) {
    return `desktopMessageTimeline[${turnIndex}].userRow`;
  }
  if (rowIndex === undefined) {
    return `desktopMessageTimeline[${turnIndex}].segments[${segmentIndex}]`;
  }
  return `desktopMessageTimeline[${turnIndex}].segments[${segmentIndex}].rows[${rowIndex}]`;
}

function hasTrimmedContent(content: string | undefined): boolean {
  return typeof content === "string" && content.trim().length > 0;
}

function cloneAux(aux: MessageAuxSnapshot | undefined): MessageAuxSnapshot | undefined {
  if (!aux) {
    return undefined;
  }
  return {
    ...(aux.thinking ? { thinking: aux.thinking } : {}),
    ...(aux.compaction ? { compaction: aux.compaction } : {}),
    ...(aux.manualCompaction ? { manualCompaction: true } : {}),
    ...(aux.turnError ? { turnError: true } : {}),
    ...(aux.turnErrorDetail ? { turnErrorDetail: { ...aux.turnErrorDetail } } : {}),
  };
}

function cloneRowForPersistence(
  row: DesktopTimelineRowSnapshot,
): PersistedDesktopTimelineRowSnapshot | undefined {
  const tool = normalizeToolBlockSnapshot(row.tool);
  const aux = normalizeMessageAuxSnapshot(row.aux);
  const base = {
    rowId: row.rowId,
    messageId: row.messageId,
    turnId: row.turnId,
    ...(row.segmentId !== undefined ? { segmentId: row.segmentId } : {}),
    kind: row.kind,
    ...(row.section ? { section: row.section } : {}),
    createdOrder: row.createdOrder,
    ...(row.startedAtMs !== undefined ? { startedAtMs: row.startedAtMs } : {}),
    ...(row.previousResponse ? { previousResponse: { ...row.previousResponse } } : {}),
    pending: false as const,
    ...(row.canContinue ? { canContinue: true as const } : {}),
  };

  if (row.kind === "assistant-text") {
    if (row.aux?.turnErrorRetry !== undefined) {
      return undefined;
    }
    const hasContent = hasTrimmedContent(row.content);
    if (!hasContent) {
      return undefined;
    }
    return {
      ...base,
      content: row.content,
      ...(row.localFileAttachments?.length
        ? {
            localFileAttachments: row.localFileAttachments.map((attachment) => ({ ...attachment })),
          }
        : {}),
      ...(aux ? { aux } : {}),
    };
  }

  if (row.kind === "user") {
    const hasAttachments = Boolean(row.localFileAttachments?.length);
    if (!hasTrimmedContent(row.content) && !hasAttachments) {
      return undefined;
    }
    return {
      ...base,
      ...(hasTrimmedContent(row.content) ? { content: row.content } : {}),
      ...(row.localFileAttachments?.length
        ? {
            localFileAttachments: row.localFileAttachments.map((attachment) => ({ ...attachment })),
          }
        : {}),
      ...spreadChipNavigateMeta(row.chipNavigateMeta),
      ...spreadMessageSender(row.sender),
    };
  }

  if (row.kind === "assistant-thinking") {
    if (!aux?.thinking?.trim()) {
      return undefined;
    }
    return {
      ...base,
      aux: { thinking: aux.thinking },
    };
  }

  if (row.kind === "assistant-compaction") {
    if (!aux?.compaction?.trim()) {
      return undefined;
    }
    return {
      ...base,
      aux: {
        compaction: aux.compaction,
        ...(aux.manualCompaction ? { manualCompaction: true } : {}),
      },
    };
  }

  if (row.kind === "tool") {
    if (!tool) {
      return undefined;
    }
    return {
      ...base,
      tool,
    };
  }

  if (row.kind === "standalone-subagent-status") {
    const hasContent = hasTrimmedContent(row.content);
    if (!hasContent) {
      return undefined;
    }
    return {
      ...base,
      content: row.content,
      ...(aux ? { aux: cloneAux(aux) } : {}),
    };
  }

  return undefined;
}

function normalizeSegmentForPersistence(
  segment: DesktopTimelineSegmentSnapshot,
): PersistedDesktopTimelineSegmentSnapshot | undefined {
  const rows = segment.rows
    .map((row) => cloneRowForPersistence(row))
    .filter((row): row is PersistedDesktopTimelineRowSnapshot => row !== undefined);
  if (rows.length === 0) {
    return undefined;
  }
  return {
    segmentId: segment.segmentId,
    turnId: segment.turnId,
    kind: segment.kind,
    status: segment.status === "streaming" ? "completed" : segment.status,
    createdOrder: segment.createdOrder,
    rows,
  };
}

export function normalizeTimelineSnapshotForPersistence(
  snapshot: DesktopTimelineTurnSnapshot[],
): PersistedDesktopTimelineTurnSnapshot[] {
  return snapshot.flatMap((turn) => {
    const userRow = turn.userRow ? cloneRowForPersistence(turn.userRow) : undefined;
    const segments = turn.segments
      .map((segment) => normalizeSegmentForPersistence(segment))
      .filter(
        (segment): segment is PersistedDesktopTimelineSegmentSnapshot => segment !== undefined,
      );
    if (!userRow && segments.length === 0) {
      return [];
    }
    const completedAt =
      typeof turn.completedAt === "string" && turn.completedAt.trim()
        ? turn.completedAt.trim()
        : undefined;
    return [
      {
        turnId: turn.turnId,
        createdOrder: turn.createdOrder,
        ...(completedAt ? { completedAt } : {}),
        ...(turn.outcome ? { outcome: turn.outcome } : {}),
        ...(userRow ? { userRow } : {}),
        segments,
      },
    ];
  });
}

function validateCompletion(path: string, completedAt: unknown, outcome: unknown): void {
  if (completedAt !== undefined && (typeof completedAt !== "string" || !completedAt.trim())) {
    throw new ChatSessionSchemaError(
      `${path}: completion time must be a non-empty string when present`,
    );
  }
  if (
    outcome !== undefined &&
    (!completedAt ||
      (outcome !== "completed" &&
        outcome !== "stopped" &&
        outcome !== "interrupted" &&
        outcome !== "incomplete" &&
        outcome !== "failed"))
  ) {
    throw new ChatSessionSchemaError(`${path}: invalid turn outcome or missing completion time`);
  }
}

function validatePersistedTimelineRow(
  row: PersistedDesktopTimelineRowSnapshot,
  path: string,
): void {
  if (row.startedAtMs !== undefined && !Number.isFinite(row.startedAtMs)) {
    throw new ChatSessionSchemaError(`${path}.startedAtMs must be finite when present`);
  }
  if (row.previousResponse !== undefined) {
    const response = row.previousResponse;
    if (!response || typeof response !== "object" || Array.isArray(response)) {
      throw new ChatSessionSchemaError(path + ": invalid previous response");
    }
    validateCompletion(path, response.completedAt, response.outcome);
  }
  if (row.pending) {
    throw new ChatSessionSchemaError(`${path}: pending rows are not allowed`);
  }

  if (ROW_KINDS_WITHOUT_CONTENT.has(row.kind) && row.content !== undefined) {
    throw new ChatSessionSchemaError(`${path}: ${row.kind} rows must not include content`);
  }

  const tool = normalizeToolBlockSnapshot(row.tool);
  const aux = normalizeMessageAuxSnapshot(row.aux);

  switch (row.kind) {
    case "user":
      if (!hasTrimmedContent(row.content) && !row.localFileAttachments?.length) {
        throw new ChatSessionSchemaError(
          `${path}: user rows require content or localFileAttachments`,
        );
      }
      return;
    case "assistant-text":
      if (!hasTrimmedContent(row.content)) {
        throw new ChatSessionSchemaError(`${path}: assistant-text rows require non-empty content`);
      }
      if (tool) {
        throw new ChatSessionSchemaError(`${path}: assistant-text rows must not include tool`);
      }
      return;
    case "assistant-thinking":
      if (!aux?.thinking?.trim()) {
        throw new ChatSessionSchemaError(`${path}: assistant-thinking rows require aux.thinking`);
      }
      return;
    case "assistant-compaction":
      if (!aux?.compaction?.trim()) {
        throw new ChatSessionSchemaError(
          `${path}: assistant-compaction rows require aux.compaction`,
        );
      }
      return;
    case "tool":
      if (!tool) {
        throw new ChatSessionSchemaError(`${path}: tool rows require tool`);
      }
      return;
    case "standalone-subagent-status":
      if (!hasTrimmedContent(row.content)) {
        throw new ChatSessionSchemaError(
          `${path}: standalone-subagent-status rows require content`,
        );
      }
      return;
    default:
      throw new ChatSessionSchemaError(`${path}: unknown row kind`);
  }
}

/** The first turn can still be entirely in the daemon's presentation journal. */
export function validateTimelineSnapshot(snapshot: PersistedDesktopTimelineTurnSnapshot[]): void {
  if (!Array.isArray(snapshot)) {
    throw new ChatSessionSchemaError("desktopMessageTimeline must be an array");
  }

  snapshot.forEach((turn, turnIndex) => {
    validateCompletion(`desktopMessageTimeline[${turnIndex}]`, turn.completedAt, turn.outcome);
    if (turn.userRow) {
      validatePersistedTimelineRow(turn.userRow, rowPath(turnIndex, undefined, undefined));
    }
    turn.segments.forEach((segment, segmentIndex) => {
      segment.rows.forEach((row, rowIndex) => {
        validatePersistedTimelineRow(row, rowPath(turnIndex, segmentIndex, rowIndex));
      });
    });
    if (!turn.userRow && turn.segments.every((segment) => segment.rows.length === 0)) {
      throw new ChatSessionSchemaError(
        `desktopMessageTimeline[${turnIndex}] has no persistable rows`,
      );
    }
  });
}

function hydratePersistedRow(row: PersistedDesktopTimelineRowSnapshot): DesktopTimelineRowSnapshot {
  const tool = row.tool ? cloneTool(row.tool) : undefined;
  const aux = row.aux ? cloneAux(row.aux) : undefined;
  return {
    rowId: row.rowId,
    messageId: row.messageId,
    turnId: row.turnId,
    ...(row.segmentId !== undefined ? { segmentId: row.segmentId } : {}),
    kind: row.kind,
    ...(row.section ? { section: row.section } : {}),
    createdOrder: row.createdOrder,
    ...(row.startedAtMs !== undefined ? { startedAtMs: row.startedAtMs } : {}),
    ...(row.previousResponse ? { previousResponse: { ...row.previousResponse } } : {}),
    content: row.content ?? "",
    pending: false,
    ...(row.canContinue ? { canContinue: true } : {}),
    ...(row.localFileAttachments?.length
      ? { localFileAttachments: row.localFileAttachments.map((attachment) => ({ ...attachment })) }
      : {}),
    ...spreadChipNavigateMeta(row.chipNavigateMeta),
    ...spreadMessageSender(row.sender),
    ...(tool ? { tool } : {}),
    ...(aux ? { aux } : {}),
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

export function hydrateTimelineSnapshotFromPersistence(
  snapshot: PersistedDesktopTimelineTurnSnapshot[],
): DesktopTimelineTurnSnapshot[] {
  return snapshot.map((turn) => {
    const completedAt =
      typeof turn.completedAt === "string" && turn.completedAt.trim()
        ? turn.completedAt.trim()
        : undefined;
    return {
      turnId: turn.turnId,
      createdOrder: turn.createdOrder,
      ...(completedAt ? { completedAt } : {}),
      ...(turn.outcome ? { outcome: turn.outcome } : {}),
      ...(turn.userRow ? { userRow: hydratePersistedRow(turn.userRow) } : {}),
      segments: turn.segments.map((segment) => ({
        segmentId: segment.segmentId,
        turnId: segment.turnId,
        kind: segment.kind,
        status: segment.status,
        createdOrder: segment.createdOrder,
        rows: segment.rows.map(hydratePersistedRow),
      })),
    };
  });
}

export function messageTimelineFromHydratedSnapshot(
  runtimeSnapshot: DesktopTimelineTurnSnapshot[],
): DesktopMessageTimeline {
  // Hydration visits every row, including messages whose IDs are out of display order.
  let lastMessageId = 0;
  return DesktopMessageTimeline.fromSnapshot(runtimeSnapshot, {
    allocateMessageId: () => ++lastMessageId,
    reserveMessageId: (messageId) => {
      lastMessageId = Math.max(lastMessageId, messageId);
    },
  });
}

export function hydratedTimelineSnapshotToMessages(
  runtimeSnapshot: DesktopTimelineTurnSnapshot[],
): ConversationMessageSnapshot[] {
  return messageTimelineFromHydratedSnapshot(runtimeSnapshot).toMessages();
}

export function timelinePersistedSnapshotToMessages(
  snapshot: PersistedDesktopTimelineTurnSnapshot[],
): ConversationMessageSnapshot[] {
  return hydratedTimelineSnapshotToMessages(hydrateTimelineSnapshotFromPersistence(snapshot));
}
