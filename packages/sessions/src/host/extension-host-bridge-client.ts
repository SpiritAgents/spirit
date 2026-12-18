import { randomUUID } from "node:crypto";

import type { SpiritNotification } from "@spiritagent/extension-sdk";
import { domainErrorPayload } from "@spiritagent/api/errors";
import type {
  DesktopExtensionTabChromePatch,
  DesktopExtensionTabOpenRequest,
  DesktopExtensionWebViewCaptureRect,
} from "@spiritagent/api/types";
import type {
  DesktopExtensionHostAdapter,
  DesktopExtensionMessageBoxRequest,
  DesktopExtensionViewSession,
} from "./extension-host-adapter.js";
import type {
  DesktopExtensionWebViewDebugger,
  DesktopExtensionWebViewDownload,
} from "./extension-web-view-contracts.js";
import type { ServerRpcClient } from "./server-connector.js";

/** Must match the daemon's protocol constants (packages/server/src/protocol/methods.ts). */
const EXTENSION_HOST_ATTACH = "extensionHost.attach";
const EXTENSION_HOST_DETACH = "extensionHost.detach";
const EXTENSION_HOST_REPLY = "extensionHost.reply";
const EXTENSION_HOST_CALL = "extensionHost.call";
const EXTENSION_HOST_EVENT = "extensionHost.event";

export const ALL_EXTENSION_HOST_CAPABILITIES = [
  "ui",
  "tabs",
  "showMessageBox",
  "notifications",
  "openExternal",
  "webViews",
] as const;

export type ExtensionHostCapability = (typeof ALL_EXTENSION_HOST_CAPABILITIES)[number];

/** Capabilities supported by Web Host (browser clients have no native Electron `<webview>`). */
export const WEB_EXTENSION_HOST_CAPABILITIES = [
  "ui",
  "tabs",
  "showMessageBox",
  "openExternal",
] as const satisfies readonly ExtensionHostCapability[];

export type ExtensionHostCapabilityAdapter = Partial<
  Pick<
    DesktopExtensionHostAdapter,
    | "showMessageBox"
    | "openExternal"
    | "notifications"
    | "ui"
    | "pages"
    | "tabs"
    | "webViews"
    | "forExtension"
  >
>;

export interface ExtensionHostBridgeClientOptions {
  /** Optional explicit clientId; defaults to the daemon connection's initialized clientId. */
  clientId?: string;
  /** Capabilities this client implements and exposes to Daemon-hosted extensions. */
  capabilities: readonly ExtensionHostCapability[] | (() => readonly ExtensionHostCapability[]);
  /** Resolves the local capability adapter for each incoming reverse-RPC call. */
  resolveAdapter: () => ExtensionHostCapabilityAdapter | undefined;
  /** Another client changed the daemon's installed or enabled extensions. */
  onExtensionsChanged?: () => void;
  log?: (message: string) => void;
}

interface ActiveDebuggerEntry {
  readonly handle: DesktopExtensionWebViewDebugger;
  stopEvent: () => void;
  stopDetach: () => void;
  downloadsTimer?: ReturnType<typeof setInterval>;
  lastDownloadsJson: string;
}

const DEBUGGER_DOWNLOADS_SYNC_INTERVAL_MS = 250;

/**
 * Connects a local host capability adapter (Desktop Electron main or Web Host) to the
 * Daemon's capability-routed reverse Host RPC bridge (`extensionHost.*`).
 */
export class ExtensionHostBridgeClient {
  private client: ServerRpcClient | undefined;
  private unsubscribe: (() => void) | undefined;
  private capabilities: ReadonlySet<ExtensionHostCapability>;
  private readonly viewSessions = new Map<string, DesktopExtensionViewSession>();
  private readonly webViewUnsubscribes = new Map<string, () => void>();
  private readonly debuggers = new Map<string, ActiveDebuggerEntry>();

  constructor(private readonly options: ExtensionHostBridgeClientOptions) {
    this.capabilities = new Set(this.resolveDeclaredCapabilities());
  }

  private resolveDeclaredCapabilities(): readonly ExtensionHostCapability[] {
    return typeof this.options.capabilities === "function"
      ? this.options.capabilities()
      : this.options.capabilities;
  }

  get attachedClient(): ServerRpcClient | undefined {
    return this.client;
  }

