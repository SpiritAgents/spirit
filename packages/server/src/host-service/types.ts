import type { ProviderChangedNotification } from "@spiritagent/api/types";
import type { MarketplaceHostContext } from "@spiritagent/extensions";
import type { PermissionEvalResult } from "@spiritagent/permissions";
import type { RemoteControlManager } from "@spiritagent/remote-control";

import type { ExtensionHostBridge } from "../extension-host-bridge.js";
import type { DaemonExtensionRuntime } from "../extension-runtime.js";
import type { SessionManager } from "../session-manager.js";

export interface HostServiceOptions {
  extensionRuntime?: DaemonExtensionRuntime;
  extensionHostBridge?: ExtensionHostBridge;
}

export interface HostRpcCallerContext {
  clientId?: string;
}

export type HostCheckPermissionResult = PermissionEvalResult & { warnings: string[] };

export interface HostHandlerContext {
  readonly spiritDataDir: string;
  readonly sessions: SessionManager;
  readonly remoteControl: RemoteControlManager;
  readonly caller?: HostRpcCallerContext;
  getExtensionRuntime(): DaemonExtensionRuntime;
  getExtensionHostBridge(): ExtensionHostBridge;
  marketplaceHostContext(locale?: string): MarketplaceHostContext;
  notifyProvidersChanged(change?: ProviderChangedNotification): Promise<void>;
}

export type HostRpcHandler = (
  params: Record<string, unknown>,
  ctx: HostHandlerContext,
) => Promise<unknown> | unknown;

export type HostRpcHandlerMap = Record<string, HostRpcHandler>;
