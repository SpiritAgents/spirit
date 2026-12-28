import type {
  ChatArchive,
  RuntimeSubagentSessionSummary,
  SubagentSessionOrigin,
} from "@spiritagent/agent-core";
import type { ModelRef } from "@spiritagent/config";

import type { ApprovalLevel } from "./approval-level.js";
import type { HostTodoRecord } from "./tools.js";
import type { ConversationMessageSnapshot } from "./types.js";
import type { WorkLocationKind } from "./work-location.js";

export type StoredSessionKind =
  | "default"
  | "subagent"
  | "dream-collector"
  | "automation"
  | "side-chat";

export type StoredSessionTitleSource = "seed" | "llm" | "manual";

/** Bounds of the settled history seen by the model that answered, independent
 * of any model selected for a future turn. The end index is exclusive. */
export interface SessionRequestSource {
  model: ModelRef;
  start: number;
  end: number;
}

/** Where a session came from, when it was not started directly by a user. */
export interface StoredSessionOrigin {
  subagentOrigin?: SubagentSessionOrigin;
  /** Daemon-assigned collaboration tree, independent of inline navigation and forks. */
  threadRootId?: string;
  automationId?: string;
  automationRunId?: string;
  /** Session a side chat or fork was copied from. */
  sourceSessionId?: string;
  /** Effective routing key inherited across generations, independent of the parent lifetime. */
  promptCacheKey?: string;
  /** Subagents of a fork's source whose messages the fork inherited. They stay hidden. */
  internalSenders?: string[];
}

/** One row of the session list; built from session metadata only. */
export interface StoredSessionListItem {
  sessionId: string;
  kind: StoredSessionKind;
  displayName: string;
  workspaceRoot: string;
  gitBranch?: string;
  pinnedAtUnixMs?: number;
  modifiedAtUnixMs: number;
  requestSource?: SessionRequestSource;
  /** Absolute path of the session's agent-readable transcript. */
  transcriptPath: string;
  automationId?: string;
  automationRunId?: string;
}

/** A stored session with its conversation, as a client needs it to show and continue it. */
export interface StoredSessionDocument extends StoredSessionListItem {
  sessionTitleSource?: StoredSessionTitleSource;
  workLocation?: WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  approvalLevel?: ApprovalLevel;
  activeModel?: ModelRef;
  llmHistory: ChatArchive["llmHistory"];
  subagentSessions: NonNullable<ChatArchive["subagentSessions"]>;
  /** Subagents stored as sessions of their own, linked to the tool calls that started them. */
  childSessions: RuntimeSubagentSessionSummary[];
  desktopMessageTimeline: unknown[];
  desktopMessageTimelineRevision: number;
  /** Canonical conversation messages projected by the daemon from the timeline or LLM history. */
  projectedMessages?: ConversationMessageSnapshot[];
  subagentDesktopTimelines: Record<string, unknown[]>;
  /** Messages the session can be rewound to. */
  rewindableMessageIds: number[];
  /** Small client-owned state the daemon stores without interpreting it. */
  clientState?: Record<string, unknown>;
}

/** Leave the anchor absent to fork the entire current session. */
export interface StoredSessionFork {
  sessionId: string;
  anchor?: { messageId: number; listIndex?: number };
  sideChat?: { sessionId: string; paneId: string };
}

/** `session.importStored`: creates a stored session from an archive. */
export interface StoredSessionImport {
  /** ID the new session gets; the daemon picks one when it is absent. */
  sessionId?: string;
  workspaceRoot: string;
  title?: string;
  archive: ChatArchive;
  desktopMessageTimeline?: unknown[];
  sourceSessionId?: string;
  /** Kinds a client may import; other kinds are created by the daemon itself. */
  kind?: "default" | "side-chat" | "automation";
  clientState?: Record<string, unknown>;
}

/** New or changed turns of a timeline and its length after the update. */
export interface TimelineTurnsUpdate {
  /** Number of turns after the update; stored turns at or beyond it are removed. */
  turnCount: number;
  turns: Array<{ position: number; turn: unknown }>;
}

export interface SessionRewindWarning {
  changeId?: string;
  path: string;
  action: "create_file" | "edit_file" | "delete_file";
  message: string;
}

/** `session.rewind`: the session as it is after returning to before one of its user messages. */
export interface SessionRewindResult {
  archive: ChatArchive;
  desktopMessageTimeline: unknown[];
  desktopMessageTimelineRevision: number;
  /** Canonical conversation messages projected by the daemon after rewinding. */
  projectedMessages?: ConversationMessageSnapshot[];
  todos: HostTodoRecord[];
  /** Messages that still have a checkpoint after the rewind. */
  rewindableMessageIds: number[];
  restored: number;
  skipped: number;
  warnings: SessionRewindWarning[];
}
