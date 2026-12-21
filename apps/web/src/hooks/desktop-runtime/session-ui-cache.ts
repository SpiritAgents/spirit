import type { DesktopSnapshot } from "@spiritagent/api/types";
import type { SessionUiState } from "./helpers";

export const DEFAULT_SESSION_UI_CACHE_MAX_ENTRIES = 50;

/**
 * Bounded LRU cache for per-session UI drafts (`composerSegments`, `questionDrafts`,
 * `localFilePaths`) that refuses to evict currently active or visible split-pane sessions.
 */
export class SessionUiLruCache<T = SessionUiState> {
  private readonly entries = new Map<string, T>();
  readonly maxEntries: number;

  constructor(maxEntries = DEFAULT_SESSION_UI_CACHE_MAX_ENTRIES) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  get size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** Read without updating recency order. */
  peek(key: string): T | undefined {
    return this.entries.get(key);
  }

  /** Read and promote to most-recently-used on hit. */
  get(key: string): T | undefined {
    if (!this.entries.has(key)) {
      return undefined;
    }
    const value = this.entries.get(key)!;
    this.entries.delete(key);
    this.entries.set(key, value);
    return value;
  }

  /** Insert or update at MRU tail, evicting oldest unprotected entries over `maxEntries`. */
  set(key: string, value: T, protectedKeys?: ReadonlySet<string>): number {
    if (this.entries.has(key)) {
      this.entries.delete(key);
    }
    this.entries.set(key, value);
    return this.prune(protectedKeys);
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  prune(protectedKeys?: ReadonlySet<string>): number {
    if (this.entries.size <= this.maxEntries) {
      return 0;
    }
    let evicted = 0;
    for (const candidateKey of this.entries.keys()) {
      if (this.entries.size <= this.maxEntries) {
        break;
      }
      if (protectedKeys?.has(candidateKey)) {
        continue;
      }
      this.entries.delete(candidateKey);
      evicted += 1;
    }
    return evicted;
  }

  keys(): IterableIterator<string> {
    return this.entries.keys();
  }

  clear(): void {
    this.entries.clear();
  }
}

export function collectProtectedSessionUiKeys(input: {
  snapshot: Pick<DesktopSnapshot, "activeSession" | "paneSessions"> | null | undefined;
  webViewingSessionId?: string | null;
  registeredPaneSessionIds?: readonly string[];
  extraKey?: string | null;
}): Set<string> {
  const keys = new Set<string>();
  const add = (candidate: string | null | undefined) => {
    const trimmed = candidate?.trim();
    if (trimmed) {
      keys.add(trimmed);
    }
  };

  add(input.snapshot?.activeSession?.sessionId);
  add(input.webViewingSessionId);
  add(input.extraKey);

  if (input.snapshot?.paneSessions) {
    for (const sessionId of Object.keys(input.snapshot.paneSessions)) {
      add(sessionId);
    }
  }
  if (input.registeredPaneSessionIds) {
    for (const sessionId of input.registeredPaneSessionIds) {
      add(sessionId);
    }
  }

  return keys;
}
