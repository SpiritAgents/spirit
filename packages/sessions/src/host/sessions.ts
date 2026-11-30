import type { ChatArchive } from "@spiritagent/agent-core";
import type {
  StoredSessionDocument,
  StoredSessionKind,
  StoredSessionListItem,
} from "@spiritagent/api/stored-sessions";
import { isManualCompactionUiStatusText } from "@spiritagent/agent-core";
import {
  hydrateTimelineSnapshotFromPersistence,
  normalizeTimelineSnapshotForPersistence,
  timelinePersistedSnapshotToMessages,
  timelineRuntimeSnapshotToMessages,
  type PersistedDesktopTimelineTurnSnapshot,
  validateTimelineSnapshotV2,
} from "./chat-schema.js";
import { spreadChipNavigateMeta } from "../lib/composer-chip-navigate-meta.js";

import type {
  ActiveSessionSnapshot,
  ConversationContextUsageSnapshot,
  ConversationMessageSnapshot,
  SessionListItem,
} from "../types.js";
import { normalizeApprovalLevel } from "@spiritagent/permissions/approval-level";
import { extractActivePlanPathFromLlmHistory } from "@spiritagent/instructions/plans";
import type { ModelRef } from "@spiritagent/config";
import { type ApprovalLevel } from "@spiritagent/api/approval-level";
import type { QueuedUserTurn } from "./message-queue.js";
import type { DesktopTimelineTurnSnapshot } from "./message-timeline.js";
import { DesktopMessageTimeline } from "./message-timeline.js";
import type { SessionBundle } from "./session-bundle.js";
import { isSessionBundleBusy } from "./direct-media-turn.js";
import {
  normalizeMessageAuxSnapshot,
  normalizeToolBlockSnapshot,
  shouldDropEmptyAssistantMessage,
  shouldHideEmptyPendingAssistantSnapshot,
} from "./message-ordering.js";
import { cloneArchiveHistory, cloneArchiveSubagentSessions } from "./service-utils.js";
import { normalizeContextUsageSnapshot } from "../lib/context-usage.js";

export const EPHEMERAL_COMMIT_SESSION_PREFIX = "ephemeral://commit-message/";
export const EPHEMERAL_WORKTREE_SESSION_PREFIX = "ephemeral://worktree-naming/";
export const EPHEMERAL_SESSION_TITLE_PREFIX = "ephemeral://session-title/";
const MAX_EPHEMERAL_COMMIT_SESSIONS = 8;

export interface EphemeralSessionRecord {
  sessionId: string;
  displayName: string;
  workspaceRoot: string;
  modifiedAtUnixMs: number;
  messages: ConversationMessageSnapshot[];
  llmHistory: ChatArchive["llmHistory"];
  readOnly: true;
}

export interface RestoredSessionState {
  messages: ConversationMessageSnapshot[];
  desktopMessageTimeline?: DesktopTimelineTurnSnapshot[];
  activeSession: ActiveSessionSnapshot;
  archiveHistory: ChatArchive["llmHistory"];
  archiveSubagentSessions: NonNullable<ChatArchive["subagentSessions"]>;
  /** User messages the session can be rewound to. */
  rewindableMessageIds: number[];
  sessionKind: StoredSessionKind;
  /** Split pane a side chat belongs to. */
  paneId?: string;
  loopEnabled: boolean;
  approvalLevel: ApprovalLevel;
  activeModel?: ModelRef;
  activePlanPath?: string;
  pinnedAtUnixMs?: number;
  contextUsage?: ConversationContextUsageSnapshot;
  subagentDesktopMessagesBySessionId?: Map<string, ConversationMessageSnapshot[]>;
  queuedUserTurns?: QueuedUserTurn[];
  workLocation?: import("@spiritagent/api/work-location").WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
}

export function isEphemeralCommitSessionId(sessionId: string): boolean {
  return sessionId.startsWith(EPHEMERAL_COMMIT_SESSION_PREFIX);
}

export function isEphemeralWorktreeSessionId(sessionId: string): boolean {
  return sessionId.startsWith(EPHEMERAL_WORKTREE_SESSION_PREFIX);
}

export function isEphemeralDebugSessionId(sessionId: string): boolean {
  return isEphemeralCommitSessionId(sessionId) || isEphemeralWorktreeSessionId(sessionId);
}

