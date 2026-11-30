import type { ChatArchive } from "@spiritagent/agent-core";
import { DomainError } from "@spiritagent/api/errors";
import {
  createHostTodoStore,
  createSessionId,
  deleteTranscriptSessionDir,
  resolveSessionTranscriptFilePath,
} from "@spiritagent/sessions";
import {
  buildTruncatedChatArchiveForFork,
  truncateMessagesThroughIndex,
} from "@spiritagent/sessions/host/fork-session";
import {
  openSessionStore,
  type SessionStore,
  type StoredSession,
  type StoredSessionKind,
} from "@spiritagent/sessions/store/session-store";
import { readCurrentGitBranch } from "@spiritagent/workspace/git-workspace";

import type { SessionManager } from "./session-manager.js";

export interface StoredSessionContext {
  spiritDataDir: string;
  sessions: SessionManager;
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
  sessionTitleSource?: StoredSession["titleSource"];
  workLocation?: StoredSession["workLocation"];
  worktreePath?: string;
  worktreeBranch?: string;
  activePlanPath?: string;
  approvalLevel?: StoredSession["approvalLevel"];
  activeModel?: StoredSession["modelRef"];
  loopEnabled: boolean;
  llmHistory: ChatArchive["llmHistory"];
  subagentSessions: NonNullable<ChatArchive["subagentSessions"]>;
  desktopMessageTimeline: unknown[];
  desktopMessageTimelineRevision: number;
  subagentDesktopTimelines: Record<string, unknown[]>;
  /** Messages the session can be rewound to. */
  rewindableMessageIds: number[];
  clientState?: Record<string, unknown>;
}

const STORED_SESSION_KINDS = new Set<StoredSessionKind>([
  "default",
  "subagent",
  "dream-collector",
  "automation",
  "side-chat",
]);

function listItem(spiritDataDir: string, session: StoredSession): StoredSessionListItem {
  return {
    sessionId: session.id,
    kind: session.kind,
    displayName: session.title ?? "New conversation",
    workspaceRoot: session.workspaceRoot,
    ...(session.gitBranch ? { gitBranch: session.gitBranch } : {}),
    ...(session.pinnedAtUnixMs !== undefined ? { pinnedAtUnixMs: session.pinnedAtUnixMs } : {}),
    modifiedAtUnixMs: session.updatedAtUnixMs,
    transcriptPath: resolveSessionTranscriptFilePath(spiritDataDir, session.id),
    ...(session.origin?.automationId ? { automationId: session.origin.automationId } : {}),
    ...(session.origin?.automationRunId ? { automationRunId: session.origin.automationRunId } : {}),
  };
}

function requireStoredSession(store: SessionStore, sessionId: string): StoredSession {
  const session = store.getSession(sessionId);
  if (!session) {
    throw new DomainError("session_not_found", `Stored session not found: ${sessionId}`, {
      sessionId,
    });
  }
  return session;
}

function loadDocument(
  spiritDataDir: string,
  store: SessionStore,
  sessionId: string,
): StoredSessionDocument {
  const session = requireStoredSession(store, sessionId);
  const archive = store.readArchive(sessionId);
  const timeline = store.readTimeline(sessionId);
  return {
    ...listItem(spiritDataDir, session),
    ...(session.titleSource ? { sessionTitleSource: session.titleSource } : {}),
    ...(session.workLocation ? { workLocation: session.workLocation } : {}),
    ...(session.worktreePath ? { worktreePath: session.worktreePath } : {}),
    ...(session.worktreeBranch ? { worktreeBranch: session.worktreeBranch } : {}),
    ...(session.activePlanPath ? { activePlanPath: session.activePlanPath } : {}),
    ...(session.approvalLevel ? { approvalLevel: session.approvalLevel } : {}),
    ...(session.modelRef ? { activeModel: session.modelRef } : {}),
    loopEnabled: session.loopEnabled,
    llmHistory: archive.llmHistory,
    subagentSessions: archive.subagentSessions ?? [],
    desktopMessageTimeline: timeline?.turns ?? [],
    desktopMessageTimelineRevision: timeline?.revision ?? 0,
    subagentDesktopTimelines: store.readSubagentTimelines(sessionId),
    rewindableMessageIds: store.listRewindCheckpoints(sessionId).map((entry) => entry.messageId),
    ...(session.clientState ? { clientState: session.clientState } : {}),
  };
}

