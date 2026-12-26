import { randomUUID } from "node:crypto";

import { DomainError } from "@spiritagent/api/errors";
import type {
  DesktopExtensionTabChromePatch,
  DesktopExtensionTabOpenRequest,
  DesktopExtensionWebViewCaptureRect,
  DesktopExtensionWebViewState,
  DesktopWorkspaceExtensionToolTab,
} from "@spiritagent/api/types";
import type {
  DesktopExtensionHostAdapter,
  DesktopExtensionHostSessions,
  DesktopExtensionHostWorkspaces,
  DesktopExtensionMessageBoxRequest,
  DesktopExtensionViewSession,
} from "@spiritagent/sessions/host/extension-host-adapter";
import type {
  DesktopExtensionWebViewChange,
  DesktopExtensionWebViewDebugger,
  DesktopExtensionWebViewDownload,
  DesktopExtensionWebViewListing,
} from "@spiritagent/sessions/host/extension-web-view-contracts";

import {
  EXTENSION_HOST_CALL,
  EXTENSION_HOST_CAPABILITIES,
  EXTENSION_HOST_EVENT,
  notification,
  type ExtensionHostCallParams,
  type ExtensionHostCapability,
  type ExtensionHostReplyParams,
} from "./protocol/index.js";
import { encodeTextFrame } from "./ws/websocket-server.js";

export { EXTENSION_HOST_CAPABILITIES, type ExtensionHostCapability };

const CAPABILITY_SET = new Set<string>(EXTENSION_HOST_CAPABILITIES);

export function isExtensionHostCapability(value: unknown): value is ExtensionHostCapability {
  return typeof value === "string" && CAPABILITY_SET.has(value);
}

/**
 * Thrown when an extension invokes a host capability that no attached client provides
 * (or when running headless without a UI client). Never substitute `{}` for a missing host.
 */
export class HostCapabilityUnavailableError extends DomainError {
  readonly code = "HOST_CAPABILITY_UNAVAILABLE" as const;
  readonly capability: ExtensionHostCapability;

  constructor(capability: ExtensionHostCapability, message?: string) {
    super(
      "HOST_CAPABILITY_UNAVAILABLE",
      message ?? `No attached host client provides the "${capability}" capability.`,
      { capability },
    );
    this.name = "HostCapabilityUnavailableError";
    this.capability = capability;
  }
}

export interface DaemonExtensionDomainHost {
  models?: Omit<NonNullable<DesktopExtensionHostAdapter["models"]>, "invoke"> & {
    invoke(
      sessionId: string,
      token: string,
      extensionId?: string,
    ): ReturnType<NonNullable<DesktopExtensionHostAdapter["models"]>["invoke"]>;
  };
  storage?: NonNullable<DesktopExtensionHostAdapter["storage"]>;
  background?: NonNullable<DesktopExtensionHostAdapter["background"]>;
  workspaces?: DesktopExtensionHostWorkspaces;
  sessions?: DesktopExtensionHostSessions;
}

export interface ExtensionHostClientChannel {
  readonly clientId: string;
  notify(method: string, params: unknown): void;
  /** Optional fast path accepting a pre-encoded WebSocket text frame buffer for fan-out broadcasts. */
  notifyEncodedFrame?(frame: Buffer): void;
}

export type ExtensionHostClientEvent =
  | {
      kind: "view.result";
      requestId: string;
      result?: unknown;
    }
  | {
      kind: "webViews.change";
      subscriptionId: string;
      change: DesktopExtensionWebViewChange;
    }
  | {
      kind: "webViews.debugger.event";
      debuggerId: string;
      method: string;
      params?: unknown;
    }
  | {
      kind: "webViews.debugger.detach";
      debuggerId: string;
      reason: string;
    }
  | {
      kind: "webViews.debugger.downloads";
      debuggerId: string;
      downloads: DesktopExtensionWebViewDownload[];
    };

interface AttachedClient {
  readonly channel: ExtensionHostClientChannel;
  readonly capabilities: ReadonlySet<ExtensionHostCapability>;
  readonly sequence: number;
}

const DEFAULT_EXTENSION_HOST_CALL_TIMEOUT_MS = 30_000;

