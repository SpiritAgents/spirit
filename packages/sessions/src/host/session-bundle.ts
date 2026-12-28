import type {
  ChatArchive,
  RuntimeEvent,
  RuntimeSubagentSessionSummary,
  ToolAgentActiveSkill,
} from "@spiritagent/agent-core";
import type { StoredSessionKind } from "@spiritagent/api/stored-sessions";
import type { DesktopToolRequest } from "@spiritagent/api/commands";
import type { ApprovalLevel } from "@spiritagent/api/approval-level";
import type { WorkLocationKind } from "@spiritagent/api/work-location";

import type { ModelRef } from "@spiritagent/api/types";

import type { RemoteDesktopRuntime } from "./remote-runtime.js";
import type { DesktopToolExecutor } from "./tool-executor.js";

import type {
  ActiveSessionSnapshot,
  ConversationContextUsageSnapshot,
  ConversationMessageSnapshot,
  FileRewindWarning,
} from "@spiritagent/api/types";
import type { QueuedUserTurn } from "./message-queue.js";
import {
  isWorktreeBootstrapInFlight,
  type PendingWorktreeBootstrap,
} from "./worktree-bootstrap-card.js";
import type { DesktopTimelineSegmentKind, DesktopMessageTimeline } from "./message-timeline.js";
import { createSessionId } from "../session-id.js";
import type { RestoredSessionState } from "./sessions.js";
import type { SubagentConversationProjection } from "./subagent-conversation-projection.js";
import { DesktopMessageTimeline as TimelineCtor } from "./message-timeline.js";

/** What the daemon holds of a bundle's client-pushed state, so a push sends only what changed. */
export interface PersistedSessionState {
  /** Fingerprint of each stored timeline turn by position; unknown until the first push. */
  timeline?: string[];
  /** The same for each subagent timeline, by subagent session ID. */
  subagentTimelines: Map<string, string[]>;
  /** Presentation sequence of the stored timeline; unknown until the first push. */
  presentationSequence?: number;
  /** Serialized client state as last stored. */
  clientState: string;
}

export interface DeferredRuntimeRefreshIntent {
  /**
   * "full" performs a full runtime refresh (session-end hook, metadata refresh, reopen);
   * "inference-preference" only re-syncs daemon transport/knob config when idle.
   */
  kind: "full" | "inference-preference";
  /**
   * When true, the subsequent refresh must pass `refreshDaemonConfig: true` so the daemon
   * runs `session.replaceConfig` even when the target `modelRef` is unchanged.
   */
  refreshDaemonConfig: boolean;
  /** A full refresh can also carry a pending preference edit for one model. */
  preferenceModel?: ModelRef;
  /**
   * The daemon refused the refresh because it still uses the session's configuration. The next
   * attempt waits for a turn to end, a background run to be released, or the next user turn.
   */
  refusedByDaemon?: boolean;
}

export function mergeDeferredRuntimeRefresh(
  current: DeferredRuntimeRefreshIntent | undefined,
  incoming: Partial<DeferredRuntimeRefreshIntent> = {},
): DeferredRuntimeRefreshIntent {
  const incomingKind = incoming.kind ?? "full";
  const kind: "full" | "inference-preference" =
    current?.kind === "full" || incomingKind === "full" ? "full" : "inference-preference";
  const refreshDaemonConfig =
    current?.refreshDaemonConfig === true ||
    incoming.refreshDaemonConfig === true ||
    incomingKind === "inference-preference";
  const preferenceModel = incoming.preferenceModel ?? current?.preferenceModel;
  return { kind, refreshDaemonConfig, ...(preferenceModel ? { preferenceModel } : {}) };
}

export function deferRuntimeRefreshWhileBusy(
  bundle: { deferredRuntimeRefreshWhileBusy?: DeferredRuntimeRefreshIntent },
  incoming: Partial<DeferredRuntimeRefreshIntent> = {},
): void {
  bundle.deferredRuntimeRefreshWhileBusy = mergeDeferredRuntimeRefresh(
    bundle.deferredRuntimeRefreshWhileBusy,
    incoming,
  );
}

