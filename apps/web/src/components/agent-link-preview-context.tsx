import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";

import type { LinkPreviewDocument } from "@spiritagent/api/types";
import { parseAgentLinkPreviewDocument, type AgentLinkPreview } from "@/lib/agent-link-preview";

export type FetchLinkPreviewDocument = (request: { url: string }) => Promise<LinkPreviewDocument>;

export const DEFAULT_MAX_LINK_PREVIEW_CACHE_ENTRIES = 200;
export const DEFAULT_FAILED_LINK_PREVIEW_RETRY_TTL_MS = 30_000;

type LinkPreviewCacheEntry = {
  owner: FetchLinkPreviewDocument;
  pending: Promise<AgentLinkPreview | null>;
  settled: boolean;
  value: AgentLinkPreview | null;
  failedAtMs: number | null;
};

type AgentLinkPreviewStore = {
  readCached: (url: string) => { hit: true; preview: AgentLinkPreview | null } | { hit: false };
  load: (url: string) => Promise<AgentLinkPreview | null>;
  subscribe: (url: string, listener: () => void) => () => void;
};

const AgentLinkPreviewContext = createContext<AgentLinkPreviewStore | null>(null);

function isReusableEntry(
  entry: LinkPreviewCacheEntry,
  owner: FetchLinkPreviewDocument,
  failedRetryTtlMs: number,
  nowMs: number,
): boolean {
  if (entry.owner !== owner) {
    return false;
  }
  if (!entry.settled) {
    return true;
  }
  if (entry.failedAtMs !== null) {
    return nowMs - entry.failedAtMs < failedRetryTtlMs;
  }
  return true;
}

export function AgentLinkPreviewProvider({
  fetchDocument,
  allowPrivateNetworkForTesting = false,
  maxCacheEntries = DEFAULT_MAX_LINK_PREVIEW_CACHE_ENTRIES,
  failedRetryTtlMs = DEFAULT_FAILED_LINK_PREVIEW_RETRY_TTL_MS,
  children,
}: {
  fetchDocument: FetchLinkPreviewDocument;
  allowPrivateNetworkForTesting?: boolean;
  maxCacheEntries?: number;
  failedRetryTtlMs?: number;
  children: ReactNode;
}) {
  const cacheRef = useRef(new Map<string, LinkPreviewCacheEntry>());
  const listenersRef = useRef(new Map<string, Set<() => void>>());
  const activeOwnerRef = useRef(fetchDocument);
  const resolvedMaxEntries = Math.max(1, maxCacheEntries);
  const resolvedFailedRetryTtlMs = Math.max(0, failedRetryTtlMs);

  useEffect(() => {
    activeOwnerRef.current = fetchDocument;
  }, [fetchDocument]);

  const notifyUrl = useCallback((url: string) => {
    const subscribers = listenersRef.current.get(url);
    if (!subscribers) {
      return;
    }
    for (const listener of subscribers) {
      listener();
    }
  }, []);

  const touchLru = useCallback(
    (url: string, entry: LinkPreviewCacheEntry) => {
      const cache = cacheRef.current;
      cache.delete(url);
      cache.set(url, entry);
      while (cache.size > resolvedMaxEntries) {
        const oldestKey = cache.keys().next().value;
        if (oldestKey === undefined) {
          break;
        }
        cache.delete(oldestKey);
      }
    },
    [resolvedMaxEntries],
  );

  const readCached = useCallback(
    (url: string): { hit: true; preview: AgentLinkPreview | null } | { hit: false } => {
      const entry = cacheRef.current.get(url);
      if (
        !entry ||
        !entry.settled ||
        !isReusableEntry(entry, fetchDocument, resolvedFailedRetryTtlMs, Date.now())
      ) {
        return { hit: false };
      }
      return { hit: true, preview: entry.value };
    },
    [fetchDocument, resolvedFailedRetryTtlMs],
  );

  const load = useCallback(
    (url: string): Promise<AgentLinkPreview | null> => {
      const cache = cacheRef.current;
      const owner = fetchDocument;
      const nowMs = Date.now();
      const cached = cache.get(url);
      if (cached && isReusableEntry(cached, owner, resolvedFailedRetryTtlMs, nowMs)) {
        touchLru(url, cached);
        return cached.pending;
      }

      const entry: LinkPreviewCacheEntry = {
        owner,
        pending: Promise.resolve(null),
        settled: false,
        value: null,
        failedAtMs: null,
      };
      const pending = Promise.resolve()
        .then(() => owner({ url }))
        .then((document) => {
          const parsed = parseAgentLinkPreviewDocument(document, {
            allowPrivateNetwork: allowPrivateNetworkForTesting,
          });
          if (cache.get(url) === entry && activeOwnerRef.current === owner) {
            entry.settled = true;
            entry.value = parsed;
            entry.failedAtMs = null;
            notifyUrl(url);
          }
          return parsed;
        })
        .catch(() => {
          if (cache.get(url) === entry && activeOwnerRef.current === owner) {
            entry.settled = true;
            entry.value = null;
            entry.failedAtMs = Date.now();
            notifyUrl(url);
          }
          return null;
        });

      entry.pending = pending;
      touchLru(url, entry);
      return pending;
    },
    [allowPrivateNetworkForTesting, fetchDocument, notifyUrl, resolvedFailedRetryTtlMs, touchLru],
  );

  const subscribe = useCallback((url: string, listener: () => void) => {
    let set = listenersRef.current.get(url);
    if (!set) {
      set = new Set();
      listenersRef.current.set(url, set);
    }
    set.add(listener);
    return () => {
      const current = listenersRef.current.get(url);
      if (!current) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        listenersRef.current.delete(url);
      }
    };
  }, []);

  const store = useMemo<AgentLinkPreviewStore>(
    () => ({
      readCached,
      load,
      subscribe,
    }),
    [load, readCached, subscribe],
  );

  return (
    <AgentLinkPreviewContext.Provider value={store}>{children}</AgentLinkPreviewContext.Provider>
  );
}

export function useAgentLinkPreview(
  url: string | undefined,
  options?: { enabled?: boolean; requestKey?: number },
): AgentLinkPreview | null | undefined {
  const store = useContext(AgentLinkPreviewContext);
  const enabled = options?.enabled ?? true;
  const requestKey = options?.requestKey ?? 0;
  const [snapshot, setSnapshot] = useState<{
    store: AgentLinkPreviewStore;
    url: string;
    preview: AgentLinkPreview | null;
  }>();

  useEffect(() => {
    if (!url || !store) {
      return undefined;
    }
    let active = true;
    const syncFromCache = () => {
      if (!active) {
        return;
      }
      const cached = store.readCached(url);
      if (cached.hit) {
        setSnapshot((prev) =>
          prev?.store === store && prev.url === url && prev.preview === cached.preview
            ? prev
            : { store, url, preview: cached.preview },
        );
      }
    };

    const unsubscribe = store.subscribe(url, syncFromCache);
    syncFromCache();

    if (enabled && requestKey >= 0) {
      void store.load(url).then((preview) => {
        if (active) {
          setSnapshot((prev) =>
            prev?.store === store && prev.url === url && prev.preview === preview
              ? prev
              : { store, url, preview },
          );
        }
      });
    }

    return () => {
      active = false;
      unsubscribe();
    };
  }, [enabled, requestKey, store, url]);

  if (!url || !store) {
    return undefined;
  }
  if (snapshot?.store === store && snapshot.url === url) {
    return snapshot.preview;
  }
  const cached = store.readCached(url);
  return cached.hit ? cached.preview : undefined;
}