interface PendingCall {
  readonly clientId: string;
  readonly capability: ExtensionHostCapability;
  resolve(value: unknown): void;
  reject(error: Error): void;
  onReply?: (value: unknown) => void;
  timer?: ReturnType<typeof setTimeout>;
}

interface PendingViewSession {
  readonly clientId: string;
  readonly extensionId: string;
  settled: boolean;
  resolve(result: unknown): void;
}

interface WebViewSubscriptionEntry {
  readonly clientId: string;
  readonly extensionId: string;
  readonly listener: (change: DesktopExtensionWebViewChange) => void;
}

interface RemoteDebuggerEntry {
  readonly clientId: string;
  readonly extensionId: string;
  detached: boolean;
  latestDownloads: DesktopExtensionWebViewDownload[];
  readonly eventListeners: Set<(method: string, params: unknown) => void>;
  readonly detachListeners: Set<(reason: string) => void>;
}

interface ClientOwnedEntries {
  readonly pendingCalls: Set<string>;
  readonly viewSessions: Set<string>;
  readonly webViewSubscriptions: Set<string>;
  readonly debuggerSessions: Set<string>;
}

/**
 * Route extension calls to clients advertising the requested capability, preferring the initiating
 * client. Calls fail with HostCapabilityUnavailableError if no attached client can serve them.
 */
export class ExtensionHostBridge {
  private readonly clients = new Map<string, AttachedClient>();
  private readonly pendingCalls = new Map<string, PendingCall>();
  private readonly viewSessions = new Map<string, PendingViewSession>();
  private readonly webViewSubscriptions = new Map<string, WebViewSubscriptionEntry>();
  private readonly debuggerSessions = new Map<string, RemoteDebuggerEntry>();
  private readonly clientOwnedEntries = new Map<string, ClientOwnedEntries>();
  private attachSequence = 0;
  private readonly callTimeoutMs: number;
  private domainHost: DaemonExtensionDomainHost = {};

  constructor(
    private readonly log: (message: string) => void = () => {},
    options?: { callTimeoutMs?: number; domainHost?: DaemonExtensionDomainHost },
  ) {
    this.callTimeoutMs =
      options?.callTimeoutMs !== undefined && options.callTimeoutMs > 0
        ? options.callTimeoutMs
        : DEFAULT_EXTENSION_HOST_CALL_TIMEOUT_MS;
    if (options?.domainHost) {
      this.domainHost = { ...options.domainHost };
    }
  }

  /**
   * Registers Daemon-owned domain host APIs (`workspaces`, `sessions`) that run in-process
   * across Desktop, Web, CLI, and ACP without routing over UI reverse-RPC.
   */
  setDomainHost(domainHost: DaemonExtensionDomainHost): void {
    this.domainHost = {
      ...this.domainHost,
      ...domainHost,
    };
  }

  private requireDomain<K extends keyof DaemonExtensionDomainHost>(
    capability: K,
  ): NonNullable<DaemonExtensionDomainHost[K]> {
    const domain = this.domainHost[capability];
    if (!domain) {
      throw new DomainError(
        "HOST_CAPABILITY_UNAVAILABLE",
        `Daemon domain host does not provide the "${capability}" capability.`,
        { capability },
      );
    }
    return domain;
  }

  // Some proxies exist before the SessionManager. Look up services when the method runs.
  private domainProxy(extensionId?: string): Required<DaemonExtensionDomainHost> {
    return {
      workspaces: {
        list: async () => this.requireDomain("workspaces").list(),
        onChange: (listener) => this.requireDomain("workspaces").onChange(listener),
      },
      sessions: {
        get: async (id) => this.requireDomain("sessions").get(id),
        setThreadTitle: (...args) => this.requireDomain("sessions").setThreadTitle(...args),
        createThread: (...args) => this.requireDomain("sessions").createThread(...args),
        messageTarget: (...args) => this.requireDomain("sessions").messageTarget(...args),
        sendMessage: (...args) => this.requireDomain("sessions").sendMessage(...args),
        moveWorkspace: async (id, target) =>
          this.requireDomain("sessions").moveWorkspace(id, target),
      },
      storage: { getDataDirectory: () => this.requireDomain("storage").getDataDirectory() },
      models: {
        invoke: (sessionId, token) =>
          this.requireDomain("models").invoke(sessionId, token, extensionId),
        list: (sessionId) => this.requireDomain("models").list(sessionId),
        getSessionModel: (id) => this.requireDomain("models").getSessionModel(id),
      },
      background: {
        start: async (request) => this.requireDomain("background").start(request),
        keepAlive: () => this.requireDomain("background").keepAlive(),
      },
    };
  }

