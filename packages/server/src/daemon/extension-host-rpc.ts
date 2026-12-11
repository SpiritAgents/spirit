import {
  isExtensionHostCapability,
  type ExtensionHostBridge,
  type ExtensionHostClientEvent,
} from "../extension-host-bridge.js";
import {
  EXTENSION_HOST_ATTACH,
  EXTENSION_HOST_DETACH,
  EXTENSION_HOST_EVENT,
  EXTENSION_HOST_REPLY,
  notification,
  type ExtensionHostCapability,
  type ExtensionHostReplyParams,
} from "../protocol/index.js";
import type { WebSocketConnection } from "../ws/websocket-server.js";
import type { DaemonConnectionRegistry } from "./connection-registry.js";

export interface ExtensionHostRpcDeps {
  registry: DaemonConnectionRegistry;
  extensionHostBridge: ExtensionHostBridge;
}

export function handleExtensionHostRpc(
  conn: WebSocketConnection,
  method: string,
  rawParams: unknown,
  deps: ExtensionHostRpcDeps,
): unknown {
  const { registry, extensionHostBridge } = deps;
  const params = (rawParams ?? {}) as Record<string, unknown>;
  const state = registry.getOrCreateClientState(conn);

  if (method === EXTENSION_HOST_ATTACH) {
    const requestedClientId =
      typeof params["clientId"] === "string" && params["clientId"].trim()
        ? params["clientId"].trim()
        : undefined;
    const clientId = requestedClientId ?? registry.resolveClientId(state);
    if (state.extensionHostClientId && state.extensionHostClientId !== clientId) {
      extensionHostBridge.detachClient(state.extensionHostClientId, state.extensionHostChannel);
      delete state.extensionHostChannel;
    }
    state.extensionHostClientId = clientId;
    if (!state.extensionHostChannel || state.extensionHostChannel.clientId !== clientId) {
      state.extensionHostChannel = {
        clientId,
        notify: (notificationMethod, notificationParams) =>
          conn.send(JSON.stringify(notification(notificationMethod, notificationParams))),
      };
    }
    const rawCapabilities = Array.isArray(params["capabilities"]) ? params["capabilities"] : [];
    const capabilities: ExtensionHostCapability[] = [];
    for (const entry of rawCapabilities) {
      if (isExtensionHostCapability(entry) && !capabilities.includes(entry)) {
        capabilities.push(entry);
      }
    }
    extensionHostBridge.attachClient(state.extensionHostChannel, capabilities);
    return { clientId, capabilities };
  }

  if (method === EXTENSION_HOST_DETACH) {
    if (state.extensionHostClientId) {
      extensionHostBridge.detachClient(state.extensionHostClientId, state.extensionHostChannel);
      delete state.extensionHostClientId;
      delete state.extensionHostChannel;
    }
    return { ok: true };
  }

  const clientId = state.extensionHostClientId ?? registry.resolveClientId(state);
  if (method === EXTENSION_HOST_REPLY) {
    const callId = params["callId"];
    if (typeof callId !== "string" || !callId.trim()) {
      throw new Error("missing callId");
    }
    if (typeof params["ok"] !== "boolean") {
      throw new Error("missing ok");
    }
    extensionHostBridge.handleReply(clientId, params as unknown as ExtensionHostReplyParams);
    return null;
  }

  if (method === EXTENSION_HOST_EVENT) {
    if (typeof params["kind"] !== "string" || !params["kind"].trim()) {
      throw new Error("missing event kind");
    }
    extensionHostBridge.handleClientEvent(clientId, params as unknown as ExtensionHostClientEvent);
    return null;
  }

  throw new Error(`unknown extensionHost method: ${method}`);
}
