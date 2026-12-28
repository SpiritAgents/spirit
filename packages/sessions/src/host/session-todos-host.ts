import type { HostTodoRecord } from "@spiritagent/api/tools";

import type { ConversationTodoSnapshot } from "@spiritagent/api/types";
import type { SessionBundle } from "./session-bundle.js";
import { listSessionTodos, replaceSessionTodos } from "./daemon-sessions.js";
import { mapHostTodoToDesktopItem } from "./todos.js";

export interface PendingTodoClearing {
  untilUnixMs: number;
  items: HostTodoRecord[];
  timer: ReturnType<typeof setTimeout>;
}

export interface SessionTodosHostContext {
  /** Completed todo lists that stay visible for a moment before they are cleared, by session ID. */
  todoClearingBySession(): Map<string, PendingTodoClearing>;
  runSerialized<T>(work: () => Promise<T>, label?: string): Promise<T>;
  bundleForSession(sessionId: string): SessionBundle | undefined;
  emitLiveSnapshotUpdate(): void;
}

export function cancelTodoClearing(ctx: SessionTodosHostContext, sessionId: string): void {
  const pending = ctx.todoClearingBySession().get(sessionId);
  if (!pending) {
    return;
  }
  clearTimeout(pending.timer);
  ctx.todoClearingBySession().delete(sessionId);
}

function scheduleTodoClearing(
  ctx: SessionTodosHostContext,
  sessionId: string,
  items: HostTodoRecord[],
): void {
  cancelTodoClearing(ctx, sessionId);
  const untilUnixMs = Date.now() + 1000;
  const timer = setTimeout(() => {
    void ctx.runSerialized(async () => {
      const pending = ctx.todoClearingBySession().get(sessionId);
      if (!pending || pending.timer !== timer) {
        return;
      }
      ctx.todoClearingBySession().delete(sessionId);
      await replaceSessionTodos(sessionId, []);
      const bundle = ctx.bundleForSession(sessionId);
      if (bundle) {
        await refreshTodoSnapshotForBundle(ctx, bundle);
      }
      ctx.emitLiveSnapshotUpdate();
    });
  }, 1000);
  ctx
    .todoClearingBySession()
    .set(sessionId, { untilUnixMs, items: items.map((item) => ({ ...item })), timer });
}

export async function refreshTodoSnapshotForBundle(
  ctx: SessionTodosHostContext,
  bundle: SessionBundle,
): Promise<void> {
  bundle.cachedTodoSnapshot = await buildConversationTodoSnapshot(ctx, bundle);
}

/** The session's todos as the daemon stores them; a session it does not hold has none. */
async function buildConversationTodoSnapshot(
  ctx: SessionTodosHostContext,
  bundle: SessionBundle,
): Promise<ConversationTodoSnapshot | undefined> {
  const pendingClearing = ctx.todoClearingBySession().get(bundle.id);
  if (pendingClearing) {
    return {
      items: pendingClearing.items.map(mapHostTodoToDesktopItem),
      clearingUntilUnixMs: pendingClearing.untilUnixMs,
    };
  }
  if (!bundle.storedInDaemon) {
    return undefined;
  }

  const records = await listSessionTodos(bundle.id);
  if (records.length === 0) {
    return undefined;
  }

  if (records.every((record) => record.status === "completed")) {
    scheduleTodoClearing(ctx, bundle.id, records);
    return {
      items: records.map(mapHostTodoToDesktopItem),
      clearingUntilUnixMs: Date.now() + 1000,
    };
  }

  return {
    items: records.map(mapHostTodoToDesktopItem),
  };
}