  attachClient(
    channel: ExtensionHostClientChannel,
    capabilities: readonly ExtensionHostCapability[],
  ): void {
    const clientId = channel.clientId.trim();
    if (!clientId) {
      throw new Error("extensionHost.attach requires a non-empty clientId");
    }
    const existing = this.clients.get(clientId);
    if (existing && existing.channel !== channel) {
      this.detachClient(clientId, existing.channel);
    }
    const validCapabilities = new Set<ExtensionHostCapability>();
    for (const capability of capabilities) {
      if (isExtensionHostCapability(capability)) {
        validCapabilities.add(capability);
      }
    }
    this.attachSequence += 1;
    this.clients.set(clientId, {
      channel,
      capabilities: validCapabilities,
      sequence: this.attachSequence,
    });
  }

  notifyExtensionsChanged(originClientId?: string): void {
    this.broadcastUiEvent({ kind: "extensions.changed" }, originClientId);
  }

  private trackClientEntry(
    clientId: string,
    bucket: keyof ClientOwnedEntries,
    entryId: string,
  ): void {
    let owned = this.clientOwnedEntries.get(clientId);
    if (!owned) {
      owned = {
        pendingCalls: new Set(),
        viewSessions: new Set(),
        webViewSubscriptions: new Set(),
        debuggerSessions: new Set(),
      };
      this.clientOwnedEntries.set(clientId, owned);
    }
    owned[bucket].add(entryId);
  }

  private untrackClientEntry(
    clientId: string,
    bucket: keyof ClientOwnedEntries,
    entryId: string,
  ): void {
    const owned = this.clientOwnedEntries.get(clientId);
    if (!owned) {
      return;
    }
    owned[bucket].delete(entryId);
    if (
      owned.pendingCalls.size === 0 &&
      owned.viewSessions.size === 0 &&
      owned.webViewSubscriptions.size === 0 &&
      owned.debuggerSessions.size === 0
    ) {
      this.clientOwnedEntries.delete(clientId);
    }
  }

