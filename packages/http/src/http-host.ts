import { product } from "@spiritagent/product";
import { randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIP, type AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import type { HostCommandName } from "@spiritagent/api/commands";
import type { ResolvedExtensionUiAsset } from "@spiritagent/api/types";
import {
  assertResolvedViewFilePathReal,
  buildExtensionPageCsp,
  extensionAssetMimeType,
  injectExtensionPageRuntime,
  parseExtensionUiUrl,
} from "@spiritagent/extensions/ui-protocol";
import {
  buildMcpAppSandboxOuterCsp,
  buildMcpAppSandboxProxyHtml,
  MCP_APP_SANDBOX_PATH,
} from "@spiritagent/mcp";
import type { RemoteControlAccessResult } from "@spiritagent/remote-control";
import {
  EXTENSION_UI_SCOPED_PREFIX,
  ExtensionUiGrantRegistry,
  matchesExtensionUiGrantScope,
  type ExtensionUiGrantScope,
} from "./extension-ui-grants.js";
import {
  closeAllDesktopWebHostDeviceConnections,
  closeDesktopWebHostDeviceConnections,
  registerDesktopWebHostDeviceConnection,
  subscribeDesktopWebHostDeviceRevocation,
} from "./web-host-state.js";

import i18nHost from "@spiritagent/i18n/host";
import { parseChipNavigateMeta } from "@spiritagent/sessions/lib/composer-chip-navigate-meta";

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

export type DesktopExtensionTabEventSubscriber = (listener: (event: unknown) => void) => () => void;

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
  subscribeExtensionTabEvents?: DesktopExtensionTabEventSubscriber;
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
          subscribeExtensionTabEvents: options.subscribeExtensionTabEvents,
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
  subscribeExtensionTabEvents,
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
  subscribeExtensionTabEvents?: DesktopExtensionTabEventSubscriber;
  extensionUiPageRuntimePath?: string;
  extensionUiGrantTtlMs?: number;
  grantRegistry?: ExtensionUiGrantRegistry;
  auth: DesktopHttpAuthOptions;
  static?: DesktopHttpStaticOptions;
  resolveSandboxUrl?: (request: IncomingMessage) => string | undefined;
}) {
  const grantRegistry =
    providedGrantRegistry ?? new ExtensionUiGrantRegistry(extensionUiGrantTtlMs);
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
    const runHostCommand = async (command: HostCommandName, payload?: unknown) => {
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
          staticOptions,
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
          subscribeExtensionTabEvents,
          sandboxUrl,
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
  subscribeExtensionTabEvents,
  sandboxUrl,
}: {
  request: IncomingMessage;
  response: ServerResponse;
  pathname: string;
  searchParams: URLSearchParams;
  runHostCommand: (command: HostCommandName, payload?: unknown) => Promise<unknown>;
  auth: DesktopHttpAuthOptions;
  grantRegistry: ExtensionUiGrantRegistry;
  subscribeHostUpdates?: DesktopHostUpdateSubscriber;
  subscribeWorkspaceToolTabsUpdates?: DesktopWorkspaceToolTabsUpdateSubscriber;
  subscribeExtensionTabEvents?: DesktopExtensionTabEventSubscriber;
  sandboxUrl?: string;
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

  if (request.method === "GET" && pathname === "/api/events") {
    if (!subscribeHostUpdates) {
      writeJson(request, response, 404, { error: "Host updates are unavailable." });
      return;
    }
    const connectionId = randomUUID();
    let closed = false;
    let unregisterConnection = () => {};
    let unsubscribe = () => {};
    let unsubscribeToolTabs = () => {};
    let unsubscribeTabEvents = () => {};
    let reportedConnected = false;

    const closeStream = () => {
      if (closed) {
        return;
      }
      closed = true;
      unregisterConnection();
      unsubscribe();
      unsubscribeToolTabs();
      unsubscribeTabEvents();
      if (reportedConnected) {
        reportedConnected = false;
        void auth
          .onConnectionChanged?.({ deviceId: device.id, connectionId, connected: false })
          .catch(() => undefined);
      }
    };

    const forceCloseResponse = () => {
      closeStream();
      if (!response.writableEnded) {
        response.end();
      }
      if (!response.destroyed) {
        response.destroy();
      }
    };

    unregisterConnection = registerDesktopWebHostDeviceConnection(device.id, forceCloseResponse);
    if (closed) {
      return;
    }

    if (auth.onConnectionChanged) {
      const status = await auth
        .onConnectionChanged({ deviceId: device.id, connectionId, connected: true })
        .catch(() => undefined);
      if (closed) {
        if (status?.active === true) {
          void auth
            .onConnectionChanged({ deviceId: device.id, connectionId, connected: false })
            .catch(() => undefined);
        }
        return;
      }
      if (status?.active === false) {
        forceCloseResponse();
        return;
      }
      reportedConnected = true;
    }

    response.writeHead(200, {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    });
    response.write("\n");
    const writeStreamEvent = (payload: unknown) => {
      if (!closed && !response.destroyed && !response.writableEnded) {
        response.write(`${JSON.stringify(payload)}\n`);
      }
    };
    unsubscribe = subscribeHostUpdates((snapshot) => {
      writeStreamEvent(withHttpSandboxUrl(snapshot, sandboxUrl));
    });
    if (subscribeWorkspaceToolTabsUpdates) {
      unsubscribeToolTabs = subscribeWorkspaceToolTabsUpdates((windowId, snapshot) => {
        writeStreamEvent({ kind: "workspace-tool-tabs", windowId, snapshot });
      });
    }
    if (subscribeExtensionTabEvents) {
      unsubscribeTabEvents = subscribeExtensionTabEvents((event) => {
        writeStreamEvent({ kind: "extension-tab-event", event });
      });
    }
    await new Promise<void>((resolve) => {
      const finish = () => {
        closeStream();
        resolve();
      };
      if (closed || response.destroyed || response.writableEnded) {
        finish();
        return;
      }
      response.once("close", finish);
      request.once("aborted", finish);
    });
    return;
  }

  const body = request.method === "GET" ? undefined : await readJsonBody(request);
  const jsonBody = isJsonObject(body) ? body : undefined;

  if (request.method === "GET" && pathname === "/api/health") {
    writeJson(request, response, 200, { ok: true });
    return;
  }

  if (request.method === "GET" && pathname === "/api/sessions") {
    writeJson(request, response, 200, await runHostCommand("listSessions"));
    return;
  }

  if (request.method === "GET" && pathname === "/api/dreams") {
    writeJson(request, response, 200, await runHostCommand("listDreamsOverview"));
    return;
  }

  if (request.method === "GET" && pathname === "/api/automations") {
    writeJson(request, response, 200, await runHostCommand("listAutomations"));
    return;
  }

  if (request.method === "POST" && pathname === "/api/automations") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("createAutomation", { request: jsonBody ?? {} }),
    );
    return;
  }

  const automationRoute = parseAutomationRoute(pathname);
  if (automationRoute) {
    if ("invalid" in automationRoute) {
      writeJson(request, response, 400, { error: "Invalid automation ID." });
      return;
    }
    const { automationId, action } = automationRoute;
    if (request.method === "GET" && action === "item") {
      const detail = await runHostCommand("getAutomation", { automationId });
      writeJson(request, response, 200, detail ?? null);
      return;
    }
    if (request.method === "POST" && action === "item") {
      writeJson(
        request,
        response,
        200,
        await runHostCommand("updateAutomation", { automationId, patch: jsonBody ?? {} }),
      );
      return;
    }
    if (request.method === "POST" && action === "delete") {
      writeJson(request, response, 200, await runHostCommand("deleteAutomation", { automationId }));
      return;
    }
    if (request.method === "POST" && action === "enabled") {
      writeJson(
        request,
        response,
        200,
        await runHostCommand("setAutomationEnabled", {
          automationId,
          enabled: jsonBody?.enabled === true,
        }),
      );
      return;
    }
  }

  if (request.method === "POST" && pathname === "/api/bootstrap") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("bootstrap", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/config") {
    writeJson(request, response, 200, await runHostCommand("updateConfig", { request: jsonBody }));
    return;
  }

  if (request.method === "POST" && pathname === "/api/models/preview") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("previewModels", {
        request: {
          apiBase: typeof jsonBody?.apiBase === "string" ? jsonBody.apiBase : "",
          apiKey: typeof jsonBody?.apiKey === "string" ? jsonBody.apiKey : "",
          forceRefresh: jsonBody?.forceRefresh === true,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/models/add-provider") {
    const modelIds = Array.isArray(jsonBody?.modelIds)
      ? jsonBody.modelIds.filter((id: unknown): id is string => typeof id === "string")
      : [];
    const provider =
      typeof jsonBody?.provider === "string" && jsonBody.provider.trim()
        ? jsonBody.provider.trim()
        : undefined;
    writeJson(
      request,
      response,
      200,
      await runHostCommand("addProviderModels", {
        request: {
          apiBase: typeof jsonBody?.apiBase === "string" ? jsonBody.apiBase : "",
          apiKey: typeof jsonBody?.apiKey === "string" ? jsonBody.apiKey : "",
          modelIds,
          ...(provider ? { provider } : {}),
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/models") {
    writeJson(request, response, 200, await runHostCommand("addModel", { request: jsonBody }));
    return;
  }

  if (request.method === "POST" && pathname === "/api/models/remove") {
    const name = typeof jsonBody?.name === "string" ? jsonBody.name : "";
    writeJson(request, response, 200, await runHostCommand("removeModel", { request: { name } }));
    return;
  }

  if (request.method === "POST" && pathname === "/api/models/disconnect-provider") {
    const providerId =
      typeof jsonBody?.providerId === "string" && jsonBody.providerId.trim()
        ? jsonBody.providerId.trim()
        : undefined;
    if (!providerId) {
      writeJson(request, response, 400, { error: i18nHost.t("webHost.error.invalidProvider") });
      return;
    }
    writeJson(
      request,
      response,
      200,
      await runHostCommand("disconnectProvider", { request: { providerId } }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/models/chatgpt-oauth/begin") {
    const providerId =
      typeof jsonBody?.providerId === "string" && jsonBody.providerId.trim()
        ? jsonBody.providerId.trim()
        : undefined;
    const promptConsent = jsonBody?.promptConsent === true ? true : undefined;
    writeJson(
      request,
      response,
      200,
      await runHostCommand("beginChatGptOAuth", {
        request: {
          ...(providerId ? { providerId } : {}),
          ...(promptConsent ? { promptConsent } : {}),
          // Remote Web Host clients open the URL in their own browser via window.open.
          openBrowser: false,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/models/chatgpt-oauth/complete") {
    const sessionId =
      typeof jsonBody?.sessionId === "string" && jsonBody.sessionId.trim()
        ? jsonBody.sessionId.trim()
        : "";
    if (!sessionId) {
      writeJson(request, response, 400, { error: "Missing sessionId." });
      return;
    }
    writeJson(
      request,
      response,
      200,
      await runHostCommand("completeChatGptOAuth", { request: { sessionId } }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/models/chatgpt-oauth/cancel") {
    const sessionId =
      typeof jsonBody?.sessionId === "string" && jsonBody.sessionId.trim()
        ? jsonBody.sessionId.trim()
        : "";
    if (!sessionId) {
      writeJson(request, response, 400, { error: "Missing sessionId." });
      return;
    }
    writeJson(
      request,
      response,
      200,
      await runHostCommand("cancelChatGptOAuth", { request: { sessionId } }),
    );
    return;
  }

  if (request.method === "GET" && pathname === "/api/providers/catalog") {
    const locale = searchParams.get("locale")?.trim() || undefined;
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerListCatalog", { request: locale ? { locale } : {} }),
    );
    return;
  }

  if (request.method === "GET" && pathname === "/api/providers/instances") {
    const locale = searchParams.get("locale")?.trim() || undefined;
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerListInstances", { request: locale ? { locale } : {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/connect") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerConnect", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/update") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerUpdateInstance", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/disconnect") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerDisconnect", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/test-connection") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerTestConnection", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/models/list") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerModelsList", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/models/refresh") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerModelsRefresh", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/models/add") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerModelsAdd", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/models/remove") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerModelsRemove", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/models/update") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerModelsUpdate", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/auth/begin") {
    const loopbackAvailable =
      isLoopbackHttpRequest(request) && jsonBody?.loopbackAvailable !== false;
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerAuthBegin", {
        request: {
          ...jsonBody,
          loopbackAvailable,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/auth/poll") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerAuthPoll", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/auth/cancel") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerAuthCancel", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/media/generate-image") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerMediaGenerateImage", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/media/generate-video") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerMediaGenerateVideo", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/code-completion") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerCodeCompletionRequest", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/worktree/generate-names") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerWorktreeGenerateNames", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/providers/migrate") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("providerMigrate", { request: jsonBody ?? {} }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/mcps") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("addMcpServer", {
        request: {
          name: typeof jsonBody?.name === "string" ? jsonBody.name : "",
          scope: jsonBody?.scope === "workspace" ? "workspace" : "user",
          transportType: jsonBody?.transportType === "http" ? "http" : "stdio",
          endpoint: typeof jsonBody?.endpoint === "string" ? jsonBody.endpoint : "",
          metadata: typeof jsonBody?.metadata === "string" ? jsonBody.metadata : "",
          capabilities:
            typeof jsonBody?.capabilities === "object" && jsonBody?.capabilities !== null
              ? jsonBody.capabilities
              : undefined,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/mcps/remove") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("deleteMcpServer", {
        request: {
          name: typeof jsonBody?.name === "string" ? jsonBody.name : "",
          scope: jsonBody?.scope === "workspace" ? "workspace" : "user",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/hooks") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("saveHookEntry", {
        request: jsonBody ?? {},
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/hooks/remove") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("deleteHookEntry", {
        request: jsonBody ?? {},
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/mcps/inspect") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("inspectMcpServer", {
        name: typeof jsonBody?.name === "string" ? jsonBody.name : "",
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/mcp-apps/read-resource") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("mcpAppReadResource", {
        request: jsonBody ?? {},
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/mcp-apps/call-tool") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("mcpAppCallTool", {
        request: jsonBody ?? {},
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/mcp-apps/update-model-context") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("mcpAppUpdateModelContext", {
        request: jsonBody ?? {},
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/link-preview") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("fetchLinkPreview", {
        request: { url: typeof jsonBody?.url === "string" ? jsonBody.url : "" },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("importExtension", {
        request: {
          archiveBase64: typeof jsonBody?.archiveBase64 === "string" ? jsonBody.archiveBase64 : "",
          fileName: typeof jsonBody?.fileName === "string" ? jsonBody.fileName : undefined,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/install-built-in") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("installBuiltInExtension", {
        request: {
          id: typeof jsonBody?.id === "string" ? jsonBody.id : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/install") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("installMarketplaceExtension", {
        request: {
          name: typeof jsonBody?.name === "string" ? jsonBody.name : "",
          marketplace: typeof jsonBody?.marketplace === "string" ? jsonBody.marketplace : undefined,
          reviewAcknowledged: jsonBody?.reviewAcknowledged === true,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/update") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("updateExtension", {
        request: {
          id: typeof jsonBody?.id === "string" ? jsonBody.id : "",
          reviewAcknowledged: jsonBody?.reviewAcknowledged === true,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/marketplaces/add") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("addMarketplaceSource", {
        request: {
          locator: typeof jsonBody?.locator === "string" ? jsonBody.locator : "",
          ref: typeof jsonBody?.ref === "string" ? jsonBody.ref : undefined,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/marketplaces/remove") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("removeMarketplaceSource", {
        request: {
          name: typeof jsonBody?.name === "string" ? jsonBody.name : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/enabled") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("setExtensionEnabled", {
        request: {
          id: typeof jsonBody?.id === "string" ? jsonBody.id : "",
          enabled: jsonBody?.enabled === true,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/settings") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("updateExtensionSettings", {
        request: {
          id: typeof jsonBody?.id === "string" ? jsonBody.id : "",
          values: isJsonObject(jsonBody?.values) ? jsonBody.values : {},
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/remove") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("deleteExtension", {
        request: {
          id: typeof jsonBody?.id === "string" ? jsonBody.id : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/ui-grant") {
    const parsedGrant = parseExtensionUiGrantRequest(jsonBody);
    if (!parsedGrant) {
      writeJson(request, response, 400, { error: "Invalid extension UI grant request." });
      return;
    }
    const minted = grantRegistry.mint(
      device.id,
      parsedGrant.scope,
      parsedGrant.channelId ? { channelId: parsedGrant.channelId } : undefined,
    );
    response.setHeader("Cache-Control", "no-store");
    writeJson(request, response, 200, { url: minted.url });
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/action") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("invokeExtensionAction", {
        request: {
          id: typeof jsonBody?.id === "string" ? jsonBody.id : "",
          actionId: typeof jsonBody?.actionId === "string" ? jsonBody.actionId : "",
          ...(jsonBody?.params !== undefined ? { params: jsonBody.params } : {}),
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/view-request") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("invokeExtensionViewRequest", {
        windowId: resolveWebWindowId(jsonBody?.windowId),
        extensionId: typeof jsonBody?.extensionId === "string" ? jsonBody.extensionId : "",
        viewId: typeof jsonBody?.viewId === "string" ? jsonBody.viewId : "",
        requestId: typeof jsonBody?.requestId === "string" ? jsonBody.requestId : "",
        method: typeof jsonBody?.method === "string" ? jsonBody.method : "",
        ...(jsonBody?.params !== undefined ? { params: jsonBody.params } : {}),
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/tab-request") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("invokeExtensionTabRequest", {
        windowId: resolveWebWindowId(jsonBody?.windowId),
        extensionId: typeof jsonBody?.extensionId === "string" ? jsonBody.extensionId : "",
        contributionId: typeof jsonBody?.contributionId === "string" ? jsonBody.contributionId : "",
        instanceId: typeof jsonBody?.instanceId === "string" ? jsonBody.instanceId : "",
        method: typeof jsonBody?.method === "string" ? jsonBody.method : "",
        ...(jsonBody?.params !== undefined ? { params: jsonBody.params } : {}),
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/tab-chrome") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("setExtensionTabChrome", {
        windowId: resolveWebWindowId(jsonBody?.windowId),
        extensionId: typeof jsonBody?.extensionId === "string" ? jsonBody.extensionId : "",
        instanceId: typeof jsonBody?.instanceId === "string" ? jsonBody.instanceId : "",
        patch: isJsonObject(jsonBody?.patch) ? jsonBody.patch : {},
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/open-link") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("openExtensionLink", {
        windowId: resolveWebWindowId(jsonBody?.windowId),
        url: typeof jsonBody?.url === "string" ? jsonBody.url : "",
        ...(typeof jsonBody?.sourceTabId === "string" ? { sourceTabId: jsonBody.sourceTabId } : {}),
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extensions/host-reply") {
    const requestId = typeof jsonBody?.requestId === "string" ? jsonBody.requestId.trim() : "";
    if (!requestId) {
      writeJson(request, response, 400, { error: "missing requestId" });
      return;
    }
    writeJson(
      request,
      response,
      200,
      await runHostCommand("replyExtensionHostRequest", {
        request: {
          requestId,
          ...(typeof jsonBody?.ok === "boolean" ? { ok: jsonBody.ok } : {}),
          ...(jsonBody?.result !== undefined ? { result: jsonBody.result } : {}),
          ...(typeof jsonBody?.error === "string" ? { error: jsonBody.error } : {}),
        },
      }),
    );
    return;
  }

  if (request.method === "GET" && pathname === "/api/workspace/tool-tabs") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("getWorkspaceToolTabs", {
        windowId: resolveWebWindowId(searchParams.get("windowId")),
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace/tool-tabs") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("syncWorkspaceToolTabs", {
        windowId: resolveWebWindowId(jsonBody?.windowId),
        expectedRevision:
          typeof jsonBody?.expectedRevision === "number" &&
          Number.isFinite(jsonBody.expectedRevision)
            ? jsonBody.expectedRevision
            : 0,
        tabs: Array.isArray(jsonBody?.tabs) ? jsonBody.tabs : [],
        activeTabId: typeof jsonBody?.activeTabId === "string" ? jsonBody.activeTabId : "",
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/skills") {
    const rootKind = parseSkillRootKind(jsonBody?.rootKind);
    writeJson(
      request,
      response,
      200,
      await runHostCommand("createSkill", {
        request: {
          name: typeof jsonBody?.name === "string" ? jsonBody.name : "",
          rootKind,
          summary: typeof jsonBody?.summary === "string" ? jsonBody.summary : "",
          content: typeof jsonBody?.content === "string" ? jsonBody.content : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/skills/remove") {
    const name = typeof jsonBody?.name === "string" ? jsonBody.name : "";
    const rootKind = parseSkillRootKind(jsonBody?.rootKind);
    writeJson(
      request,
      response,
      200,
      await runHostCommand("deleteSkill", { request: { name, rootKind } }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/rules") {
    const rootKind = parseSkillRootKind(jsonBody?.rootKind);
    writeJson(
      request,
      response,
      200,
      await runHostCommand("createRule", {
        request: {
          rootKind,
          description: typeof jsonBody?.description === "string" ? jsonBody.description : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/rules/remove") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("deleteRule", {
        request: {
          id: typeof jsonBody?.id === "string" ? jsonBody.id : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/skills/submit") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("submitSkillSlash", {
        request: {
          skillName: typeof jsonBody?.skillName === "string" ? jsonBody.skillName : "",
          rawText: typeof jsonBody?.rawText === "string" ? jsonBody.rawText : "",
          extraNote: typeof jsonBody?.extraNote === "string" ? jsonBody.extraNote : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/git/chip") {
    const action = jsonBody?.action;
    if (action !== "commit" && action !== "push" && action !== "merge") {
      writeJson(request, response, 400, { error: "Invalid git chip action" });
      return;
    }
    writeJson(
      request,
      response,
      200,
      await runHostCommand("submitGitChip", {
        request: {
          action,
          ...(typeof jsonBody?.extraNote === "string" && jsonBody.extraNote.trim()
            ? { extraNote: jsonBody.extraNote }
            : {}),
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/start-implementing") {
    writeJson(request, response, 200, await runHostCommand("submitStartImplementing"));
    return;
  }

  if (request.method === "POST" && pathname === "/api/compact") {
    writeJson(request, response, 200, await runHostCommand("compactHistory"));
    return;
  }

  if (request.method === "POST" && pathname === "/api/submit") {
    const submitSessionId =
      typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId.trim() : "";
    writeJson(
      request,
      response,
      200,
      await runHostCommand("submitUserTurn", {
        text: typeof jsonBody?.text === "string" ? jsonBody.text : "",
        ...(submitSessionId ? { sessionId: submitSessionId } : {}),
        ...(Array.isArray(jsonBody?.localFilePaths)
          ? { localFilePaths: jsonBody.localFilePaths }
          : {}),
        ...(Array.isArray(jsonBody?.referencedWorkspaceFilePaths)
          ? { referencedWorkspaceFilePaths: jsonBody.referencedWorkspaceFilePaths }
          : {}),
        ...(Array.isArray(jsonBody?.skillChipAliases)
          ? { skillChipAliases: jsonBody.skillChipAliases }
          : {}),
        ...optionalChipNavigateMetaFromBody(jsonBody?.chipNavigateMeta),
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/loop") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("setLoopEnabled", {
        enabled: jsonBody?.enabled === true,
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/approval") {
    if (jsonBody?.decision !== undefined) {
      writeJson(
        request,
        response,
        200,
        await runHostCommand("replyPendingApproval", {
          request: {
            ...(typeof jsonBody.requestId === "string" ? { requestId: jsonBody.requestId } : {}),
            decision: normalizeApprovalDecisionPayload(jsonBody.decision),
            ...(typeof jsonBody.sessionId === "string" ? { sessionId: jsonBody.sessionId } : {}),
          },
        }),
      );
      return;
    }

    writeJson(
      request,
      response,
      200,
      await runHostCommand("setApprovalLevel", {
        approvalLevel: jsonBody?.approvalLevel,
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/extension-ui") {
    const requestId = typeof jsonBody?.requestId === "string" ? jsonBody.requestId : "";
    if (!requestId) {
      writeJson(request, response, 400, { error: "missing requestId" });
      return;
    }
    writeJson(
      request,
      response,
      200,
      await runHostCommand("resolveExtensionUi", {
        request: { requestId, result: jsonBody?.result },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace-capability-trust") {
    const decision = jsonBody?.decision;
    if (decision !== "allowOnce" && decision !== "deny" && decision !== "alwaysTrust") {
      writeJson(request, response, 400, { error: "invalid workspace capability trust decision" });
      return;
    }
    writeJson(
      request,
      response,
      200,
      await runHostCommand("replyWorkspaceCapabilityTrust", {
        request: { decision },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/git/pending-branch") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("setPendingGitBranch", {
        branch: typeof jsonBody?.branch === "string" ? jsonBody.branch : "",
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/git/work-location") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("setWorkLocation", {
        workLocation: jsonBody?.workLocation,
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/git/checkout") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("checkoutGitBranch", {
        branch: typeof jsonBody?.branch === "string" ? jsonBody.branch : "",
        discardLocalChanges: jsonBody?.discardLocalChanges === true,
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/git/merge-worktree") {
    writeJson(request, response, 200, await runHostCommand("mergeWorktreeToMain"));
    return;
  }

  if (request.method === "POST" && pathname === "/api/git/push") {
    writeJson(request, response, 200, await runHostCommand("pushGitBranch"));
    return;
  }

  if (request.method === "POST" && pathname === "/api/git/refresh-snapshot") {
    writeJson(request, response, 200, await runHostCommand("refreshGitSnapshot"));
    return;
  }

  if (request.method === "POST" && pathname === "/api/git/commit") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("commitChanges", {
        request: typeof jsonBody?.message === "string" ? { message: jsonBody.message } : {},
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/git/working-tree") {
    writeJson(request, response, 200, await runHostCommand("readGitWorkingTree"));
    return;
  }

  if (request.method === "POST" && pathname === "/api/git/history") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("readGitHistory", {
        request: {
          ...(typeof jsonBody?.maxCount === "number" ? { maxCount: jsonBody.maxCount } : {}),
          ...(typeof jsonBody?.skip === "number" ? { skip: jsonBody.skip } : {}),
          ...(Array.isArray(jsonBody?.existingLogCommits)
            ? { existingLogCommits: jsonBody.existingLogCommits }
            : {}),
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/git/commit-message") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("readGitCommitMessage", {
        request: {
          oid: typeof jsonBody?.oid === "string" ? jsonBody.oid : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/rewind-submit") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("rewindAndSubmitMessage", {
        request: {
          messageId: typeof jsonBody?.messageId === "number" ? jsonBody.messageId : NaN,
          text: typeof jsonBody?.text === "string" ? jsonBody.text : "",
          ...(Array.isArray(jsonBody?.localFilePaths)
            ? {
                localFilePaths: jsonBody.localFilePaths.filter(
                  (item): item is string => typeof item === "string",
                ),
              }
            : {}),
          ...optionalChipNavigateMetaFromBody(jsonBody?.chipNavigateMeta),
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/fork-session") {
    const listIndex =
      typeof jsonBody?.listIndex === "number" && Number.isFinite(jsonBody.listIndex)
        ? jsonBody.listIndex
        : undefined;
    writeJson(
      request,
      response,
      200,
      await runHostCommand("forkSession", {
        request: {
          messageId: typeof jsonBody?.messageId === "number" ? jsonBody.messageId : NaN,
          ...(listIndex !== undefined ? { listIndex } : {}),
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/queue/reorder") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("reorderQueuedUserTurn", {
        request: {
          queueId: typeof jsonBody?.queueId === "string" ? jsonBody.queueId : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/queue/send-now") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("sendQueuedUserTurnNow", {
        request: {
          queueId: typeof jsonBody?.queueId === "string" ? jsonBody.queueId : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/queue/remove") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("removeQueuedUserTurn", {
        request: {
          queueId: typeof jsonBody?.queueId === "string" ? jsonBody.queueId : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/poll") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand(
        "poll",
        typeof jsonBody?.sessionId === "string" ? { sessionId: jsonBody.sessionId } : undefined,
      ),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/subagent-viewer-target") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("setSubagentViewerTarget", {
        parentToolCallId:
          typeof jsonBody?.parentToolCallId === "string" || jsonBody?.parentToolCallId === null
            ? jsonBody.parentToolCallId
            : null,
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/abort") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand(
        "abortConversation",
        typeof jsonBody?.sessionId === "string" && jsonBody.sessionId.trim()
          ? { sessionId: jsonBody.sessionId.trim() }
          : {},
      ),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/abort-shell-command") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("abortShell", {
        toolCallId: typeof jsonBody?.toolCallId === "string" ? jsonBody.toolCallId : "",
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/background") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("moveToBackground", {
        toolCallId: typeof jsonBody?.toolCallId === "string" ? jsonBody.toolCallId : "",
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/continue") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("continueAssistantCompletion", {
        messageId: typeof jsonBody?.messageId === "number" ? jsonBody.messageId : NaN,
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/questions") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("replyPendingQuestions", {
        request: {
          ...(typeof jsonBody?.requestId === "string" ? { requestId: jsonBody.requestId } : {}),
          result: jsonBody?.result,
          ...(typeof jsonBody?.sessionId === "string" ? { sessionId: jsonBody.sessionId } : {}),
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/reset") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("resetSession", {
        activate: false,
        ...(jsonBody?.clientHost ? { clientHost: jsonBody.clientHost } : {}),
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/open") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("openSession", {
        sessionId: typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId : "",
        // HTTP clients are remote viewers; never steal the desktop foreground session.
        activate: false,
        ...(jsonBody?.clientHost ? { clientHost: jsonBody.clientHost } : {}),
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/split/begin") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("beginSplitPaneSession", {
        request: {
          paneId: typeof jsonBody?.paneId === "string" ? jsonBody.paneId : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/side-chat/begin") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("beginSideChatPaneSession", {
        request: {
          paneId: typeof jsonBody?.paneId === "string" ? jsonBody.paneId : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/side-chat/fork") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("forkSessionIntoSideChat", {
        request: {
          sourceSessionId:
            typeof jsonBody?.sourceSessionId === "string" ? jsonBody.sourceSessionId : "",
          targetPaneId: typeof jsonBody?.targetPaneId === "string" ? jsonBody.targetPaneId : "",
          messageId: typeof jsonBody?.messageId === "number" ? jsonBody.messageId : Number.NaN,
          listIndex: typeof jsonBody?.listIndex === "number" ? jsonBody.listIndex : undefined,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/split/visible") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("setVisiblePaneSessions", {
        request: {
          sessionIds: Array.isArray(jsonBody?.sessionIds)
            ? jsonBody.sessionIds.filter((entry): entry is string => typeof entry === "string")
            : [],
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/split/sync") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("syncSplitPaneSessions", {
        request: {
          sessionIds: Array.isArray(jsonBody?.sessionIds)
            ? jsonBody.sessionIds.filter((entry): entry is string => typeof entry === "string")
            : [],
          focusSessionId:
            typeof jsonBody?.focusSessionId === "string" ? jsonBody.focusSessionId : undefined,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/split/focus") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("focusPaneSession", {
        request: {
          sessionId: typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/split/close") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("closeSplitPaneSession", {
        request: {
          sessionId: typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/split/workspace") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("switchPaneWorkspace", {
        request: {
          sessionId: typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId : "",
          workspaceRoot:
            typeof jsonBody?.workspaceRoot === "string" ? jsonBody.workspaceRoot : undefined,
          workspaceBinding:
            jsonBody?.workspaceBinding === "none" || jsonBody?.workspaceBinding === "project"
              ? jsonBody.workspaceBinding
              : "project",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/split/model") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("switchPaneModel", {
        request: {
          sessionId: typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId : "",
          modelRef:
            typeof jsonBody?.modelRef === "object" && jsonBody.modelRef !== null
              ? {
                  providerId:
                    typeof (jsonBody.modelRef as { providerId?: unknown }).providerId === "string"
                      ? (jsonBody.modelRef as { providerId: string }).providerId
                      : "",
                  name:
                    typeof (jsonBody.modelRef as { name?: unknown }).name === "string"
                      ? (jsonBody.modelRef as { name: string }).name
                      : "",
                }
              : { providerId: "", name: "" },
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/split/pending-branch") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("setPanePendingGitBranch", {
        request: {
          sessionId: typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId : "",
          branch: typeof jsonBody?.branch === "string" ? jsonBody.branch : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/split/work-location") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("setPaneWorkLocation", {
        request: {
          sessionId: typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId : "",
          workLocation:
            jsonBody?.workLocation === "worktree" || jsonBody?.workLocation === "local"
              ? jsonBody.workLocation
              : "local",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/split/checkout-branch") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("checkoutPaneGitBranch", {
        request: {
          sessionId: typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId : "",
          branch: typeof jsonBody?.branch === "string" ? jsonBody.branch : "",
          ...(jsonBody?.discardLocalChanges === true ? { discardLocalChanges: true } : {}),
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/delete") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("deleteSession", {
        sessionId: typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId : "",
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/rename") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("renameSession", {
        sessionId: typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId : "",
        displayName: typeof jsonBody?.displayName === "string" ? jsonBody.displayName : "",
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/sessions/pin") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("setSessionPinned", {
        sessionId: typeof jsonBody?.sessionId === "string" ? jsonBody.sessionId : "",
        pinned: jsonBody?.pinned === true,
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace/explorer") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("listWorkspaceExplorerChildren", {
        relativePath: typeof jsonBody?.relativePath === "string" ? jsonBody.relativePath : "",
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace/file-reference-suggestions") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("listWorkspaceFileReferenceSuggestions", {
        request: {
          input: typeof jsonBody?.input === "string" ? jsonBody.input : "",
          cursorChars: typeof jsonBody?.cursorChars === "number" ? jsonBody.cursorChars : 0,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace/code-completion/request") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("requestCodeCompletion", { request: jsonBody }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace/code-completion/abort") {
    writeJson(request, response, 200, await runHostCommand("abortCodeCompletion"));
    return;
  }

  if (
    request.method === "POST" &&
    pathname === "/api/workspace/code-completion/record-file-state"
  ) {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("recordCodeCompletionFileState", { request: jsonBody }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace/code-completion/reset-journal") {
    writeJson(request, response, 200, await runHostCommand("resetCodeCompletionJournal"));
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace/file-reference-index/prime") {
    writeJson(request, response, 200, await runHostCommand("primeWorkspaceFileReferenceIndex"));
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace/file-reference-index") {
    writeJson(request, response, 200, await runHostCommand("getWorkspaceFileReferenceIndex"));
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace/file") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("readWorkspaceTextFile", {
        relativePath: typeof jsonBody?.relativePath === "string" ? jsonBody.relativePath : "",
        ...(jsonBody?.optional === true ? { optional: true } : {}),
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace/search") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("searchWorkspaceContent", {
        request: {
          query: typeof jsonBody?.query === "string" ? jsonBody.query : "",
          caseSensitive: jsonBody?.caseSensitive === true,
          wholeWord: jsonBody?.wholeWord === true,
          isRegexp: jsonBody?.isRegexp === true,
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/workspace/file/write") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("writeWorkspaceTextFile", {
        request: {
          relativePath: typeof jsonBody?.relativePath === "string" ? jsonBody.relativePath : "",
          text: typeof jsonBody?.text === "string" ? jsonBody.text : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/host/file") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("readHostTextFile", {
        absolutePath: typeof jsonBody?.absolutePath === "string" ? jsonBody.absolutePath : "",
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/host/file/write") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("writeHostTextFile", {
        request: {
          absolutePath: typeof jsonBody?.absolutePath === "string" ? jsonBody.absolutePath : "",
          text: typeof jsonBody?.text === "string" ? jsonBody.text : "",
        },
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/host/file/stat") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("statHostTextFile", {
        absolutePath: typeof jsonBody?.absolutePath === "string" ? jsonBody.absolutePath : "",
      }),
    );
    return;
  }

  if (request.method === "POST" && pathname === "/api/host/file/classify-composer-route") {
    writeJson(
      request,
      response,
      200,
      await runHostCommand("classifyLocalFileComposerRoute", {
        absolutePath: typeof jsonBody?.absolutePath === "string" ? jsonBody.absolutePath : "",
      }),
    );
    return;
  }

  writeJson(request, response, 404, { error: `Unknown route: ${request.method} ${pathname}` });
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

  if (await writeFileIfExists(response, requestedPath)) {
    return;
  }

  if (options.spaFallback !== false) {
    const indexPath = path.join(root, "index.html");
    if (await writeFileIfExists(response, indexPath)) {
      return;
    }
  }

  writeJson(request, response, 404, { error: `Unknown route: ${request.method} ${pathname}` });
}

async function writeFileIfExists(response: ServerResponse, filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      return false;
    }
    const body = await readFile(filePath);
    response.writeHead(200, {
      "Content-Type": contentTypeForPath(filePath),
    });
    response.end(body);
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

/**
 * DNS rebinding protection: API requests only allow a Host header matching the configured
 * listen host or a loopback form.
 * When bound to 0.0.0.0 / ::, clients reach the service via any local IP, so the Host header
 * is an IP literal; a rebinding attack's Host must be an attacker domain (not an IP), so
 * allowing IP literals in that case does not weaken the protection.
 */
export function isAllowedRequestHostHeader(
  hostHeader: string | string[] | undefined,
  configuredHost: string,
): boolean {
  const raw = Array.isArray(hostHeader) ? hostHeader[0] : hostHeader;
  if (!raw) {
    return false;
  }

  let hostname: string;
  try {
    hostname = new URL(`http://${raw.trim()}`).hostname.toLowerCase();
  } catch {
    return false;
  }
  const bareHostname = hostname.replace(/^\[|\]$/gu, "");

  const configured = configuredHost.trim().toLowerCase();
  if (bareHostname === configured || hostname === configured) {
    return true;
  }
  if (bareHostname === "localhost" || bareHostname === "127.0.0.1" || bareHostname === "::1") {
    return true;
  }
  if ((configured === "0.0.0.0" || configured === "::") && isIP(bareHostname) !== 0) {
    return true;
  }
  return false;
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  if (chunks.length === 0) {
    return undefined;
  }

  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) {
    return undefined;
  }

  return JSON.parse(text) as unknown;
}

function parseAutomationRoute(
  pathname: string,
): { automationId: string; action: "item" | "delete" | "enabled" } | { invalid: true } | null {
  const prefix = "/api/automations/";
  if (!pathname.startsWith(prefix)) {
    return null;
  }
  const rest = pathname.slice(prefix.length);
  const segments = rest.split("/");
  if (segments.length === 0 || segments.length > 2) {
    return null;
  }
  const [rawId, subAction] = segments;
  if (!rawId) {
    return null;
  }
  if (subAction !== undefined && subAction !== "delete" && subAction !== "enabled") {
    return null;
  }
  let automationId: string;
  try {
    automationId = decodeURIComponent(rawId);
  } catch {
    return { invalid: true };
  }
  if (!automationId.trim()) {
    return { invalid: true };
  }
  return {
    automationId,
    action: subAction ?? "item",
  };
}

function writeJson(
  request: IncomingMessage,
  response: ServerResponse,
  statusCode: number,
  payload: unknown,
): void {
  writeCors(request, response);
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
  });
  response.end(JSON.stringify(payload === undefined ? null : payload));
}

function resolveWebWindowId(value: unknown): string {
  return typeof value === "string" && value.trim() ? value.trim() : "web";
}

function parseExtensionUiGrantRequest(
  body: Record<string, unknown> | undefined,
): { scope: ExtensionUiGrantScope; channelId?: string } | null {
  if (!body) {
    return null;
  }
  const kind = body.kind;
  const extensionId = typeof body.extensionId === "string" ? body.extensionId : "";
  if (kind === "view" || kind === "tab") {
    const contributionId = typeof body.contributionId === "string" ? body.contributionId : "";
    const instanceId = typeof body.instanceId === "string" ? body.instanceId : "";
    const channelId =
      typeof body.channelId === "string" && body.channelId.trim()
        ? body.channelId.trim()
        : undefined;
    const probe = parseExtensionUiUrl(
      new URL(
        `spirit://extension-ui/${kind}/${encodeURIComponent(extensionId)}/${encodeURIComponent(contributionId)}/${encodeURIComponent(instanceId)}/index.html`,
      ),
    );
    if (probe.kind !== kind) {
      return null;
    }
    return {
      scope: {
        kind,
        extensionId: probe.extensionId,
        contributionId: probe.contributionId,
        instanceId: probe.instanceId,
      },
      ...(channelId ? { channelId } : {}),
    };
  }
  if (kind === "tab-icon") {
    const iconPath = typeof body.iconPath === "string" ? body.iconPath : "";
    if (!iconPath) {
      return null;
    }
    const encodedIconPath = iconPath.split("/").map(encodeURIComponent).join("/");
    const probe = parseExtensionUiUrl(
      new URL(
        `spirit://extension-ui/tab-icon/${encodeURIComponent(extensionId)}/${encodedIconPath}`,
      ),
    );
    if (probe.kind !== "tab-icon") {
      return null;
    }
    return {
      scope: {
        kind: "tab-icon",
        extensionId: probe.extensionId,
        iconPath: probe.iconPath,
      },
    };
  }
  return null;
}

function resolveExtensionUiPageRuntimePath(
  explicitPath: string | undefined,
  staticOptions: DesktopHttpStaticOptions | undefined,
): string {
  if (explicitPath) {
    return path.resolve(explicitPath);
  }
  if (staticOptions?.root) {
    return path.join(path.resolve(staticOptions.root), "extension-ui", "page-runtime.js");
  }
  return path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "web",
    "dist",
    "extension-ui",
    "page-runtime.js",
  );
}

function hasUnsafeRawPathSegment(segments: readonly string[]): boolean {
  if (segments.length === 0) {
    return true;
  }
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      return true;
    }
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    if (decoded === "." || decoded === ".." || decoded.includes("\\") || decoded.includes("\0")) {
      return true;
    }
  }
  return false;
}

function resolveRequestOrigin(request: IncomingMessage): string {
  const protocol =
    "encrypted" in request.socket && (request.socket as { encrypted?: boolean }).encrypted
      ? "https"
      : "http";
  const hostHeader = Array.isArray(request.headers.host)
    ? request.headers.host[0]
    : request.headers.host;
  return `${protocol}://${hostHeader?.trim() || "localhost"}`;
}

async function handleScopedExtensionUiRequest({
  request,
  response,
  rawPathname,
  grantRegistry,
  runHostCommand,
  extensionUiPageRuntimePath,
  staticOptions,
}: {
  request: IncomingMessage;
  response: ServerResponse;
  rawPathname: string;
  grantRegistry: ExtensionUiGrantRegistry;
  runHostCommand: (command: HostCommandName, payload?: unknown) => Promise<unknown>;
  extensionUiPageRuntimePath?: string;
  staticOptions?: DesktopHttpStaticOptions;
}): Promise<void> {
  const baseHeaders: Record<string, string> = {
    "Access-Control-Allow-Origin": "*",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  const sendError = (statusCode: number, message: string) => {
    response.writeHead(statusCode, {
      ...baseHeaders,
      "Content-Type": "text/plain; charset=utf-8",
    });
    response.end(request.method === "HEAD" ? undefined : message);
  };

  const method = request.method?.toUpperCase() ?? "";
  if (method !== "GET" && method !== "HEAD") {
    sendError(405, "Method Not Allowed");
    return;
  }

  if (!rawPathname.startsWith(EXTENSION_UI_SCOPED_PREFIX)) {
    sendError(401, "Unauthorized");
    return;
  }

  const remainder = rawPathname.slice(EXTENSION_UI_SCOPED_PREFIX.length);
  const slashIndex = remainder.indexOf("/");
  if (slashIndex <= 0) {
    sendError(401, "Unauthorized");
    return;
  }

  const grantToken = remainder.slice(0, slashIndex);
  const grant = grantRegistry.getValid(grantToken);
  if (!grant) {
    sendError(401, "Unauthorized");
    return;
  }

  const rawRest = remainder.slice(slashIndex + 1);
  const rawSegments = rawRest.split("/");
  if (hasUnsafeRawPathSegment(rawSegments)) {
    sendError(400, "Illegal extension UI path");
    return;
  }

  let syntheticUrl: URL;
  try {
    syntheticUrl = new URL(`spirit://extension-ui/${rawSegments.join("/")}`);
  } catch {
    sendError(400, "Illegal extension UI path");
    return;
  }

  const parsed = parseExtensionUiUrl(syntheticUrl);
  if (parsed.kind === "invalid") {
    sendError(400, parsed.reason);
    return;
  }

  if (!matchesExtensionUiGrantScope(grant, parsed)) {
    sendError(403, "Forbidden");
    return;
  }

  if (parsed.kind === "page-runtime") {
    try {
      const runtimePath = resolveExtensionUiPageRuntimePath(
        extensionUiPageRuntimePath,
        staticOptions,
      );
      const info = await stat(runtimePath);
      if (!info.isFile()) {
        sendError(404, "Not Found");
        return;
      }
      const body = await readFile(runtimePath);
      response.writeHead(200, {
        ...baseHeaders,
        "Content-Type": "text/javascript; charset=utf-8",
      });
      response.end(method === "HEAD" ? undefined : body);
    } catch {
      sendError(404, "Not Found");
    }
    return;
  }

  if (parsed.kind === "view" || parsed.kind === "tab") {
    const resolved = (await runHostCommand("resolveExtensionUiAsset", {
      request: {
        kind: parsed.kind,
        extensionId: parsed.extensionId,
        id: parsed.contributionId,
      },
    })) as ResolvedExtensionUiAsset | null;
    if (
      !resolved ||
      typeof resolved.filePath !== "string" ||
      typeof resolved.extensionRoot !== "string"
    ) {
      sendError(404, "Not Found");
      return;
    }

    const candidatePath =
      parsed.assetPath === "index.html"
        ? resolved.filePath
        : path.join(path.dirname(resolved.filePath), ...parsed.assetPath.split("/"));

    let realFilePath: string;
    try {
      realFilePath = await assertResolvedViewFilePathReal(candidatePath, resolved.extensionRoot);
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code === "ENOENT" || code === "ENOTDIR") {
        sendError(404, "Not Found");
        return;
      }
      sendError(403, "Forbidden");
      return;
    }

    try {
      const info = await stat(realFilePath);
      if (!info.isFile()) {
        sendError(404, "Not Found");
        return;
      }
      if (parsed.assetPath === "index.html") {
        const html = await readFile(realFilePath, "utf8");
        const scopedRuntimeUrl = `${EXTENSION_UI_SCOPED_PREFIX}${grant.token}/page-runtime.js`;
        const assetOriginPrefix = `${resolveRequestOrigin(request)}${EXTENSION_UI_SCOPED_PREFIX}${grant.token}/`;
        const body = injectExtensionPageRuntime(html, scopedRuntimeUrl);
        response.writeHead(200, {
          ...baseHeaders,
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy": buildExtensionPageCsp({ assetOriginPrefix }),
        });
        response.end(method === "HEAD" ? undefined : body);
        return;
      }

      const body = await readFile(realFilePath);
      response.writeHead(200, {
        ...baseHeaders,
        "Content-Type": extensionAssetMimeType(realFilePath),
        ...(realFilePath.toLowerCase().endsWith(".svg")
          ? { "Content-Security-Policy": "default-src 'none'; script-src 'none'" }
          : {}),
      });
      response.end(method === "HEAD" ? undefined : body);
    } catch {
      sendError(404, "Not Found");
    }
    return;
  }

  if (parsed.kind === "tab-icon") {
    const resolved = (await runHostCommand("resolveExtensionUiAsset", {
      request: {
        kind: "icon",
        extensionId: parsed.extensionId,
        path: parsed.iconPath,
      },
    })) as ResolvedExtensionUiAsset | null;
    if (
      !resolved ||
      typeof resolved.filePath !== "string" ||
      typeof resolved.extensionRoot !== "string"
    ) {
      sendError(404, "Not Found");
      return;
    }

    let realFilePath: string;
    try {
      realFilePath = await assertResolvedViewFilePathReal(
        resolved.filePath,
        resolved.extensionRoot,
      );
    } catch (error) {
      const code =
        typeof error === "object" && error !== null && "code" in error
          ? (error as { code?: unknown }).code
          : undefined;
      if (code === "ENOENT" || code === "ENOTDIR") {
        sendError(404, "Not Found");
        return;
      }
      sendError(403, "Forbidden");
      return;
    }

    try {
      const info = await stat(realFilePath);
      if (!info.isFile()) {
        sendError(404, "Not Found");
        return;
      }
      const body = await readFile(realFilePath);
      response.writeHead(200, {
        ...baseHeaders,
        "Content-Type": extensionAssetMimeType(realFilePath),
        ...(realFilePath.toLowerCase().endsWith(".svg")
          ? { "Content-Security-Policy": "default-src 'none'; script-src 'none'" }
          : {}),
      });
      response.end(method === "HEAD" ? undefined : body);
    } catch {
      sendError(404, "Not Found");
    }
    return;
  }

  sendError(404, "Not Found");
}

function writeCors(request: IncomingMessage, response: ServerResponse): boolean {
  const origin = request.headers.origin;
  if (!origin) {
    return true;
  }

  const host = request.headers.host;
  if (!host) {
    return false;
  }

  const requestOrigin = `http://${host}`;
  if (origin !== requestOrigin) {
    return false;
  }

  response.setHeader("Access-Control-Allow-Origin", origin);
  response.setHeader("Vary", "Origin");
  response.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  response.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  return true;
}

function contentTypeForPath(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case ".css":
      return "text/css; charset=utf-8";
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "text/javascript; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".png":
      return "image/png";
    case ".ico":
      return "image/x-icon";
    case ".svg":
      return "image/svg+xml";
    case ".woff2":
      return "font/woff2";
    default:
      return "application/octet-stream";
  }
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeApprovalDecisionPayload(value: unknown): unknown {
  if (!isJsonObject(value)) {
    return undefined;
  }
  switch (value.kind) {
    case "allow":
      return {
        kind: "allow",
        ...(value.remember === "session" || value.remember === "config"
          ? { remember: value.remember }
          : {}),
      };
    case "deny":
      return {
        kind: "deny",
        ...(typeof value.resultText === "string" ? { resultText: value.resultText } : {}),
      };
    case "guidance":
      return {
        kind: "guidance",
        userMessage: typeof value.userMessage === "string" ? value.userMessage : "",
        ...(typeof value.resultText === "string" ? { resultText: value.resultText } : {}),
      };
    default:
      return undefined;
  }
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

function formatHostForUrl(host: string): string {
  const trimmed = host.trim();
  if (trimmed === "0.0.0.0") {
    return "127.0.0.1";
  }
  if (trimmed === "::") {
    return "[::1]";
  }
  if (isIP(trimmed) === 6 && !trimmed.startsWith("[")) {
    return `[${trimmed}]`;
  }
  return trimmed;
}

function extractHostnameFromHostHeader(hostHeader: string | undefined): string | undefined {
  if (!hostHeader) {
    return undefined;
  }
  const trimmed = hostHeader.trim();
  if (!trimmed) {
    return undefined;
  }
  try {
    const parsed = new URL(`http://${trimmed}`);
    return parsed.hostname;
  } catch {
    return undefined;
  }
}

function resolveMcpAppSandboxUrlForRequest(
  request: IncomingMessage,
  fallbackHost: string,
  sandboxPort: number,
): string {
  const hostname = extractHostnameFromHostHeader(request.headers.host);
  const hostForUrl = hostname ? formatHostForUrl(hostname) : formatHostForUrl(fallbackHost);
  return `http://${hostForUrl}:${sandboxPort}${MCP_APP_SANDBOX_PATH}`;
}

function withHttpSandboxUrl<T>(payload: T, sandboxUrl: string | undefined): T {
  if (!sandboxUrl || !isJsonObject(payload)) {
    return payload;
  }
  if (typeof payload.sessionListRevision === "number") {
    return {
      ...payload,
      mcpAppSandboxUrl: sandboxUrl,
    } as T;
  }
  if (isJsonObject(payload.snapshot) && typeof payload.snapshot.sessionListRevision === "number") {
    return {
      ...payload,
      snapshot: {
        ...payload.snapshot,
        mcpAppSandboxUrl: sandboxUrl,
      },
    } as T;
  }
  return payload;
}

/**
 * Returns true iff the HTTP request arrived directly from loopback (`127.0.0.1` / `::1`) without
 * reverse-proxy forwarding and with a loopback Host header. Used to gate loopback OAuth flows.
 */
export function isLoopbackHttpRequest(request: IncomingMessage): boolean {
  if (request.headers["x-forwarded-for"] || request.headers["forwarded"]) {
    return false;
  }
  const remoteAddress = request.socket?.remoteAddress?.trim().toLowerCase() ?? "";
  const remoteIsLoopback =
    remoteAddress === "127.0.0.1" ||
    remoteAddress === "::1" ||
    remoteAddress === "::ffff:127.0.0.1" ||
    remoteAddress.startsWith("127.") ||
    remoteAddress.startsWith("::ffff:127.");
  if (!remoteIsLoopback) {
    return false;
  }
  const hostHeader = request.headers.host;
  if (!hostHeader) {
    return true;
  }
  const hostname = extractHostnameFromHostHeader(hostHeader)?.toLowerCase();
  return (
    hostname === "127.0.0.1" ||
    hostname === "localhost" ||
    hostname === "::1" ||
    hostname === "[::1]"
  );
}

function buildAllowedSandboxParentOrigins(
  request: IncomingMessage,
  options: { bindHost: string; mainPort: number; allowDevViteOrigin: boolean },
): string[] {
  const origins = new Set<string>();
  const reqHostname = extractHostnameFromHostHeader(request.headers.host);
  const effectiveHost = reqHostname ?? options.bindHost;
  const isLoopback =
    effectiveHost === "127.0.0.1" ||
    effectiveHost === "localhost" ||
    effectiveHost === "::1" ||
    effectiveHost === "[::1]";

  if (isLoopback) {
    origins.add(`http://127.0.0.1:${options.mainPort}`);
    origins.add(`http://localhost:${options.mainPort}`);
    origins.add(`http://[::1]:${options.mainPort}`);
    if (options.allowDevViteOrigin) {
      origins.add("http://127.0.0.1:5173");
      origins.add("http://localhost:5173");
    }
  } else {
    const formatted = formatHostForUrl(effectiveHost);
    origins.add(`http://${formatted}:${options.mainPort}`);
    origins.add(`https://${formatted}:${options.mainPort}`);
  }
  return [...origins];
}

function handleMcpAppSandboxRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: { bindHost: string; mainPort: number; allowDevViteOrigin: boolean },
): void {
  const method = request.method?.toUpperCase() ?? "";
  let pathname = "/";
  try {
    pathname = new URL(request.url ?? "/", "http://localhost").pathname;
  } catch {
    pathname = "/";
  }

  if ((method !== "GET" && method !== "HEAD") || pathname !== MCP_APP_SANDBOX_PATH) {
    response.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    response.end("Not Found");
    return;
  }

  const allowedParentOrigins = buildAllowedSandboxParentOrigins(request, options);
  const html = buildMcpAppSandboxProxyHtml({ allowedParentOrigins });
  response.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": buildMcpAppSandboxOuterCsp(allowedParentOrigins),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  if (method === "HEAD") {
    response.end();
    return;
  }
  response.end(html);
}

function parseSkillRootKind(
  value: unknown,
): "user" | "userAgents" | "workspaceSpirit" | "workspaceAgents" {
  if (value === "userAgents" || value === "workspaceSpirit" || value === "workspaceAgents") {
    return value;
  }
  return "user";
}

function optionalChipNavigateMetaFromBody(value: unknown) {
  const chipNavigateMeta = parseChipNavigateMeta(value);
  return chipNavigateMeta ? { chipNavigateMeta } : {};
}
