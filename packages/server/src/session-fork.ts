import { deriveSessionPromptCacheKey } from "@spiritagent/agent-core";
import type { StoredSessionFork } from "@spiritagent/api/stored-sessions";
import { createSessionId, isSessionId } from "@spiritagent/sessions";
import {
  deriveForkedSessionDisplayName,
  forkSessionClientState,
  historicalForkSnapshot,
} from "@spiritagent/sessions/host/fork-session";
import type { SessionStore, StoredSession } from "@spiritagent/sessions/store/session-store";

/**
 * Only data crosses a fork boundary. A branch never inherits live processes, provider
 * handles or mutable request buffers. The effective cache route survives parent deletion.
 */
export function forkSession<T>(input: {
  sourceSessionId: string;
  promptCacheKey?: string;
  target: "ephemeral" | "default" | "side-chat" | "dream-collector";
  targetSessionId?: string;
  snapshot: () => T;
}) {
  const sessionId = input.targetSessionId ?? createSessionId();
  if (!isSessionId(sessionId) || sessionId === input.sourceSessionId) {
    throw new Error("Invalid fork target.");
  }
  const promptCacheKey = input.promptCacheKey ?? deriveSessionPromptCacheKey(input.sourceSessionId);
  if (!promptCacheKey) throw new Error("Missing fork source.");
  return {
    sessionId,
    sourceSessionId: input.sourceSessionId,
    target: input.target,
    promptCacheKey,
    snapshot: structuredClone(input.snapshot()),
  };
}

export function forkStoredSession(store: SessionStore, request: StoredSessionFork): StoredSession {
  return store.transaction(() => {
    const source = store.requireSession(request.sessionId);
    const fork = forkSession({
      sourceSessionId: source.id,
      ...(source.origin?.promptCacheKey ? { promptCacheKey: source.origin.promptCacheKey } : {}),
      target: request.sideChat ? "side-chat" : "default",
      ...(request.sideChat ? { targetSessionId: request.sideChat.sessionId } : {}),
      snapshot: () => {
        const timeline = store.readTimeline(source.id);
        const presentation = store.readPresentation(source.id);
        const archive = store.readForkArchive(source.id);
        const historical =
          request.anchor &&
          historicalForkSnapshot(store, source.id, request.anchor, archive, timeline, presentation);
        return (
          historical ?? {
            archive,
            timeline: timeline?.turns ?? [],
            presentation,
            cursor: timeline?.presentationSequence ?? 0,
            todos: store.readTodos(source.id),
            through: undefined,
          }
        );
      },
    });
    const { sessionId, snapshot } = fork;
    const sourceTitle = source.title ?? "New conversation";
    store.createSession({
      id: sessionId,
      kind: request.sideChat ? "side-chat" : "default",
      workspaceRoot: source.workspaceRoot,
      title: request.sideChat ? sourceTitle : deriveForkedSessionDisplayName(sourceTitle),
      titleSource: "seed",
      ...(source.gitBranch ? { gitBranch: source.gitBranch } : {}),
      ...(source.workLocation ? { workLocation: source.workLocation } : {}),
      ...(source.worktreePath ? { worktreePath: source.worktreePath } : {}),
      ...(source.worktreeBranch ? { worktreeBranch: source.worktreeBranch } : {}),
      ...(source.modelRef ? { modelRef: source.modelRef } : {}),
      ...(source.approvalLevel ? { approvalLevel: source.approvalLevel } : {}),
      clientState: forkSessionClientState(
        snapshot.through === undefined ? source.clientState : undefined,
        request.sideChat?.paneId,
      ),
      origin: { sourceSessionId: source.id, promptCacheKey: fork.promptCacheKey },
    });
    store.copyForkPoints(source.id, sessionId, snapshot.through);
    store.saveArchive(sessionId, snapshot.archive);
    store.savePresentation(sessionId, snapshot.presentation);
    store.replaceTimeline(sessionId, snapshot.timeline, { presentationSequence: snapshot.cursor });
    // Child timelines can advance independently. Historical forks project them from
    // the checkpoint's subagent histories instead of mixing in later messages.
    if (snapshot.through === undefined) {
      for (const [scope, turns] of Object.entries(store.readSubagentTimelines(source.id))) {
        store.replaceTimeline(sessionId, turns, { scope });
      }
    }
    store.writeTodos(sessionId, snapshot.todos);
    store.updateSession(sessionId, { initialized: true });
    return store.requireSession(sessionId);
  });
}
