import { DomainError } from "@spiritagent/api/errors";
import type {
  StoredSessionDocument,
  StoredSessionKind,
  StoredSessionListItem,
} from "@spiritagent/api/stored-sessions";
import {
  createSessionId,
  isSessionId,
  resolveSessionTranscriptFilePath,
} from "@spiritagent/sessions";
import { projectConversationMessagesFromSession } from "@spiritagent/sessions/host/timeline-projection";
import {
  openSessionStore,
  type SessionStore,
  type StoredSession,
  type StoredSessionSummary,
} from "@spiritagent/sessions/store/session-store";
import { readCurrentGitBranch } from "@spiritagent/workspace/git-workspace";

import { forkStoredSession } from "./session-fork.js";
import { parseChatArchive, parseStoredSessionFork } from "./daemon/rpc-validators.js";
import type { SessionManager } from "./session-manager.js";

export interface StoredSessionContext {
  spiritDataDir: string;
  sessions: SessionManager;
}

const STORED_SESSION_KINDS = new Set<StoredSessionKind>([
  "default",
  "subagent",
  "dream-collector",
  "automation",
  "side-chat",
]);

function listItem(spiritDataDir: string, session: StoredSessionSummary): StoredSessionListItem {
  const source = session.requestSource;
  return {
    sessionId: session.id,
    kind: session.kind,
    displayName: session.title ?? "New conversation",
    workspaceRoot: session.workspaceRoot,
    ...(session.gitBranch ? { gitBranch: session.gitBranch } : {}),
    ...(session.pinnedAtUnixMs !== undefined ? { pinnedAtUnixMs: session.pinnedAtUnixMs } : {}),
    modifiedAtUnixMs: session.updatedAtUnixMs,
    ...(source
      ? { requestSource: { model: source.model, start: source.start, end: source.end } }
      : {}),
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
  { spiritDataDir, sessions }: StoredSessionContext,
  store: SessionStore,
  sessionId: string,
  options?: { includeProjectedMessages?: boolean; view?: "workbench" | "header" },
) {
  const session = requireStoredSession(store, sessionId);
  const header = {
    ...listItem(spiritDataDir, session),
    ...(session.titleSource ? { sessionTitleSource: session.titleSource } : {}),
    rewindableMessageIds: store.listRewindCheckpoints(sessionId).map((entry) => entry.messageId),
  };
  if (options?.view === "header") {
    const { sessionTitleSource, rewindableMessageIds, ...session } = header;
    return { session, sessionTitleSource, rewindableMessageIds };
  }
  const timeline = store.readTimeline(sessionId);
  const workbench = options?.view === "workbench";
  const archive = workbench && timeline?.turns.length ? undefined : store.readArchive(sessionId);
  const includeProjectedMessages = workbench
    ? !timeline?.turns.length
    : options?.includeProjectedMessages !== false;
  let projectedMessages: StoredSessionDocument["projectedMessages"];
  if (includeProjectedMessages && archive) {
    const presentation = store.readPresentation(sessionId);
    const acknowledgedSeq = timeline?.presentationSequence ?? 0;
    // A crash can leave the journal acknowledgement behind the saved timeline.
    const pendingPresentationEntries =
      presentation.sequence > acknowledgedSeq
        ? presentation.entries.filter((entry) => entry.sequence > acknowledgedSeq)
        : [];
    projectedMessages = projectConversationMessagesFromSession({
      timeline: timeline?.turns,
      presentationEntries: pendingPresentationEntries,
      llmHistory: archive.llmHistory,
      taskNotifications: archive.backgroundTaskNotifications,
      resolveSender: (senderId) => sessions.historySender(senderId, sessionId),
      threadTitle: (threadId) => sessions.threadTitle(threadId),
    });
  }
  return {
    ...header,
    ...(session.workLocation ? { workLocation: session.workLocation } : {}),
    ...(session.worktreePath ? { worktreePath: session.worktreePath } : {}),
    ...(session.worktreeBranch ? { worktreeBranch: session.worktreeBranch } : {}),
    ...(session.approvalLevel ? { approvalLevel: session.approvalLevel } : {}),
    ...(session.modelRef
      ? {
          activeModel: { providerId: session.modelRef.providerId, name: session.modelRef.name },
        }
      : {}),
    ...(workbench
      ? { initialized: session.initialized }
      : {
          llmHistory: archive!.llmHistory,
          subagentSessions: archive!.subagentSessions ?? [],
        }),
    childSessions: sessions.nativeSubagentSummariesForParent(sessionId),
    desktopMessageTimeline: timeline?.turns ?? [],
    desktopMessageTimelineRevision: timeline?.revision ?? 0,
    ...(projectedMessages !== undefined ? { projectedMessages } : {}),
    subagentDesktopTimelines: store.readSubagentTimelines(sessionId),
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
      const workspaceRoot = optionalString(params["workspaceRoot"]);
      const gitBranch = optionalString(params["gitBranch"]);
      const modifiedSinceUnixMs = optionalFiniteNumber(
        params["modifiedSinceUnixMs"] ?? params["modifiedSince"],
      );
      const limit = optionalPositiveInt(params["limit"]);
      const rows = store.listSessionSummaries({
        ...(kinds ? { kinds } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
      });
      const items: StoredSessionListItem[] = [];
      for (let i = 0; i < rows.length; i += 1) {
        const session = rows[i]!;
        // `listSessionSummaries` is ordered by `updated_at DESC, id`, so earlier rows cannot match.
        if (modifiedSinceUnixMs !== undefined && session.updatedAtUnixMs < modifiedSinceUnixMs) {
          break;
        }
        if (gitBranch !== undefined && session.gitBranch !== gitBranch) {
          continue;
        }
        items.push(listItem(spiritDataDir, session));
        if (limit !== undefined && items.length >= limit) {
          break;
        }
      }
      return items;
    }
    case "session.loadStored": {
      const includeProjectedMessages =
        typeof params["includeProjectedMessages"] === "boolean"
          ? params["includeProjectedMessages"]
          : true;
      return loadDocument({ spiritDataDir, sessions }, store, requiredString(params, "sessionId"), {
        includeProjectedMessages,
        ...(params["view"] === "workbench" || params["view"] === "header"
          ? { view: params["view"] }
          : {}),
      });
    }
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
      sessions.onStoredSessionUpdated(sessionId);
      return listItem(spiritDataDir, store.requireSession(sessionId));
    }
    case "session.deleteStored": {
      const sessionId = requiredString(params, "sessionId");
      const live = sessions.getSession(sessionId);
      if (live?.isBusy || sessions.hasActiveBackgroundTasks(sessionId)) {
        throw new DomainError(
          "session_busy",
          "The session is busy or has active background tasks; stop or close it before deleting it.",
          {
            sessionId,
          },
        );
      }
      if (live) {
        await sessions.closeSession(sessionId);
      }
      const deleted = await store.deleteSession(sessionId);
      if (deleted) {
        sessions.onStoredSessionDeleted(sessionId);
        void sessions.workspaceCatalog.notifyIfChanged().catch(() => {});
      }
      return { deleted };
    }
    case "session.discardDraft":
      return sessions.discardDraft(requiredString(params, "sessionId"));
    case "session.importStored": {
      const workspaceRoot = requiredString(params, "workspaceRoot");
      const archive = parseChatArchive(params["archive"]);
      const timeline = params["desktopMessageTimeline"];
      if (timeline !== undefined && !Array.isArray(timeline)) {
        throw new Error("desktop timeline must be an array");
      }
      const sessionId = optionalString(params["sessionId"]) ?? createSessionId();
      if (!isSessionId(sessionId) || store.getSession(sessionId)) {
        throw new Error("the session ID is invalid or already in use");
      }
      const title = optionalString(params["title"]);
      const sourceSessionId = optionalString(params["sourceSessionId"]);
      const kind = params["kind"];
      if (
        kind !== undefined &&
        kind !== "default" &&
        kind !== "side-chat" &&
        kind !== "automation"
      ) {
        throw new Error("invalid kind");
      }
      const clientState = params["clientState"];
      if (clientState !== undefined && !isRecord(clientState)) {
        throw new Error("client state must be an object");
      }
      const gitBranch =
        params["gitBranch"] === null
          ? undefined
          : typeof params["gitBranch"] === "string"
            ? params["gitBranch"].trim() || undefined
            : await readCurrentGitBranch(workspaceRoot).catch(() => undefined);
      store.transaction(() => {
        store.createSession({
          id: sessionId,
          ...(kind ? { kind } : {}),
          workspaceRoot,
          ...(clientState ? { clientState } : {}),
          ...(title ? { title, titleSource: "seed" as const } : {}),
          ...(gitBranch ? { gitBranch } : {}),
          ...(archive.approvalLevel ? { approvalLevel: archive.approvalLevel } : {}),
          ...(sourceSessionId ? { origin: { sourceSessionId } } : {}),
        });
        store.saveArchive(sessionId, archive);
        store.replaceTimeline(sessionId, timeline ?? []);
        store.updateSession(sessionId, { initialized: true });
      });
      void sessions.workspaceCatalog.notifyIfChanged().catch(() => {});
      return listItem(spiritDataDir, store.requireSession(sessionId));
    }
    case "session.fork": {
      const request = parseStoredSessionFork(params);
      const { sessionId } = request;
      requireStoredSession(store, sessionId);
      const live = sessions.getSession(sessionId);
      if (live?.isBusy || live?.queuedTurns) {
        throw new DomainError("session_busy", "Cannot fork a busy session.", { sessionId });
      }
      const session = forkStoredSession(store, request, sessions);
      void sessions.workspaceCatalog.notifyIfChanged().catch(() => {});
      return listItem(spiritDataDir, session);
    }
    case "session.rewind": {
      const messageId = Number(params["messageId"]);
      if (!Number.isSafeInteger(messageId)) {
        throw new Error("invalid messageId");
      }
      return sessions.rewind(
        requiredString(params, "sessionId"),
        messageId,
        params["view"] === "conversation",
      );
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

function optionalFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optionalPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}
