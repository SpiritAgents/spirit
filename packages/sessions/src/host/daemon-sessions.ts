import type {
  SessionRewindResult,
  StoredSessionDocument,
  StoredSessionFork,
  StoredSessionImport,
  StoredSessionKind,
  StoredSessionListItem,
} from "@spiritagent/api/stored-sessions";
import type { HostTodoRecord } from "@spiritagent/api/tools";

import { sharedDesktopServerClient } from "./remote-runtime.js";
import { spiritDataDir } from "./storage.js";

/** Stored sessions live in the daemon; the Workbench reads and changes them only through it. */
async function call<Result>(method: string, params: Record<string, unknown>): Promise<Result> {
  const client = await sharedDesktopServerClient(spiritDataDir());
  return client.call<Result>(method, params);
}

export function listDaemonSessions(
  kinds?: readonly StoredSessionKind[],
): Promise<StoredSessionListItem[]> {
  return call("session.listStored", kinds ? { kinds } : {});
}

export type StoredSessionView = Omit<StoredSessionDocument, "llmHistory" | "subagentSessions"> & {
  initialized: boolean;
};

export function loadSessionView(sessionId: string): Promise<StoredSessionView> {
  return call("session.loadStored", { sessionId, view: "workbench" });
}

export function loadDaemonSession(sessionId: string): Promise<StoredSessionDocument> {
  return call("session.loadStored", { sessionId });
}

export function updateDaemonSession(
  sessionId: string,
  update: { title?: string; pinned?: boolean; clientState?: Record<string, unknown> },
): Promise<StoredSessionListItem> {
  return call("session.updateStored", { sessionId, ...update });
}

export function deleteDaemonSession(sessionId: string): Promise<{ deleted: boolean }> {
  return call("session.deleteStored", { sessionId });
}

/** Removes a session that never ran a turn; a session with history is left alone. */
export function discardDraftSession(sessionId: string): Promise<{ discarded: boolean }> {
  return call("session.discardDraft", { sessionId });
}

export function forkDaemonSession(input: StoredSessionFork): Promise<StoredSessionListItem> {
  return call("session.fork", { ...input });
}

export function importDaemonSession(input: StoredSessionImport): Promise<StoredSessionListItem> {
  return call("session.importStored", { ...input });
}

export function rewindDaemonSession(
  sessionId: string,
  messageId: number,
): Promise<SessionRewindResult> {
  return call("session.rewind", { sessionId, messageId });
}

export async function listSessionTodos(sessionId: string): Promise<HostTodoRecord[]> {
  const result = await call<{ todos: HostTodoRecord[] }>("host.listSessionTodos", { sessionId });
  return result.todos;
}

export async function replaceSessionTodos(
  sessionId: string,
  records: readonly HostTodoRecord[],
): Promise<void> {
  await call("host.replaceSessionTodos", { sessionId, records });
}

/** True when a daemon call failed because it does not hold the session. */
export function isSessionNotFound(error: unknown): boolean {
  const domainError = (error as { domainError?: { code?: unknown } } | undefined)?.domainError;
  return domainError?.code === "session_not_found";
}
