import path from "node:path";

import type { McpUiOpenRequest, McpUiOpenResult } from "@spiritagent/agent-core";
import { DomainError } from "@spiritagent/api/errors";
import type {
  DesktopExtensionListItem,
  DesktopExtensionOpenLinkRequest,
  DesktopExtensionTabChromePatch,
  DesktopExtensionTabEvent,
  DesktopExtensionTabOpenRequest,
  DesktopExtensionViewRequest,
  DesktopExtensionWebViewEvent,
  DesktopPendingExtensionHostRequest,
  DesktopPendingExtensionUi,
  DesktopSnapshot,
  DesktopWorkspaceExtensionToolTab,
  DesktopWorkspaceExtensionToolTabScope,
  DesktopWorkspaceToolTab,
  DesktopWorkspaceToolsSnapshot,
  ReplyExtensionHostRequest,
  ResolveExtensionUiRequest,
} from "@spiritagent/api/types";
import {
  assertHostExtensionJsonValue,
  parseHostExtensionTabRuntimeIcon,
} from "@spiritagent/extensions";
import { assertExtensionExternalUrl } from "@spiritagent/extensions/ui-protocol";
import {
  requireDesktopExtensionHostAdapter,
  setDesktopExtensionHostAdapter,
  type DesktopExtensionHostAdapter,
  type DesktopExtensionViewSession,
} from "@spiritagent/sessions/host/extension-host-adapter";
import type { DesktopExtensionWebViewOwner } from "@spiritagent/sessions/host/extension-web-view-contracts";
import type { RemoteDesktopRuntime } from "@spiritagent/sessions/host/remote-runtime";
import { buildAvailableWorkspaces } from "@spiritagent/sessions/host/service-utils";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";
import { WorkspaceToolTabsStore } from "@spiritagent/sessions/host/workspace-tool-tabs-store";

import type { WorkbenchServiceContext } from "./service-context.js";

export interface ExtensionUiBridgePort {
  resolveExtensionViewFile(
    extensionId: string,
    viewId: string,
  ): Promise<{ filePath: string; extensionRoot: string } | null>;
  enableWebExtensionHostCapabilities(): void;
}