export function rememberEphemeralSessionRecord(
  sessions: EphemeralSessionRecord[],
  record: EphemeralSessionRecord,
): EphemeralSessionRecord[] {
  return [record, ...sessions.filter((session) => session.sessionId !== record.sessionId)].slice(
    0,
    MAX_EPHEMERAL_COMMIT_SESSIONS,
  );
}

export function removeEphemeralSessionRecord(
  sessions: EphemeralSessionRecord[],
  sessionId: string,
): EphemeralSessionRecord[] {
  return sessions.filter((session) => session.sessionId !== sessionId);
}

export function ephemeralSessionsToListItems(
  sessions: EphemeralSessionRecord[],
): SessionListItem[] {
  return sessions.map((session) => ({
    sessionId: session.sessionId,
    displayName: session.displayName,
    modifiedAtUnixMs: session.modifiedAtUnixMs,
    workspaceRoot: session.workspaceRoot,
    kind: "ephemeral",
    readOnly: true,
    transcriptPath: "",
  }));
}

export function buildCommitEphemeralSessionRecord(input: {
  sessionId: string;
  displayName: string;
  workspaceRoot: string;
  messages: ConversationMessageSnapshot[];
  modifiedAtUnixMs?: number;
}): EphemeralSessionRecord {
  return {
    sessionId: input.sessionId,
    displayName: input.displayName,
    workspaceRoot: input.workspaceRoot,
    modifiedAtUnixMs: input.modifiedAtUnixMs ?? Date.now(),
    messages: cloneConversationMessages(input.messages),
    llmHistory: input.messages.map((entry) => ({
      role: entry.role,
      content: entry.content,
      imagePaths: [],
    })),
    readOnly: true,
  };
}

export function restoreEphemeralSessionState(record: EphemeralSessionRecord): RestoredSessionState {
  return {
    messages: cloneConversationMessages(record.messages),
    activeSession: {
      sessionId: record.sessionId,
      displayName: record.displayName,
      kind: "ephemeral",
      readOnly: true,
    },
    archiveHistory: cloneArchiveHistory(record.llmHistory),
    archiveSubagentSessions: [],
    rewindableMessageIds: [],
    sessionKind: "default",
    loopEnabled: false,
    approvalLevel: "default",
  };
}

/** Small state of a session only the Workbench reads; the daemon stores it as is. */
export interface SessionClientState {
  queuedUserTurns?: QueuedUserTurn[];
  contextUsage?: ConversationContextUsageSnapshot;
  /** Split pane a side chat belongs to. */
  paneId?: string;
}

export function buildSessionClientState(bundle: SessionBundle): SessionClientState {
  return {
    ...(bundle.queuedUserTurns.length > 0
      ? { queuedUserTurns: cloneQueuedUserTurns(bundle.queuedUserTurns) }
      : {}),
    ...(bundle.contextUsage ? { contextUsage: { ...bundle.contextUsage } } : {}),
    ...(bundle.paneId ? { paneId: bundle.paneId } : {}),
  };
}

export function storedSessionListItem(item: StoredSessionListItem): SessionListItem {
  return {
    sessionId: item.sessionId,
    displayName: item.displayName,
    modifiedAtUnixMs: item.modifiedAtUnixMs,
    workspaceRoot: item.workspaceRoot,
    ...(item.gitBranch ? { gitBranch: item.gitBranch } : {}),
    ...(item.pinnedAtUnixMs ? { pinnedAtUnixMs: item.pinnedAtUnixMs } : {}),
    transcriptPath: item.transcriptPath,
  };
}

