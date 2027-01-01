import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import type {
  ResolveExtensionUiAssetRequest,
  ResolvedExtensionUiAsset,
} from "@spiritagent/api/types";
import { protocol, session } from "electron";
import {
  buildMcpAppSandboxOuterCsp,
  buildMcpAppSandboxProxyHtml,
  MCP_APP_SANDBOX_PROTOCOL,
} from "@spiritagent/mcp";
import { product } from "@spiritagent/product";

import {
  assertResolvedViewFilePathReal,
  injectExtensionPageRuntime,
  extensionAssetMimeType,
  EXTENSION_PAGE_CSP,
  parseExtensionUiUrl,
  SPIRIT_EXTENSION_UI_HOST,
} from "@spiritagent/extensions/ui-protocol";

import { createLocalVideoPreviews, LOCAL_VIDEO_HOST } from "./local-media-preview.js";

const SCHEME = product.urlProtocol;

export function registerDesktopPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
      },
    },
    {
      scheme: MCP_APP_SANDBOX_PROTOCOL,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: false,
        corsEnabled: true,
      },
    },
  ]);
}

export function resolveDesktopMcpAppSandboxOrigins(devServerUrl?: string): {
  allowedFrameAncestors: string[];
  allowedParentOrigins: string[];
} {
  if (devServerUrl) {
    try {
      const parsed = new URL(devServerUrl);
      if (parsed.protocol === "http:" || parsed.protocol === "https:") {
        return {
          allowedFrameAncestors: [parsed.origin],
          allowedParentOrigins: [parsed.origin],
        };
      }
    } catch {
      // Fall through to packaged file:// app shell origins if devServerUrl is invalid.
    }
  }
  // Packaged Electron renderer loads via loadFile() (file://); browsers send postMessage
  // event.origin === "null" (or "file://") from file:// parents while frame-ancestors file:
  // ensures only file:// documents can embed the sandbox.
  return {
    allowedFrameAncestors: ["file:"],
    allowedParentOrigins: ["file://", "null"],
  };
}