export class ExtensionUiTabsController {
  private readonly workspaceToolTabs = new WorkspaceToolTabsStore(
    path.join(spiritDataDir(), "workspace-tool-tabs.json"),
  );
  private readonly extensionWebViewEventListeners = new Set<
    (event: DesktopExtensionWebViewEvent) => void
  >();
  private readonly extensionPageRequests = new Map<
    string,
    { windowId: string; instanceId: string; controller: AbortController }
  >();
  private readonly extensionTabEventListeners = new Set<
    (event: DesktopExtensionTabEvent) => void
  >();
  private pendingExtensionUiState: DesktopPendingExtensionUi | undefined;
  private pendingExtensionUiWaiter:
    | { requestId: string; resolve: (result: unknown) => void }
    | undefined;
  private pendingExtensionHostRequestsState: DesktopPendingExtensionHostRequest[] = [];
  private readonly pendingExtensionHostWaiters = new Map<
    string,
    {
      resolve: (result: unknown) => void;
      reject: (error: Error) => void;
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  private pendingRemoteExtensionUi:
    | {
        requestId: string;
        runtime: RemoteDesktopRuntime;
      }
    | undefined;

  constructor(
    private readonly ctx: WorkbenchServiceContext,
    private readonly bridge: ExtensionUiBridgePort,
  ) {}

  pendingExtensionUi(): DesktopPendingExtensionUi | undefined {
    return this.pendingExtensionUiState;
  }

  pendingExtensionHostRequests(): DesktopPendingExtensionHostRequest[] {
    return this.pendingExtensionHostRequestsState;
  }

  async openLocalExtensionUi(request: McpUiOpenRequest): Promise<McpUiOpenResult> {
    const session = this.openLocalExtensionUiSession(request);
    return { kind: "opened", result: await session.result };
  }

  openLocalExtensionUiSession(request: McpUiOpenRequest): DesktopExtensionViewSession {
    const previous = this.pendingExtensionUiWaiter;
    if (previous) {
      this.settleLocalExtensionUi(previous.requestId, { dismissed: true });
    }
    const previousRemote = this.pendingRemoteExtensionUi;
    this.pendingRemoteExtensionUi = undefined;
    if (previousRemote) {
      void previousRemote.runtime.replyExtensionUi(previousRemote.requestId, {
        dismissed: true,
      });
    }
    const requestId = crypto.randomUUID();
    const result = new Promise<unknown>((resolve) => {
      this.pendingExtensionUiWaiter = { requestId, resolve };
    });
    this.pendingExtensionUiState = {
      requestId,
      extensionId: request.extensionId,
      viewId: request.viewId,
      ...(request.params === undefined ? {} : { params: request.params }),
    };
    this.ctx.runtime.emitLiveSnapshotUpdate();
    return {
      requestId,
      result,
      update: (params) => {
        if (this.pendingExtensionUiState?.requestId !== requestId) return;
        assertHostExtensionJsonValue(params, "View parameters");
        this.pendingExtensionUiState = { ...this.pendingExtensionUiState, params };
        this.ctx.runtime.emitLiveSnapshotUpdate();
      },
      close: (closeResult) => {
        this.settleLocalExtensionUi(requestId, closeResult);
      },
    };
  }

  handleRemoteExtensionUiRequested(
    request: DesktopPendingExtensionUi,
    runtime: RemoteDesktopRuntime,
  ): void {
    const previousRemote = this.pendingRemoteExtensionUi;
    if (previousRemote && previousRemote.requestId !== request.requestId) {
      void previousRemote.runtime.replyExtensionUi(previousRemote.requestId, {
        dismissed: true,
      });
    }
    const previousLocal = this.pendingExtensionUiWaiter;
    if (previousLocal) {
      previousLocal.resolve({ dismissed: true });
      this.pendingExtensionUiWaiter = undefined;
    }
    this.pendingExtensionUiState = request;
    this.pendingRemoteExtensionUi = {
      requestId: request.requestId,
      runtime,
    };
    this.ctx.runtime.emitLiveSnapshotUpdate();
  }

  private settleLocalExtensionUi(requestId: string, result: unknown): boolean {
    if (this.pendingExtensionUiWaiter?.requestId !== requestId) {
      return false;
    }
    this.abortExtensionPageRequests(requestId);
    this.pendingExtensionUiState = undefined;
    this.pendingExtensionUiWaiter.resolve(result);
    this.pendingExtensionUiWaiter = undefined;
    this.pendingRemoteExtensionUi = undefined;
    this.ctx.runtime.emitLiveSnapshotUpdate();
    return true;
  }

  async resolveExtensionUi(request: ResolveExtensionUiRequest): Promise<DesktopSnapshot> {
    const pending = this.pendingExtensionUiState;
    if (!pending || pending.requestId !== request.requestId) {
      return this.ctx.runtime.buildSnapshot();
    }
    this.pendingExtensionUiState = undefined;
    if (this.settleLocalExtensionUi(request.requestId, request.result)) {
      return this.ctx.runtime.buildSnapshot();
    }
    const remote = this.pendingRemoteExtensionUi;
    this.pendingRemoteExtensionUi = undefined;
    if (remote && remote.requestId === request.requestId) {
      await remote.runtime.replyExtensionUi(request.requestId, request.result);
    }
    this.ctx.runtime.emitLiveSnapshotUpdate();
    return this.ctx.runtime.buildSnapshot();
  }

  enqueueExtensionHostRequest(
    request: Omit<DesktopPendingExtensionHostRequest, "requestId">,
    options?: { timeoutMs?: number },
  ): Promise<unknown> {
    const requestId = crypto.randomUUID();
    const pending: DesktopPendingExtensionHostRequest = {
      requestId,
      ...request,
    };
    const promise = new Promise<unknown>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      if (options?.timeoutMs !== undefined && options.timeoutMs > 0) {
        timer = setTimeout(() => {
          const waiter = this.pendingExtensionHostWaiters.get(requestId);
          if (!waiter) {
            return;
          }
          this.pendingExtensionHostWaiters.delete(requestId);
          this.pendingExtensionHostRequestsState = this.pendingExtensionHostRequestsState.filter(
            (item) => item.requestId !== requestId,
          );
          this.ctx.runtime.emitLiveSnapshotUpdate();
          waiter.reject(
            new Error(
              `Extension host request "${request.kind}" timed out after ${options.timeoutMs}ms.`,
            ),
          );
        }, options.timeoutMs);
        timer.unref?.();
      }
      this.pendingExtensionHostWaiters.set(requestId, {
        resolve,
        reject,
        ...(timer ? { timer } : {}),
      });
    });
    this.pendingExtensionHostRequestsState = [...this.pendingExtensionHostRequestsState, pending];
    this.ctx.runtime.emitLiveSnapshotUpdate();
    return promise;
  }

  async replyExtensionHostRequest(request: ReplyExtensionHostRequest): Promise<DesktopSnapshot> {
    const requestId = request.requestId.trim();
    if (!requestId) {
      return this.ctx.runtime.buildSnapshot();
    }
    const waiter = this.pendingExtensionHostWaiters.get(requestId);
    if (waiter) {
      if (waiter.timer) {
        clearTimeout(waiter.timer);
      }
      this.pendingExtensionHostWaiters.delete(requestId);
      this.pendingExtensionHostRequestsState = this.pendingExtensionHostRequestsState.filter(
        (item) => item.requestId !== requestId,
      );
      if (request.ok === false) {
        waiter.reject(new Error(request.error || "Extension host request failed."));
      } else {
        waiter.resolve(request.result);
      }
      this.ctx.runtime.emitLiveSnapshotUpdate();
      return this.ctx.runtime.buildSnapshot();
    }
    if (this.pendingExtensionUiState?.requestId === requestId) {
      return this.resolveExtensionUi({ requestId, result: request.result });
    }
    return this.ctx.runtime.buildSnapshot();
  }

  installWebExtensionHostAdapter(): void {
    const unsupportedWebViews = () => {
      const error = new DomainError(
        "HOST_CAPABILITY_UNAVAILABLE",
        'HostCapabilityUnavailable: Native <webview> ("webViews") is physically unavailable in browsers.',
        { capability: "webViews" },
      );
      error.name = "HostCapabilityUnavailableError";
      return error;
    };
    const webViewsStub: DesktopExtensionHostAdapter["webViews"] = {
      list: () => Promise.reject(unsupportedWebViews()),
      onChange: () => {
        throw unsupportedWebViews();
      },
      attachDebugger: () => Promise.reject(unsupportedWebViews()),
      navigate: () => Promise.reject(unsupportedWebViews()),
      goBack: () => Promise.reject(unsupportedWebViews()),
      goForward: () => Promise.reject(unsupportedWebViews()),
      reload: () => Promise.reject(unsupportedWebViews()),
      getState: () => Promise.reject(unsupportedWebViews()),
      capture: () => Promise.reject(unsupportedWebViews()),
      executeScript: () => Promise.reject(unsupportedWebViews()),
      insertCss: () => Promise.reject(unsupportedWebViews()),
      removeCss: () => Promise.reject(unsupportedWebViews()),
    };

    const createAdapter = (
      boundExtensionId?: string,
      boundWindowId?: string,
    ): DesktopExtensionHostAdapter => {
      const targetWindowId = (requested?: string) => requested?.trim() || boundWindowId || "web";
      return {
        ...(boundExtensionId ? { boundExtensionId } : {}),
        showMessageBox: async (request) => {
          await this.enqueueExtensionHostRequest({
            kind: "showMessageBox",
            ...(boundExtensionId ? { extensionId: boundExtensionId } : {}),
            messageBox: request,
          });
        },
        openExternal: async (url) => {
          const validated = assertExtensionExternalUrl(url).toString();
          await this.enqueueExtensionHostRequest(
            {
              kind: "openExternal",
              ...(boundExtensionId ? { extensionId: boundExtensionId } : {}),
              url: validated,
            },
            { timeoutMs: 30_000 },
          );
        },
        ui: {
          open: async (viewId, params) => {
            if (!boundExtensionId) {
              throw new Error("Extension identity is not bound to the view API.");
            }
            const view = await this.bridge.resolveExtensionViewFile(boundExtensionId, viewId);
            if (!view) {
              throw new Error(`Unknown extension view: ${boundExtensionId}/${viewId}`);
            }
            return this.openLocalExtensionUiSession({
              extensionId: boundExtensionId,
              viewId,
              params,
            });
          },
        },
        automationTriggers: {
          update: async (contributionId, patch) => {
            if (!boundExtensionId) {
              throw new Error("Extension identity is not bound to the Automation trigger API.");
            }
            await this.ctx.automationsTasks.updateAutomationTriggerContribution({
              extensionId: boundExtensionId,
              contributionId,
              patch,
            });
          },
        },
        tabs: {
          list: async () => {
            if (!boundExtensionId) {
              throw new Error("Extension identity is not bound to the tab API.");
            }
            return this.listExtensionTabs(boundExtensionId, [targetWindowId()]);
          },
          open: async (request) => {
            if (!boundExtensionId) {
              throw new Error("Extension identity is not bound to the tab API.");
            }
            return this.openExtensionTab({
              ...request,
              extensionId: boundExtensionId,
              windowId: targetWindowId(request.windowId),
            });
          },
          focus: async (instanceId) => {
            if (!boundExtensionId) {
              throw new Error("Extension identity is not bound to the tab API.");
            }
            await this.focusExtensionTab({
              extensionId: boundExtensionId,
              windowId: targetWindowId(),
              instanceId,
            });
          },
          close: async (instanceId) => {
            if (!boundExtensionId) {
              throw new Error("Extension identity is not bound to the tab API.");
            }
            await this.closeExtensionTab({
              extensionId: boundExtensionId,
              windowId: targetWindowId(),
              instanceId,
            });
          },
          update: async (instanceId, patch) => {
            if (!boundExtensionId) {
              throw new Error("Extension identity is not bound to the tab API.");
            }
            await this.updateExtensionTab({
              extensionId: boundExtensionId,
              windowId: targetWindowId(),
              instanceId,
              patch,
            });
          },
          emit: (instanceId, event, params) => {
            if (!boundExtensionId) {
              throw new Error("Extension identity is not bound to the tab API.");
            }
            this.emitExtensionTabEvent({
              extensionId: boundExtensionId,
              windowId: targetWindowId(),
              instanceId,
              event,
              ...(params === undefined ? {} : { params }),
            });
          },
        },
        webViews: webViewsStub,
        forExtension: (nextExtensionId, nextWindowId) =>
          createAdapter(boundExtensionId ?? nextExtensionId, nextWindowId ?? boundWindowId),
      };
    };

    setDesktopExtensionHostAdapter(createAdapter());
    this.bridge.enableWebExtensionHostCapabilities();
  }

  async getWorkspaceToolTabs(windowId: string): Promise<DesktopWorkspaceToolsSnapshot> {
    await this.ctx.ensureInitialized();
    return this.workspaceToolTabs.getSnapshot(windowId);
  }

  async syncWorkspaceToolTabs(request: {
    windowId: string;
    expectedRevision: number;
    tabs: DesktopWorkspaceToolTab[];
    activeTabId: string;
  }): Promise<DesktopWorkspaceToolsSnapshot> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    const snapshot = await this.workspaceToolTabs.setSnapshot(request);
    for (const operation of this.extensionPageRequests.values()) {
      if (
        operation.windowId === request.windowId &&
        !snapshot.tabs.some(
          (tab) => tab.kind === "extension" && tab.instanceId === operation.instanceId,
        )
      ) {
        operation.controller.abort();
      }
    }
    return snapshot;
  }

  subscribeWorkspaceToolTabsUpdates(
    listener: (windowId: string, snapshot: DesktopWorkspaceToolsSnapshot) => void,
  ): () => void {
    return this.workspaceToolTabs.subscribe(listener);
  }

  async reconcileWorkspaceToolTabs(extensions: DesktopExtensionListItem[]): Promise<void> {
    await this.workspaceToolTabs.reconcileExtensions(extensions);
  }

  async prepareWorkspaceToolTabsRestore(): Promise<void> {
    if (this.workspaceToolTabs.isRestoreReady()) {
      return;
    }
    const state = this.ctx.requireState();
    const sessions = await this.ctx.sessions.listSessions();
    const sessionKeys = new Set(sessions.map((session) => session.sessionId));
    sessionKeys.add(this.ctx.activeBundle().id);
    const workspaceRoots = new Set(
      buildAvailableWorkspaces(
        state.workspaceRoot,
        state.config.recentWorkspaces,
        state.workspaceBinding,
      ).map((workspace) => workspace.path),
    );
    await this.workspaceToolTabs.markRestoreReady({
      workspaceRoots,
      sessionKeys,
      extensions: state.extensionsList,
    });
  }

  async openExtensionTab(
    request: DesktopExtensionTabOpenRequest & {
      extensionId: string;
      windowId: string;
    },
  ): Promise<DesktopWorkspaceExtensionToolTab> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    if (request.initialParams !== undefined) {
      assertHostExtensionJsonValue(request.initialParams, "initialParams");
    }
    const { contribution } = await this.requireExtensionTabContribution(
      request.extensionId,
      request.contributionId,
    );
    const state = this.ctx.requireState();
    const requestedScope = request.scope?.kind ?? contribution.defaultScope ?? "window-shared";
    const scope: DesktopWorkspaceExtensionToolTabScope =
      requestedScope === "workspace"
        ? {
            kind: "workspace",
            workspaceRoot:
              request.scope?.kind === "workspace"
                ? (request.scope.workspaceRoot ?? state.workspaceRoot)
                : state.workspaceRoot,
          }
        : requestedScope === "session"
          ? {
              kind: "session",
              sessionKey:
                request.scope?.kind === "session"
                  ? (request.scope.sessionKey ?? this.ctx.activeBundle().id)
                  : this.ctx.activeBundle().id,
            }
          : { kind: "window-shared" };
    if (scope.kind === "workspace" && !scope.workspaceRoot) {
      throw new Error("A workspace-scoped extension tab requires an active workspace.");
    }
    if (scope.kind === "session" && !scope.sessionKey) {
      throw new Error("A session-scoped extension tab requires an active session.");
    }
    return this.workspaceToolTabs.openExtensionTab({
      windowId: request.windowId,
      extensionId: request.extensionId,
      contributionId: request.contributionId,
      scope,
      ...(request.initialParams === undefined ? {} : { initialParams: request.initialParams }),
      icon: contribution.icon,
      reuse: request.reuse,
      ...(request.preferInstanceId ? { preferInstanceId: request.preferInstanceId } : {}),
      ...(request.activate === false ? { activate: false } : {}),
    });
  }

  async listExtensionTabs(extensionId: string, windowIds: Iterable<string>) {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    return this.workspaceToolTabs.listExtensionTabs({ extensionId, windowIds });
  }

  async focusExtensionTab(request: {
    extensionId: string;
    windowId: string;
    instanceId: string;
  }): Promise<void> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    await this.workspaceToolTabs.focusExtensionTab(request);
  }

  async closeExtensionTab(request: {
    extensionId: string;
    windowId: string;
    instanceId: string;
  }): Promise<void> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    this.abortExtensionPageRequests(request.instanceId);
    await this.workspaceToolTabs.closeExtensionTab(request);
  }

  async updateExtensionTab(request: {
    extensionId: string;
    windowId: string;
    instanceId: string;
    patch: DesktopExtensionTabChromePatch;
  }): Promise<void> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    const snapshot = await this.workspaceToolTabs.getSnapshot(request.windowId);
    const tab = snapshot.tabs.find(
      (candidate) => candidate.kind === "extension" && candidate.instanceId === request.instanceId,
    );
    if (!tab || tab.kind !== "extension" || tab.extensionId !== request.extensionId) {
      throw new Error(`Extension tab not found or not owned by the caller: ${request.instanceId}`);
    }
    if (request.patch.title !== undefined && typeof request.patch.title !== "string") {
      throw new Error("Extension tab title must be a string.");
    }
    if (request.patch.dirty !== undefined && typeof request.patch.dirty !== "boolean") {
      throw new Error("Extension tab dirty state must be a boolean.");
    }
    if (request.patch.params !== undefined && request.patch.params !== null) {
      assertHostExtensionJsonValue(request.patch.params, "params");
    }
    await this.workspaceToolTabs.updateExtensionTab({
      ...request,
      patch: {
        ...(request.patch.title === undefined ? {} : { title: request.patch.title.trim() }),
        ...(request.patch.icon === undefined
          ? {}
          : { icon: parseHostExtensionTabRuntimeIcon(request.patch.icon) }),
        ...(request.patch.dirty === undefined ? {} : { dirty: request.patch.dirty }),
        ...(request.patch.params === undefined ? {} : { params: request.patch.params }),
      },
    });
  }

  async invokeExtensionTabRequest(request: {
    windowId: string;
    extensionId: string;
    contributionId: string;
    instanceId: string;
    method: string;
    params?: unknown;
  }): Promise<unknown> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    const method = request.method.trim();
    if (!method) {
      throw new Error("Extension tab request method is required.");
    }
    const snapshot = await this.workspaceToolTabs.getSnapshot(request.windowId);
    const tab = snapshot.tabs.find(
      (candidate) => candidate.kind === "extension" && candidate.instanceId === request.instanceId,
    );
    if (
      !tab ||
      tab.kind !== "extension" ||
      tab.extensionId !== request.extensionId ||
      tab.contributionId !== request.contributionId
    ) {
      throw new Error("Extension tab identity does not match a live instance.");
    }
    await this.requireExtensionTabContribution(request.extensionId, request.contributionId);
    const host = requireDesktopExtensionHostAdapter().forExtension(
      request.extensionId,
      request.windowId,
    );
    if (method === "host.openExternal") {
      const url = (request.params as { url?: unknown } | undefined)?.url;
      if (typeof url !== "string") throw new Error("A URL is required.");
      return host.openExternal(url);
    }
    return this.runExtensionPageRequest(request.windowId, request.instanceId, () =>
      this.ctx.extensions.callDaemonExtensionRpc("host.invokeExtensionTabRequest", {
        windowId: request.windowId,
        extensionId: request.extensionId,
        contributionId: request.contributionId,
        instanceId: request.instanceId,
        method,
        ...(request.params !== undefined ? { params: request.params } : {}),
        context: this.extensionPageContext(tab.scope),
      }),
    );
  }

  private async runExtensionPageRequest(
    windowId: string,
    instanceId: string,
    run: (signal: AbortSignal) => Promise<unknown>,
  ): Promise<unknown> {
    const id = crypto.randomUUID();
    const controller = new AbortController();
    this.extensionPageRequests.set(id, { windowId, instanceId, controller });
    try {
      return await run(controller.signal);
    } finally {
      this.extensionPageRequests.delete(id);
    }
  }

  private abortExtensionPageRequests(instanceId: string): void {
    for (const operation of this.extensionPageRequests.values()) {
      if (operation.instanceId === instanceId) operation.controller.abort();
    }
  }

  private extensionPageContext(scope?: DesktopWorkspaceExtensionToolTabScope) {
    const state = this.ctx.requireState();
    return {
      workspaceRoot: scope?.kind === "workspace" ? scope.workspaceRoot : state.workspaceRoot,
      sessionKey: scope?.kind === "session" ? scope.sessionKey : this.ctx.activeBundle().id,
      branch:
        scope?.kind === "workspace" && scope.workspaceRoot !== state.workspaceRoot
          ? ""
          : state.git.selectedBranch?.trim() || state.git.branch?.trim() || "",
    };
  }

  async invokeExtensionViewRequest(
    request: DesktopExtensionViewRequest & { windowId: string },
  ): Promise<unknown> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    const pending = this.pendingExtensionUiState;
    if (
      !pending ||
      pending.requestId !== request.requestId ||
      pending.extensionId !== request.extensionId ||
      pending.viewId !== request.viewId
    ) {
      throw new Error("Extension view identity does not match a live instance.");
    }
    if (!(await this.bridge.resolveExtensionViewFile(request.extensionId, request.viewId))) {
      throw new Error("The extension view is unavailable.");
    }
    const host = requireDesktopExtensionHostAdapter().forExtension(
      request.extensionId,
      request.windowId,
    );
    if (request.method === "host.openExternal") {
      const url = (request.params as { url?: unknown } | undefined)?.url;
      if (typeof url !== "string") throw new Error("A URL is required.");
      return host.openExternal(url);
    }
    return this.runExtensionPageRequest(request.windowId, request.requestId, () =>
      this.ctx.extensions.callDaemonExtensionRpc("host.invokeExtensionViewRequest", {
        windowId: request.windowId,
        extensionId: request.extensionId,
        viewId: request.viewId,
        requestId: request.requestId,
        method: request.method,
        ...(request.params !== undefined ? { params: request.params } : {}),
        context: this.extensionPageContext(),
      }),
    );
  }

  async openExtensionLink(
    request: DesktopExtensionOpenLinkRequest & {
      windowId: string;
    },
  ): Promise<boolean> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    if (!URL.canParse(request.url)) return false;
    return this.ctx.extensions.callDaemonExtensionRpc<boolean>("host.openExtensionLink", {
      url: request.url,
      ...(request.sourceTabId ? { sourceTabId: request.sourceTabId } : {}),
      windowId: request.windowId,
    });
  }

  emitExtensionTabEvent(request: {
    windowId: string;
    extensionId: string;
    instanceId: string;
    event: string;
    params?: unknown;
  }): void {
    const eventName = request.event.trim();
    if (!eventName) {
      throw new Error("Extension tab event name is required.");
    }
    if (request.params !== undefined) {
      assertHostExtensionJsonValue(request.params, "event.params");
    }
    void this.workspaceToolTabs
      .getSnapshot(request.windowId)
      .then((snapshot) => {
        const tab = snapshot.tabs.find(
          (candidate) =>
            candidate.kind === "extension" && candidate.instanceId === request.instanceId,
        );
        if (!tab || tab.kind !== "extension" || tab.extensionId !== request.extensionId) {
          throw new Error("Extension tab event target is not owned by the caller.");
        }
        const event: DesktopExtensionTabEvent = {
          windowId: request.windowId,
          extensionId: tab.extensionId,
          contributionId: tab.contributionId,
          instanceId: tab.instanceId,
          channelId: tab.channelId,
          event: eventName,
          ...(request.params === undefined ? {} : { params: request.params }),
        };
        for (const listener of this.extensionTabEventListeners) {
          listener(event);
        }
      })
      .catch((error: unknown) => {
        console.error("[extensions] failed to emit tab event", error);
      });
  }

  subscribeExtensionTabEvents(listener: (event: DesktopExtensionTabEvent) => void): () => void {
    this.extensionTabEventListeners.add(listener);
    return () => this.extensionTabEventListeners.delete(listener);
  }

  async resolveExtensionWebViewOwner(request: {
    extensionId: string;
    instanceId: string;
    windowId: string;
  }): Promise<DesktopExtensionWebViewOwner | null> {
    await this.ctx.ensureInitialized(undefined, { fastPath: true });
    const snapshot = await this.workspaceToolTabs.getSnapshot(request.windowId);
    const tab = snapshot.tabs.find(
      (candidate) => candidate.kind === "extension" && candidate.instanceId === request.instanceId,
    );
    if (!tab || tab.kind !== "extension" || tab.extensionId !== request.extensionId) {
      return null;
    }
    const { extension, contribution } = await this.requireExtensionTabContribution(
      tab.extensionId,
      tab.contributionId,
    );
    return {
      extensionId: extension.id,
      contributionId: contribution.id,
      instanceId: tab.instanceId,
      channelId: tab.channelId,
      capabilities: new Set(extension.manifest.requestedCapabilities ?? []),
    };
  }

  publishExtensionWebViewEvent(event: DesktopExtensionWebViewEvent): void {
    for (const listener of this.extensionWebViewEventListeners) {
      listener(event);
    }
    if (event.kind && event.kind !== "state") {
      return;
    }
    const backendEvent = {
      extensionId: event.extensionId,
      contributionId: event.contributionId,
      instanceId: event.instanceId,
      state: event.state,
    };
    void this.ctx.extensions
      .callDaemonExtensionRpc("host.dispatchExtensionWebViewEvent", {
        event: backendEvent,
        windowId: event.windowId,
      })
      .catch((error: unknown) => {
        console.error("[extensions] WebView backend event failed", error);
      });
  }

  subscribeExtensionWebViewEvents(
    listener: (event: DesktopExtensionWebViewEvent) => void,
  ): () => void {
    this.extensionWebViewEventListeners.add(listener);
    return () => this.extensionWebViewEventListeners.delete(listener);
  }

  private async requireExtensionTabContribution(extensionId: string, contributionId: string) {
    const installed = await this.ctx.extensions.listInstalledExtensionsMetadata();
    const extension = installed.find((item) => item.id === extensionId && item.enabled);
    const contribution = extension?.manifest.contributes?.ui?.tabs?.find(
      (tab) => tab.id === contributionId,
    );
    if (!extension || !contribution) {
      throw new Error(
        `Unknown or disabled extension tab contribution: ${extensionId}:${contributionId}`,
      );
    }
    return { extension, contribution };
  }

  shutdown(): void {
    for (const waiter of this.pendingExtensionHostWaiters.values()) {
      if (waiter.timer) {
        clearTimeout(waiter.timer);
      }
      waiter.reject(new Error("Host service is shutting down."));
    }
    this.pendingExtensionHostWaiters.clear();
    this.pendingExtensionHostRequestsState = [];
  }
}
