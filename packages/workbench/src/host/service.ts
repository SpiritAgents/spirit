import type { McpUiOpenRequest, McpUiOpenResult } from "@spiritagent/agent-core";
import type { ApprovalLevel } from "@spiritagent/api/approval-level";
import type { CommandPayloads } from "@spiritagent/api/command-payloads";
import type { HostCommandName } from "@spiritagent/api/commands";
import type { LocalFileComposerRoute } from "@spiritagent/api/local-file-composer-route";
import type * as Api from "@spiritagent/api/types";
import type { WorkLocationKind } from "@spiritagent/api/work-location";
import i18n from "@spiritagent/i18n/host";
import { connectOrSpawnServer } from "@spiritagent/server/client";
import {
  setDesktopExtensionHostAdapter,
  type DesktopExtensionViewSession,
} from "@spiritagent/sessions/host/extension-host-adapter";
import type { DesktopExtensionWebViewOwner } from "@spiritagent/sessions/host/extension-web-view-contracts";
import {
  closeSharedDesktopServerClient,
  type RemoteDesktopRuntime,
} from "@spiritagent/sessions/host/remote-runtime";
import { configureServerConnector } from "@spiritagent/sessions/host/server-connector";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import { SessionRegistry } from "@spiritagent/sessions/host/session-registry";
import { releaseSessionBundle } from "@spiritagent/sessions/host/session-release";
import type { DesktopToolExecutor } from "@spiritagent/sessions/host/tool-executor";

import { setDesktopNotificationsEnabledSource } from "./desktop-notifications.js";
import { createHostInvokeDispatch } from "./host-invoke-dispatch.js";
import { AsyncSerialQueue } from "./serial-queue.js";
import type { PageCommandResult, PageListener } from "./service/pages-controller.js";
import type { HostState } from "./service/service-context.js";
import { createWorkbenchControllers, type WorkbenchControllers } from "./service/service-wiring.js";

export { setDesktopExtensionHostAdapter };
export {
  setDesktopNotificationAdapter,
  showExtensionNotification,
} from "./desktop-notifications.js";

configureServerConnector(connectOrSpawnServer);

export function setDesktopServerEntry(entryPath: string): void {
  configureServerConnector((options) => connectOrSpawnServer({ ...options, entryPath }));
}

export class DesktopHostService {
  private readonly commandQueue = new AsyncSerialQueue();
  private readonly sessionRegistry = new SessionRegistry((bundle) => {
    void releaseSessionBundle(bundle)
      .then(() => this.controllers.runtime.releaseUnusedWorkspaces())
      .catch((error) => {
        console.warn("[desktop-host] releasing a session failed", error);
      });
  });

  private state: HostState | undefined;
  private toolExecutor: DesktopToolExecutor | undefined;
  private initialized = false;
  private lastRuntimeError = "";
  private activeApiKeyConfigured = false;
  private readonly controllers: WorkbenchControllers;

  constructor() {
    setDesktopNotificationsEnabledSource(() => this.state?.config?.systemNotifications !== false);
    this.controllers = createWorkbenchControllers({
      sessionRegistry: this.sessionRegistry,
      state: () => this.state,
      requireState: () => this.requireState(),
      setState: (next) => {
        this.state = next;
      },
      initialized: () => this.initialized,
      setInitialized: (next) => {
        this.initialized = next;
      },
      lastRuntimeError: () => this.lastRuntimeError,
      setLastRuntimeError: (error) => {
        this.lastRuntimeError = error;
      },
      activeApiKeyConfigured: () => this.activeApiKeyConfigured,
      setActiveApiKeyConfigured: (configured) => {
        this.activeApiKeyConfigured = configured;
      },
      toolExecutor: () => this.toolExecutor,
      setToolExecutor: (executor) => {
        this.toolExecutor = executor;
      },
      activeBundle: () => this.activeBundle(),
      activeRuntime: () => this.activeRuntime(),
      requireRuntime: () => this.requireRuntime(),
      isActiveRuntimeBusy: () => this.activeRuntime()?.isBusy() === true,
      runSerialized: <T>(work: () => Promise<T>, label?: string) => this.runSerialized(work, label),
    });
  }

  private activeBundle(): SessionBundle {
    return this.sessionRegistry.requireActive();
  }

  private activeRuntime(): RemoteDesktopRuntime | undefined {
    return this.sessionRegistry.getActive()?.runtime;
  }

