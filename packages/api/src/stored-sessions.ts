import type { ChatArchive, SubagentSessionOrigin } from "@spiritagent/agent-core";
import type { ModelRef } from "@spiritagent/config";

import type { ApprovalLevel } from "./approval-level.js";
import type { HostTodoRecord } from "./tools.js";
import type { WorkLocationKind } from "./work-location.js";

export type StoredSessionKind =
  | "default"
  | "subagent"
  | "dream-collector"
  | "automation"
  | "side-chat";

export type StoredSessionTitleSource = "seed" | "llm" | "manual";

/** Where a session came from, when it was not started directly by a user. */
export interface StoredSessionOrigin {
  subagentOrigin?: SubagentSessionOrigin;
  automationId?: string;
  automationRunId?: string;
  /** Session a side chat or fork was copied from. */
  sourceSessionId?: string;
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
  activePlanPath?: string;
  approvalLevel?: ApprovalLevel;
  activeModel?: ModelRef;
  loopEnabled: boolean;
  llmHistory: ChatArchive["llmHistory"];
  subagentSessions: NonNullable<ChatArchive["subagentSessions"]>;
  desktopMessageTimeline: unknown[];
  desktopMessageTimelineRevision: number;
  subagentDesktopTimelines: Record<string, unknown[]>;
  /** Messages the session can be rewound to. */
  rewindableMessageIds: number[];
  /** Small client-owned state the daemon stores without interpreting it. */
  clientState?: Record<string, unknown>;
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

/** `session.pushDesktopTimeline`: the changed turns of a session's timeline. */
export interface DesktopTimelinePush extends TimelineTurnsUpdate {
  sessionId: string;
  /** Presentation sequence the pushed timeline reflects. */
  presentationSequence: number;
  /** Changed turns of subagent timelines, by subagent session ID. */
  subagentTimelines?: Record<string, TimelineTurnsUpdate>;
  /** When present, subagent timelines of other subagent sessions are dropped. */
  retainSubagentTimelines?: string[];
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
  todos: HostTodoRecord[];
  /** Messages that still have a checkpoint after the rewind. */
  rewindableMessageIds: number[];
  restored: number;
  skipped: number;
  warnings: SessionRewindWarning[];
}