export interface SessionBundle {
  /** Session ID. It is assigned when the bundle is created and never changes. */
  id: string;
  /**
   * True until the first user turn is submitted. A draft lives only in memory: it is not
   * listed, and it is discarded when it is dropped without a turn.
   */
  draft: boolean;
  sessionKind: StoredSessionKind;
  /** Split pane the session was created for: a pane's draft, or its side chat. */
  paneId?: string;
  /** Created for a browser page, so the foreground must not reuse it while it is empty. */
  isPageSession?: true;
  /** True once the daemon holds a session with this ID. */
  storedInDaemon: boolean;
  persisted: PersistedSessionState;
  workspaceRoot: string;
  /** Per-pane workspace binding; foreground syncs to global config on activation. */
  workspaceBinding?: import("@spiritagent/api/types").DesktopWorkspaceBinding;
  /** Git snapshot for background panes whose workspace differs from host state. */
  scopedGit?: import("@spiritagent/api/types").DesktopGitSnapshot;
  activeSession?: ActiveSessionSnapshot;
  messages: ConversationMessageSnapshot[];
  messageTimeline: DesktopMessageTimeline;
  archiveHistory: ChatArchive["llmHistory"];
  archiveSubagentSessions: NonNullable<ChatArchive["subagentSessions"]>;
  /** Subagents known when the session was loaded; an attached runtime has the current ones. */
  storedChildSessions: readonly RuntimeSubagentSessionSummary[];
  approvalLevel: ApprovalLevel;
  activeModel?: ModelRef;
  pendingGitBranch?: string;
  workLocation: WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  /** User messages the session can be rewound to. */
  rewindableMessageIds: Set<number>;
  rewindWarnings: FileRewindWarning[];
  messageIdCounter: number;
  currentTurnSkills: ToolAgentActiveSkill[];
  nextTimelineAssistantSegmentKind: DesktopTimelineSegmentKind;
  /**
   * Per-session deferred refresh recorded while the runtime was busy; coalesces subsequent
   * deferred requests monotonically so daemon config rebind intent is never dropped.
   */
  deferredRuntimeRefreshWhileBusy?: DeferredRuntimeRefreshIntent;
  deferredRuntimeHostEvents: RuntimeEvent<DesktopToolRequest>[];
  /** Provider builtin preview callIds applied in a prior drain (for deferring terminal previews). */
  responsesBuiltInPreviewSeenCallIds: Set<string>;
  runtime?: RemoteDesktopRuntime;
  /** Why the session's runtime last failed, until it works again. */
  runtimeError?: string;
  /** Composer subscriptions span runtime replacements for the same session. */
  readonly predictionConsumers: Set<string>;
  /** Fingerprint of host config used when `runtime` was last built for this bundle. */
  runtimeActivationSignature?: string;
  toolExecutor?: DesktopToolExecutor;
  toolExecutorWorkspaceRoot?: string;
  cachedTodoSnapshot?: import("@spiritagent/api/types").ConversationTodoSnapshot;
  /** Bumped on rewind restore; exposed as `conversation.revision` in snapshots. */
  conversationRevision: number;
  /** Projection cache for refreshArchiveFromRuntime: skip recomputation while the timeline instance + revision are unchanged. */
  archiveProjectionCache?: {
    timeline: DesktopMessageTimeline;
    revision: number;
    archiveMessages: ChatArchive["messages"];
    archiveAssistantAux: ChatArchive["assistantAux"];
  };
  /** Persistence throttling for busy ticks: last tick persistence time (in-memory only, not persisted). */
  lastTickPersistAtMs?: number;
  /** Unix ms when the session was pinned; drives sidebar Pinned grouping. Absent when unpinned. */
  pinnedAtUnixMs?: number;
  contextUsage?: ConversationContextUsageSnapshot;
  /** Latest real upstream input usage for conditional service tiers; live only, never persisted. */
  lastInputTokens?: number;
  /** First Worktree message: gates the LLM turn until the background bootstrap completes. Not persisted. */
  pendingWorktreeBootstrap?: PendingWorktreeBootstrap;
  /** Per-session user message queue (projected in snapshot until sent). */
  queuedUserTurns: QueuedUserTurn[];
  /** Desktop projection of SubAgent sub-sessions (isomorphic to the main timeline, including Thought/Compaction/tool cards). */
  subagentDesktopMessagesBySessionId: Map<string, ConversationMessageSnapshot[]>;
  subagentConversationProjections: Map<string, SubagentConversationProjection>;
  /**
   * Optional `<basic_info>` host override for daemon session.create.
   * Set when the Desktop Web client provides clientHost; Electron leaves undefined (server defaults to Desktop).
   */
  basicInfoHost?: { kind: "Web"; url: string };
}