export function installMcpAppSandboxProtocolHandler(options?: { devServerUrl?: string }): void {
  const { allowedFrameAncestors, allowedParentOrigins } = resolveDesktopMcpAppSandboxOrigins(
    options?.devServerUrl,
  );
  protocol.handle(MCP_APP_SANDBOX_PROTOCOL, (request) => {
    const url = new URL(request.url);
    if (
      (request.method !== "GET" && request.method !== "HEAD") ||
      url.hostname !== "sandbox" ||
      url.pathname !== "/index.html"
    ) {
      return new Response("Not Found", {
        status: 404,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }
    const html = buildMcpAppSandboxProxyHtml({ allowedParentOrigins });
    return new Response(request.method === "HEAD" ? null : html, {
      status: 200,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": buildMcpAppSandboxOuterCsp(allowedFrameAncestors),
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}

export interface ExtensionUiHandlerDeps {
  resolveExtensionPageRuntimePath: () => string;
  resolveExtensionUiAsset: (
    request: ResolveExtensionUiAssetRequest,
  ) => Promise<ResolvedExtensionUiAsset | null>;
}

export interface ExtensionUiHandlerOptions {
  /** TTL (ms) for cached `(extensionId, kind, id)` asset root resolutions before revalidating with host. */
  resolutionTtlMs?: number;
  /** Max entries in the resolved asset root cache. */
  maxResolutionEntries?: number;
  /** Max entries in the stat-validated asset file byte cache. */
  maxFileEntries?: number;
  /** Max total cached asset bytes across all files. */
  maxFileCacheBytes?: number;
  /** Max single asset size eligible for in-memory caching. */
  maxSingleFileBytes?: number;
  now?: () => number;
}

export interface ExtensionUiRequestHandler {
  handle(url: URL, request?: Pick<Request, "headers">): Promise<Response>;
  invalidate(extensionId?: string): void;
}

const DEFAULT_RESOLUTION_TTL_MS = 10_000;
const DEFAULT_MAX_RESOLUTION_ENTRIES = 512;
const DEFAULT_MAX_FILE_ENTRIES = 256;
const DEFAULT_MAX_FILE_CACHE_BYTES = 16 * 1024 * 1024;
const DEFAULT_MAX_SINGLE_FILE_BYTES = 2 * 1024 * 1024;

type CachedRuntimeEntry = {
  filePath: string;
  dev: number;
  ino: number;
  mtimeMs: number;
  size: number;
  etag: string;
  body: Buffer;
};

type CachedResolutionEntry = {
  extensionId: string;
  resolved: ResolvedExtensionUiAsset;
  cachedAt: number;
};

type AssetFileStamp = {
  dev: number;
  ino: number;
  mtimeMs: number;
  ctimeMs: number;
  size: number;
};

function sameAssetFile(a: AssetFileStamp, b: AssetFileStamp): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mtimeMs === b.mtimeMs &&
    a.ctimeMs === b.ctimeMs &&
    a.size === b.size
  );
}

type CachedAssetFileEntry = AssetFileStamp & {
  extensionId: string;
  realFilePath: string;
  etag: string;
  byteLength: number;
  body: Buffer | string;
};

function buildWeakEtag(size: number, mtimeMs: number): string {
  return `W/"${size}-${Math.trunc(mtimeMs)}"`;
}

function getIfNoneMatch(request?: Pick<Request, "headers">): string | null {
  try {
    return request?.headers?.get("if-none-match") ?? null;
  } catch {
    return null;
  }
}

function extensionAssetCspHeader(filePath: string, isEntryHtml: boolean): Record<string, string> {
  if (isEntryHtml) {
    return { "Content-Security-Policy": EXTENSION_PAGE_CSP };
  }
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".svg")) {
    return { "Content-Security-Policy": "default-src 'none'; script-src 'none'" };
  }
  if (lower.endsWith(".html")) {
    return { "Content-Security-Policy": "sandbox; default-src 'none'" };
  }
  return {};
}

export function createExtensionUiRequestHandler(
  deps: ExtensionUiHandlerDeps,
  options?: ExtensionUiHandlerOptions,
): ExtensionUiRequestHandler {
  const resolutionTtlMs = options?.resolutionTtlMs ?? DEFAULT_RESOLUTION_TTL_MS;
  const maxResolutionEntries = options?.maxResolutionEntries ?? DEFAULT_MAX_RESOLUTION_ENTRIES;
  const maxFileEntries = options?.maxFileEntries ?? DEFAULT_MAX_FILE_ENTRIES;
  const maxFileCacheBytes = options?.maxFileCacheBytes ?? DEFAULT_MAX_FILE_CACHE_BYTES;
  const maxSingleFileBytes = options?.maxSingleFileBytes ?? DEFAULT_MAX_SINGLE_FILE_BYTES;
  const now = options?.now ?? Date.now;

  let runtimeCache: CachedRuntimeEntry | undefined;
  let cacheEpoch = 0;
  const resolutionCache = new Map<string, CachedResolutionEntry>();
  const inFlightResolutions = new Map<
    string,
    { extensionId: string; promise: Promise<ResolvedExtensionUiAsset | null> }
  >();
  const inFlightFiles = new Map<
    string,
    { stamp: AssetFileStamp; promise: Promise<Buffer | string> }
  >();
  const fileCache = new Map<string, CachedAssetFileEntry>();
  let totalFileCacheBytes = 0;

  const deleteFileCacheEntry = (key: string): void => {
    const existing = fileCache.get(key);
    if (!existing) {
      return;
    }
    fileCache.delete(key);
    totalFileCacheBytes -= existing.byteLength;
  };

  const setFileCacheEntry = (key: string, entry: CachedAssetFileEntry): void => {
    deleteFileCacheEntry(key);
    if (entry.byteLength > maxSingleFileBytes || entry.byteLength > maxFileCacheBytes) {
      return;
    }
    while (
      fileCache.size >= maxFileEntries ||
      totalFileCacheBytes + entry.byteLength > maxFileCacheBytes
    ) {
      const oldestKey = fileCache.keys().next().value;
      if (oldestKey === undefined) {
        break;
      }
      deleteFileCacheEntry(oldestKey);
    }
    fileCache.set(key, entry);
    totalFileCacheBytes += entry.byteLength;
  };

  const resolveAssetCached = async (
    cacheKey: string,
    extensionId: string,
    request: ResolveExtensionUiAssetRequest,
  ): Promise<ResolvedExtensionUiAsset | null> => {
    const existing = resolutionCache.get(cacheKey);
    if (existing && now() - existing.cachedAt < resolutionTtlMs) {
      // Refresh LRU insertion order.
      resolutionCache.delete(cacheKey);
      resolutionCache.set(cacheKey, existing);
      return existing.resolved;
    }
    if (existing) {
      resolutionCache.delete(cacheKey);
    }

    const pending = inFlightResolutions.get(cacheKey);
    if (pending) {
      return pending.promise;
    }

    const epoch = cacheEpoch;
    const promise = deps
      .resolveExtensionUiAsset(request)
      .then((resolved) => {
        if (resolved && epoch === cacheEpoch) {
          if (resolutionCache.size >= maxResolutionEntries) {
            const oldestKey = resolutionCache.keys().next().value;
            if (oldestKey !== undefined) {
              resolutionCache.delete(oldestKey);
            }
          }
          resolutionCache.set(cacheKey, {
            extensionId,
            resolved,
            cachedAt: now(),
          });
        }
        return resolved;
      })
      .finally(() => {
        if (inFlightResolutions.get(cacheKey)?.promise === promise) {
          inFlightResolutions.delete(cacheKey);
        }
      });

    inFlightResolutions.set(cacheKey, { extensionId, promise });
    return promise;
  };

  const readValidatedAsset = async (params: {
    epoch: number;
    extensionId: string;
    candidate: string;
    extensionRoot: string;
    isEntryHtml: boolean;
  }): Promise<{
    realFilePath: string;
    etag: string;
    body: Buffer | string;
  }> => {
    const { epoch, extensionId, candidate, extensionRoot, isEntryHtml } = params;
    // Always run full realpath confinement on every access so parent-directory moves/symlinks
    // cannot bypass extensionRoot confinement even for previously cached assets.
    const realFilePath = await assertResolvedViewFilePathReal(candidate, extensionRoot);
    const realStat = await stat(realFilePath);
    const cacheKey = `${extensionId}\0${extensionRoot}\0${realFilePath}\0${isEntryHtml ? "html" : "raw"}`;
    const reusable = epoch === cacheEpoch && realStat.isFile() && realStat.ino !== 0;
    const cached = reusable && fileCache.get(cacheKey);
    if (cached && sameAssetFile(realStat, cached)) {
      fileCache.delete(cacheKey);
      fileCache.set(cacheKey, cached);
      return cached;
    }
    if (cached) {
      deleteFileCacheEntry(cacheKey);
    }

    const etag = buildWeakEtag(realStat.size, realStat.mtimeMs);
    const pending = reusable && inFlightFiles.get(cacheKey);
    if (pending && sameAssetFile(realStat, pending.stamp)) {
      return { realFilePath, etag, body: await pending.promise };
    }

    const promise = isEntryHtml
      ? readFile(realFilePath, "utf8").then((html) => injectExtensionPageRuntime(html))
      : readFile(realFilePath);
    if (!reusable) {
      return { realFilePath, etag, body: await promise };
    }

    inFlightFiles.set(cacheKey, { stamp: realStat, promise });
    try {
      const body = await promise;
      // A newer file at the same path or invalidation can supersede this read.
      if (inFlightFiles.get(cacheKey)?.promise === promise) {
        setFileCacheEntry(cacheKey, {
          extensionId,
          realFilePath,
          dev: realStat.dev,
          ino: realStat.ino,
          mtimeMs: realStat.mtimeMs,
          ctimeMs: realStat.ctimeMs,
          size: realStat.size,
          etag,
          byteLength: typeof body === "string" ? Buffer.byteLength(body, "utf8") : body.byteLength,
          body,
        });
      }
      return { realFilePath, etag, body };
    } finally {
      if (inFlightFiles.get(cacheKey)?.promise === promise) {
        inFlightFiles.delete(cacheKey);
      }
    }
  };

  const readPageRuntime = async (): Promise<{ body: Buffer; etag: string }> => {
    const epoch = cacheEpoch;
    const runtimePath = deps.resolveExtensionPageRuntimePath();
    const st = await stat(runtimePath);
    if (
      runtimeCache &&
      st.ino !== 0 &&
      runtimeCache.filePath === runtimePath &&
      runtimeCache.dev === st.dev &&
      runtimeCache.ino === st.ino &&
      runtimeCache.mtimeMs === st.mtimeMs &&
      runtimeCache.size === st.size
    ) {
      return { body: runtimeCache.body, etag: runtimeCache.etag };
    }
    const body = await readFile(runtimePath);
    const etag = buildWeakEtag(st.size, st.mtimeMs);
    if (epoch === cacheEpoch && st.isFile() && st.ino !== 0) {
      runtimeCache = {
        filePath: runtimePath,
        dev: st.dev,
        ino: st.ino,
        mtimeMs: st.mtimeMs,
        size: st.size,
        etag,
        body,
      };
    }
    return { body, etag };
  };

  const invalidate = (extensionId?: string): void => {
    cacheEpoch += 1;
    inFlightFiles.clear();
    if (!extensionId) {
      runtimeCache = undefined;
      resolutionCache.clear();
      inFlightResolutions.clear();
      fileCache.clear();
      totalFileCacheBytes = 0;
      return;
    }
    for (const [key, entry] of resolutionCache) {
      if (entry.extensionId === extensionId) {
        resolutionCache.delete(key);
      }
    }
    for (const [key, entry] of inFlightResolutions) {
      if (entry.extensionId === extensionId) {
        inFlightResolutions.delete(key);
      }
    }
    for (const [key, entry] of fileCache) {
      if (entry.extensionId === extensionId) {
        deleteFileCacheEntry(key);
      }
    }
  };

  const handle = async (url: URL, request?: Pick<Request, "headers">): Promise<Response> => {
    const parsed = parseExtensionUiUrl(url);
    const errorHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    };

    if (parsed.kind === "invalid") {
      return new Response(parsed.reason, { status: 400, headers: errorHeaders });
    }

    const baseHeaders = {
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "private, no-cache",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
    };
    const ifNoneMatch = getIfNoneMatch(request);
    const epoch = cacheEpoch;

    try {
      if (parsed.kind === "page-runtime") {
        const { body, etag } = await readPageRuntime();
        const responseHeaders = {
          ...baseHeaders,
          ETag: etag,
          "Content-Type": "text/javascript; charset=utf-8",
        };
        if (ifNoneMatch === etag) {
          return new Response(null, { status: 304, headers: responseHeaders });
        }
        return new Response(body, { status: 200, headers: responseHeaders });
      }

      if (parsed.kind === "page" || parsed.kind === "tab" || parsed.kind === "view") {
        const resolutionKey = `${parsed.kind}:${parsed.extensionId}:${parsed.contributionId}`;
        const resolved = await resolveAssetCached(resolutionKey, parsed.extensionId, {
          kind: parsed.kind,
          extensionId: parsed.extensionId,
          id: parsed.contributionId,
        });
        if (!resolved) {
          return new Response("Not Found", { status: 404, headers: errorHeaders });
        }
        const isEntryHtml = parsed.assetPath === "index.html";
        const candidate = isEntryHtml
          ? resolved.filePath
          : path.join(path.dirname(resolved.filePath), ...parsed.assetPath.split("/"));
        const { realFilePath, etag, body } = await readValidatedAsset({
          epoch,
          extensionId: parsed.extensionId,
          candidate,
          extensionRoot: resolved.extensionRoot,
          isEntryHtml,
        });
        const responseHeaders = {
          ...baseHeaders,
          ETag: etag,
          "Content-Type": isEntryHtml
            ? "text/html; charset=utf-8"
            : extensionAssetMimeType(realFilePath),
          ...extensionAssetCspHeader(realFilePath, isEntryHtml),
        };
        if (ifNoneMatch === etag) {
          return new Response(null, { status: 304, headers: responseHeaders });
        }
        return new Response(body, { status: 200, headers: responseHeaders });
      }

      if (parsed.kind === "tab-icon") {
        const resolutionKey = `icon:${parsed.extensionId}:${parsed.iconPath}`;
        const resolved = await resolveAssetCached(resolutionKey, parsed.extensionId, {
          kind: "icon",
          extensionId: parsed.extensionId,
          path: parsed.iconPath,
        });
        if (!resolved) {
          return new Response("Not Found", { status: 404, headers: errorHeaders });
        }
        const { realFilePath, etag, body } = await readValidatedAsset({
          epoch,
          extensionId: parsed.extensionId,
          candidate: resolved.filePath,
          extensionRoot: resolved.extensionRoot,
          isEntryHtml: false,
        });
        const responseHeaders = {
          ...baseHeaders,
          ETag: etag,
          "Content-Type": extensionAssetMimeType(realFilePath),
          ...(realFilePath.toLowerCase().endsWith(".svg")
            ? { "Content-Security-Policy": "default-src 'none'; script-src 'none'" }
            : {}),
        };
        if (ifNoneMatch === etag) {
          return new Response(null, { status: 304, headers: responseHeaders });
        }
        return new Response(body, { status: 200, headers: responseHeaders });
      }

      return new Response("Not Found", { status: 404, headers: errorHeaders });
    } catch {
      return new Response("Not Found", { status: 404, headers: errorHeaders });
    }
  };

  return { handle, invalidate };
}

export function installDesktopProtocolHandler(deps: ExtensionUiHandlerDeps) {
  const extensionUiHandler = createExtensionUiRequestHandler(deps);
  const videos = createLocalVideoPreviews();

  // protocol.handle exposes only the initiator origin. Check the issuing frame here
  // so even same-origin child frames cannot replay a main-window handle.
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: [`${SCHEME}://${LOCAL_VIDEO_HOST}/*`] },
    (details, callback) => callback({ cancel: !videos.isAllowed(details) }),
  );

  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url);
    if (url.hostname === SPIRIT_EXTENSION_UI_HOST) {
      return extensionUiHandler.handle(url, request);
    }
    if (url.hostname === LOCAL_VIDEO_HOST) {
      return videos.handle(request);
    }
    return new Response("Not Found", { status: 404 });
  });

  return {
    invalidateExtensionUiCache: extensionUiHandler.invalidate,
    registerLocalVideo: videos.register,
  };
}