  private requireState(): HostState {
    if (!this.state) {
      throw new Error(i18n.t("error.hostNotInitialized"));
    }
    return this.state;
  }

  private requireRuntime(): RemoteDesktopRuntime {
    const runtime = this.activeBundle().runtime;
    if (!runtime) {
      throw new Error(this.lastRuntimeError || i18n.t("error.runtimeNotReady"));
    }
    return runtime;
  }

  private runSerialized<T>(work: () => Promise<T>, _label?: string): Promise<T> {
    return this.commandQueue.enqueue(async () => {
      try {
        return await work();
      } finally {
        this.controllers.runtime.observeSessionActivity();
        // Sole choke point: every command that makes a session busy funnels through runSerialized.
        this.controllers.runtime.ensurePumpRunning();
      }
    });
  }

  // Lifecycle & dispatch

  async invoke(command: HostCommandName, payload?: unknown): Promise<unknown> {
    return createHostInvokeDispatch(this)(command, payload);
  }

  /** Runs a command of a browser page on what that page shows. */
  invokeForPage(
    page: Api.PageState,
    command: HostCommandName,
    payload?: unknown,
  ): Promise<PageCommandResult> {
    return this.controllers.pages.invoke(page, command, payload, (sessionId, scopedPayload) =>
      this.forSession(sessionId).invoke(command, scopedPayload),
    );
  }

  /** This service with the commands that act on the foreground session bound to another one. */
  private forSession(sessionId: string): DesktopHostService {
    const { conversation, gitWorkspace, workspaceCapabilities } = this.controllers;
    const controllers: WorkbenchControllers = {
      ...this.controllers,
      conversation: conversation.forSession(sessionId),
      gitWorkspace: gitWorkspace.forSession(sessionId),
      workspaceCapabilities: workspaceCapabilities.forSession(sessionId),
    };
    return Object.create(this, { controllers: { value: controllers } }) as DesktopHostService;
  }

  openPage(page: Api.PageState, listener: PageListener): Promise<() => void> {
    return this.controllers.pages.open(page, listener);
  }
  syncPage(page: Api.PageState): Promise<void> {
    return this.controllers.pages.sync(page);
  }

  bootstrap(request?: Api.BootstrapRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.bootstrap.bootstrap(request);
  }

  async shutdown(): Promise<void> {
    this.controllers.dreams.shutdown();
    this.controllers.extensionsMcp.cancelPendingTimers();
    await this.controllers.runtime.shutdown();
    this.controllers.extensionUiTabs.shutdown();
    await this.controllers.extensionsMcp.shutdown();
    this.controllers.gitWorkspace.shutdown();
    this.controllers.providers.shutdown();
    await closeSharedDesktopServerClient();
  }

  // Subscriptions & remote control

  subscribeDreamUpdates(listener: (snapshot: Api.DesktopSnapshot) => void): () => void {
    return this.controllers.runtime.subscribeDreamUpdates(listener);
  }
  subscribeSessionListUpdates(listener: () => void): () => void {
    return this.controllers.runtime.subscribeSessionListUpdates(listener);
  }
  subscribeWorkspaceToolTabsUpdates(
    listener: (windowId: string, snapshot: Api.DesktopWorkspaceToolsSnapshot) => void,
  ): () => void {
    return this.controllers.extensionUiTabs.subscribeWorkspaceToolTabsUpdates(listener);
  }
  subscribeExtensionPageEvents(
    listener: (event: Api.DesktopExtensionPageEvent) => void,
  ): () => void {
    return this.controllers.extensionUiTabs.subscribeExtensionPageEvents(listener);
  }
  subscribeExtensionWebViewEvents(
    listener: (event: Api.DesktopExtensionWebViewEvent) => void,
  ): () => void {
    return this.controllers.extensionUiTabs.subscribeExtensionWebViewEvents(listener);
  }
  refreshRemoteControlConfig(): Promise<void> {
    return this.controllers.remoteControl.refreshRemoteControlConfig();
  }

  // Providers, config & locale