  private broadcastUiEvent(
    event: { kind: string; [key: string]: unknown },
    originClientId?: string,
  ): void {
    let encodedFrame: Buffer | undefined;
    for (const [clientId, { channel, capabilities }] of this.clients) {
      if (clientId === originClientId || !capabilities.has("ui")) continue;
      try {
        if (channel.notifyEncodedFrame) {
          encodedFrame ??= encodeTextFrame(
            JSON.stringify(notification(EXTENSION_HOST_EVENT, event)),
          );
          channel.notifyEncodedFrame(encodedFrame);
        } else {
          channel.notify(EXTENSION_HOST_EVENT, event);
        }
      } catch (error) {
        this.log(
          `[extension-host-bridge] ${event.kind} failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  detachClient(clientId: string, expectedChannel?: ExtensionHostClientChannel): void {
    const normalizedId = clientId.trim();
    if (!normalizedId) {
      return;
    }
    const existing = this.clients.get(normalizedId);
    if (!existing) {
      return;
    }
    if (expectedChannel !== undefined && existing.channel !== expectedChannel) {
      return;
    }
    this.clients.delete(normalizedId);

    const owned = this.clientOwnedEntries.get(normalizedId);
    if (!owned) {
      return;
    }
    this.clientOwnedEntries.delete(normalizedId);

    for (const callId of owned.pendingCalls) {
      const pending = this.pendingCalls.get(callId);
      if (!pending || pending.clientId !== normalizedId) continue;
      if (pending.timer) {
        clearTimeout(pending.timer);
      }
      this.pendingCalls.delete(callId);
      pending.reject(
        new HostCapabilityUnavailableError(
          pending.capability,
          `The host client providing "${pending.capability}" disconnected.`,
        ),
      );
    }

    for (const requestId of owned.viewSessions) {
      const session = this.viewSessions.get(requestId);
      if (!session || session.clientId !== normalizedId) continue;
      this.viewSessions.delete(requestId);
      if (!session.settled) {
        session.settled = true;
        session.resolve({ dismissed: true });
      }
    }

    for (const subscriptionId of owned.webViewSubscriptions) {
      const entry = this.webViewSubscriptions.get(subscriptionId);
      if (entry && entry.clientId === normalizedId) {
        this.webViewSubscriptions.delete(subscriptionId);
      }
    }

    for (const debuggerId of owned.debuggerSessions) {
      const entry = this.debuggerSessions.get(debuggerId);
      if (!entry || entry.clientId !== normalizedId) continue;
      this.debuggerSessions.delete(debuggerId);
      if (!entry.detached) {
        entry.detached = true;
        for (const listener of entry.detachListeners) {
          try {
            listener("client-disconnected");
          } catch (error) {
            this.log(
              `[extension-host-bridge] debugger detach listener failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        entry.eventListeners.clear();
        entry.detachListeners.clear();
      }
    }
  }

  hasCapability(capability: ExtensionHostCapability, preferredClientId?: string): boolean {
    if (preferredClientId) {
      const preferred = this.clients.get(preferredClientId);
      if (preferred?.capabilities.has(capability)) {
        return true;
      }
    }
    for (const client of this.clients.values()) {
      if (client.capabilities.has(capability)) {
        return true;
      }
    }
    return false;
  }

  handleReply(clientId: string, reply: ExtensionHostReplyParams): void {
    const pending = this.pendingCalls.get(reply.callId);
    if (!pending || pending.clientId !== clientId) {
      return;
    }
    if (pending.timer) {
      clearTimeout(pending.timer);
    }
    this.pendingCalls.delete(reply.callId);
    this.untrackClientEntry(pending.clientId, "pendingCalls", reply.callId);
    if (reply.ok) {
      pending.onReply?.(reply.result);
      pending.resolve(reply.result);
      return;
    }
    const errPayload = reply.error;
    const message =
      typeof errPayload?.message === "string" && errPayload.message.trim()
        ? errPayload.message
        : `Extension host call failed (${pending.capability}).`;
    const domainError = errPayload?.domainError;
    if (
      domainError?.code === "HOST_CAPABILITY_UNAVAILABLE" ||
      errPayload?.code === "HOST_CAPABILITY_UNAVAILABLE"
    ) {
      const cap = isExtensionHostCapability(domainError?.params?.capability)
        ? domainError.params.capability
        : pending.capability;
      pending.reject(new HostCapabilityUnavailableError(cap, message));
      return;
    }
    if (domainError && typeof domainError.code === "string") {
      pending.reject(new DomainError(domainError.code, message, domainError.params));
      return;
    }
    pending.reject(new Error(message));
  }

  handleClientEvent(clientId: string, event: ExtensionHostClientEvent): void {
    switch (event.kind) {
      case "view.result": {
        const session = this.viewSessions.get(event.requestId);
        if (!session || session.clientId !== clientId || session.settled) {
          return;
        }
        this.viewSessions.delete(event.requestId);
        this.untrackClientEntry(session.clientId, "viewSessions", event.requestId);
        session.settled = true;
        session.resolve(event.result);
        return;
      }
      case "webViews.change": {
        const sub = this.webViewSubscriptions.get(event.subscriptionId);
        if (!sub || sub.clientId !== clientId) {
          return;
        }
        try {
          sub.listener(event.change);
        } catch (error) {
          this.log(
            `[extension-host-bridge] webViews.onChange listener failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        return;
      }
      case "webViews.debugger.event": {
        const dbg = this.debuggerSessions.get(event.debuggerId);
        if (!dbg || dbg.clientId !== clientId || dbg.detached) {
          return;
        }
        for (const listener of dbg.eventListeners) {
          try {
            listener(event.method, event.params);
          } catch (error) {
            this.log(
              `[extension-host-bridge] debugger event listener failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        return;
      }
      case "webViews.debugger.downloads": {
        const dbg = this.debuggerSessions.get(event.debuggerId);
        if (!dbg || dbg.clientId !== clientId || dbg.detached) {
          return;
        }
        if (Array.isArray(event.downloads)) {
          dbg.latestDownloads = event.downloads.map((item) => ({ ...item }));
        }
        return;
      }
      case "webViews.debugger.detach": {
        const dbg = this.debuggerSessions.get(event.debuggerId);
        if (!dbg || dbg.clientId !== clientId || dbg.detached) {
          return;
        }
        this.debuggerSessions.delete(event.debuggerId);
        this.untrackClientEntry(dbg.clientId, "debuggerSessions", event.debuggerId);
        dbg.detached = true;
        for (const listener of dbg.detachListeners) {
          try {
            listener(event.reason);
          } catch (error) {
            this.log(
              `[extension-host-bridge] debugger detach listener failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
        dbg.eventListeners.clear();
        dbg.detachListeners.clear();
        return;
      }
    }
  }

  /**
   * Creates an extension-bound `SpiritDesktopActionHost` (+ `showMessageBox`) proxy
   * backed by reverse RPC to capability-matching attached clients.
   */
  createHostProxy(
    extensionId: string,
    preferredClientId?: string,
    windowId?: string,
  ): DesktopExtensionHostAdapter {
    const call = async <T>(
      capability: ExtensionHostCapability,
      method: string,
      params?: unknown,
      pinnedClientId?: string,
    ): Promise<T> => {
      const target = pinnedClientId
        ? this.requirePinnedClient(pinnedClientId, capability)
        : this.resolveClient(capability, preferredClientId);
      return this.invokeOnClient<T>(target, extensionId, capability, method, params, windowId);
    };

    const proxy: DesktopExtensionHostAdapter = {
      boundExtensionId: extensionId,
      notifications: {
        show: async (notification) => {
          try {
            return await call<boolean>("notifications", "notifications.show", { notification });
          } catch (error) {
            if (error instanceof HostCapabilityUnavailableError) return false;
            throw error;
          }
        },
      },

      showMessageBox: (request: DesktopExtensionMessageBoxRequest) =>
        call<void>("showMessageBox", "showMessageBox", { request }),

      openExternal: (url: string) => call<void>("openExternal", "openExternal", { url }),

      ui: {
        open: async (viewId: string, params?: unknown): Promise<DesktopExtensionViewSession> => {
          const target = this.resolveClient("ui", preferredClientId);
          let resolveResult!: (value: unknown) => void;
          const result = new Promise<unknown>((resolve) => {
            resolveResult = resolve;
          });
          let registeredEntry: PendingViewSession | undefined;
          let registeredRequestId: string | undefined;
          const opened = await this.invokeOnClient<{ requestId: string }>(
            target,
            extensionId,
            "ui",
            "ui.open",
            { viewId, ...(params !== undefined ? { params } : {}) },
            windowId,
            (raw) => {
              const id = (raw as { requestId?: unknown } | undefined)?.requestId;
              if (typeof id === "string" && id) {
                registeredRequestId = id;
                registeredEntry = {
                  clientId: target.channel.clientId,
                  extensionId,
                  settled: false,
                  resolve: resolveResult,
                };
                this.viewSessions.set(id, registeredEntry);
                this.trackClientEntry(target.channel.clientId, "viewSessions", id);
              }
            },
          );
          const requestId = registeredRequestId ?? opened?.requestId;
          if (typeof requestId !== "string" || !requestId || !registeredEntry) {
            throw new Error(`Host client returned an invalid requestId for ui.open(${viewId}).`);
          }
          const entry = registeredEntry;
          return {
            requestId,
            result,
            update: (nextParams: unknown) => {
              if (entry.settled) return;
              const live = this.clients.get(entry.clientId);
              live?.channel.notify(EXTENSION_HOST_EVENT, {
                kind: "view.update",
                extensionId,
                requestId,
                params: nextParams,
              });
            },
            close: (closeResult?: unknown) => {
              if (entry.settled) return;
              const live = this.clients.get(entry.clientId);
              if (live) {
                live.channel.notify(EXTENSION_HOST_EVENT, {
                  kind: "view.close",
                  extensionId,
                  requestId,
                  ...(closeResult !== undefined ? { result: closeResult } : {}),
                });
                return;
              }
              this.viewSessions.delete(requestId);
              this.untrackClientEntry(entry.clientId, "viewSessions", requestId);
              entry.settled = true;
              entry.resolve(closeResult);
            },
          };
        },
      },

      pages: {
        emit: (event, params) => {
          if (typeof event !== "string" || !event.trim()) {
            throw new Error("Extension page event name is required.");
          }
          // A backend can outlive any one window. A broadcast reaches all UI clients,
          // including windows attached after activation, without requiring a focused one.
          this.broadcastUiEvent({
            kind: "pages.emit",
            extensionId,
            event,
            ...(params !== undefined ? { params } : {}),
          });
        },
      },
      tabs: {
        list: () =>
          call<Array<DesktopWorkspaceExtensionToolTab & { windowId: string; active: boolean }>>(
            "tabs",
            "tabs.list",
            {},
          ),
        open: (request: DesktopExtensionTabOpenRequest) =>
          call<DesktopWorkspaceExtensionToolTab>("tabs", "tabs.open", { request }),
        focus: (instanceId: string) => call<void>("tabs", "tabs.focus", { instanceId }),
        close: (instanceId: string) => call<void>("tabs", "tabs.close", { instanceId }),
        update: (instanceId: string, patch: DesktopExtensionTabChromePatch) =>
          call<void>("tabs", "tabs.update", { instanceId, patch }),
        emit: (instanceId: string, event: string, params?: unknown) => {
          const target = this.resolveClient("tabs", preferredClientId);
          void this.invokeOnClient<void>(
            target,
            extensionId,
            "tabs",
            "tabs.emit",
            { instanceId, event, ...(params !== undefined ? { params } : {}) },
            windowId,
          ).catch((error: unknown) => {
            this.log(
              `[extension-host-bridge] tabs.emit failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
        },
      },

      webViews: {
        list: () => call<DesktopExtensionWebViewListing[]>("webViews", "webViews.list", {}),

        onChange: (listener: (change: DesktopExtensionWebViewChange) => void) => {
          const target = this.resolveClient("webViews", preferredClientId);
          const subscriptionId = randomUUID();
          const entry: WebViewSubscriptionEntry = {
            clientId: target.channel.clientId,
            extensionId,
            listener,
          };
          this.webViewSubscriptions.set(subscriptionId, entry);
          this.trackClientEntry(target.channel.clientId, "webViewSubscriptions", subscriptionId);
          void this.invokeOnClient<void>(
            target,
            extensionId,
            "webViews",
            "webViews.subscribe",
            { subscriptionId },
            windowId,
          ).catch((error: unknown) => {
            this.webViewSubscriptions.delete(subscriptionId);
            this.untrackClientEntry(entry.clientId, "webViewSubscriptions", subscriptionId);
            this.log(
              `[extension-host-bridge] webViews.subscribe failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
          return () => {
            if (!this.webViewSubscriptions.delete(subscriptionId)) {
              return;
            }
            this.untrackClientEntry(entry.clientId, "webViewSubscriptions", subscriptionId);
            const live = this.clients.get(entry.clientId);
            live?.channel.notify(EXTENSION_HOST_EVENT, {
              kind: "webViews.unsubscribe",
              extensionId,
              subscriptionId,
            });
          };
        },

        attachDebugger: async (viewId: string): Promise<DesktopExtensionWebViewDebugger> => {
          const target = this.resolveClient("webViews", preferredClientId);
          let registeredDebuggerId: string | undefined;
          let registeredEntry: RemoteDebuggerEntry | undefined;
          const attached = await this.invokeOnClient<{
            debuggerId: string;
            downloads?: DesktopExtensionWebViewDownload[];
          }>(
            target,
            extensionId,
            "webViews",
            "webViews.attachDebugger",
            { viewId },
            windowId,
            (raw) => {
              const payload = raw as { debuggerId?: unknown; downloads?: unknown } | undefined;
              const id = payload?.debuggerId;
              if (typeof id === "string" && id) {
                registeredDebuggerId = id;
                registeredEntry = {
                  clientId: target.channel.clientId,
                  extensionId,
                  detached: false,
                  latestDownloads: Array.isArray(payload?.downloads)
                    ? (payload.downloads as DesktopExtensionWebViewDownload[]).map((item) => ({
                        ...item,
                      }))
                    : [],
                  eventListeners: new Set(),
                  detachListeners: new Set(),
                };
                this.debuggerSessions.set(id, registeredEntry);
                this.trackClientEntry(target.channel.clientId, "debuggerSessions", id);
              }
            },
          );
          const debuggerId = registeredDebuggerId ?? attached?.debuggerId;
          if (typeof debuggerId !== "string" || !debuggerId || !registeredEntry) {
            throw new Error(`Host client returned an invalid debuggerId for view "${viewId}".`);
          }
          const entry = registeredEntry;

          return {
            send: async <T = unknown>(
              method: string,
              params?: Record<string, unknown>,
            ): Promise<T> => {
              if (entry.detached) {
                throw new Error("The web view debugger was detached.");
              }
              const response = await call<{
                result: T;
                downloads?: DesktopExtensionWebViewDownload[];
              }>(
                "webViews",
                "webViews.debugger.send",
                { debuggerId, method, ...(params !== undefined ? { params } : {}) },
                entry.clientId,
              );
              if (Array.isArray(response?.downloads)) {
                entry.latestDownloads = response.downloads.map((item) => ({ ...item }));
              }
              return response.result;
            },
            onEvent: (listener) => {
              entry.eventListeners.add(listener);
              return () => {
                entry.eventListeners.delete(listener);
              };
            },
            onDetach: (listener) => {
              entry.detachListeners.add(listener);
              return () => {
                entry.detachListeners.delete(listener);
              };
            },
            downloads: () => entry.latestDownloads.map((item) => ({ ...item })),
            detach: async () => {
              if (entry.detached) {
                return;
              }
              entry.detached = true;
              this.debuggerSessions.delete(debuggerId);
              this.untrackClientEntry(entry.clientId, "debuggerSessions", debuggerId);
              entry.eventListeners.clear();
              entry.detachListeners.clear();
              const live = this.clients.get(entry.clientId);
              if (!live) {
                return;
              }
              try {
                await this.invokeOnClient<void>(
                  live,
                  extensionId,
                  "webViews",
                  "webViews.debugger.detach",
                  { debuggerId },
                  windowId,
                );
              } catch {
                // Client may already have detached or disconnected.
              }
            },
          };
        },

        navigate: (viewId: string, url: string) =>
          call<DesktopExtensionWebViewState>("webViews", "webViews.navigate", { viewId, url }),
        goBack: (viewId: string) =>
          call<DesktopExtensionWebViewState>("webViews", "webViews.goBack", { viewId }),
        goForward: (viewId: string) =>
          call<DesktopExtensionWebViewState>("webViews", "webViews.goForward", { viewId }),
        reload: (viewId: string) =>
          call<DesktopExtensionWebViewState>("webViews", "webViews.reload", { viewId }),
        getState: (viewId: string) =>
          call<DesktopExtensionWebViewState>("webViews", "webViews.getState", { viewId }),
        capture: (viewId: string, rect?: DesktopExtensionWebViewCaptureRect) =>
          call<string>("webViews", "webViews.capture", {
            viewId,
            ...(rect !== undefined ? { rect } : {}),
          }),
        executeScript: (viewId: string, code: string) =>
          call<unknown>("webViews", "webViews.executeScript", { viewId, code }),
        insertCss: (viewId: string, css: string) =>
          call<string>("webViews", "webViews.insertCss", { viewId, css }),
        removeCss: (viewId: string, cssKey: string) =>
          call<void>("webViews", "webViews.removeCss", { viewId, cssKey }),
      },

      ...this.domainProxy(extensionId),

      forExtension: (nextExtensionId: string, nextWindowId?: string) =>
        this.createHostProxy(nextExtensionId, preferredClientId, nextWindowId ?? windowId),
    };

    return proxy;
  }

  /**
   * Unbound proxy for multi-extension HostExtensionManager calls (`collectSystemPromptContributions`,
   * `dispatchEvent`): `HostExtensionManager` binds each activated extension via `forExtension(id)`.
   */
  createUnboundHostProxy(
    preferredClientId?: string,
    windowId?: string,
  ): DesktopExtensionHostAdapter {
    const unboundError = (api: string): never => {
      throw new Error(`Extension identity is not bound to the ${api} API.`);
    };
    return {
      showMessageBox: async (request) => {
        const target = this.resolveClient("showMessageBox", preferredClientId);
        return this.invokeOnClient<void>(
          target,
          "",
          "showMessageBox",
          "showMessageBox",
          { request },
          windowId,
        );
      },
      openExternal: async (url) => {
        const target = this.resolveClient("openExternal", preferredClientId);
        return this.invokeOnClient<void>(
          target,
          "",
          "openExternal",
          "openExternal",
          { url },
          windowId,
        );
      },
      ui: { open: async () => unboundError("view") },
      pages: { emit: () => unboundError("page") },
      tabs: {
        list: async () => unboundError("tab"),
        open: async () => unboundError("tab"),
        focus: async () => unboundError("tab"),
        close: async () => unboundError("tab"),
        update: async () => unboundError("tab"),
        emit: () => unboundError("tab"),
      },
      webViews: {
        list: async () => unboundError("WebView"),
        onChange: () => unboundError("WebView"),
        attachDebugger: async () => unboundError("WebView"),
        navigate: async () => unboundError("WebView"),
        goBack: async () => unboundError("WebView"),
        goForward: async () => unboundError("WebView"),
        reload: async () => unboundError("WebView"),
        getState: async () => unboundError("WebView"),
        capture: async () => unboundError("WebView"),
        executeScript: async () => unboundError("WebView"),
        insertCss: async () => unboundError("WebView"),
        removeCss: async () => unboundError("WebView"),
      },
      ...this.domainProxy(),
      forExtension: (extensionId, nextWindowId) =>
        this.createHostProxy(extensionId, preferredClientId, nextWindowId ?? windowId),
    };
  }

  dispose(): void {
    for (const clientId of this.clients.keys()) {
      this.detachClient(clientId);
    }
  }

  private resolveClient(
    capability: ExtensionHostCapability,
    preferredClientId?: string,
  ): AttachedClient {
    if (preferredClientId) {
      const preferred = this.clients.get(preferredClientId);
      if (preferred?.capabilities.has(capability)) {
        return preferred;
      }
    }
    let best: AttachedClient | undefined;
    for (const client of this.clients.values()) {
      if (!client.capabilities.has(capability)) {
        continue;
      }
      if (!best || client.sequence > best.sequence) {
        best = client;
      }
    }
    if (!best) {
      throw new HostCapabilityUnavailableError(capability);
    }
    return best;
  }

  private requirePinnedClient(
    clientId: string,
    capability: ExtensionHostCapability,
  ): AttachedClient {
    const client = this.clients.get(clientId);
    if (!client || !client.capabilities.has(capability)) {
      throw new HostCapabilityUnavailableError(
        capability,
        `The host client providing "${capability}" is no longer attached.`,
      );
    }
    return client;
  }

  private invokeOnClient<T>(
    target: AttachedClient,
    extensionId: string,
    capability: ExtensionHostCapability,
    method: string,
    params?: unknown,
    windowId?: string,
    onReply?: (value: unknown) => void,
  ): Promise<T> {
    const callId = randomUUID();
    const isInteractivePrompt = capability === "showMessageBox";
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (!isInteractivePrompt) {
        timer = setTimeout(() => {
          const pending = this.pendingCalls.get(callId);
          if (!pending) {
            return;
          }
          this.pendingCalls.delete(callId);
          this.untrackClientEntry(pending.clientId, "pendingCalls", callId);
          pending.reject(
            new Error(
              `Extension host call "${method}" (${capability}) timed out after ${this.callTimeoutMs}ms.`,
            ),
          );
        }, this.callTimeoutMs);
        timer.unref?.();
      }
      this.pendingCalls.set(callId, {
        clientId: target.channel.clientId,
        capability,
        resolve: (value) => resolve(value as T),
        reject,
        ...(onReply ? { onReply } : {}),
        ...(timer ? { timer } : {}),
      });
      this.trackClientEntry(target.channel.clientId, "pendingCalls", callId);
      const payload: ExtensionHostCallParams = {
        callId,
        extensionId,
        capability,
        method,
        ...(params !== undefined ? { params } : {}),
        ...(windowId ? { windowId } : {}),
      };
      try {
        target.channel.notify(EXTENSION_HOST_CALL, payload);
      } catch (error) {
        if (timer) {
          clearTimeout(timer);
        }
        this.pendingCalls.delete(callId);
        this.untrackClientEntry(target.channel.clientId, "pendingCalls", callId);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
}
