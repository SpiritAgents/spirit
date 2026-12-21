import { realpathSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { IpcMain, IpcMainEvent, IpcMainInvokeEvent } from "electron";

interface TrustedIpcSenderFrameLike {
  url: string;
  parent: unknown;
}

interface TrustedIpcSenderLike {
  mainFrame?: TrustedIpcSenderFrameLike | null;
  isDestroyed?: () => boolean;
  getType?: () => string;
}

interface TrustedIpcEventLike {
  sender: TrustedIpcSenderLike;
  senderFrame: TrustedIpcSenderFrameLike | null | undefined;
}

export interface TrustedRendererUrlOptions {
  devServerUrl?: string;
  rendererDistDir: string;
}

interface TrustedIpcSenderOptions extends TrustedRendererUrlOptions {
  isMainWindowWebContents: (sender: TrustedIpcSenderLike) => boolean;
}

const MAX_TRUSTED_URL_CACHE_SIZE = 128;
const MAX_MATCHER_CACHE_SIZE = 32;
const FILE_MATCHER_CACHE_TTL_MS = 5_000;

interface ResolvedCanonicalPath {
  resolved: string;
  canonical: string;
  resolvedOnDisk: boolean;
}

interface TrustedRendererUrlMatcher {
  match: (frameUrl: string) => boolean;
  cacheable: boolean;
  ttlMs: number | null;
}

interface CachedMatcherEntry {
  match: (frameUrl: string) => boolean;
  expiresAt: number;
}

function normalizePathForComparison(filePath: string): string {
  return process.platform === "win32" ? filePath.toLowerCase() : filePath;
}

function resolveCanonicalPath(filePath: string): ResolvedCanonicalPath {
  const resolvedPath = path.resolve(filePath);
  const resolved = normalizePathForComparison(resolvedPath);
  try {
    const canonical = normalizePathForComparison(realpathSync.native(resolvedPath));
    return { resolved, canonical, resolvedOnDisk: true };
  } catch {
    return { resolved, canonical: resolved, resolvedOnDisk: false };
  }
}

function canonicalPathForComparison(filePath: string): string {
  return resolveCanonicalPath(filePath).canonical;
}

function extractUrlBase(trimmedUrl: string): string {
  const queryIndex = trimmedUrl.indexOf("?");
  const hashIndex = trimmedUrl.indexOf("#");
  let cutIndex = -1;
  if (queryIndex !== -1 && hashIndex !== -1) {
    cutIndex = queryIndex < hashIndex ? queryIndex : hashIndex;
  } else if (queryIndex !== -1) {
    cutIndex = queryIndex;
  } else if (hashIndex !== -1) {
    cutIndex = hashIndex;
  }
  return cutIndex === -1 ? trimmedUrl : trimmedUrl.slice(0, cutIndex);
}

function hasAsciiControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function rememberTrustedUrlBase(cache: Set<string>, urlBase: string): void {
  if (hasAsciiControlChars(urlBase) || cache.has(urlBase)) {
    return;
  }
  if (cache.size >= MAX_TRUSTED_URL_CACHE_SIZE) {
    const oldest = cache.values().next().value;
    if (oldest !== undefined) {
      cache.delete(oldest);
    }
  }
  cache.add(urlBase);
}

function touchTrustedUrlBase(cache: Set<string>, urlBase: string): void {
  if (cache.size > 1) {
    cache.delete(urlBase);
    cache.add(urlBase);
  }
}

function createTrustedRendererUrlMatcher(
  options: TrustedRendererUrlOptions,
): TrustedRendererUrlMatcher {
  if (options.devServerUrl) {
    let expected: URL;
    try {
      expected = new URL(options.devServerUrl);
    } catch {
      return { match: () => false, cacheable: true, ttlMs: null };
    }
    if (expected.protocol !== "http:" && expected.protocol !== "https:") {
      return { match: () => false, cacheable: true, ttlMs: null };
    }
    const expectedProtocol = expected.protocol;
    const expectedOrigin = expected.origin;
    const trustedUrlBases = new Set<string>();

    return {
      cacheable: true,
      ttlMs: null,
      match: (frameUrl: string): boolean => {
        const trimmed = frameUrl.trim();
        if (!trimmed) {
          return false;
        }
        const urlBase = extractUrlBase(trimmed);
        if (trustedUrlBases.has(urlBase)) {
          touchTrustedUrlBase(trustedUrlBases, urlBase);
          return true;
        }
        let parsed: URL;
        try {
          parsed = new URL(trimmed);
        } catch {
          return false;
        }
        if (parsed.protocol === expectedProtocol && parsed.origin === expectedOrigin) {
          rememberTrustedUrlBase(trustedUrlBases, urlBase);
          return true;
        }
        return false;
      },
    };
  }

  const expectedIndexPath = path.join(options.rendererDistDir, "index.html");
  const expected = resolveCanonicalPath(expectedIndexPath);
  const trustedUrlBases = new Set<string>();

  return {
    // Skip process-global caching if index.html did not exist yet (ENOENT fallback),
    // and bound cached file matchers with a short TTL to tolerate symlink repointing.
    cacheable: expected.resolvedOnDisk,
    ttlMs: FILE_MATCHER_CACHE_TTL_MS,
    match: (frameUrl: string): boolean => {
      const trimmed = frameUrl.trim();
      if (!trimmed) {
        return false;
      }
      const urlBase = extractUrlBase(trimmed);
      if (trustedUrlBases.has(urlBase)) {
        touchTrustedUrlBase(trustedUrlBases, urlBase);
        return true;
      }
      let parsed: URL;
      try {
        parsed = new URL(trimmed);
      } catch {
        return false;
      }
      if (parsed.protocol !== "file:") {
        return false;
      }
      let frameFilePath: string;
      try {
        frameFilePath = fileURLToPath(parsed);
      } catch {
        return false;
      }
      const frameResolvedPath = normalizePathForComparison(path.resolve(frameFilePath));
      if (frameResolvedPath === expected.resolved || frameResolvedPath === expected.canonical) {
        rememberTrustedUrlBase(trustedUrlBases, urlBase);
        return true;
      }
      // External symlinks and differing paths resolve live without caching so a
      // symlink repointed after validation cannot bypass the guard.
      return canonicalPathForComparison(frameFilePath) === expected.canonical;
    },
  };
}

const rendererUrlMatcherCache = new Map<string, CachedMatcherEntry>();

function getCachedRendererUrlMatcher(
  options: TrustedRendererUrlOptions,
): (frameUrl: string) => boolean {
  const cacheKey = options.devServerUrl
    ? `dev\0${options.devServerUrl}`
    : `file\0${path.resolve(options.rendererDistDir)}`;
  const now = Date.now();
  const cached = rendererUrlMatcherCache.get(cacheKey);
  if (cached) {
    if (now < cached.expiresAt) {
      if (rendererUrlMatcherCache.size > 1) {
        rendererUrlMatcherCache.delete(cacheKey);
        rendererUrlMatcherCache.set(cacheKey, cached);
      }
      return cached.match;
    }
    rendererUrlMatcherCache.delete(cacheKey);
  }
  const created = createTrustedRendererUrlMatcher(options);
  if (created.cacheable) {
    if (rendererUrlMatcherCache.size >= MAX_MATCHER_CACHE_SIZE) {
      const oldestKey = rendererUrlMatcherCache.keys().next().value;
      if (oldestKey !== undefined) {
        rendererUrlMatcherCache.delete(oldestKey);
      }
    }
    rendererUrlMatcherCache.set(cacheKey, {
      match: created.match,
      expiresAt: created.ttlMs === null ? Number.POSITIVE_INFINITY : now + created.ttlMs,
    });
  }
  return created.match;
}

export function isTrustedRendererUrl(
  frameUrl: string,
  options: TrustedRendererUrlOptions,
): boolean {
  const trimmed = frameUrl.trim();
  if (!trimmed) {
    return false;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }

  if (options.devServerUrl) {
    let expected: URL;
    try {
      expected = new URL(options.devServerUrl);
    } catch {
      return false;
    }
    if (expected.protocol !== "http:" && expected.protocol !== "https:") {
      return false;
    }
    return parsed.protocol === expected.protocol && parsed.origin === expected.origin;
  }

  if (parsed.protocol !== "file:") {
    return false;
  }
  let frameFilePath: string;
  try {
    frameFilePath = fileURLToPath(parsed);
  } catch {
    return false;
  }
  const expectedIndexPath = path.join(options.rendererDistDir, "index.html");
  if (
    normalizePathForComparison(path.resolve(frameFilePath)) ===
    normalizePathForComparison(path.resolve(expectedIndexPath))
  ) {
    return true;
  }
  return (
    canonicalPathForComparison(frameFilePath) === canonicalPathForComparison(expectedIndexPath)
  );
}

function isTrustedIpcSenderFrameWithMatcher(
  event: TrustedIpcEventLike,
  options: TrustedIpcSenderOptions,
  isTrustedUrl: (frameUrl: string) => boolean,
): boolean {
  const sender = event.sender;
  const senderFrame = event.senderFrame;
  if (!sender || !senderFrame) {
    return false;
  }
  if (sender.isDestroyed?.() === true) {
    return false;
  }
  const senderType = sender.getType?.();
  if (senderType !== undefined && senderType !== "window") {
    return false;
  }
  if (!options.isMainWindowWebContents(sender)) {
    return false;
  }
  // Reject any subframe / iframe (including sandboxed MCP App and extension iframes).
  if (senderFrame.parent !== null) {
    return false;
  }
  if (sender.mainFrame !== undefined && sender.mainFrame !== senderFrame) {
    return false;
  }
  return isTrustedUrl(senderFrame.url);
}

/**
 * Verifies that an IPC message originated from the top-level main frame of a live
 * Spirit Desktop BrowserWindow loaded from the trusted renderer origin/entry file.
 */
export function isTrustedIpcSenderFrame(
  event: TrustedIpcEventLike,
  options: TrustedIpcSenderOptions,
): boolean {
  return isTrustedIpcSenderFrameWithMatcher(event, options, getCachedRendererUrlMatcher(options));
}

export function createTrustedIpcRegistrar(
  ipc: Pick<IpcMain, "handle" | "on">,
  options: TrustedIpcSenderOptions,
  logger: Pick<Console, "warn"> = console,
) {
  const { match: isTrustedUrl } = createTrustedRendererUrlMatcher(options);

  function handle<TArgs extends unknown[], TResult>(
    channel: string,
    listener: (event: IpcMainInvokeEvent, ...args: TArgs) => TResult,
  ): void {
    ipc.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
      if (!isTrustedIpcSenderFrameWithMatcher(event, options, isTrustedUrl)) {
        const frameUrl = event.senderFrame?.url ?? "<missing>";
        logger.warn(`[spirit-desktop] blocked untrusted IPC invoke on ${channel} (${frameUrl})`);
        throw new Error(`Untrusted IPC sender for channel: ${channel}`);
      }
      return listener(event, ...(args as TArgs));
    });
  }

  function on<TArgs extends unknown[]>(
    channel: string,
    listener: (event: IpcMainEvent, ...args: TArgs) => void,
    syncFallback?: { returnValue: unknown },
  ): void {
    ipc.on(channel, (event: IpcMainEvent, ...args: unknown[]) => {
      if (!isTrustedIpcSenderFrameWithMatcher(event, options, isTrustedUrl)) {
        const frameUrl = event.senderFrame?.url ?? "<missing>";
        logger.warn(`[spirit-desktop] blocked untrusted IPC message on ${channel} (${frameUrl})`);
        if (syncFallback !== undefined) {
          event.returnValue = syncFallback.returnValue;
        }
        return;
      }
      listener(event, ...(args as TArgs));
    });
  }

  return { handle, on };
}