  syncLocale(request: Api.SyncLocaleRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.providers.syncLocale(request);
  }
  updateConfig(request: Api.UpdateConfigRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.providers.updateConfig(request);
  }
  providerListCatalog(
    request?: Api.ProviderListCatalogRequest,
  ): Promise<Api.ProviderListCatalogResponse> {
    return this.controllers.providers.providerListCatalog(request);
  }
  providerListInstances(
    request?: Api.ProviderListInstancesRequest,
  ): Promise<Api.ProviderListInstancesResponse> {
    return this.controllers.providers.providerListInstances(request);
  }
  providerConnect(request: Api.ProviderConnectRequest): Promise<Api.ProviderConnectResponse> {
    return this.controllers.providers.providerConnect(request);
  }
  providerDisconnect(
    request: Api.ProviderDisconnectRequest,
  ): Promise<Api.ProviderDisconnectResponse> {
    return this.controllers.providers.providerDisconnect(request);
  }
  providerModelsRefresh(
    request: Api.ProviderModelsRefreshRequest,
  ): Promise<Api.ProviderModelsRefreshResponse> {
    return this.controllers.providers.providerModelsRefresh(request);
  }
  providerManualModelsAdd(
    request: Api.ProviderManualModelsAddRequest,
  ): Promise<Api.ProviderManualModelsAddResponse> {
    return this.controllers.providers.providerManualModelsAdd(request);
  }
  providerManualModelsReplace(
    request: Api.ProviderManualModelsReplaceRequest,
  ): Promise<Api.ProviderManualModelsReplaceResponse> {
    return this.controllers.providers.providerManualModelsReplace(request);
  }
  providerManualModelsRemove(
    request: Api.ProviderManualModelsRemoveRequest,
  ): Promise<Api.ProviderManualModelsRemoveResponse> {
    return this.controllers.providers.providerManualModelsRemove(request);
  }
  providerModelsUpdatePreferences(
    request: Api.ProviderModelsUpdatePreferencesRequest,
  ): Promise<Api.ProviderModelsUpdatePreferencesResponse> {
    return this.controllers.providers.providerModelsUpdatePreferences(request);
  }
  providerAuthBegin(request: Api.ProviderAuthBeginRequest): Promise<Api.ProviderAuthBeginResponse> {
    return this.controllers.providers.providerAuthBegin(request);
  }
  providerAuthPoll(request: Api.ProviderAuthPollRequest): Promise<Api.ProviderAuthPollResponse> {
    return this.controllers.providers.providerAuthPoll(request);
  }
  providerAuthCancel(
    request: Api.ProviderAuthCancelRequest,
  ): Promise<Api.ProviderAuthCancelResponse> {
    return this.controllers.providers.providerAuthCancel(request);
  }

  // Conversation, turns, approvals & capability trust