export const DRAFT_SESSION_DISPLAY_NAME = "New conversation";

export function nextMessageIdFromMessages(messages: ConversationMessageSnapshot[]): number {
  return Math.max(0, ...messages.map((message) => message.id)) + 1;
}

export function isSessionBundleBusy(bundle: SessionBundle | undefined): boolean {
  if (!bundle) {
    return false;
  }
  if (isWorktreeBootstrapInFlight(bundle.pendingWorktreeBootstrap)) {
    return true;
  }
  return bundle.runtime?.isBusy() === true;
}

export function createEmptySessionBundle(
  workspaceRoot: string,
  options: {
    id?: string;
    paneId?: string;
    isPageSession?: true;
    sessionKind?: StoredSessionKind;
  } = {},
): SessionBundle {
  const messages: ConversationMessageSnapshot[] = [];
  const id = options.id ?? createSessionId();
  let nextMessageId = 1;
  const bundle: SessionBundle = {
    id,
    draft: true,
    sessionKind: options.sessionKind ?? "default",
    ...(options.paneId ? { paneId: options.paneId } : {}),
    ...(options.isPageSession ? { isPageSession: true } : {}),
    storedInDaemon: false,
    persisted: { timeline: [], subagentTimelines: new Map(), clientState: "{}" },
    activeSession: draftActiveSession(id, options.sessionKind, options.paneId),
    workspaceRoot,
    messages,
    messageTimeline: TimelineCtor.fromMessages(messages, {
      allocateMessageId: () => {
        const allocated = Math.max(nextMessageId, bundle.messageIdCounter);
        nextMessageId = allocated + 1;
        bundle.messageIdCounter = nextMessageId;
        return allocated;
      },
      reserveMessageId: (messageId) => {
        if (messageId >= nextMessageId) {
          nextMessageId = messageId + 1;
        }
        if (messageId >= bundle.messageIdCounter) {
          bundle.messageIdCounter = messageId + 1;
        }
      },
    }),
    archiveHistory: [],
    archiveSubagentSessions: [],
    storedChildSessions: [],
    approvalLevel: "default",
    workLocation: "local",
    rewindableMessageIds: new Set(),
    rewindWarnings: [],
    messageIdCounter: 1,
    currentTurnSkills: [],
    nextTimelineAssistantSegmentKind: "initial",
    deferredRuntimeRefreshWhileBusy: undefined,
    deferredRuntimeHostEvents: [],
    responsesBuiltInPreviewSeenCallIds: new Set(),
    queuedUserTurns: [],
    predictionConsumers: new Set(),
    conversationRevision: 0,
    subagentDesktopMessagesBySessionId: new Map(),
    subagentConversationProjections: new Map(),
  };
  return bundle;
}

export function draftActiveSession(
  id: string,
  sessionKind: StoredSessionKind = "default",
  paneId?: string,
): ActiveSessionSnapshot {
  return {
    sessionId: id,
    displayName: DRAFT_SESSION_DISPLAY_NAME,
    kind: "stored",
    draft: true,
    ...(sessionKind === "side-chat" ? { sideChat: true } : {}),
    ...(paneId ? { paneId } : {}),
  };
}

/** The first user turn makes a draft a session the daemon lists. */
export function markSessionStarted(bundle: SessionBundle): void {
  bundle.draft = false;
  if (bundle.activeSession) {
    delete bundle.activeSession.draft;
  }
}