/** Bundle state of a session loaded from the daemon. */
export function restoreStoredSessionState(document: StoredSessionDocument): RestoredSessionState {
  const timeline = document.desktopMessageTimeline as PersistedDesktopTimelineTurnSnapshot[];
  validateTimelineSnapshotV2(timeline);
  const messages = timelinePersistedSnapshotToMessages(timeline);
  const activePlanPath =
    document.activePlanPath?.trim() || extractActivePlanPathFromLlmHistory(document.llmHistory);
  const clientState = (document.clientState ?? {}) as SessionClientState;
  const contextUsage = normalizeContextUsageSnapshot(clientState.contextUsage);
  const subagentTimelines = document.subagentDesktopTimelines as Record<
    string,
    PersistedDesktopTimelineTurnSnapshot[]
  >;
  return {
    messages,
    desktopMessageTimeline: hydrateTimelineSnapshotFromPersistence(timeline),
    activeSession: {
      sessionId: document.sessionId,
      displayName: document.displayName,
      kind: "stored",
    },
    archiveHistory: cloneArchiveHistory(document.llmHistory),
    archiveSubagentSessions: cloneSubagentSessions(document.subagentSessions),
    rewindableMessageIds: [...document.rewindableMessageIds],
    sessionKind: document.kind,
    ...(typeof clientState.paneId === "string" && clientState.paneId
      ? { paneId: clientState.paneId }
      : {}),
    loopEnabled: document.loopEnabled,
    approvalLevel: normalizeApprovalLevel(document.approvalLevel),
    workLocation: document.workLocation ?? "local",
    ...(document.worktreePath ? { worktreePath: document.worktreePath } : {}),
    ...(document.worktreeBranch ? { worktreeBranch: document.worktreeBranch } : {}),
    ...(document.activeModel ? { activeModel: document.activeModel } : {}),
    ...(activePlanPath ? { activePlanPath } : {}),
    ...(document.pinnedAtUnixMs ? { pinnedAtUnixMs: document.pinnedAtUnixMs } : {}),
    ...(contextUsage ? { contextUsage } : {}),
    ...(Object.keys(subagentTimelines).length > 0
      ? { subagentDesktopMessagesBySessionId: cloneSubagentTimelinesRecord(subagentTimelines) }
      : {}),
    ...(Array.isArray(clientState.queuedUserTurns) && clientState.queuedUserTurns.length > 0
      ? { queuedUserTurns: cloneQueuedUserTurns(clientState.queuedUserTurns) }
      : {}),
  };
}

export function cloneQueuedUserTurns(queued: readonly QueuedUserTurn[]): QueuedUserTurn[] {
  return queued.map((item) => ({
    ...item,
    ...(item.explicitWorkspaceFiles
      ? { explicitWorkspaceFiles: item.explicitWorkspaceFiles.map((file) => ({ ...file })) }
      : {}),
    ...(item.turnSkills
      ? {
          turnSkills: item.turnSkills.map((skill) => ({
            ...skill,
            resources: skill.resources.map((resource) => ({ ...resource })),
          })),
        }
      : {}),
    ...(item.localFileAttachments
      ? { localFileAttachments: item.localFileAttachments.map((attachment) => ({ ...attachment })) }
      : {}),
    ...spreadChipNavigateMeta(item.chipNavigateMeta),
  }));
}

/** Runtime message projection sanitization; see chat-schema.ts for the persisted timeline form. */
export function sanitizeConversationMessagesForPersistence(
  messages: ConversationMessageSnapshot[],
): ConversationMessageSnapshot[] {
  return messages.flatMap((message) => {
    const tool = normalizeToolBlockSnapshot(message.tool);
    const aux = normalizeMessageAuxSnapshot(message.aux);
    const normalized: ConversationMessageSnapshot = {
      ...message,
      ...(tool ? { tool } : {}),
      ...(aux ? { aux } : {}),
    };
    if (
      shouldDropEmptyAssistantMessage(normalized, tool, aux) ||
      shouldHideEmptyPendingAssistantSnapshot(normalized)
    ) {
      return [];
    }
    const { canRewind: _canRewind, ...persisted } = normalized;
    return [persisted];
  });
}

/** Minimal llm history for runtime recovery when the on-disk llmHistory is empty but desktop messages already contain turns. */
export function buildLlmHistoryFallbackFromDesktopMessages(
  messages: ConversationMessageSnapshot[],
): ChatArchive["llmHistory"] {
  const projectable = archiveProjectableConversationMessages(messages);
  const fallback = projectable
    .filter(
      (message) =>
        (message.role === "user" || message.role === "assistant") &&
        !(message.role === "assistant" && isManualCompactionUiStatusText(message.content)),
    )
    .map((message) => ({
      role: message.role,
      content: message.content,
      imagePaths: [],
    }));

  return fallback;
}