  compactHistory(request?: { sessionId?: string }): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.compactHistory(request);
  }
  exportSession(request?: {
    sessionId?: string;
  }): Promise<{ snapshot: Api.DesktopSnapshot; path: string }> {
    return this.controllers.conversation.exportSession(request);
  }
  submitUserTurn(request: Api.SubmitUserTurnRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.submitUserTurn(request);
  }
  setApprovalLevel(approvalLevel: ApprovalLevel, sessionId?: string): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.setApprovalLevel(approvalLevel, sessionId);
  }
  setPendingGitBranch(branch: string): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.setPendingGitBranch(branch);
  }
  setWorkLocation(workLocation: WorkLocationKind): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.setWorkLocation(workLocation);
  }
  abortConversation(request: Api.AbortConversationRequest = {}): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.abortConversation(request);
  }
  abortShell(toolCallId: string): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.abortShell(toolCallId);
  }
  moveToBackground(toolCallId: string): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.moveToBackground(toolCallId);
  }
  reorderQueuedUserTurn(request: Api.QueuedUserTurnRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.reorderQueuedUserTurn(request);
  }
  sendQueuedUserTurnNow(request: Api.QueuedUserTurnRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.sendQueuedUserTurnNow(request);
  }
  removeQueuedUserTurn(request: Api.QueuedUserTurnRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.removeQueuedUserTurn(request);
  }
  continueAssistantCompletion(messageId: number): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.continueAssistantCompletion(messageId);
  }
  rewindAndSubmitMessage(request: Api.RewindAndSubmitMessageRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.rewindAndSubmitMessage(request);
  }
  poll(): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.poll();
  }
  setSubagentViewerTarget(parentToolCallId: string | null): Promise<Api.DesktopSnapshot> {
    return this.controllers.runtime.setSubagentViewerTarget(parentToolCallId);
  }
  replyPendingApproval(request: Api.ReplyPendingApprovalRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.replyPendingApproval(request);
  }
  replyPendingQuestions(request: Api.ReplyPendingQuestionsRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.replyPendingQuestions(request);
  }
  replyWorkspaceCapabilityTrust(
    request: Api.ReplyWorkspaceCapabilityTrustRequest,
  ): Promise<Api.DesktopSnapshot> {
    return this.controllers.conversation.replyWorkspaceCapabilityTrust(request);
  }

  // Sessions & split/side-chat panes

  resetSession(options?: { clientHost?: Api.DesktopClientHost }): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.resetSession(options);
  }
  listSessions(): Promise<Api.SessionListItem[]> {
    return this.controllers.sessions.listSessions();
  }
  openSession(
    sessionId: string,
    options?: { activate?: boolean; clientHost?: Api.DesktopClientHost },
  ): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.openSession(sessionId, options);
  }
  setComposerPredictionInterest(request: Api.ComposerPredictionInterest): Promise<void> {
    return this.controllers.sessions.setComposerPredictionInterest(request);
  }

  forkSession(request: Api.ForkSessionRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.forkSession(request);
  }
  beginSplitPaneSession(
    request: Api.BeginSplitPaneSessionRequest,
  ): Promise<Api.BeginSplitPaneSessionResponse> {
    return this.controllers.sessions.beginSplitPaneSession(request);
  }
  beginSideChatPaneSession(
    request: Api.BeginSideChatPaneSessionRequest,
  ): Promise<Api.BeginSideChatPaneSessionResponse> {
    return this.controllers.sessions.beginSideChatPaneSession(request);
  }
  forkSessionIntoSideChat(
    request: Api.ForkSessionIntoSideChatRequest,
  ): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.forkSessionIntoSideChat(request);
  }
  setVisiblePaneSessions(request: Api.SetVisiblePaneSessionsRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.setVisiblePaneSessions(request);
  }
  focusPaneSession(request: Api.FocusPaneSessionRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.focusPaneSession(request);
  }
  syncSplitPaneSessions(request: Api.SyncSplitPaneSessionsRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.syncSplitPaneSessions(request);
  }
  closeSplitPaneSession(request: Api.CloseSplitPaneSessionRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.closeSplitPaneSession(request);
  }
  switchPaneWorkspace(request: Api.SwitchPaneWorkspaceRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.switchPaneWorkspace(request);
  }
  switchPaneModel(request: Api.SwitchPaneModelRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.switchPaneModel(request);
  }
  setPanePendingGitBranch(
    request: Api.SetPanePendingGitBranchRequest,
  ): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.setPanePendingGitBranch(request);
  }
  setPaneWorkLocation(request: Api.SetPaneWorkLocationRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.setPaneWorkLocation(request);
  }
  checkoutPaneGitBranch(request: Api.CheckoutPaneGitBranchRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.checkoutPaneGitBranch(request);
  }
  deleteSession(sessionId: string): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.deleteSession(sessionId);
  }
  renameSession(sessionId: string, displayName: string): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.renameSession(sessionId, displayName);
  }
  setSessionPinned(sessionId: string, pinned: boolean): Promise<Api.DesktopSnapshot> {
    return this.controllers.sessions.setSessionPinned(sessionId, pinned);
  }

  // Extensions, MCP, rules, skills, hooks & UI/tabs

  openExternalUrl(request: Api.OpenExternalUrlRequest): Promise<void> {
    return this.controllers.extensionsMcp.openExternalUrl(request);
  }
  fetchLinkPreview(request: Api.LinkPreviewRequest): Promise<Api.LinkPreviewDocument> {
    return this.controllers.extensionsMcp.fetchLinkPreview(request);
  }
  createSkill(request: Api.CreateSkillRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.workspaceCapabilities.createSkill(request);
  }
  deleteSkill(request: Api.DeleteSkillRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.workspaceCapabilities.deleteSkill(request);
  }
  createRule(request: Api.CreateRuleRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.workspaceCapabilities.createRule(request);
  }
  deleteRule(request: Api.DeleteRuleRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.workspaceCapabilities.deleteRule(request);
  }
  addMcpServer(request: Api.AddMcpServerRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.workspaceCapabilities.addMcpServer(request);
  }
  deleteMcpServer(request: Api.DeleteMcpServerRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.workspaceCapabilities.deleteMcpServer(request);
  }
  saveHookEntry(request: Api.SaveHookEntryRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.workspaceCapabilities.saveHookEntry(request);
  }
  deleteHookEntry(request: Api.DeleteHookEntryRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.workspaceCapabilities.deleteHookEntry(request);
  }
  inspectMcpServer(name: string): Promise<Api.DesktopMcpServerInspection> {
    return this.controllers.workspaceCapabilities.inspectMcpServer(name);
  }
  setMcpAppSandboxUrlProvider(provider: (() => string | undefined) | undefined): void {
    this.controllers.extensionsMcp.setMcpAppSandboxUrlProvider(provider);
  }
  mcpAppReadResource(
    request: Api.McpAppReadResourceRequest,
  ): Promise<Api.McpAppReadResourceResponse> {
    return this.controllers.extensionsMcp.mcpAppReadResource(request);
  }
  mcpAppCallTool(request: Api.McpAppCallToolRequest): Promise<Api.McpAppCallToolResponse> {
    return this.controllers.extensionsMcp.mcpAppCallTool(request);
  }
  mcpAppUpdateModelContext(request: Api.McpAppUpdateModelContextRequest): Promise<{ ok: true }> {
    return this.controllers.extensionsMcp.mcpAppUpdateModelContext(request);
  }
  importExtension(request: Api.ImportExtensionRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.extensionsMcp.importExtension(request);
  }
  installBuiltInExtension(
    request: Api.InstallBuiltInExtensionRequest,
  ): Promise<Api.DesktopSnapshot> {
    return this.controllers.extensionsMcp.installBuiltInExtension(request);
  }
  addMarketplaceSource(
    request: Api.AddMarketplaceSourceRequest,
  ): Promise<Api.MarketplaceSourceCommandResult> {
    return this.controllers.extensionsMcp.addMarketplaceSource(request);
  }
  removeMarketplaceSource(
    request: Api.RemoveMarketplaceSourceRequest,
  ): Promise<Api.DesktopSnapshot> {
    return this.controllers.extensionsMcp.removeMarketplaceSource(request);
  }
  installMarketplaceExtension(
    request: Api.InstallMarketplaceExtensionRequest,
  ): Promise<Api.MarketplaceInstallCommandResult> {
    return this.controllers.extensionsMcp.installMarketplaceExtension(request);
  }
  updateExtension(
    request: Api.UpdateExtensionRequest,
  ): Promise<Api.MarketplaceUpdateCommandResult> {
    return this.controllers.extensionsMcp.updateExtension(request);
  }
  deleteExtension(request: Api.DeleteExtensionRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.extensionsMcp.deleteExtension(request);
  }
  setExtensionEnabled(request: Api.SetExtensionEnabledRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.extensionsMcp.setExtensionEnabled(request);
  }
  invokeExtensionAction(request: Api.InvokeExtensionActionRequest): Promise<unknown> {
    return this.controllers.extensionsMcp.invokeExtensionAction(request);
  }
  updateExtensionSettings(
    request: Api.UpdateExtensionSettingsRequest,
  ): Promise<Api.DesktopSnapshot> {
    return this.controllers.extensionsMcp.updateExtensionSettings(request);
  }
  resolveExtensionUiAsset(
    request: Api.ResolveExtensionUiAssetRequest,
  ): Promise<Api.ResolvedExtensionUiAsset | null> {
    return this.controllers.extensionsMcp.resolveExtensionUiAsset(request);
  }
  openLocalExtensionUi(request: McpUiOpenRequest): Promise<McpUiOpenResult> {
    return this.controllers.extensionUiTabs.openLocalExtensionUi(request);
  }
  openLocalExtensionUiSession(request: McpUiOpenRequest): DesktopExtensionViewSession {
    return this.controllers.extensionUiTabs.openLocalExtensionUiSession(request);
  }
  resolveExtensionUi(request: Api.ResolveExtensionUiRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.extensionUiTabs.resolveExtensionUi(request);
  }
  replyExtensionHostRequest(request: Api.ReplyExtensionHostRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.extensionUiTabs.replyExtensionHostRequest(request);
  }
  installWebExtensionHostAdapter(): void {
    this.controllers.extensionUiTabs.installWebExtensionHostAdapter();
  }
  getWorkspaceToolTabs(windowId: string): Promise<Api.DesktopWorkspaceToolsSnapshot> {
    return this.controllers.extensionUiTabs.getWorkspaceToolTabs(windowId);
  }
  syncWorkspaceToolTabs(request: {
    windowId: string;
    expectedRevision: number;
    tabs: Api.DesktopWorkspaceToolTab[];
    activeTabId: string;
  }): Promise<Api.DesktopWorkspaceToolsSnapshot> {
    return this.controllers.extensionUiTabs.syncWorkspaceToolTabs(request);
  }
  openExtensionTab(
    request: Api.DesktopExtensionTabOpenRequest & { extensionId: string; windowId: string },
  ): Promise<Api.DesktopWorkspaceExtensionToolTab> {
    return this.controllers.extensionUiTabs.openExtensionTab(request);
  }
  listExtensionTabs(extensionId: string, windowIds: Iterable<string>) {
    return this.controllers.extensionUiTabs.listExtensionTabs(extensionId, windowIds);
  }
  focusExtensionTab(request: {
    extensionId: string;
    windowId: string;
    instanceId: string;
  }): Promise<void> {
    return this.controllers.extensionUiTabs.focusExtensionTab(request);
  }
  closeExtensionTab(request: {
    extensionId: string;
    windowId: string;
    instanceId: string;
  }): Promise<void> {
    return this.controllers.extensionUiTabs.closeExtensionTab(request);
  }
  updateExtensionTab(request: {
    extensionId: string;
    windowId: string;
    instanceId: string;
    patch: Api.DesktopExtensionTabChromePatch;
  }): Promise<void> {
    return this.controllers.extensionUiTabs.updateExtensionTab(request);
  }
  invokeExtensionPageRequest(
    request: CommandPayloads["invokeExtensionPageRequest"],
  ): Promise<unknown> {
    return this.controllers.extensionUiTabs.invokeExtensionPageRequest(request);
  }
  openExtensionLink(
    request: Api.DesktopExtensionOpenLinkRequest & { windowId: string },
  ): Promise<boolean> {
    return this.controllers.extensionUiTabs.openExtensionLink(request);
  }
  queryExtensionSearch(
    request: CommandPayloads["queryExtensionSearch"],
  ): Promise<Api.DesktopExtensionSearchResult | null> {
    return this.controllers.extensionUiTabs.queryExtensionSearch(request);
  }
  runExtensionSearchItem(request: CommandPayloads["runExtensionSearchItem"]): Promise<void> {
    return this.controllers.extensionUiTabs.runExtensionSearchItem(request);
  }
  emitExtensionPageEvent(extensionId: string, event: string, params?: unknown): void {
    this.controllers.extensionUiTabs.emitExtensionPageEvent(extensionId, event, params);
  }
  emitExtensionTabEvent(request: {
    windowId: string;
    extensionId: string;
    instanceId: string;
    event: string;
    params?: unknown;
  }): void {
    this.controllers.extensionUiTabs.emitExtensionTabEvent(request);
  }
  resolveExtensionWebViewOwner(request: {
    extensionId: string;
    instanceId: string;
    windowId: string;
  }): Promise<DesktopExtensionWebViewOwner | null> {
    return this.controllers.extensionUiTabs.resolveExtensionWebViewOwner(request);
  }
  publishExtensionWebViewEvent(event: Api.DesktopExtensionWebViewEvent): void {
    this.controllers.extensionUiTabs.publishExtensionWebViewEvent(event);
  }

  // Git & workspace

  rememberWorkspaceRoot(request: Api.RememberWorkspaceRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.gitWorkspace.rememberWorkspaceRoot(request);
  }
  forgetWorkspace(request: Api.ForgetWorkspaceRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.gitWorkspace.forgetWorkspace(request);
  }
  commitChanges(request: Api.CommitChangesRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.gitWorkspace.commitChanges(request);
  }
  submitGitChip(request: Api.SubmitGitChipRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.gitWorkspace.submitGitChip(request);
  }
  checkoutGitBranch(request: Api.CheckoutGitBranchRequest): Promise<Api.DesktopSnapshot> {
    return this.controllers.gitWorkspace.checkoutGitBranch(request);
  }
  mergeWorktreeToMain(): Promise<Api.DesktopSnapshot> {
    return this.controllers.gitWorkspace.mergeWorktreeToMain();
  }
  pushGitBranch(): Promise<Api.DesktopSnapshot> {
    return this.controllers.gitWorkspace.pushGitBranch();
  }
  refreshGitSnapshot(): Promise<Api.DesktopSnapshot | null> {
    return this.controllers.gitWorkspace.refreshGitSnapshot();
  }
  listWorkspaceExplorerChildren(relativePath: string): Promise<Api.WorkspaceExplorerListResult> {
    return this.controllers.gitWorkspace.listWorkspaceExplorerChildren(relativePath);
  }
  readGitWorkingTree(): Promise<Api.GitWorkingTreeSnapshot> {
    return this.controllers.gitWorkspace.readGitWorkingTree();
  }
  readGitHistory(request: Api.ReadGitHistoryRequest = {}): Promise<Api.GitHistorySnapshot> {
    return this.controllers.gitWorkspace.readGitHistory(request);
  }
  readGitCommitMessage(
    request: Api.ReadGitCommitMessageRequest,
  ): Promise<Api.GitCommitMessageSnapshot> {
    return this.controllers.gitWorkspace.readGitCommitMessage(request);
  }
  listWorkspaceFileReferenceSuggestions(
    request: Api.QueryWorkspaceFileReferenceSuggestionsRequest,
  ): Promise<Api.WorkspaceFileReferenceSuggestionsResponse> {
    return this.controllers.gitWorkspace.listWorkspaceFileReferenceSuggestions(request);
  }
  primeWorkspaceFileReferenceIndex(): Promise<void> {
    return this.controllers.gitWorkspace.primeWorkspaceFileReferenceIndex();
  }
  getWorkspaceFileReferenceIndex(): Promise<Api.WorkspaceFileReferenceIndexSnapshot> {
    return this.controllers.gitWorkspace.getWorkspaceFileReferenceIndex();
  }
  readWorkspaceTextFile(relativePath: string): Promise<Api.WorkspaceReadTextFileResult> {
    return this.controllers.gitWorkspace.readWorkspaceTextFile(relativePath);
  }
  searchWorkspaceContent(
    request: Api.WorkspaceContentSearchRequest,
  ): Promise<Api.WorkspaceContentSearchResult> {
    return this.controllers.gitWorkspace.searchWorkspaceContent(request);
  }
  writeWorkspaceTextFile(request: Api.WriteWorkspaceTextFileRequest): Promise<void> {
    return this.controllers.gitWorkspace.writeWorkspaceTextFile(request);
  }
  revealWorkspaceEntry(relativePath: string, workspaceRoot?: string): Promise<void> {
    return this.controllers.gitWorkspace.revealWorkspaceEntry(relativePath, workspaceRoot);
  }
  openPathInDefaultApp(absolutePath: string): Promise<void> {
    return this.controllers.gitWorkspace.openPathInDefaultApp(absolutePath);
  }
  renameWorkspaceEntry(relativePath: string, newName: string): Promise<{ relativePath: string }> {
    return this.controllers.gitWorkspace.renameWorkspaceEntry(relativePath, newName);
  }
  createWorkspaceEntry(
    parentDirectoryRel: string,
    name: string,
    kind: "file" | "dir",
  ): Promise<{ relativePath: string }> {
    return this.controllers.gitWorkspace.createWorkspaceEntry(parentDirectoryRel, name, kind);
  }
  moveWorkspaceEntry(
    relativePath: string,
    targetDirectoryRel: string,
  ): Promise<{ relativePath: string }> {
    return this.controllers.gitWorkspace.moveWorkspaceEntry(relativePath, targetDirectoryRel);
  }
  trashWorkspaceEntry(relativePath: string): Promise<void> {
    return this.controllers.gitWorkspace.trashWorkspaceEntry(relativePath);
  }
  forceDeleteWorkspaceEntry(relativePath: string): Promise<void> {
    return this.controllers.gitWorkspace.forceDeleteWorkspaceEntry(relativePath);
  }
  readHostTextFile(absolutePath: string): Promise<Api.WorkspaceReadTextFileResult> {
    return this.controllers.gitWorkspace.readHostTextFile(absolutePath);
  }
  writeHostTextFile(request: Api.WriteHostTextFileRequest): Promise<void> {
    return this.controllers.gitWorkspace.writeHostTextFile(request);
  }
  statHostTextFile(absolutePath: string): Promise<Api.HostTextFileStatResult> {
    return this.controllers.gitWorkspace.statHostTextFile(absolutePath);
  }
  classifyLocalFileComposerRoute(absolutePath: string): Promise<LocalFileComposerRoute> {
    return this.controllers.gitWorkspace.classifyLocalFileComposerRoute(absolutePath);
  }

  // Dreams

  listDreamsOverview(): Promise<Api.DesktopDreamOverviewItem[]> {
    return this.controllers.gitWorkspace.listDreamsOverview();
  }
}