export function sessionBundleFromRestored(
  workspaceRoot: string,
  restored: RestoredSessionState,
  createTimeline: (
    messages: ConversationMessageSnapshot[],
    timelineSnapshot?: import("./message-timeline.js").DesktopTimelineTurnSnapshot[],
  ) => DesktopMessageTimeline,
): SessionBundle {
  const id = restored.activeSession.sessionId;
  // A stored session without a turn is a draft another launch left behind.
  const draft =
    restored.activeSession.kind !== "ephemeral" &&
    restored.messages.length === 0 &&
    restored.archiveHistory.length === 0;
  const messageTimeline = createTimeline(restored.messages, restored.desktopMessageTimeline);
  const messages = messageTimeline.toMessages();
  return {
    id,
    draft,
    sessionKind: restored.sessionKind,
    ...(restored.paneId ? { paneId: restored.paneId } : {}),
    storedInDaemon: restored.activeSession.kind !== "ephemeral",
    persisted: { timeline: [], subagentTimelines: new Map(), clientState: "{}" },
    workspaceRoot,
    activeSession: {
      ...restored.activeSession,
      ...(draft ? { draft: true } : {}),
      ...(restored.sessionKind === "side-chat" ? { sideChat: true } : {}),
      ...(restored.paneId ? { paneId: restored.paneId } : {}),
    },
    messages,
    messageTimeline,
    archiveHistory: restored.archiveHistory,
    archiveSubagentSessions: restored.archiveSubagentSessions,
    storedChildSessions: restored.childSessions,
    approvalLevel: restored.approvalLevel,
    ...(restored.activeModel ? { activeModel: restored.activeModel } : {}),
    workLocation: restored.workLocation ?? "local",
    ...(restored.worktreePath ? { worktreePath: restored.worktreePath } : {}),
    ...(restored.worktreeBranch ? { worktreeBranch: restored.worktreeBranch } : {}),
    rewindableMessageIds: new Set(restored.rewindableMessageIds),
    rewindWarnings: [],
    messageIdCounter: nextMessageIdFromMessages(restored.messages),
    currentTurnSkills: [],
    nextTimelineAssistantSegmentKind: "initial",
    deferredRuntimeRefreshWhileBusy: undefined,
    deferredRuntimeHostEvents: [],
    responsesBuiltInPreviewSeenCallIds: new Set(),
    queuedUserTurns: restored.queuedUserTurns ? [...restored.queuedUserTurns] : [],
    predictionConsumers: new Set(),
    conversationRevision: 0,
    ...(restored.pinnedAtUnixMs ? { pinnedAtUnixMs: restored.pinnedAtUnixMs } : {}),
    ...(restored.contextUsage ? { contextUsage: { ...restored.contextUsage } } : {}),
    subagentDesktopMessagesBySessionId: restored.subagentDesktopMessagesBySessionId
      ? new Map(
          [...restored.subagentDesktopMessagesBySessionId.entries()].map(
            ([sessionId, messages]) => [sessionId, messages.map((message) => ({ ...message }))],
          ),
        )
      : new Map(),
    subagentConversationProjections: new Map(),
  };
}

/** Clears a draft for reuse as a new empty session; its ID and daemon session stay. */
export function resetDraftBundle(bundle: SessionBundle): void {
  // The runtime must be configured again before the next turn.
  bundle.runtimeActivationSignature = undefined;
  bundle.activeSession = draftActiveSession(bundle.id, bundle.sessionKind, bundle.paneId);
  bundle.approvalLevel = "default";
  bundle.activeModel = undefined;
  bundle.pendingGitBranch = undefined;
  bundle.workLocation = "local";
  delete bundle.worktreePath;
  delete bundle.worktreeBranch;
  bundle.rewindWarnings = [];
  bundle.currentTurnSkills = [];
  bundle.nextTimelineAssistantSegmentKind = "initial";
  bundle.deferredRuntimeRefreshWhileBusy = undefined;
  bundle.cachedTodoSnapshot = undefined;
  bundle.contextUsage = undefined;
  bundle.lastInputTokens = undefined;
  bundle.pendingWorktreeBootstrap = undefined;
  bundle.runtimeError = undefined;
  bundle.queuedUserTurns = [];
}