export function buildArchiveMessagesFromConversation(
  messages: ConversationMessageSnapshot[],
): ChatArchive["messages"] {
  return archiveProjectableConversationMessages(messages).map((message) => ({
    role: message.role,
    content: message.content,
  }));
}

export function buildArchiveAssistantAuxFromConversation(
  messages: ConversationMessageSnapshot[],
): ChatArchive["assistantAux"] {
  return archiveProjectableConversationMessages(messages).flatMap((message, index) => {
    if (!message.aux) {
      return [];
    }
    return [
      {
        messageIndex: index,
        ...(message.aux.thinking ? { thinking: message.aux.thinking } : {}),
        ...(message.aux.compaction ? { compaction: message.aux.compaction } : {}),
        ...(message.aux.finishTaskNotice ? { finishTaskNotice: message.aux.finishTaskNotice } : {}),
      },
    ];
  });
}

/** Runtime archive projection from a persisted v2 timeline snapshot. */
export function buildChatArchiveFromTimeline(
  timeline: DesktopTimelineTurnSnapshot[],
): Pick<ChatArchive, "messages" | "assistantAux"> {
  const messages = timelineRuntimeSnapshotToMessages(timeline);
  return {
    messages: buildArchiveMessagesFromConversation(messages),
    assistantAux: buildArchiveAssistantAuxFromConversation(messages),
  };
}

export function nextMessageIdFromMessages(messages: ConversationMessageSnapshot[]): number {
  return Math.max(0, ...messages.map((message) => message.id)) + 1;
}

function cloneConversationMessages(
  messages: ConversationMessageSnapshot[],
): ConversationMessageSnapshot[] {
  return messages.map((message) => ({ ...message }));
}

function cloneSubagentTimelinesRecord(
  record: Record<string, PersistedDesktopTimelineTurnSnapshot[]>,
): Map<string, ConversationMessageSnapshot[]> {
  const next = new Map<string, ConversationMessageSnapshot[]>();
  for (const [sessionId, timeline] of Object.entries(record)) {
    next.set(sessionId, timelinePersistedSnapshotToMessages(timeline));
  }
  return next;
}

export function serializeSubagentTimelinesFromMessages(
  record: Map<string, ConversationMessageSnapshot[]>,
): Record<string, PersistedDesktopTimelineTurnSnapshot[]> | undefined {
  if (record.size === 0) {
    return undefined;
  }
  const serialized: Record<string, PersistedDesktopTimelineTurnSnapshot[]> = {};
  for (const [sessionId, messages] of record.entries()) {
    if (messages.length === 0) {
      continue;
    }
    let nextMessageId = 1;
    const timeline = DesktopMessageTimeline.fromMessages(messages, {
      allocateMessageId: () => nextMessageId++,
      reserveMessageId: (messageId) => {
        if (messageId >= nextMessageId) {
          nextMessageId = messageId + 1;
        }
      },
    });
    const persisted = normalizeTimelineSnapshotForPersistence(timeline.snapshot());
    if (persisted.length > 0) {
      serialized[sessionId] = persisted;
    }
  }
  return Object.keys(serialized).length > 0 ? serialized : undefined;
}

function archiveProjectableConversationMessages(
  messages: ConversationMessageSnapshot[],
): ConversationMessageSnapshot[] {
  return sanitizeConversationMessagesForPersistence(messages).filter(
    (message) => !message.tool || message.content.trim().length > 0,
  );
}

function cloneSubagentSessions(
  sessions: NonNullable<ChatArchive["subagentSessions"]>,
): NonNullable<ChatArchive["subagentSessions"]> {
  return cloneArchiveSubagentSessions(sessions);
}

type SessionListActivity = Pick<SessionListItem, "isBusy" | "isBlocked">;

/** Map in-memory bundle runtime to session list activity flags. */
export function sessionListActivityFromBundle(bundle?: SessionBundle): SessionListActivity {
  if (!isSessionBundleBusy(bundle)) {
    return {};
  }
  const runtime = bundle?.runtime;
  if (runtime?.hasPendingApproval() || runtime?.hasPendingQuestions()) {
    return { isBusy: true, isBlocked: true };
  }
  return { isBusy: true };
}
