import { configureLlmClientVersion } from "@spiritagent/agent-core";
import { domainErrorPayload } from "@spiritagent/api/errors";
import { PRODUCT_BUILD_ID } from "@spiritagent/product";
import { isProviderContractError } from "@spiritagent/provider";
import {
  ProviderCapabilityUnsupportedError,
  ProviderInstanceUnavailableError,
  ProviderLoopbackUnavailableError,
  ProviderModelNotFoundError,
} from "@spiritagent/provider-host";

import type { ExtensionHostBridge } from "../extension-host-bridge.js";
import { HOST_METHODS, type HostService } from "../host-service.js";
import {
  EXTENSION_HOST_ATTACH,
  EXTENSION_HOST_DETACH,
  EXTENSION_HOST_EVENT,
  EXTENSION_HOST_REPLY,
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  JSON_RPC_PARSE_ERROR,
  JsonRpcInvalidParamsError,
  PROTOCOL_VERSION,
  PROVIDER_CHANGED,
  SERVER_HEALTH,
  SERVER_INITIALIZE,
  SERVER_SET_LLM_CLIENT_VERSION,
  errorResponse,
  isJsonRpcRequest,
  successResponse,
  type ServerHealthResult,
  type ServerInitializeResult,
} from "../protocol/index.js";
import { PROVIDER_METHODS, handleProviderRpc } from "../provider-rpc.js";
import type { DaemonProviderRuntime } from "../provider-runtime.js";
import type { SessionManager } from "../session-manager.js";
import type { WebSocketConnection } from "../ws/websocket-server.js";
import type { ClientState, DaemonConnectionRegistry } from "./connection-registry.js";
import { handleExtensionHostRpc } from "./extension-host-rpc.js";
import { SESSION_METHODS, createSessionRpcHandler } from "./session-rpc.js";