export async function executeStoredSessionCommand(
  method: string,
  params: Record<string, unknown>,
  context: StoredSessionContext,
): Promise<unknown> {
  const { spiritDataDir, sessions } = context;
  const store = openSessionStore(spiritDataDir);
  switch (method) {
    case "session.listStored": {
      const kinds = Array.isArray(params["kinds"])
        ? params["kinds"].filter((kind): kind is StoredSessionKind =>
            STORED_SESSION_KINDS.has(kind),
          )
        : undefined;
      return store
        .listSessions(kinds ? { kinds } : {})
        .map((session) => listItem(spiritDataDir, session));
    }
    case "session.loadStored":
      return loadDocument(spiritDataDir, store, requiredString(params, "sessionId"));
    case "session.exportStored": {
      const sessionId = requiredString(params, "sessionId");
      requireStoredSession(store, sessionId);
      return store.exportSession(sessionId);
    }
    case "session.updateStored": {
      const sessionId = requiredString(params, "sessionId");
      requireStoredSession(store, sessionId);
      if (typeof params["title"] === "string") {
        if (sessions.getSession(sessionId)) {
          await sessions.rename(sessionId, params["title"]);
        } else {
          const title = params["title"].trim();
          store.updateSession(sessionId, {
            title: title || null,
            titleSource: title ? "manual" : null,
          });
        }
      }
      if (typeof params["pinned"] === "boolean") {
        store.updateSession(sessionId, { pinnedAtUnixMs: params["pinned"] ? Date.now() : null });
      }
      if (isRecord(params["clientState"])) {
        store.updateSession(sessionId, { clientState: params["clientState"] });
      }
      return listItem(spiritDataDir, store.requireSession(sessionId));
    }
    case "session.deleteStored": {
      const sessionId = requiredString(params, "sessionId");
      const live = sessions.getSession(sessionId);
      if (live?.isBusy) {
        throw new DomainError("session_busy", "The session is busy; stop it before deleting it.", {
          sessionId,
        });
      }
      if (live) {
        await sessions.closeSession(sessionId);
      }
      const deleted = await store.deleteSession(sessionId);
      await createHostTodoStore({ spiritDataDir, scope: { sessionKey: sessionId } }).purge();
      await deleteTranscriptSessionDir(spiritDataDir, sessionId);
      return { deleted };
    }
    case "session.importStored": {
      const workspaceRoot = requiredString(params, "workspaceRoot");
      const archive = params["archive"] as ChatArchive | undefined;
      if (!archive || !Array.isArray(archive.llmHistory)) {
        throw new Error("missing archive");
      }
      const timeline = params["desktopMessageTimeline"];
      if (timeline !== undefined && !Array.isArray(timeline)) {
        throw new Error("desktop timeline must be an array");
      }
      const sessionId = createSessionId();
      const title = optionalString(params["title"]);
      const sourceSessionId = optionalString(params["sourceSessionId"]);
      const gitBranch = await readCurrentGitBranch(workspaceRoot).catch(() => undefined);
      store.transaction(() => {
        store.createSession({
          id: sessionId,
          workspaceRoot,
          ...(title ? { title, titleSource: "seed" as const } : {}),
          ...(gitBranch ? { gitBranch } : {}),
          ...(archive.approvalLevel ? { approvalLevel: archive.approvalLevel } : {}),
          ...(sourceSessionId ? { origin: { sourceSessionId } } : {}),
        });
        store.saveArchive(sessionId, archive);
        store.replaceTimeline(sessionId, timeline ?? []);
        store.updateSession(sessionId, { initialized: true });
      });
      return listItem(spiritDataDir, store.requireSession(sessionId));
    }
    case "session.fork": {
      const sourceArchive = params["archive"] as never;
      const sourceDesktopMessages = params["desktopMessages"] as never[];
      const anchorIndex = Number(params["anchorIndex"]);
      if (!Number.isSafeInteger(anchorIndex) || anchorIndex < 0) {
        throw new Error("invalid anchorIndex");
      }
      return {
        archive: buildTruncatedChatArchiveForFork(
          sourceArchive,
          sourceDesktopMessages,
          anchorIndex,
        ),
        desktopMessages: truncateMessagesThroughIndex(sourceDesktopMessages, anchorIndex),
      };
    }
    case "session.rewind": {
      const messageId = Number(params["messageId"]);
      if (!Number.isSafeInteger(messageId)) {
        throw new Error("invalid messageId");
      }
      return sessions.rewind(requiredString(params, "sessionId"), messageId);
    }
    default:
      throw new Error(`unknown stored session command: ${method}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`missing ${key}`);
  }
  return value.trim();
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}