// Module-level singleton exports

let desktopHostService: DesktopHostService | undefined;

function getDesktopHostService(): DesktopHostService {
  desktopHostService ??= new DesktopHostService();
  return desktopHostService;
}

export const invokeDesktopHostCommand = (
  command: HostCommandName,
  payload?: unknown,
): Promise<unknown> => getDesktopHostService().invoke(command, payload);

export const invokeDesktopPageCommand = (
  page: Api.PageState,
  command: HostCommandName,
  payload?: unknown,
): Promise<PageCommandResult> => getDesktopHostService().invokeForPage(page, command, payload);

export const openDesktopPage = (page: Api.PageState, listener: PageListener): Promise<() => void> =>
  getDesktopHostService().openPage(page, listener);

export const syncDesktopPage = (page: Api.PageState): Promise<void> =>
  getDesktopHostService().syncPage(page);

export const setDesktopMcpAppSandboxUrlProvider = (
  provider: (() => string | undefined) | undefined,
): void => {
  getDesktopHostService().setMcpAppSandboxUrlProvider(provider);
};

export const refreshDesktopRemoteControlConfig = async (): Promise<void> => {
  await getDesktopHostService().refreshRemoteControlConfig();
};

export const resolveDesktopExtensionUiAsset = (request: Api.ResolveExtensionUiAssetRequest) =>
  getDesktopHostService().resolveExtensionUiAsset(request);

