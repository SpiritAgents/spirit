import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionListItem } from "@spiritagent/api/types";
import { flushDesktopRendererStorage } from "@/lib/desktop-renderer-storage";
import { readStorageItem, removeStorageItem, writeStorageItem } from "@/lib/safe-storage";

const STORAGE_KEY = "spirit-desktop-unseen-completed-session-ids";

function readUnseenCompletions(raw = readStorageItem(STORAGE_KEY)): Set<string> {
  if (raw) {
    try {
      const ids: unknown = JSON.parse(raw);
      if (Array.isArray(ids)) {
        return new Set(ids.filter((id) => typeof id === "string" && id.trim()));
      }
    } catch {
      // A damaged entry should not prevent the sidebar from loading.
    }
  }
  return new Set();
}

export function useSessionAttention() {
  const [unseenCompletedSessionIds, setUnseenCompletedSessionIds] = useState(readUnseenCompletions);
  const unseenRef = useRef(unseenCompletedSessionIds);
  const busyRef = useRef(new Set<string>());

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) {
        // Another tab may have written again since the event was queued.
        const latest = readUnseenCompletions();
        // A read in another tab consumes the pending busy-to-idle transition here too.
        for (const id of readUnseenCompletions(event.oldValue)) {
          if (!latest.has(id)) busyRef.current.delete(id);
        }
        unseenRef.current = latest;
        setUnseenCompletedSessionIds(latest);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const commit = useCallback((next: Set<string>) => {
    const current = unseenRef.current;
    if (next.size === current.size && [...next].every((id) => current.has(id))) {
      return;
    }
    unseenRef.current = next;
    setUnseenCompletedSessionIds(next);

    // Apply only this tab's changes, even if a storage event is still pending.
    const stored = readUnseenCompletions();
    for (const id of current) {
      if (!next.has(id)) stored.delete(id);
    }
    for (const id of next) {
      if (!current.has(id)) stored.add(id);
    }
    if (stored.size === 0) {
      removeStorageItem(STORAGE_KEY);
    } else {
      writeStorageItem(STORAGE_KEY, JSON.stringify([...stored]));
    }
    flushDesktopRendererStorage();
  }, []);

  const acknowledgeSessionAttention = useCallback(
    (sessionId: string) => {
      if (unseenRef.current.has(sessionId)) {
        const next = new Set(unseenRef.current);
        next.delete(sessionId);
        commit(next);
      }
    },
    [commit],
  );

  const reconcileSessionAttention = useCallback(
    (list: SessionListItem[], webViewingSessionId: string) => {
      // Only a successful full list can retire badges for sessions that disappeared.
      const busy = new Set<string>();
      const unseen = new Set<string>();
      for (const session of list) {
        const { sessionId } = session;
        if (session.isBusy) {
          busy.add(sessionId);
          continue;
        }
        // The host's active session can differ from the thread open in a Web client.
        const active = webViewingSessionId ? webViewingSessionId === sessionId : session.isActive;
        if (
          !active &&
          !session.isBlocked &&
          (busyRef.current.has(sessionId) || unseenRef.current.has(sessionId))
        ) {
          unseen.add(sessionId);
        }
      }
      busyRef.current = busy;
      commit(unseen);
    },
    [commit],
  );

  return { unseenCompletedSessionIds, acknowledgeSessionAttention, reconcileSessionAttention };
}