  /** Attaches to a Daemon RPC connection and declares this client's host capabilities. */
  async attach(client: ServerRpcClient): Promise<void> {
    if (this.client === client) {
      return;
    }
    this.cleanupLocalState();
    this.capabilities = new Set(this.resolveDeclaredCapabilities());
    this.client = client;
    const stopNotifications = client.onNotification((notification) => {
      if (notification.method === EXTENSION_HOST_CALL) {
        void this.handleCall(client, notification.params);
      } else if (notification.method === EXTENSION_HOST_EVENT) {
        this.handleDaemonEvent(notification.params);
      }
    });
    const stopDisconnect = client.onDisconnect(() => {
      if (this.client === client) {
        this.cleanupLocalState();
      }
    });
    this.unsubscribe = () => {
      stopNotifications();
      stopDisconnect();
    };
    try {
      await client.call(EXTENSION_HOST_ATTACH, {
        ...(this.options.clientId ? { clientId: this.options.clientId } : {}),
        capabilities: [...this.capabilities],
      });
    } catch (error) {
      if (this.client === client) {
        this.cleanupLocalState();
      }
      throw error;
    }
  }

  /** Detaches from the Daemon and cleans up all active views, subscriptions, and debuggers. */
  async detach(): Promise<void> {
    const client = this.client;
    this.cleanupLocalState();
    if (client) {
      await client.call(EXTENSION_HOST_DETACH, {}).catch(() => undefined);
    }
  }

  private cleanupLocalState(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.client = undefined;

    for (const session of this.viewSessions.values()) {
      try {
        session.close({ dismissed: true });
      } catch {
        // Ignore teardown errors.
      }
    }
    this.viewSessions.clear();

    for (const unsubscribe of this.webViewUnsubscribes.values()) {
      try {
        unsubscribe();
      } catch {
        // Ignore teardown errors.
      }
    }
    this.webViewUnsubscribes.clear();

    for (const [debuggerId, entry] of this.debuggers.entries()) {
      this.disposeDebuggerEntry(debuggerId, entry, true);
    }
  }

  private disposeDebuggerEntry(
    debuggerId: string,
    entry: ActiveDebuggerEntry,
    detachHandle: boolean,
  ): void {
    if (!this.debuggers.delete(debuggerId)) {
      return;
    }
    clearInterval(entry.downloadsTimer);
    entry.stopEvent();
    entry.stopDetach();
    if (detachHandle) {
      void entry.handle.detach().catch(() => undefined);
    }
  }

