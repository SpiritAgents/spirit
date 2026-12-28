import { product } from "@spiritagent/product";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP, type AddressInfo } from "node:net";
import path from "node:path";
import type { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

import type { HostCommandName } from "@spiritagent/api/commands";
import {
  PAGE_STATE_HEADER,
  PAGE_VIEW_HEADER,
  type PageState,
  type PageView,
} from "@spiritagent/api/types";
import i18nHost from "@spiritagent/i18n/host";
import { MCP_APP_SANDBOX_PATH } from "@spiritagent/mcp";
import type { RemoteControlAccessResult } from "@spiritagent/remote-control";

import {
  handleEventsStreamRequest,
  type OpenEventsStreamPage,
  type SharedEventDeltaCache,
} from "./events-stream.js";
import { handleScopedExtensionUiRequest } from "./extension-ui-assets.js";
import { EXTENSION_UI_SCOPED_PREFIX, ExtensionUiGrantRegistry } from "./extension-ui-grants.js";
import {
  appendVaryHeader,
  compressBuffer,
  contentTypeForPath,
  formatHostForUrl,
  isAllowedRequestHostHeader,
  isCompressibleContentType,
  isLoopbackHttpRequest,
  MIN_COMPRESS_BYTES,
  negotiateContentEncoding,
  readJsonBody,
  withHttpSandboxUrl,
  writeCompressedResponse,
  writeCors,
  writeJson,
} from "./http-io.js";
import { handleMcpAppSandboxRequest, resolveMcpAppSandboxUrlForRequest } from "./mcp-sandbox.js";
import {
  createDefaultApiRouter,
  type ApiRouter,
  type HostCommandArgs,
  type RunHostCommand,
} from "./routes/index.js";
import { BadRequestError, decodePageState } from "./payload-decoders.js";
import {
  closeAllDesktopWebHostDeviceConnections,
  closeDesktopWebHostDeviceConnections,
  subscribeDesktopWebHostDeviceRevocation,
} from "./web-host-state.js";

export { isAllowedRequestHostHeader, isLoopbackHttpRequest };
export { BadRequestError };
export type { HostCommandArgs, RunHostCommand };

export const DEFAULT_DESKTOP_WEB_HOST = "127.0.0.1";
export const DEFAULT_DESKTOP_WEB_PORT = 7788;

export type DesktopHostCommandInvoker = (
  command: HostCommandName,
  payload?: unknown,
) => Promise<unknown>;

export type DesktopHostCommandResultHandler = (
  command: HostCommandName,
  payload: unknown,
  result: unknown,
) => void | Promise<void>;

/** Browser pages that send their own view with every request. */
export interface DesktopHttpPages {
  invoke(
    page: PageState,
    command: HostCommandName,
    payload?: unknown,
  ): Promise<{ result: unknown; view: PageView }>;
  open: OpenEventsStreamPage;
  sync(page: PageState): Promise<void>;
}

export type DesktopHostUpdateSubscriber = (listener: (snapshot: unknown) => void) => () => void;

export type DesktopWorkspaceToolTabsUpdateSubscriber = (
  listener: (windowId: string, snapshot: unknown) => void,
) => () => void;

export type DesktopExtensionPageEventSubscriber = (
  listener: (event: unknown) => void,
) => () => void;

export interface DesktopHttpHostState {
  host: string;
  port: number;
  running: boolean;
  url?: string;
  sandboxUrl?: string;
  error?: string;
}

export interface DesktopHttpAuthOptions {
  requestAccess(
    token: string,
    metadata: { userAgent?: string; ip?: string; recordConnection?: boolean },
  ): Promise<RemoteControlAccessResult>;
  onConnectionChanged?(event: {
    deviceId: string;
    connectionId: string;
    connected: boolean;
  }): Promise<{ active: boolean } | void>;
  onDeviceRevoked?(listener: (deviceId: string) => void): () => void;
}

export interface DesktopHttpStaticOptions {
  root: string;
  spaFallback?: boolean;
}

export interface DesktopHttpHostOptions {
  host: string;
  port: number;
  openGeneratedMedia?: (
    kind: "image" | "video",
    basename: string,
  ) => Promise<{ mimeType: string; size: number; stream: Readable } | undefined>;
  invokeHostCommand: DesktopHostCommandInvoker;
  pages?: DesktopHttpPages;
  onHostCommandResult?: DesktopHostCommandResultHandler;
  subscribeHostUpdates?: DesktopHostUpdateSubscriber;
  subscribeWorkspaceToolTabsUpdates?: DesktopWorkspaceToolTabsUpdateSubscriber;
  subscribeExtensionPageEvents?: DesktopExtensionPageEventSubscriber;
  extensionUiPageRuntimePath?: string;
  extensionUiGrantTtlMs?: number;
  auth: DesktopHttpAuthOptions;
  static?: DesktopHttpStaticOptions;
  logger?: Pick<Console, "error" | "log">;
}

export interface DesktopHttpHost {
  getState(): DesktopHttpHostState;
  isRunning(): boolean;
  start(): Promise<DesktopHttpHostState>;
  stop(): Promise<DesktopHttpHostState>;
}

const DEFAULT_API_ROUTER: ApiRouter = createDefaultApiRouter();
const STATIC_CACHE_MAX_BYTES = 32 * 1024 * 1024;
const STATIC_CACHE_MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const STATIC_CACHE_MAX_ENTRIES = 128;
/**
 * Matches bundler content-hashed assets under `assets/` such as `bundle-Ab12Cd34.js`,
 * `pullRequests-Ll2-GSWL.js`, `src-LKZysIGC.js`, or `app.a1b2c3d4.css`, while excluding unhashed
 * names like `dmg-background.svg`, `app-dark-mode.svg`, `inter-semibold.woff2`, or
 * `KaTeX_Main-BoldItalic.woff2`.
 */
const IMMUTABLE_HASHED_ASSET_PATTERN =
  /[-.](?:(?=[A-Za-z0-9_]*\d)[A-Za-z0-9_]{8,}|(?=[A-Za-z0-9_-]*(?:\d|[A-Z]{2}))[A-Za-z0-9_][A-Za-z0-9_-]{6}[A-Za-z0-9_])\.[^./]+$/u;

export type DesktopHttpRequestHandler = ((
  request: IncomingMessage,
  response: ServerResponse,
) => Promise<void>) & {
  /** Unsubscribe internal revocation listeners and release cached static assets. */
  dispose(): void;
};

interface StaticAssetCacheEntry {
  readonly filePath: string;
  readonly mtimeMs: number;
  readonly size: number;
  readonly ino: number;
  readonly contentType: string;
  readonly etag: string;
  readonly raw: Buffer;
  br?: Buffer;
  gzip?: Buffer;
  bytes: number;
}

class BoundedStaticAssetCache {
  private readonly entries = new Map<string, StaticAssetCacheEntry>();
  private readonly inFlightLoads = new Map<string, Promise<StaticAssetCacheEntry>>();
  private readonly inFlightCompresses = new Map<string, Promise<Buffer>>();
  private totalBytes = 0;
  private generation = 0;

  async getOrLoad(
    filePath: string,
    info: { mtimeMs: number; size: number; ino: number },
    contentType: string,
    etag: string,
  ): Promise<StaticAssetCacheEntry> {
    const existing = this.entries.get(filePath);
    if (
      existing &&
      existing.mtimeMs === info.mtimeMs &&
      existing.size === info.size &&
      existing.ino === info.ino
    ) {
      // Touch for LRU ordering.
      this.entries.delete(filePath);
      this.entries.set(filePath, existing);
      return existing;
    }

    const loadKey = `${filePath}\0${info.mtimeMs}\0${info.size}\0${info.ino}`;
    const loadGeneration = this.generation;
    let pending = this.inFlightLoads.get(loadKey);
    if (!pending) {
      pending = readFile(filePath)
        .then((raw) => {
          const entry: StaticAssetCacheEntry = {
            filePath,
            mtimeMs: info.mtimeMs,
            size: info.size,
            ino: info.ino,
            contentType,
            etag,
            raw,
            bytes: raw.length,
          };
          if (
            this.generation === loadGeneration &&
            raw.length === info.size &&
            raw.length <= STATIC_CACHE_MAX_ENTRY_BYTES
          ) {
            this.putEntry(entry);
          }
          return entry;
        })
        .finally(() => {
          this.inFlightLoads.delete(loadKey);
        });
      this.inFlightLoads.set(loadKey, pending);
    }
    return pending;
  }

  async getOrCompress(entry: StaticAssetCacheEntry, encoding: "br" | "gzip"): Promise<Buffer> {
    const cached = entry[encoding];
    if (cached) {
      if (this.entries.get(entry.filePath) === entry) {
        this.entries.delete(entry.filePath);
        this.entries.set(entry.filePath, entry);
      }
      return cached;
    }

    const compressKey = `${entry.filePath}\0${entry.mtimeMs}\0${entry.size}\0${entry.ino}\0${encoding}`;
    const compressGeneration = this.generation;
    let pending = this.inFlightCompresses.get(compressKey);
    if (!pending) {
      pending = compressBuffer(entry.raw, encoding)
        .then((compressed) => {
          if (this.generation === compressGeneration && !entry[encoding]) {
            entry[encoding] = compressed;
            const addedBytes = compressed.length;
            entry.bytes += addedBytes;
            if (this.entries.get(entry.filePath) === entry) {
              this.totalBytes += addedBytes;
              this.evictIfNeeded(entry.filePath);
            }
          }
          return entry[encoding] ?? compressed;
        })
        .finally(() => {
          this.inFlightCompresses.delete(compressKey);
        });
      this.inFlightCompresses.set(compressKey, pending);
    }
    return pending;
  }

  clear(): void {
    this.generation += 1;
    this.entries.clear();
    this.totalBytes = 0;
  }

  private putEntry(entry: StaticAssetCacheEntry): void {
    const previous = this.entries.get(entry.filePath);
    if (previous) {
      this.totalBytes -= previous.bytes;
      this.entries.delete(entry.filePath);
    }
    this.entries.set(entry.filePath, entry);
    this.totalBytes += entry.bytes;
    this.evictIfNeeded(entry.filePath);
  }

  private evictIfNeeded(protectedPath: string): void {
    while (
      this.entries.size > 1 &&
      (this.totalBytes > STATIC_CACHE_MAX_BYTES || this.entries.size > STATIC_CACHE_MAX_ENTRIES)
    ) {
      let evicted = false;
      for (const [key, entry] of this.entries) {
        if (key === protectedPath) {
          continue;
        }
        this.entries.delete(key);
        this.totalBytes -= entry.bytes;
        evicted = true;
        break;
      }
      if (!evicted) {
        break;
      }
    }
  }
}

export function createDesktopHttpHost(options: DesktopHttpHostOptions): DesktopHttpHost {
  const logger = options.logger ?? console;
  let server: Server | undefined;
  let sandboxServer: Server | undefined;
  let unsubscribeDeviceRevoked: (() => void) | undefined;
  let unsubscribeWebHostRevocation: (() => void) | undefined;
  let activeGrantRegistry: ExtensionUiGrantRegistry | undefined;
  let activeRequestHandler: DesktopHttpRequestHandler | undefined;
  let activeSandboxPort: number | undefined;
  let activeMainPort: number | undefined;
  let state: DesktopHttpHostState = {
    host: options.host,
    port: options.port,
    running: false,
  };

  return {
    getState() {
      return { ...state };
    },
    isRunning() {
      return server?.listening === true;
    },
    async start() {
      if (server?.listening) {
        return { ...state };
      }

      const grantRegistry = new ExtensionUiGrantRegistry(options.extensionUiGrantTtlMs);
      activeGrantRegistry = grantRegistry;

      unsubscribeWebHostRevocation?.();
      unsubscribeWebHostRevocation = subscribeDesktopWebHostDeviceRevocation((event) => {
        if (event.kind === "device") {
          grantRegistry.revokeDevice(event.deviceId);
        } else if (event.kind === "unlisted") {
          grantRegistry.revokeUnlisted(event.allowedDeviceIds);
        } else {
          grantRegistry.revokeAll();
        }
      });

      unsubscribeDeviceRevoked?.();
      unsubscribeDeviceRevoked = options.auth.onDeviceRevoked?.((deviceId) => {
        closeDesktopWebHostDeviceConnections(deviceId);
        grantRegistry.revokeDevice(deviceId);
      });

      activeRequestHandler?.dispose();
      const requestHandler = createDesktopHttpRequestHandler({
        host: options.host,
        openGeneratedMedia: options.openGeneratedMedia,
        invokeHostCommand: options.invokeHostCommand,
        pages: options.pages,
        onHostCommandResult: options.onHostCommandResult,
        subscribeHostUpdates: options.subscribeHostUpdates,
        subscribeWorkspaceToolTabsUpdates: options.subscribeWorkspaceToolTabsUpdates,
        subscribeExtensionPageEvents: options.subscribeExtensionPageEvents,
        extensionUiPageRuntimePath: options.extensionUiPageRuntimePath,
        extensionUiGrantTtlMs: options.extensionUiGrantTtlMs,
        grantRegistry,
        auth: options.auth,
        static: options.static,
        resolveSandboxUrl: (request) =>
          activeSandboxPort !== undefined
            ? resolveMcpAppSandboxUrlForRequest(request, options.host, activeSandboxPort)
            : state.sandboxUrl,
      });
      activeRequestHandler = requestHandler;
      const nextServer = createServer(requestHandler);
      server = nextServer;

      const nextSandboxServer = createServer((request, response) => {
        handleMcpAppSandboxRequest(request, response, {
          bindHost: options.host,
          mainPort: activeMainPort ?? options.port,
          allowDevViteOrigin: !options.static,
        });
      });
      sandboxServer = nextSandboxServer;

      try {
        await listenServer(nextServer, options.port, options.host);
        const mainAddr = nextServer.address() as AddressInfo | null;
        const resolvedMainPort = mainAddr?.port ?? options.port;
        activeMainPort = resolvedMainPort;

        await listenServer(nextSandboxServer, 0, options.host);
        const sandboxAddr = nextSandboxServer.address() as AddressInfo | null;
        const resolvedSandboxPort = sandboxAddr?.port;
        activeSandboxPort = resolvedSandboxPort;

        const formattedHost = formatHostForUrl(options.host);
        const sandboxUrl =
          resolvedSandboxPort !== undefined
            ? `http://${formattedHost}:${resolvedSandboxPort}${MCP_APP_SANDBOX_PATH}`
            : undefined;

        state = {
          host: options.host,
          port: resolvedMainPort,
          running: true,
          url: `http://${formattedHost}:${resolvedMainPort}`,
          ...(sandboxUrl ? { sandboxUrl } : {}),
        };
        logger.log(`${product.name} desktop web host listening on ${state.url}`);
        return { ...state };
      } catch (error) {
        unsubscribeDeviceRevoked?.();
        unsubscribeDeviceRevoked = undefined;
        unsubscribeWebHostRevocation?.();
        unsubscribeWebHostRevocation = undefined;
        activeRequestHandler?.dispose();
        activeRequestHandler = undefined;
        activeGrantRegistry?.revokeAll();
        activeGrantRegistry = undefined;
        await Promise.allSettled([closeServer(nextSandboxServer), closeServer(nextServer)]);
        const message = error instanceof Error ? error.message : String(error);
        state = {
          host: options.host,
          port: options.port,
          running: false,
          error: message,
        };
        server = undefined;
        sandboxServer = undefined;
        activeSandboxPort = undefined;
        activeMainPort = undefined;
        throw error;
      }
    },
    async stop() {
      unsubscribeDeviceRevoked?.();
      unsubscribeDeviceRevoked = undefined;
      unsubscribeWebHostRevocation?.();
      unsubscribeWebHostRevocation = undefined;
      activeRequestHandler?.dispose();
      activeRequestHandler = undefined;
      activeGrantRegistry?.revokeAll();
      activeGrantRegistry = undefined;
      const current = server;
      const currentSandbox = sandboxServer;
      if (!current && !currentSandbox) {
        state = { ...state, running: false };
        return { ...state };
      }

      closeAllDesktopWebHostDeviceConnections();
      const [mainResult, sandboxResult] = await Promise.allSettled([
        current ? closeServer(current) : Promise.resolve(),
        currentSandbox ? closeServer(currentSandbox) : Promise.resolve(),
      ]);

      server = undefined;
      sandboxServer = undefined;
      activeSandboxPort = undefined;
      activeMainPort = undefined;
      state = {
        host: options.host,
        port: options.port,
        running: false,
      };
      if (mainResult.status === "rejected") {
        throw mainResult.reason;
      }
      if (sandboxResult.status === "rejected") {
        throw sandboxResult.reason;
      }
      return { ...state };
    },
  };
}

export function createDesktopHttpRequestHandler({
  host,
  openGeneratedMedia,
  invokeHostCommand,
  pages,
  onHostCommandResult,
  subscribeHostUpdates,
  subscribeWorkspaceToolTabsUpdates,
  subscribeExtensionPageEvents,
  extensionUiPageRuntimePath,
  extensionUiGrantTtlMs,
  grantRegistry: providedGrantRegistry,
  auth,
  static: staticOptions,
  resolveSandboxUrl,
}: {
  /** The host the service listens on; used for Host header validation (DNS rebinding protection). */
  host: string;
  openGeneratedMedia?: DesktopHttpHostOptions["openGeneratedMedia"];
  invokeHostCommand: DesktopHostCommandInvoker;
  pages?: DesktopHttpPages;
  onHostCommandResult?: DesktopHostCommandResultHandler;
  subscribeHostUpdates?: DesktopHostUpdateSubscriber;
  subscribeWorkspaceToolTabsUpdates?: DesktopWorkspaceToolTabsUpdateSubscriber;
  subscribeExtensionPageEvents?: DesktopExtensionPageEventSubscriber;
  extensionUiPageRuntimePath?: string;
  extensionUiGrantTtlMs?: number;
  grantRegistry?: ExtensionUiGrantRegistry;
  auth: DesktopHttpAuthOptions;
  static?: DesktopHttpStaticOptions;
  resolveSandboxUrl?: (request: IncomingMessage) => string | undefined;
}): DesktopHttpRequestHandler {
  const grantRegistry =
    providedGrantRegistry ?? new ExtensionUiGrantRegistry(extensionUiGrantTtlMs);
  const sharedDeltaCache: SharedEventDeltaCache = new WeakMap();
  const staticCache = new BoundedStaticAssetCache();
  const cleanups: Array<() => void> = [];
  if (!providedGrantRegistry) {
    // Hold a WeakRef in the global revocation set so forgotten programmatic handlers cannot leak memory.
    const grantRegistryRef = new WeakRef(grantRegistry);
    let unsubscribeGlobal: (() => void) | undefined;
    unsubscribeGlobal = subscribeDesktopWebHostDeviceRevocation((event) => {
      const target = grantRegistryRef.deref();
      if (!target) {
        unsubscribeGlobal?.();
        return;
      }
      if (event.kind === "device") {
        target.revokeDevice(event.deviceId);
      } else if (event.kind === "unlisted") {
        target.revokeUnlisted(event.allowedDeviceIds);
      } else {
        target.revokeAll();
      }
    });
    cleanups.push(unsubscribeGlobal);
    const unsubscribeAuth = auth.onDeviceRevoked?.((deviceId) => {
      grantRegistryRef.deref()?.revokeDevice(deviceId);
    });
    if (unsubscribeAuth) {
      cleanups.push(unsubscribeAuth);
    }
  }

  const handler = (async (request: IncomingMessage, response: ServerResponse) => {
    const sandboxUrl = resolveSandboxUrl?.(request);
    const runHostCommand: RunHostCommand = async <K extends HostCommandName>(
      command: K,
      ...args: HostCommandArgs<K>
    ) => {
      const payload = args[0];
      const page = pages && pageStateOf(request);
      let result: unknown;
      if (page) {
        const outcome = await pages.invoke(page, command, payload);
        result = outcome.result;
        response.setHeader(PAGE_VIEW_HEADER, encodeURIComponent(JSON.stringify(outcome.view)));
      } else {
        result = await invokeHostCommand(command, payload);
      }
      if (onHostCommandResult) {
        response.once("finish", () => {
          void onHostCommandResult(command, payload, result);
        });
      }
      return withHttpSandboxUrl(result, sandboxUrl);
    };

    try {
      if (!request.url) {
        await writeJson(request, response, 400, { error: i18nHost.t("webHost.error.missingPath") });
        return;
      }

      const parsedUrl = new URL(request.url, "http://localhost");
      const { pathname, searchParams } = parsedUrl;

      if (pathname.startsWith("/api/") && !isAllowedRequestHostHeader(request.headers.host, host)) {
        await writeJson(request, response, 403, { error: "Host header is not allowed." });
        return;
      }

      if (request.method === "OPTIONS") {
        if (!writeCors(request, response)) {
          await writeJson(request, response, 403, { error: "CORS origin is not allowed." });
          return;
        }
        response.writeHead(204);
        response.end();
        return;
      }

      const rawPathname = request.url.split(/[?#]/u, 1)[0] ?? "";
      if (
        rawPathname.startsWith(EXTENSION_UI_SCOPED_PREFIX) ||
        pathname.startsWith(EXTENSION_UI_SCOPED_PREFIX)
      ) {
        await handleScopedExtensionUiRequest({
          request,
          response,
          rawPathname,
          grantRegistry,
          runHostCommand,
          extensionUiPageRuntimePath,
          staticRoot: staticOptions?.root,
        });
        return;
      }

      if (pathname.startsWith("/api/")) {
        await handleApiRequest({
          request,
          response,
          openGeneratedMedia,
          pathname,
          searchParams,
          runHostCommand,
          auth,
          grantRegistry,
          pages,
          subscribeHostUpdates,
          subscribeWorkspaceToolTabsUpdates,
          subscribeExtensionPageEvents,
          sandboxUrl,
          sharedDeltaCache,
          router: DEFAULT_API_ROUTER,
        });
        return;
      }

      if (staticOptions) {
        await serveStaticRequest(request, response, pathname, staticOptions, staticCache);
        return;
      }

      await writeJson(request, response, 404, {
        error: `Unknown route: ${request.method} ${pathname}`,
      });
    } catch (error) {
      const statusCode =
        typeof error === "object" &&
        error !== null &&
        "statusCode" in error &&
        typeof (error as { statusCode?: unknown }).statusCode === "number" &&
        (error as { statusCode: number }).statusCode >= 400 &&
        (error as { statusCode: number }).statusCode < 600
          ? (error as { statusCode: number }).statusCode
          : 500;
      const message = error instanceof Error ? error.message : String(error);
      await writeJson(request, response, statusCode, { error: message });
    }
  }) as DesktopHttpRequestHandler;

  let disposed = false;
  handler.dispose = () => {
    if (disposed) {
      return;
    }
    disposed = true;
    for (const cleanup of cleanups.splice(0)) {
      cleanup();
    }
    if (!providedGrantRegistry) {
      grantRegistry.revokeAll();
    }
    staticCache.clear();
  };

  return handler;
}

export function resolveDesktopWebHostFromEnv(): { host: string; port: number } {
  const host = process.env.SPIRIT_WEB_HOST?.trim() || DEFAULT_DESKTOP_WEB_HOST;
  const parsedPort = Number.parseInt(process.env.SPIRIT_WEB_PORT ?? "", 10);
  const port = Number.isFinite(parsedPort) ? parsedPort : DEFAULT_DESKTOP_WEB_PORT;
  return { host, port };
}

async function handleApiRequest({
  request,
  response,
  openGeneratedMedia,
  pathname,
  searchParams,
  runHostCommand,
  auth,
  grantRegistry,
  pages,
  subscribeHostUpdates,
  subscribeWorkspaceToolTabsUpdates,
  subscribeExtensionPageEvents,
  sandboxUrl,
  sharedDeltaCache,
  router,
}: {
  request: IncomingMessage;
  response: ServerResponse;
  openGeneratedMedia?: DesktopHttpHostOptions["openGeneratedMedia"];
  pathname: string;
  searchParams: URLSearchParams;
  runHostCommand: RunHostCommand;
  auth: DesktopHttpAuthOptions;
  grantRegistry: ExtensionUiGrantRegistry;
  pages?: DesktopHttpPages;
  subscribeHostUpdates?: DesktopHostUpdateSubscriber;
  subscribeWorkspaceToolTabsUpdates?: DesktopWorkspaceToolTabsUpdateSubscriber;
  subscribeExtensionPageEvents?: DesktopExtensionPageEventSubscriber;
  sandboxUrl?: string;
  sharedDeltaCache: SharedEventDeltaCache;
  router: ApiRouter;
}): Promise<void> {
  const access = await authorizeDeviceRequest(request, pathname, auth);
  if (access.code !== "OK") {
    await writeJson(
      request,
      response,
      access.code === "DEVICE_APPROVAL_REQUIRED" ? 403 : 401,
      access.code === "DEVICE_APPROVAL_REQUIRED"
        ? { code: access.code, pairingId: access.pairingId }
        : { code: access.code, error: "A valid device token is required." },
    );
    return;
  }
  const device = access.device;
  const method = request.method?.toUpperCase() ?? "GET";

  if (pathname === "/api/events" || pathname === "/api/generated-media") {
    if (method !== "GET") {
      response.setHeader("Allow", "GET");
      await writeJson(request, response, 405, {
        error: `Method not allowed: ${method} ${pathname}`,
      });
      return;
    }
    if (pathname === "/api/generated-media") {
      const kind = searchParams.get("kind");
      const basename = searchParams.get("basename");
      const media =
        (kind === "image" || kind === "video") && basename
          ? await openGeneratedMedia?.(kind, basename)
          : undefined;
      if (!media) {
        await writeJson(request, response, 404, { error: "Generated media unavailable." });
        return;
      }
      response.setHeader("Cache-Control", "private, no-store");
      response.setHeader("Content-Type", media.mimeType);
      response.setHeader("Content-Length", media.size);
      response.setHeader("X-Content-Type-Options", "nosniff");
      try {
        await pipeline(media.stream, response);
      } catch {
        // The response may already be streaming when the client disconnects.
        response.destroy();
      }
      return;
    }
    await handleEventsStreamRequest({
      request,
      response,
      deviceId: device.id,
      auth,
      page: pages && pageStateOf(request),
      openPage: pages?.open,
      subscribeHostUpdates,
      subscribeWorkspaceToolTabsUpdates,
      subscribeExtensionPageEvents,
      sandboxUrl,
      sharedDeltaCache,
    });
    return;
  }

  if (pathname === "/api/page-view" && method === "POST") {
    const page = pageStateOf(request);
    if (!pages || !page) {
      throw new BadRequestError("Page state is required.");
    }
    await pages.sync(page);
    await writeJson(request, response, 200, { ok: true });
    return;
  }

  const matched = router.match(pathname, method);
  if (matched.status === "not-found") {
    await writeJson(request, response, 404, { error: `Unknown route: ${method} ${pathname}` });
    return;
  }
  if (matched.status === "method-not-allowed") {
    response.setHeader("Allow", matched.allowedMethods.join(", "));
    await writeJson(request, response, 405, {
      error: `Method not allowed: ${method} ${pathname}`,
    });
    return;
  }

  const body = method === "GET" ? undefined : await readJsonBody(request);
  const result = await matched.handler({
    request,
    response,
    pathname,
    searchParams,
    body,
    deviceId: device.id,
    runHostCommand,
    grantRegistry,
  });
  await writeJson(request, response, 200, result);
}

function pageStateOf(request: IncomingMessage): PageState | undefined {
  const header = request.headers[PAGE_STATE_HEADER];
  return typeof header === "string" ? decodePageState(header) : undefined;
}

async function serveStaticRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  options: DesktopHttpStaticOptions,
  staticCache: BoundedStaticAssetCache,
): Promise<void> {
  const root = path.resolve(options.root);
  let decodedPath: string;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    await writeJson(request, response, 400, { error: "Malformed request path." });
    return;
  }
  const requestedRelativePath =
    decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  const requestedPath = path.resolve(root, requestedRelativePath);

  if (!isPathUnderRoot(root, requestedPath)) {
    await writeJson(request, response, 403, { error: "Forbidden path." });
    return;
  }

  if (await writeFileIfExists(request, response, root, requestedPath, false, staticCache)) {
    return;
  }

  if (options.spaFallback !== false) {
    const indexPath = path.join(root, "index.html");
    if (await writeFileIfExists(request, response, root, indexPath, true, staticCache)) {
      return;
    }
  }

  await writeJson(request, response, 404, {
    error: `Unknown route: ${request.method} ${pathname}`,
  });
}

function buildWeakEtag(size: number, mtimeMs: number): string {
  return `W/"${size.toString(16)}-${Math.trunc(mtimeMs * 1000).toString(16)}"`;
}

function stripWeakEtagPrefix(tag: string): string {
  return tag.startsWith("W/") || tag.startsWith("w/") ? tag.slice(2) : tag;
}

function matchesIfNoneMatch(header: string | string[] | undefined, etag: string): boolean {
  const raw = Array.isArray(header) ? header.join(",") : header;
  if (!raw) {
    return false;
  }
  const trimmed = raw.trim();
  if (trimmed === "*") {
    return true;
  }
  const target = stripWeakEtagPrefix(etag);
  for (const part of trimmed.split(",")) {
    const candidate = part.trim();
    if (!candidate) {
      continue;
    }
    if (candidate === "*" || stripWeakEtagPrefix(candidate) === target) {
      return true;
    }
  }
  return false;
}

function cacheControlForStaticFile(root: string, filePath: string, isSpaFallback: boolean): string {
  if (isSpaFallback) {
    return "no-cache";
  }
  const rel = path.relative(root, filePath).split(path.sep).join("/");
  if (
    rel.startsWith("assets/") &&
    !rel.toLowerCase().endsWith(".html") &&
    IMMUTABLE_HASHED_ASSET_PATTERN.test(path.posix.basename(rel))
  ) {
    return "public, max-age=31536000, immutable";
  }
  return "no-cache";
}

async function writeFileIfExists(
  request: IncomingMessage,
  response: ServerResponse,
  root: string,
  filePath: string,
  isSpaFallback: boolean,
  staticCache: BoundedStaticAssetCache,
): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      return false;
    }
    const contentType = contentTypeForPath(filePath);
    const etag = buildWeakEtag(info.size, info.mtimeMs);
    const cacheControl = cacheControlForStaticFile(root, filePath, isSpaFallback);
    const compressible = isCompressibleContentType(contentType);
    const method = request.method?.toUpperCase() ?? "GET";

    if (
      (method === "GET" || method === "HEAD") &&
      matchesIfNoneMatch(request.headers["if-none-match"], etag)
    ) {
      if (compressible) {
        appendVaryHeader(response, "Accept-Encoding");
      }
      response.writeHead(304, {
        ETag: etag,
        "Cache-Control": cacheControl,
      });
      response.end();
      return true;
    }

    const staticHeaders: Record<string, string> = {
      ETag: etag,
      "Cache-Control": cacheControl,
    };
    const isHead = method === "HEAD";

    if (info.size <= STATIC_CACHE_MAX_ENTRY_BYTES) {
      const entry = await staticCache.getOrLoad(filePath, info, contentType, etag);
      const encoding =
        compressible && entry.raw.length >= MIN_COMPRESS_BYTES
          ? negotiateContentEncoding(request)
          : undefined;
      const body = encoding ? await staticCache.getOrCompress(entry, encoding) : entry.raw;
      if (response.headersSent || response.destroyed || response.writableEnded) {
        return true;
      }
      if (compressible) {
        appendVaryHeader(response, "Accept-Encoding");
      }
      response.writeHead(200, {
        ...staticHeaders,
        "Content-Type": contentType,
        ...(encoding ? { "Content-Encoding": encoding } : {}),
        "Content-Length": String(body.length),
      });
      response.end(isHead ? undefined : body);
      return true;
    }

    const body = await readFile(filePath);
    if (compressible) {
      appendVaryHeader(response, "Accept-Encoding");
      await writeCompressedResponse(request, response, 200, contentType, body, staticHeaders);
    } else {
      if (response.headersSent || response.destroyed || response.writableEnded) {
        return true;
      }
      response.writeHead(200, {
        ...staticHeaders,
        "Content-Type": contentType,
        "Content-Length": String(body.length),
      });
      response.end(isHead ? undefined : body);
    }
    return true;
  } catch {
    return false;
  }
}

