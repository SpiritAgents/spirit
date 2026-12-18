import { product } from "@spiritagent/product";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP, type AddressInfo } from "node:net";
import path from "node:path";

import type { HostCommandName } from "@spiritagent/api/commands";
import i18nHost from "@spiritagent/i18n/host";
import { MCP_APP_SANDBOX_PATH } from "@spiritagent/mcp";
import type { RemoteControlAccessResult } from "@spiritagent/remote-control";

import { handleEventsStreamRequest, type SharedEventDeltaCache } from "./events-stream.js";
import { handleScopedExtensionUiRequest } from "./extension-ui-assets.js";
import { EXTENSION_UI_SCOPED_PREFIX, ExtensionUiGrantRegistry } from "./extension-ui-grants.js";
import {
  contentTypeForPath,
  formatHostForUrl,
  isAllowedRequestHostHeader,
  isCompressibleContentType,
  isLoopbackHttpRequest,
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
import {
  closeAllDesktopWebHostDeviceConnections,
  closeDesktopWebHostDeviceConnections,
  subscribeDesktopWebHostDeviceRevocation,
} from "./web-host-state.js";

export { isAllowedRequestHostHeader, isLoopbackHttpRequest };
export { BadRequestError } from "./payload-decoders.js";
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
  invokeHostCommand: DesktopHostCommandInvoker;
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

export function createDesktopHttpHost(options: DesktopHttpHostOptions): DesktopHttpHost {
  const logger = options.logger ?? console;
  let server: Server | undefined;
  let sandboxServer: Server | undefined;
  let unsubscribeDeviceRevoked: (() => void) | undefined;
  let unsubscribeWebHostRevocation: (() => void) | undefined;
  let activeGrantRegistry: ExtensionUiGrantRegistry | undefined;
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

      const nextServer = createServer(
        createDesktopHttpRequestHandler({
          host: options.host,
          invokeHostCommand: options.invokeHostCommand,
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
        }),
      );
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
  invokeHostCommand,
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
  invokeHostCommand: DesktopHostCommandInvoker;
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
}) {
  const grantRegistry =
    providedGrantRegistry ?? new ExtensionUiGrantRegistry(extensionUiGrantTtlMs);
  const sharedDeltaCache: SharedEventDeltaCache = {};
  if (!providedGrantRegistry) {
    subscribeDesktopWebHostDeviceRevocation((event) => {
      if (event.kind === "device") {
        grantRegistry.revokeDevice(event.deviceId);
      } else if (event.kind === "unlisted") {
        grantRegistry.revokeUnlisted(event.allowedDeviceIds);
      } else {
        grantRegistry.revokeAll();
      }
    });
    auth.onDeviceRevoked?.((deviceId) => {
      grantRegistry.revokeDevice(deviceId);
    });
  }

  return async (request: IncomingMessage, response: ServerResponse) => {
    const sandboxUrl = resolveSandboxUrl?.(request);
    const runHostCommand: RunHostCommand = async <K extends HostCommandName>(
      command: K,
      ...args: HostCommandArgs<K>
    ) => {
      const payload = args[0];
      const result = await invokeHostCommand(command, payload);
      if (onHostCommandResult) {
        response.once("finish", () => {
          void onHostCommandResult(command, payload, result);
        });
      }
      return withHttpSandboxUrl(result, sandboxUrl);
    };

    try {
      if (!request.url) {
        writeJson(request, response, 400, { error: i18nHost.t("webHost.error.missingPath") });
        return;
      }

      const parsedUrl = new URL(request.url, "http://localhost");
      const { pathname, searchParams } = parsedUrl;

      if (pathname.startsWith("/api/") && !isAllowedRequestHostHeader(request.headers.host, host)) {
        writeJson(request, response, 403, { error: "Host header is not allowed." });
        return;
      }

      if (request.method === "OPTIONS") {
        if (!writeCors(request, response)) {
          writeJson(request, response, 403, { error: "CORS origin is not allowed." });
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
          pathname,
          searchParams,
          runHostCommand,
          auth,
          grantRegistry,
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
        await serveStaticRequest(request, response, pathname, staticOptions);
        return;
      }

      writeJson(request, response, 404, { error: `Unknown route: ${request.method} ${pathname}` });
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
      writeJson(request, response, statusCode, { error: message });
    }
  };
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
  pathname,
  searchParams,
  runHostCommand,
  auth,
  grantRegistry,
  subscribeHostUpdates,
  subscribeWorkspaceToolTabsUpdates,
  subscribeExtensionPageEvents,
  sandboxUrl,
  sharedDeltaCache,
  router,
}: {
  request: IncomingMessage;
  response: ServerResponse;
  pathname: string;
  searchParams: URLSearchParams;
  runHostCommand: RunHostCommand;
  auth: DesktopHttpAuthOptions;
  grantRegistry: ExtensionUiGrantRegistry;
  subscribeHostUpdates?: DesktopHostUpdateSubscriber;
  subscribeWorkspaceToolTabsUpdates?: DesktopWorkspaceToolTabsUpdateSubscriber;
  subscribeExtensionPageEvents?: DesktopExtensionPageEventSubscriber;
  sandboxUrl?: string;
  sharedDeltaCache: SharedEventDeltaCache;
  router: ApiRouter;
}): Promise<void> {
  const access = await authorizeDeviceRequest(request, auth);
  if (access.code !== "OK") {
    writeJson(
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

  if (pathname === "/api/events") {
    if (method !== "GET") {
      response.setHeader("Allow", "GET");
      writeJson(request, response, 405, {
        error: `Method not allowed: ${method} ${pathname}`,
      });
      return;
    }
    await handleEventsStreamRequest({
      request,
      response,
      deviceId: device.id,
      auth,
      subscribeHostUpdates,
      subscribeWorkspaceToolTabsUpdates,
      subscribeExtensionPageEvents,
      sandboxUrl,
      sharedDeltaCache,
    });
    return;
  }

  const matched = router.match(pathname, method);
  if (matched.status === "not-found") {
    writeJson(request, response, 404, { error: `Unknown route: ${method} ${pathname}` });
    return;
  }
  if (matched.status === "method-not-allowed") {
    response.setHeader("Allow", matched.allowedMethods.join(", "));
    writeJson(request, response, 405, {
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
  writeJson(request, response, 200, result);
}

async function serveStaticRequest(
  request: IncomingMessage,
  response: ServerResponse,
  pathname: string,
  options: DesktopHttpStaticOptions,
): Promise<void> {
  const root = path.resolve(options.root);
  const decodedPath = decodeURIComponent(pathname);
  const requestedRelativePath =
    decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  const requestedPath = path.resolve(root, requestedRelativePath);

  if (!isPathUnderRoot(root, requestedPath)) {
    writeJson(request, response, 403, { error: "Forbidden path." });
    return;
  }

  if (await writeFileIfExists(request, response, requestedPath)) {
    return;
  }

  if (options.spaFallback !== false) {
    const indexPath = path.join(root, "index.html");
    if (await writeFileIfExists(request, response, indexPath)) {
      return;
    }
  }

  writeJson(request, response, 404, { error: `Unknown route: ${request.method} ${pathname}` });
}

async function writeFileIfExists(
  request: IncomingMessage,
  response: ServerResponse,
  filePath: string,
): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      return false;
    }
    const body = await readFile(filePath);
    const contentType = contentTypeForPath(filePath);
    if (isCompressibleContentType(contentType)) {
      writeCompressedResponse(request, response, 200, contentType, body);
    } else {
      response.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": String(body.length),
      });
      response.end(body);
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
  auth: DesktopHttpAuthOptions,
): Promise<RemoteControlAccessResult> {
  const token = authorizationBearerToken(request);
  if (!token) {
    return { code: "TOKEN_REQUIRED" };
  }
  const { pathname } = new URL(request.url ?? "/", "http://localhost");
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