export const openDesktopHostExtensionUiSession = (
  request: McpUiOpenRequest,
): DesktopExtensionViewSession => getDesktopHostService().openLocalExtensionUiSession(request);

export const installDesktopWebExtensionHostAdapter = (): void => {
  getDesktopHostService().installWebExtensionHostAdapter();
};

export const subscribeDesktopDreamUpdates = (
  listener: (snapshot: Api.DesktopSnapshot) => void,
): (() => void) => getDesktopHostService().subscribeDreamUpdates(listener);

export const subscribeDesktopSessionListUpdates = (listener: () => void): (() => void) =>
  getDesktopHostService().subscribeSessionListUpdates(listener);

export const listDesktopExtensionTabs = (extensionId: string, windowIds: Iterable<string>) =>
  getDesktopHostService().listExtensionTabs(extensionId, windowIds);

export const openDesktopExtensionTab = (
  request: Api.DesktopExtensionTabOpenRequest & { extensionId: string; windowId: string },
) => getDesktopHostService().openExtensionTab(request);

export const focusDesktopExtensionTab = (request: {
  extensionId: string;
  windowId: string;
  instanceId: string;
}) => getDesktopHostService().focusExtensionTab(request);

export const closeDesktopExtensionTab = (request: {
  extensionId: string;
  windowId: string;
  instanceId: string;
}) => getDesktopHostService().closeExtensionTab(request);

