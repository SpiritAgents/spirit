import { useCallback, useEffect, useEffectEvent, useState } from "react";

import { computeWorkspaceFileReferenceSuggestions } from "@spiritagent/api/workspace-file-reference-query";

import type { WorkspaceFileReferenceIndexSnapshot } from "@spiritagent/api/types";

const INITIAL_POLL_INTERVAL_MS = 50;
const MAX_POLL_INTERVAL_MS = 500;
const PRIME_RETRY_INTERVAL_MS = 2000;
const EMPTY_FILES: string[] = [];

type WorkspaceFileIndexCachedSnapshot = {
  key: string;
  files: string[];
};

type WorkspaceFileIndexSubscriber = {
  prime: () => Promise<void>;
  get: () => Promise<WorkspaceFileReferenceIndexSnapshot>;
  onChange: (snapshot: WorkspaceFileIndexCachedSnapshot | null) => void;
};

type WorkspaceFileIndexEntry = {
  key: string;
  snapshot: WorkspaceFileIndexCachedSnapshot | null;
  subscribers: Set<WorkspaceFileIndexSubscriber>;
  cancelled: boolean;
  polling: boolean;
  sleepTimer: number | undefined;
  resolveSleep: (() => void) | undefined;
};

const workspaceFileIndexStore = new Map<string, WorkspaceFileIndexEntry>();

function getActiveSubscriber(
  entry: WorkspaceFileIndexEntry,
): WorkspaceFileIndexSubscriber | undefined {
  return entry.subscribers.values().next().value;
}

function clearEntryTimer(entry: WorkspaceFileIndexEntry): void {
  if (entry.sleepTimer !== undefined) {
    window.clearTimeout(entry.sleepTimer);
    entry.sleepTimer = undefined;
  }
  const resolveSleep = entry.resolveSleep;
  entry.resolveSleep = undefined;
  resolveSleep?.();
}

function startWorkspaceFileIndexPoll(entry: WorkspaceFileIndexEntry): void {
  if (entry.polling || entry.snapshot !== null || entry.cancelled) {
    return;
  }
  entry.polling = true;

  const poll = async () => {
    let elapsedSincePrimeMs = 0;
    let pollIntervalMs = INITIAL_POLL_INTERVAL_MS;

    const requestPrime = () => {
      const subscriber = getActiveSubscriber(entry);
      if (!subscriber) {
        return;
      }
      elapsedSincePrimeMs = 0;
      void subscriber.prime().catch(() => undefined);
    };

    requestPrime();

    while (!entry.cancelled) {
      const subscriber = getActiveSubscriber(entry);
      if (!subscriber) {
        entry.polling = false;
        return;
      }

      try {
        const snapshot = await subscriber.get();
        if (entry.cancelled) {
          entry.polling = false;
          return;
        }
        if (snapshot.ready) {
          const nextSnapshot: WorkspaceFileIndexCachedSnapshot = {
            key: entry.key,
            files: snapshot.files,
          };
          entry.snapshot = nextSnapshot;
          entry.polling = false;
          for (const listener of entry.subscribers) {
            listener.onChange(nextSnapshot);
          }
          return;
        }
      } catch {
        // Index still building or host not ready; keep polling with backoff.
      }

      if (elapsedSincePrimeMs >= PRIME_RETRY_INTERVAL_MS) {
        requestPrime();
      }

      const waitMs = pollIntervalMs;
      await new Promise<void>((resolve) => {
        if (entry.cancelled) {
          resolve();
          return;
        }
        entry.resolveSleep = resolve;
        entry.sleepTimer = window.setTimeout(() => {
          entry.sleepTimer = undefined;
          entry.resolveSleep = undefined;
          resolve();
        }, waitMs);
      });

      elapsedSincePrimeMs += waitMs;
      pollIntervalMs = Math.min(pollIntervalMs * 2, MAX_POLL_INTERVAL_MS);
    }

    entry.polling = false;
  };

  void poll();
}

function subscribeWorkspaceFileIndex(
  workspaceKey: string,
  subscriber: WorkspaceFileIndexSubscriber,
): () => void {
  let entry = workspaceFileIndexStore.get(workspaceKey);
  if (!entry) {
    entry = {
      key: workspaceKey,
      snapshot: null,
      subscribers: new Set(),
      cancelled: false,
      polling: false,
      sleepTimer: undefined,
      resolveSleep: undefined,
    };
    workspaceFileIndexStore.set(workspaceKey, entry);
  }

  entry.subscribers.add(subscriber);
  if (entry.snapshot !== null) {
    subscriber.onChange(entry.snapshot);
  } else {
    startWorkspaceFileIndexPoll(entry);
  }

  return () => {
    entry.subscribers.delete(subscriber);
    if (entry.subscribers.size === 0) {
      entry.cancelled = true;
      clearEntryTimer(entry);
      if (workspaceFileIndexStore.get(workspaceKey) === entry) {
        workspaceFileIndexStore.delete(workspaceKey);
      }
    }
  };
}

type UseWorkspaceFileIndexOptions = {
  workspaceRoot: string;
  workspaceBinding: "project" | "none";
  primeWorkspaceFileReferenceIndex(): Promise<void>;
  getWorkspaceFileReferenceIndex(): Promise<WorkspaceFileReferenceIndexSnapshot>;
};

export function useWorkspaceFileIndex({
  workspaceRoot,
  workspaceBinding,
  primeWorkspaceFileReferenceIndex,
  getWorkspaceFileReferenceIndex,
}: UseWorkspaceFileIndexOptions) {
  const workspaceKey =
    workspaceBinding === "project" && workspaceRoot.trim().length > 0
      ? `${workspaceBinding}:${workspaceRoot}`
      : null;
  const [index, setIndex] = useState<WorkspaceFileIndexCachedSnapshot | null>(() =>
    workspaceKey ? (workspaceFileIndexStore.get(workspaceKey)?.snapshot ?? null) : null,
  );
  const ready = workspaceKey !== null && index?.key === workspaceKey;
  const files = ready && index ? index.files : EMPTY_FILES;

  const primeIndex = useEffectEvent(() => primeWorkspaceFileReferenceIndex());
  const getIndex = useEffectEvent(() => getWorkspaceFileReferenceIndex());

  useEffect(() => {
    if (!workspaceKey) {
      return;
    }

    const subscriber: WorkspaceFileIndexSubscriber = {
      prime: () => primeIndex(),
      get: () => getIndex(),
      onChange: (nextSnapshot) => {
        setIndex(nextSnapshot);
      },
    };

    return subscribeWorkspaceFileIndex(workspaceKey, subscriber);
  }, [workspaceKey]);

  const search = useCallback(
    (query: string): string[] => {
      if (!ready || files.length === 0) {
        return [];
      }
      return computeWorkspaceFileReferenceSuggestions(query, files);
    },
    [files, ready],
  );

  const searchFilesOnly = useCallback(
    (query: string): string[] => {
      if (!ready || files.length === 0) {
        return [];
      }
      return computeWorkspaceFileReferenceSuggestions(query, files, {
        includeDirectories: false,
      });
    },
    [files, ready],
  );

  return {
    ready,
    fileCount: files.length,
    search,
    searchFilesOnly,
  };
}
