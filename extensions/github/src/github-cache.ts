import { createHash } from "node:crypto";

const DEFAULT_GET_TTL_MS = 10_000;
const REPO_METADATA_TTL_MS = 5 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 128;
const DEFAULT_MAX_ENTRY_BYTES = 2 * 1024 * 1024;
const CACHED_HEADER_NAMES = ["content-type", "link", "etag"] as const;

export interface CachedGitHubHttpEntry {
  url: string;
  repoPrefix: string | null;
  status: number;
  bodyText: string;
  headers: Array<[string, string]>;
  etag?: string;
  expiresAt: number;
}

export interface CoalescedGitHubHttpResult {
  status: number;
  bodyText: string;
  headers: Array<[string, string]>;
}

interface InFlightEntry {
  url: string;
  repoPrefix: string | null;
  promise: Promise<CoalescedGitHubHttpResult>;
  controller: AbortController;
  waiters: number;
}

function fingerprintToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function cacheKey(token: string, url: string, accept = ""): string {
  return `${fingerprintToken(token)}\0${accept}\0${url}`;
}

function extractRepoPrefix(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const match = parsed.pathname.match(/^\/repos\/([^/]+)\/([^/]+)(?:\/|$)/);
    if (!match?.[1] || !match?.[2]) {
      return null;
    }
    return `${decodeURIComponent(match[1]).toLowerCase()}/${decodeURIComponent(match[2]).toLowerCase()}`;
  } catch {
    return null;
  }
}

function isSearchIssuesUrl(rawUrl: string): boolean {
  try {
    return new URL(rawUrl).pathname === "/search/issues";
  } catch {
    return false;
  }
}

export function resolveDefaultGitHubGetTtlMs(rawUrl: string): number {
  try {
    const pathname = new URL(rawUrl).pathname;
    if (/^\/repos\/[^/]+\/[^/]+$/.test(pathname)) {
      return REPO_METADATA_TTL_MS;
    }
  } catch {
    // Fall back to short TTL.
  }
  return DEFAULT_GET_TTL_MS;
}

export function captureGitHubResponseHeaders(headers: Headers): Array<[string, string]> {
  const captured: Array<[string, string]> = [];
  for (const name of CACHED_HEADER_NAMES) {
    const value = headers.get(name);
    if (value !== null) {
      captured.push([name, value]);
    }
  }
  return captured;
}

export function buildResponseFromCachedResult(result: CoalescedGitHubHttpResult): Response {
  return new Response(result.bodyText, {
    status: result.status,
    headers: result.headers,
  });
}

function waitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export function createGitHubHttpCache(
  options: {
    now?: () => number;
    maxEntries?: number;
    maxEntryBytes?: number;
  } = {},
) {
  const now = () => options.now?.() ?? Date.now();
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxEntryBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const entries = new Map<string, CachedGitHubHttpEntry>();
  const inFlight = new Map<string, InFlightEntry>();
  let mutationGeneration = 0;

  function evictIfNeeded(): void {
    while (entries.size >= maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  return {
    generation(): number {
      return mutationGeneration;
    },
    get(
      token: string,
      url: string,
      accept = "",
    ): { entry: CachedGitHubHttpEntry; fresh: boolean } | undefined {
      const key = cacheKey(token, url, accept);
      const entry = entries.get(key);
      if (!entry) {
        return undefined;
      }
      entries.delete(key);
      entries.set(key, entry);
      return {
        entry,
        fresh: now() < entry.expiresAt,
      };
    },
    set(
      token: string,
      url: string,
      input: {
        status: number;
        bodyText: string;
        headers: Headers;
        ttlMs?: number;
      },
      accept = "",
    ): void {
      const key = cacheKey(token, url, accept);
      if (Buffer.byteLength(input.bodyText, "utf8") > maxEntryBytes) {
        entries.delete(key);
        return;
      }
      entries.delete(key);
      evictIfNeeded();
      const etag = input.headers.get("etag")?.trim() || undefined;
      const ttlMs = input.ttlMs ?? resolveDefaultGitHubGetTtlMs(url);
      entries.set(key, {
        url,
        repoPrefix: extractRepoPrefix(url),
        status: input.status,
        bodyText: input.bodyText,
        headers: captureGitHubResponseHeaders(input.headers),
        ...(etag ? { etag } : {}),
        expiresAt: now() + Math.max(0, ttlMs),
      });
    },
    touch(
      token: string,
      url: string,
      ttlMs?: number,
      nextEtag?: string,
      accept = "",
    ): CachedGitHubHttpEntry | undefined {
      const key = cacheKey(token, url, accept);
      const entry = entries.get(key);
      if (!entry) {
        return undefined;
      }
      const resolvedTtl = ttlMs ?? resolveDefaultGitHubGetTtlMs(url);
      const updatedHeaders = nextEtag
        ? [
            ...entry.headers.filter(([name]) => name !== "etag"),
            ["etag", nextEtag] as [string, string],
          ]
        : entry.headers;
      const updated: CachedGitHubHttpEntry = {
        ...entry,
        ...(nextEtag ? { etag: nextEtag } : {}),
        headers: updatedHeaders,
        expiresAt: now() + Math.max(0, resolvedTtl),
      };
      entries.delete(key);
      entries.set(key, updated);
      return updated;
    },
    delete(token: string, url: string, accept = ""): void {
      entries.delete(cacheKey(token, url, accept));
    },
    invalidateRepo(owner: string, repo: string): void {
      mutationGeneration += 1;
      const prefix = `${owner.trim().toLowerCase()}/${repo.trim().toLowerCase()}`;
      for (const [key, entry] of entries) {
        if (entry.repoPrefix === prefix || isSearchIssuesUrl(entry.url)) {
          entries.delete(key);
        }
      }
      for (const [key, pending] of inFlight) {
        if (pending.repoPrefix === prefix || isSearchIssuesUrl(pending.url)) {
          inFlight.delete(key);
        }
      }
    },
    clear(): void {
      mutationGeneration += 1;
      entries.clear();
      inFlight.clear();
    },
    async runCoalesced(
      token: string,
      url: string,
      callerSignal: AbortSignal | undefined,
      executor: (sharedSignal: AbortSignal) => Promise<CoalescedGitHubHttpResult>,
      accept = "",
    ): Promise<CoalescedGitHubHttpResult> {
      callerSignal?.throwIfAborted();
      const key = cacheKey(token, url, accept);
      let pending = inFlight.get(key);
      if (!pending) {
        const controller = new AbortController();
        const promise = executor(controller.signal).finally(() => {
          if (inFlight.get(key)?.promise === promise) {
            inFlight.delete(key);
          }
        });
        pending = {
          url,
          repoPrefix: extractRepoPrefix(url),
          promise,
          controller,
          waiters: 0,
        };
        inFlight.set(key, pending);
      }

      pending.waiters += 1;
      let decremented = false;
      const releaseWaiter = (aborted: boolean) => {
        if (decremented) return;
        decremented = true;
        pending!.waiters -= 1;
        if (aborted && pending!.waiters <= 0) {
          pending!.controller.abort(callerSignal?.reason);
        }
      };

      const onCallerAbort = () => releaseWaiter(true);
      callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
      try {
        return await waitWithSignal(pending.promise, callerSignal);
      } finally {
        callerSignal?.removeEventListener("abort", onCallerAbort);
        releaseWaiter(false);
      }
    },
  };
}

export type GitHubHttpCache = ReturnType<typeof createGitHubHttpCache>;