export const updateDesktopExtensionTab = (request: {
  extensionId: string;
  windowId: string;
  instanceId: string;
  patch: Api.DesktopExtensionTabChromePatch;
}) => getDesktopHostService().updateExtensionTab(request);

export const emitDesktopExtensionPageEvent = (
  extensionId: string,
  event: string,
  params?: unknown,
): void => {
  getDesktopHostService().emitExtensionPageEvent(extensionId, event, params);
};

export const emitDesktopExtensionTabEvent = (request: {
  windowId: string;
  extensionId: string;
  instanceId: string;
  event: string;
  params?: unknown;
}): void => {
  getDesktopHostService().emitExtensionTabEvent(request);
};

export const subscribeDesktopExtensionPageEvents = (
  listener: (event: Api.DesktopExtensionPageEvent) => void,
): (() => void) => getDesktopHostService().subscribeExtensionPageEvents(listener);

export const resolveDesktopExtensionWebViewOwner = (request: {
  extensionId: string;
  instanceId: string;
  windowId: string;
}) => getDesktopHostService().resolveExtensionWebViewOwner(request);

export const publishDesktopExtensionWebViewEvent = (
  event: Api.DesktopExtensionWebViewEvent,
): void => {
  getDesktopHostService().publishExtensionWebViewEvent(event);
};

export const subscribeDesktopExtensionWebViewEvents = (
  listener: (event: Api.DesktopExtensionWebViewEvent) => void,
): (() => void) => getDesktopHostService().subscribeExtensionWebViewEvents(listener);

export const subscribeDesktopWorkspaceToolTabsUpdates = (
  listener: (windowId: string, snapshot: Api.DesktopWorkspaceToolsSnapshot) => void,
): (() => void) => getDesktopHostService().subscribeWorkspaceToolTabsUpdates(listener);

export async function shutdownDesktopHostService(): Promise<void> {
  if (!desktopHostService) {
    return;
  }
  await desktopHostService.shutdown();
}
