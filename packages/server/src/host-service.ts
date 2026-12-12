import type { ProviderChangedNotification } from "@spiritagent/api/types";
import type { MarketplaceHostContext } from "@spiritagent/extensions";
import { RemoteControlManager } from "@spiritagent/remote-control";

import { ExtensionHostBridge } from "./extension-host-bridge.js";
import { DaemonExtensionRuntime } from "./extension-runtime.js";
import { PROVIDER_CHANGED } from "./protocol/methods.js";
import { automationHandlers } from "./host-service/automations.js";
import { configHandlers } from "./host-service/config.js";
import { extensionHandlers } from "./host-service/extensions.js";
import { instructionHandlers } from "./host-service/instructions.js";
import { mcpHandlers } from "./host-service/mcp.js";
import { decodeParamsObject } from "./host-service/params.js";
import { remoteControlHandlers } from "./host-service/remote-control.js";
import { storedSessionHandlers } from "./host-service/sessions.js";
import type {
  HostCheckPermissionResult,
  HostHandlerContext,
  HostRpcCallerContext,
  HostRpcHandlerMap,
  HostServiceOptions,
} from "./host-service/types.js";
import { workspaceHandlers } from "./host-service/workspace.js";
import type { SessionManager } from "./session-manager.js";

export type { HostCheckPermissionResult, HostRpcCallerContext, HostServiceOptions };

const HOST_HANDLERS: HostRpcHandlerMap = {
  ...remoteControlHandlers,
  ...instructionHandlers,
  ...configHandlers,
  ...storedSessionHandlers,
  ...workspaceHandlers,
  ...extensionHandlers,
  ...automationHandlers,
  ...mcpHandlers,
};

export const HOST_METHODS = new Set<string>(Object.keys(HOST_HANDLERS));

/**
 * Workspace/config management RPC surface (`host.*` and `remote.*`). These
 * operate on the shared Spirit data dir and the caller's workspace without
 * requiring a live session runtime (todos are read from the session store by
 * session ID).
 */
export class HostService {
  private readonly remoteControl: RemoteControlManager;
  private readonly providedExtensionRuntime: DaemonExtensionRuntime | undefined;
  private readonly providedExtensionHostBridge: ExtensionHostBridge | undefined;
  private fallbackExtensionRuntime: DaemonExtensionRuntime | undefined;
  private fallbackExtensionHostBridge: ExtensionHostBridge | undefined;

  constructor(
    private readonly spiritDataDir: string,
    private readonly sessions: SessionManager,
    private readonly remoteEvent?: (method: string, params: unknown) => void,
    options?: HostServiceOptions,
  ) {
    this.providedExtensionRuntime = options?.extensionRuntime;
    this.providedExtensionHostBridge = options?.extensionHostBridge;
    this.remoteControl = new RemoteControlManager({
      dataDir: spiritDataDir,
      onStateChanged: (state) => this.remoteEvent?.("remote.updated", state),
      onConfirmationRequested: (pairing) =>
        this.remoteEvent?.("remote.confirmationRequested", pairing),
      onDeviceRevoked: (deviceId) => this.remoteEvent?.("remote.deviceRevoked", { deviceId }),
    });
  }

  async initializeRemoteControl(): Promise<void> {
    await this.remoteControl.initialize();
  }

  async cancelRemoteControlOwner(ownerClientId: string): Promise<void> {
    await this.remoteControl.cancelOwnerPairing(ownerClientId);
  }

  private getExtensionRuntime(): DaemonExtensionRuntime {
    if (this.providedExtensionRuntime) {
      return this.providedExtensionRuntime;
    }
    if (this.sessions?.extensionRuntime) {
      return this.sessions.extensionRuntime;
    }
    this.fallbackExtensionRuntime ??= new DaemonExtensionRuntime({
      spiritDataDir: this.spiritDataDir,
    });
    return this.fallbackExtensionRuntime;
  }

  private getExtensionHostBridge(): ExtensionHostBridge {
    if (this.providedExtensionHostBridge) {
      return this.providedExtensionHostBridge;
    }
    if (this.sessions?.extensionHostBridge) {
      return this.sessions.extensionHostBridge;
    }
    this.fallbackExtensionHostBridge ??= new ExtensionHostBridge();
    return this.fallbackExtensionHostBridge;
  }

  private marketplaceHostContext(locale?: string): MarketplaceHostContext {
    return {
      spiritDataDir: this.spiritDataDir,
      ...(locale ? { locale } : {}),
    };
  }

  private async notifyProvidersChanged(change?: ProviderChangedNotification): Promise<void> {
    await this.sessions?.refreshExtensions?.();
    this.remoteEvent?.(PROVIDER_CHANGED, change ?? { reason: "config" });
  }

  async handle(
    method: string,
    rawParams: unknown,
    caller?: HostRpcCallerContext,
  ): Promise<unknown> {
    const handler = HOST_HANDLERS[method];
    if (!handler) {
      throw new Error(`unknown host method: ${method}`);
    }
    const params = decodeParamsObject(rawParams);
    const ctx: HostHandlerContext = {
      spiritDataDir: this.spiritDataDir,
      sessions: this.sessions,
      remoteControl: this.remoteControl,
      ...(caller ? { caller } : {}),
      getExtensionRuntime: () => this.getExtensionRuntime(),
      getExtensionHostBridge: () => this.getExtensionHostBridge(),
      marketplaceHostContext: (locale) => this.marketplaceHostContext(locale),
      notifyProvidersChanged: (change) => this.notifyProvidersChanged(change),
    };
    return handler(params, ctx);
  }
}