  private handleDaemonEvent(rawParams: unknown): void {
    const params = (rawParams ?? {}) as Record<string, unknown>;
    const kind = params.kind;
    if (kind === "extensions.changed") {
      this.options.onExtensionsChanged?.();
      return;
    }
    if (kind === "pages.emit") {
      const { extensionId, event } = params;
      if (typeof extensionId !== "string" || !extensionId || typeof event !== "string") return;
      try {
        this.resolveBoundAdapter(extensionId, "ui").pages?.emit(event, params.params);
      } catch (error) {
        this.options.log?.(
          `[extension-host-bridge-client] pages.emit failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }
    if (kind === "view.update") {
      const requestId = typeof params.requestId === "string" ? params.requestId : "";
      const session = this.viewSessions.get(requestId);
      if (session) {
        session.update(params.params);
      }
      return;
    }
    if (kind === "view.close") {
      const requestId = typeof params.requestId === "string" ? params.requestId : "";
      const session = this.viewSessions.get(requestId);
      if (session) {
        this.viewSessions.delete(requestId);
        session.close(params.result);
      }
      return;
    }
    if (kind === "webViews.unsubscribe") {
      const subscriptionId = typeof params.subscriptionId === "string" ? params.subscriptionId : "";
      const unsubscribe = this.webViewUnsubscribes.get(subscriptionId);
      if (unsubscribe) {
        this.webViewUnsubscribes.delete(subscriptionId);
        unsubscribe();
      }
    }
  }

  private async handleCall(client: ServerRpcClient, rawParams: unknown): Promise<void> {
    if (this.client !== client) {
      return;
    }
    const call = (rawParams ?? {}) as Record<string, unknown>;
    const callId = typeof call.callId === "string" ? call.callId : "";
    if (!callId) {
      return;
    }
    const extensionId = typeof call.extensionId === "string" ? call.extensionId : "";
    const capability = call.capability as ExtensionHostCapability;
    const method = typeof call.method === "string" ? call.method : "";
    const windowId =
      typeof call.windowId === "string" && call.windowId.trim() ? call.windowId.trim() : undefined;
    const params = (call.params ?? {}) as Record<string, unknown>;

    let resolveReplySent!: () => void;
    const replySent = new Promise<void>((resolve) => {
      resolveReplySent = resolve;
    });
    try {
      const result = await this.dispatchCall(
        client,
        extensionId,
        capability,
        method,
        params,
        windowId,
        replySent,
      );
      if (this.client === client) {
        await client.call(EXTENSION_HOST_REPLY, { callId, ok: true, result });
      }
      resolveReplySent();
    } catch (error) {
      resolveReplySent();
      if (this.client !== client) {
        return;
      }
      const domainError = domainErrorPayload(error);
      const message = error instanceof Error ? error.message : String(error);
      await client
        .call(EXTENSION_HOST_REPLY, {
          callId,
          ok: false,
          error: {
            message,
            ...(domainError ? { code: domainError.code, domainError } : {}),
          },
        })
        .catch(() => undefined);
    }
  }

  private resolveBoundAdapter(
    extensionId: string,
    capability: ExtensionHostCapability,
    windowId?: string,
  ): ExtensionHostCapabilityAdapter {
    if (!this.capabilities.has(capability)) {
      throw Object.assign(new Error(`Host client does not declare capability "${capability}".`), {
        domainError: { code: "HOST_CAPABILITY_UNAVAILABLE", params: { capability } },
      });
    }
    const root = this.options.resolveAdapter();
    if (!root) {
      throw Object.assign(
        new Error(`Host capability adapter is unavailable for "${capability}".`),
        {
          domainError: { code: "HOST_CAPABILITY_UNAVAILABLE", params: { capability } },
        },
      );
    }
    if (extensionId && typeof root.forExtension === "function") {
      return root.forExtension(extensionId, windowId);
    }
    return root;
  }

  private async dispatchCall(
    client: ServerRpcClient,
    extensionId: string,
    capability: ExtensionHostCapability,
    method: string,
    params: Record<string, unknown>,
    windowId: string | undefined,
    replySent: Promise<void>,
  ): Promise<unknown> {
    const adapter = this.resolveBoundAdapter(extensionId, capability, windowId);

    switch (method) {
      case "notifications.show": {
        if (!adapter.notifications) return false;
        return adapter.notifications.show(params.notification as SpiritNotification);
      }
      case "openExternal": {
        if (!adapter.openExternal) {
          throw unavailableCapabilityError("openExternal");
        }
        await adapter.openExternal(String(params.url ?? ""));
        return null;
      }
      case "showMessageBox": {
        if (!adapter.showMessageBox) {
          throw unavailableCapabilityError("showMessageBox");
        }
        await adapter.showMessageBox(params.request as DesktopExtensionMessageBoxRequest);
        return null;
      }
      case "ui.open": {
        if (!adapter.ui) {
          throw unavailableCapabilityError("ui");
        }
        const session = await adapter.ui.open(String(params.viewId ?? ""), params.params);
        this.viewSessions.set(session.requestId, session);
        void session.result
          .then(async (result) => {
            await replySent;
            this.viewSessions.delete(session.requestId);
            if (this.client !== client) return;
            return client.call(EXTENSION_HOST_EVENT, {
              kind: "view.result",
              requestId: session.requestId,
              ...(result !== undefined ? { result } : {}),
            });
          })
          .catch((error: unknown) => {
            this.viewSessions.delete(session.requestId);
            this.options.log?.(
              `[extension-host-bridge-client] view.result delivery failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
        return { requestId: session.requestId };
      }
      case "tabs.list": {
        if (!adapter.tabs) {
          throw unavailableCapabilityError("tabs");
        }
        return adapter.tabs.list();
      }
      case "tabs.open": {
        if (!adapter.tabs) {
          throw unavailableCapabilityError("tabs");
        }
        return adapter.tabs.open(params.request as DesktopExtensionTabOpenRequest);
      }
      case "tabs.focus": {
        if (!adapter.tabs) {
          throw unavailableCapabilityError("tabs");
        }
        await adapter.tabs.focus(String(params.instanceId ?? ""));
        return null;
      }
      case "tabs.close": {
        if (!adapter.tabs) {
          throw unavailableCapabilityError("tabs");
        }
        await adapter.tabs.close(String(params.instanceId ?? ""));
        return null;
      }
      case "tabs.update": {
        if (!adapter.tabs) {
          throw unavailableCapabilityError("tabs");
        }
        await adapter.tabs.update(
          String(params.instanceId ?? ""),
          params.patch as DesktopExtensionTabChromePatch,
        );
        return null;
      }
      case "tabs.emit": {
        if (!adapter.tabs) {
          throw unavailableCapabilityError("tabs");
        }
        adapter.tabs.emit(
          String(params.instanceId ?? ""),
          String(params.event ?? ""),
          params.params,
        );
        return null;
      }
      case "webViews.list": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        return adapter.webViews.list();
      }
      case "webViews.subscribe": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        const subscriptionId = String(params.subscriptionId ?? "");
        if (!subscriptionId) {
          throw new Error("missing subscriptionId");
        }
        const unsubscribe = adapter.webViews.onChange((change) => {
          if (this.client !== client) return;
          void client
            .call(EXTENSION_HOST_EVENT, {
              kind: "webViews.change",
              subscriptionId,
              change,
            })
            .catch(() => undefined);
        });
        this.webViewUnsubscribes.set(subscriptionId, unsubscribe);
        return null;
      }
      case "webViews.attachDebugger": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        const handle = await adapter.webViews.attachDebugger(String(params.viewId ?? ""));
        const debuggerId = randomUUID();
        const initialDownloads = handle.downloads();
        const entry: ActiveDebuggerEntry = {
          handle,
          lastDownloadsJson: JSON.stringify(initialDownloads),
          stopEvent: () => {},
          stopDetach: () => {},
        };
        const syncDownloadsIfChanged = (): void => {
          if (this.client !== client || !this.debuggers.has(debuggerId)) return;
          const next = handle.downloads();
          const serialized = JSON.stringify(next);
          if (serialized === entry.lastDownloadsJson) return;
          entry.lastDownloadsJson = serialized;
          void client
            .call(EXTENSION_HOST_EVENT, {
              kind: "webViews.debugger.downloads",
              debuggerId,
              downloads: next,
            })
            .catch(() => undefined);
        };
        entry.stopEvent = handle.onEvent((eventMethod, eventParams) => {
          if (this.client !== client) return;
          void client
            .call(EXTENSION_HOST_EVENT, {
              kind: "webViews.debugger.event",
              debuggerId,
              method: eventMethod,
              ...(eventParams !== undefined ? { params: eventParams } : {}),
            })
            .catch(() => undefined);
          syncDownloadsIfChanged();
        });
        entry.stopDetach = handle.onDetach((reason) => {
          this.disposeDebuggerEntry(debuggerId, entry, false);
          if (this.client !== client) return;
          void client
            .call(EXTENSION_HOST_EVENT, {
              kind: "webViews.debugger.detach",
              debuggerId,
              reason,
            })
            .catch(() => undefined);
        });
        entry.downloadsTimer = setInterval(
          syncDownloadsIfChanged,
          DEBUGGER_DOWNLOADS_SYNC_INTERVAL_MS,
        );
        entry.downloadsTimer.unref?.();
        this.debuggers.set(debuggerId, entry);
        return { debuggerId, downloads: initialDownloads };
      }
      case "webViews.debugger.send": {
        const debuggerId = String(params.debuggerId ?? "");
        const entry = this.debuggers.get(debuggerId);
        if (!entry) {
          throw new Error("The web view debugger was detached.");
        }
        const result = await entry.handle.send(
          String(params.method ?? ""),
          params.params as Record<string, unknown> | undefined,
        );
        const downloads: DesktopExtensionWebViewDownload[] = entry.handle.downloads();
        entry.lastDownloadsJson = JSON.stringify(downloads);
        return { result, downloads };
      }
      case "webViews.debugger.detach": {
        const debuggerId = String(params.debuggerId ?? "");
        const entry = this.debuggers.get(debuggerId);
        if (entry) {
          this.disposeDebuggerEntry(debuggerId, entry, false);
          await entry.handle.detach();
        }
        return null;
      }
      case "webViews.navigate": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        return adapter.webViews.navigate(String(params.viewId ?? ""), String(params.url ?? ""));
      }
      case "webViews.goBack": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        return adapter.webViews.goBack(String(params.viewId ?? ""));
      }
      case "webViews.goForward": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        return adapter.webViews.goForward(String(params.viewId ?? ""));
      }
      case "webViews.reload": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        return adapter.webViews.reload(String(params.viewId ?? ""));
      }
      case "webViews.getState": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        return adapter.webViews.getState(String(params.viewId ?? ""));
      }
      case "webViews.capture": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        return adapter.webViews.capture(
          String(params.viewId ?? ""),
          params.rect as DesktopExtensionWebViewCaptureRect | undefined,
        );
      }
      case "webViews.executeScript": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        return adapter.webViews.executeScript(
          String(params.viewId ?? ""),
          String(params.code ?? ""),
        );
      }
      case "webViews.insertCss": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        return adapter.webViews.insertCss(String(params.viewId ?? ""), String(params.css ?? ""));
      }
      case "webViews.removeCss": {
        if (!adapter.webViews) {
          throw unavailableCapabilityError("webViews");
        }
        await adapter.webViews.removeCss(String(params.viewId ?? ""), String(params.cssKey ?? ""));
        return null;
      }
      default:
        throw new Error(`Unknown extensionHost.call method: ${method}`);
    }
  }
}

function unavailableCapabilityError(capability: ExtensionHostCapability): Error {
  return Object.assign(new Error(`Host client does not provide capability "${capability}".`), {
    domainError: { code: "HOST_CAPABILITY_UNAVAILABLE", params: { capability } },
  });
}