function isPathUnderRoot(root: string, filePath: string): boolean {
  const relative = path.relative(root, filePath);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function authorizeDeviceRequest(
  request: IncomingMessage,
  pathname: string,
  auth: DesktopHttpAuthOptions,
): Promise<RemoteControlAccessResult> {
  const token = authorizationBearerToken(request);
  if (!token) {
    return { code: "TOKEN_REQUIRED" };
  }
  return auth.requestAccess(token, {
    ...desktopWebRequestAuditMetadata(request),
    recordConnection: pathname === "/api/bootstrap" || pathname === "/api/events",
  });
}

function authorizationBearerToken(request: IncomingMessage): string | undefined {
  const header = request.headers.authorization;
  if (!header) {
    return undefined;
  }
  const value = Array.isArray(header) ? header[0] : header;
  const match = /^Bearer\s+(.+)$/iu.exec(value.trim());
  return match?.[1]?.trim() || undefined;
}

function desktopWebRequestAuditMetadata(request: IncomingMessage): {
  userAgent?: string;
  ip?: string;
} {
  const header = request.headers["user-agent"];
  const userAgent = (Array.isArray(header) ? header[0] : header)?.trim();
  const ip = request.socket.remoteAddress?.trim();
  return {
    ...(userAgent ? { userAgent: userAgent.slice(0, 512) } : {}),
    ...(ip && isIP(ip.replace(/^::ffff:/, "")) ? { ip: ip.replace(/^::ffff:/, "") } : {}),
  };
}

async function listenServer(target: Server, port: number, host: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const handleError = (error: Error) => {
      target.off("listening", handleListening);
      reject(error);
    };
    const handleListening = () => {
      target.off("error", handleError);
      resolve();
    };
    target.once("error", handleError);
    target.once("listening", handleListening);
    target.listen(port, host);
  });
}

async function closeServer(target: Server): Promise<void> {
  if (!target.listening) {
    return;
  }
  await new Promise<void>((resolve, reject) => {
    target.close((error) => {
      if (error) {
        reject(error);
        return;
      }
      resolve();
    });
  });
}