export function extractPresentedToken(
  headerValue: string | undefined,
  url: string | undefined,
): string {
  if (typeof headerValue === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  if (url) {
    try {
      const parsed = new URL(url, "http://localhost");
      return parsed.searchParams.get("token")?.trim() ?? "";
    } catch {
      return "";
    }
  }
  return "";
}

export function serializeProviderHostError(err: unknown): Record<string, unknown> | undefined {
  if (err instanceof ProviderInstanceUnavailableError) {
    return {
      name: err.name,
      instanceId: err.instanceId,
      reason: err.reason,
      ...(err.detail !== undefined ? { detail: err.detail } : {}),
    };
  }
  if (err instanceof ProviderModelNotFoundError) {
    return {
      name: err.name,
      instanceId: err.instanceId,
      modelName: err.modelName,
    };
  }
  if (err instanceof ProviderCapabilityUnsupportedError) {
    return {
      name: err.name,
      instanceId: err.instanceId,
      capability: err.capability,
    };
  }
  if (err instanceof ProviderLoopbackUnavailableError) {
    return {
      name: err.name,
    };
  }
  if (isProviderContractError(err)) {
    return {
      name: "ProviderContractError",
      kind: err.kind,
      retryable: err.retryable,
      ...(err.detail !== undefined ? { detail: err.detail } : {}),
    };
  }
  return undefined;
}

export interface RpcDispatcherDeps {
  instanceId: string;
  version: string;
  startedAt: string;
  dataDir: string;
  registry: DaemonConnectionRegistry;
  sessionManager: SessionManager;
  hostService: HostService;
  providerRuntime: DaemonProviderRuntime;
  extensionHostBridge: ExtensionHostBridge;
}

export function createRpcFrameHandler(deps: RpcDispatcherDeps) {
  const {
    instanceId,
    version,
    startedAt,
    dataDir,
    registry,
    sessionManager,
    hostService,
    providerRuntime,
    extensionHostBridge,
  } = deps;

  const handleSessionRpc = createSessionRpcHandler({ registry, sessionManager });

  return async (conn: WebSocketConnection, raw: string | Buffer): Promise<void> => {
    if (typeof raw !== "string") {
      conn.send(
        JSON.stringify(
          errorResponse(null, JSON_RPC_INVALID_REQUEST, "binary frames are not JSON-RPC"),
        ),
      );
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      conn.send(JSON.stringify(errorResponse(null, JSON_RPC_PARSE_ERROR, "parse error")));
      return;
    }
    if (!isJsonRpcRequest(parsed)) {
      conn.send(JSON.stringify(errorResponse(null, JSON_RPC_INVALID_REQUEST, "invalid request")));
      return;
    }
    try {
      switch (parsed.method) {
        case SERVER_HEALTH: {
          const result: ServerHealthResult = {
            ok: true,
            productBuildId: PRODUCT_BUILD_ID,
            instanceId,
            pid: process.pid,
            version,
            startedAt,
            uptimeMs: Math.round(process.uptime() * 1000),
            connections: registry.size,
            activeThreads: sessionManager.activeThreadCount(),
          };
          conn.send(JSON.stringify(successResponse(parsed.id, result)));
          return;
        }
        case SERVER_INITIALIZE: {
          const params = (parsed.params ?? {}) as Record<string, unknown>;
          const existing = registry.getClientState(conn);
          const state: ClientState = {
            ...(existing?.extensionHostClientId
              ? { extensionHostClientId: existing.extensionHostClientId }
              : {}),
            ...(existing?.attachedSessionIds
              ? { attachedSessionIds: existing.attachedSessionIds }
              : {}),
          };
          if (
            params["clientKind"] === "cli" ||
            params["clientKind"] === "desktop" ||
            params["clientKind"] === "web" ||
            params["clientKind"] === "acp"
          ) {
            state.clientKind = params["clientKind"];
          }
          if (typeof params["clientId"] === "string") {
            state.clientId = params["clientId"];
          }
          if (typeof params["workspaceRoot"] === "string") {
            state.workspaceRoot = params["workspaceRoot"];
          }
          registry.setClientState(conn, state);
          const refreshSince = params["refreshCatalogsSinceUnixMs"];
          // A daemon launched by this client already refreshes after extension startup.
          if (typeof refreshSince === "number" && refreshSince > Date.parse(startedAt)) {
            providerRuntime.scheduleConfiguredCatalogRefresh(refreshSince);
          }
          const result: ServerInitializeResult = {
            protocolVersion: PROTOCOL_VERSION,
            instanceId,
            version,
            startedAt,
            dataDir,
          };
          conn.send(JSON.stringify(successResponse(parsed.id, result)));
          return;
        }
        case EXTENSION_HOST_ATTACH:
        case EXTENSION_HOST_DETACH:
        case EXTENSION_HOST_REPLY:
        case EXTENSION_HOST_EVENT: {
          const result = handleExtensionHostRpc(conn, parsed.method, parsed.params, {
            registry,
            extensionHostBridge,
          });
          conn.send(JSON.stringify(successResponse(parsed.id, result ?? null)));
          return;
        }
        default:
          if (parsed.method === SERVER_SET_LLM_CLIENT_VERSION) {
            const params = (parsed.params ?? {}) as Record<string, unknown>;
            if (typeof params["clientVersion"] === "string") {
              configureLlmClientVersion(params["clientVersion"]);
            }
            conn.send(JSON.stringify(successResponse(parsed.id, null)));
            return;
          }
          if (SESSION_METHODS.has(parsed.method)) {
            const result = await handleSessionRpc(conn, parsed.method, parsed.params);
            conn.send(JSON.stringify(successResponse(parsed.id, result ?? null)));
            return;
          }
          if (PROVIDER_METHODS.has(parsed.method)) {
            await sessionManager.ensureExtensionsReady();
            const result = await handleProviderRpc(parsed.method, parsed.params, {
              providerRuntime,
              onProvidersChanged: async (change) => {
                await sessionManager.refreshExtensions();
                registry.broadcastAll(PROVIDER_CHANGED, change ?? { reason: "config" });
              },
            });
            conn.send(JSON.stringify(successResponse(parsed.id, result ?? null)));
            return;
          }
          if (HOST_METHODS.has(parsed.method)) {
            const state = registry.getClientState(conn);
            const clientId = state?.extensionHostClientId ?? registry.resolveClientId(state);
            const result = await hostService.handle(parsed.method, parsed.params, { clientId });
            conn.send(JSON.stringify(successResponse(parsed.id, result ?? null)));
            return;
          }
          conn.send(
            JSON.stringify(
              errorResponse(
                parsed.id,
                JSON_RPC_METHOD_NOT_FOUND,
                `unknown method: ${parsed.method}`,
              ),
            ),
          );
      }
    } catch (err) {
      const code = err instanceof JsonRpcInvalidParamsError ? err.code : JSON_RPC_INTERNAL_ERROR;
      const domainError = domainErrorPayload(err);
      const providerError = serializeProviderHostError(err);
      const errorData =
        domainError || providerError
          ? {
              ...(domainError ? { domainError } : {}),
              ...(providerError ? { providerError } : {}),
            }
          : undefined;
      conn.send(
        JSON.stringify(
          errorResponse(
            parsed.id,
            code,
            err instanceof Error ? err.message : String(err),
            errorData,
          ),
        ),
      );
    }
  };
}
