import type { HostApi } from "../host-api";
import type { ApprovalLevel, LocalFileComposerRoute, WorkLocationKind } from "../types.js";
import type {
  AddMcpServerRequest,
  BootstrapRequest,
  SyncLocaleRequest,
  CommitChangesRequest,
  GitHistorySnapshot,
  GitCommitMessageSnapshot,
  GitWorkingTreeSnapshot,
  ReadGitHistoryRequest,
  ReadGitCommitMessageRequest,
  CreateRuleRequest,
  CreateSkillRequest,
  DeleteExtensionRequest,
  DeleteMcpServerRequest,
  DeleteHookEntryRequest,
  DeleteRuleRequest,
  DesktopDreamOverviewItem,
  DeleteSkillRequest,
  DesktopMcpServerInspection,
  McpAppCallToolRequest,
  McpAppCallToolResponse,
  McpAppReadResourceRequest,
  McpAppReadResourceResponse,
  McpAppUpdateModelContextRequest,
  DesktopSnapshot,
  ImportExtensionRequest,
  AddMarketplaceSourceRequest,
  InstallBuiltInExtensionRequest,
  InstallMarketplaceExtensionRequest,
  RemoveMarketplaceSourceRequest,
  UpdateExtensionRequest,
  SaveHookEntryRequest,
  SetExtensionEnabledRequest,
  UpdateExtensionSettingsRequest,
  QueryWorkspaceFileReferenceSuggestionsRequest,
  QueuedUserTurnRequest,
  RewindAndSubmitMessageRequest,
  ForkSessionRequest,
  AbortConversationRequest,
  BeginSplitPaneSessionRequest,
  BeginSplitPaneSessionResponse,
  BeginSideChatPaneSessionRequest,
  BeginSideChatPaneSessionResponse,
  ForkSessionIntoSideChatRequest,
  SetVisiblePaneSessionsRequest,
  CloseSplitPaneSessionRequest,
  FocusPaneSessionRequest,
  SyncSplitPaneSessionsRequest,
  SessionListItem,
  WorkspaceExplorerListResult,
  WorkspaceFileReferenceSuggestionsResponse,
  HostTextFileStatResult,
  WorkspaceReadTextFileResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
  UpdateConfigRequest,
  MarketplaceInstallCommandResult,
  MarketplaceSourceCommandResult,
  MarketplaceUpdateCommandResult,
} from "../types";

const DEFAULT_HOST_URL = import.meta.env.VITE_SPIRIT_HOST_URL?.toString().trim() || "";
const WEB_HOST_TOKEN_STORAGE_KEY = "spirit-web-host-token";
const DEVICE_APPROVAL_RETRY_MS = 1_000;

/** Remote web client viewing session; HTTP submit/poll always scope to this session. */
let webViewingSessionId = "";

export function setWebClientViewingSessionId(sessionId: string): void {
  webViewingSessionId = sessionId.trim();
}

export function getWebClientViewingSessionId(): string {
  return webViewingSessionId;
}

function rememberWebViewingSession(snapshot: DesktopSnapshot | null | undefined): void {
  const sessionId = snapshot?.activeSession?.sessionId?.trim();
  if (sessionId) {
    webViewingSessionId = sessionId;
  }
}

function rememberWebViewingSessionAfterSubmit(
  request: { sessionId?: string },
  snapshot: DesktopSnapshot,
): void {
  const responseSessionId = snapshot.activeSession?.sessionId?.trim();
  if (!responseSessionId) {
    return;
  }
  const requestSessionId = request.sessionId?.trim();
  if (requestSessionId) {
    webViewingSessionId = responseSessionId;
  }
}

function withWebViewingSessionId<T extends { sessionId?: string }>(request: T): T {
  const sessionId = request.sessionId?.trim() || webViewingSessionId.trim();
  return sessionId ? { ...request, sessionId } : request;
}

function webClientHost(): { kind: "web"; pageUrl: string } {
  consumeWebHostQueryToken();
  return { kind: "web", pageUrl: window.location.href };
}

function withWebClientHost<T extends Record<string, unknown>>(
  request?: T,
): T & {
  clientHost: { kind: "web"; pageUrl: string };
} {
  return { ...(request ?? ({} as T)), clientHost: webClientHost() };
}

export function createWebHostApi(): HostApi {
  consumeWebHostQueryToken();
  const baseUrl = DEFAULT_HOST_URL || "";

  type DreamListener = {
    callback: (update: import("../types").DesktopLiveUpdate) => void;
    onError?: (error: unknown) => void;
  };
  const dreamListeners = new Set<DreamListener>();
  const workspaceToolTabsListeners = new Set<
    (snapshot: import("../types").DesktopWorkspaceToolsSnapshot) => void
  >();
  const extensionTabEventListeners = new Set<
    (event: import("../types").DesktopExtensionTabEvent) => void
  >();
  const streamHealthListeners = new Set<(healthy: boolean) => void>();
  let eventStreamHealthy = false;
  let eventStreamController: AbortController | undefined;

  const setEventStreamHealthy = (healthy: boolean) => {
    if (eventStreamHealthy === healthy) {
      return;
    }
    eventStreamHealthy = healthy;
    for (const listener of streamHealthListeners) {
      listener(healthy);
    }
  };

  const ensureEventStream = () => {
    if (eventStreamController) {
      return;
    }
    const controller = new AbortController();
    eventStreamController = controller;
    void consumeEventStream(
      baseUrl,
      {
        onLiveUpdate: (update) => {
          for (const entry of dreamListeners) {
            entry.callback(update);
          }
        },
        hasSnapshotListeners: () => dreamListeners.size > 0,
        onStreamHealthChange: setEventStreamHealthy,
        onWorkspaceToolTabs: (windowId, snapshot) => {
          if (windowId && windowId !== "web") {
            return;
          }
          for (const listener of workspaceToolTabsListeners) {
            listener(snapshot);
          }
        },
        onExtensionTabEvent: (event) => {
          if (event.windowId && event.windowId !== "web") {
            return;
          }
          for (const listener of extensionTabEventListeners) {
            listener(event);
          }
        },
        onError: (error) => {
          for (const entry of dreamListeners) {
            entry.onError?.(error);
          }
        },
      },
      controller.signal,
    );
  };

  const stopEventStreamIfUnused = () => {
    if (
      dreamListeners.size === 0 &&
      workspaceToolTabsListeners.size === 0 &&
      extensionTabEventListeners.size === 0
    ) {
      eventStreamController?.abort();
      eventStreamController = undefined;
      setEventStreamHealthy(false);
    }
  };

  return {
    kind: "web",
    bootstrap(request?: BootstrapRequest) {
      const shouldIsolate = !request?.workspaceRoot;
      return postWithApprovalRetry<DesktopSnapshot>(
        baseUrl,
        "/api/bootstrap",
        withWebClientHost({
          ...request,
          ...(shouldIsolate ? { isolateSession: true } : {}),
        }),
      ).then((snapshot) => {
        rememberWebViewingSession(snapshot);
        return snapshot;
      });
    },
    syncLocale(request: SyncLocaleRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/locale", request);
    },
    commitChanges(request: CommitChangesRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/commit", request);
    },
    updateConfig(request: UpdateConfigRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/config", request);
    },
    providerListCatalog(request?: import("@spiritagent/api/types").ProviderListCatalogRequest) {
      const qs = request?.locale ? `?locale=${encodeURIComponent(request.locale)}` : "";
      return get<import("@spiritagent/api/types").ProviderListCatalogResponse>(
        baseUrl,
        `/api/providers/catalog${qs}`,
      );
    },
    providerListInstances(request?: import("@spiritagent/api/types").ProviderListInstancesRequest) {
      const qs = request?.locale ? `?locale=${encodeURIComponent(request.locale)}` : "";
      return get<import("@spiritagent/api/types").ProviderListInstancesResponse>(
        baseUrl,
        `/api/providers/instances${qs}`,
      );
    },
    providerConnect(request: import("@spiritagent/api/types").ProviderConnectRequest) {
      return post<import("@spiritagent/api/types").ProviderConnectResponse>(
        baseUrl,
        "/api/providers/connect",
        request,
      );
    },
    providerDisconnect(request: import("@spiritagent/api/types").ProviderDisconnectRequest) {
      return post<import("@spiritagent/api/types").ProviderDisconnectResponse>(
        baseUrl,
        "/api/providers/disconnect",
        request,
      );
    },
    providerModelsRefresh(request: import("@spiritagent/api/types").ProviderModelsRefreshRequest) {
      return post<import("@spiritagent/api/types").ProviderModelsRefreshResponse>(
        baseUrl,
        "/api/providers/models/refresh",
        request,
      );
    },
    providerModelsAdd(request: import("@spiritagent/api/types").ProviderModelsAddRequest) {
      return post<import("@spiritagent/api/types").ProviderModelsAddResponse>(
        baseUrl,
        "/api/providers/models/add",
        request,
      );
    },
    providerModelsUpdate(request: import("@spiritagent/api/types").ProviderModelsUpdateRequest) {
      return post<import("@spiritagent/api/types").ProviderModelsUpdateResponse>(
        baseUrl,
        "/api/providers/models/update",
        request,
      );
    },
    providerAuthBegin(request: import("@spiritagent/api/types").ProviderAuthBeginRequest) {
      return post<import("@spiritagent/api/types").ProviderAuthBeginResponse>(
        baseUrl,
        "/api/providers/auth/begin",
        request,
      );
    },
    providerAuthPoll(request: import("@spiritagent/api/types").ProviderAuthPollRequest) {
      return post<import("@spiritagent/api/types").ProviderAuthPollResponse>(
        baseUrl,
        "/api/providers/auth/poll",
        request,
      );
    },
    providerAuthCancel(request: import("@spiritagent/api/types").ProviderAuthCancelRequest) {
      return post<import("@spiritagent/api/types").ProviderAuthCancelResponse>(
        baseUrl,
        "/api/providers/auth/cancel",
        request,
      );
    },
    async openExternalUrl(request: import("@spiritagent/api/types").OpenExternalUrlRequest) {
      if (typeof window !== "undefined") {
        window.open(request.url, "_blank", "noopener,noreferrer");
      }
    },
    fetchLinkPreview(request: import("@spiritagent/api/types").LinkPreviewRequest) {
      return post<import("@spiritagent/api/types").LinkPreviewDocument>(
        baseUrl,
        "/api/link-preview",
        request,
      );
    },
    addMcpServer(request: AddMcpServerRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/mcps", request);
    },
    deleteMcpServer(request: DeleteMcpServerRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/mcps/remove", request);
    },
    saveHookEntry(request: SaveHookEntryRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/hooks", request);
    },
    deleteHookEntry(request: DeleteHookEntryRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/hooks/remove", request);
    },
    inspectMcpServer(name: string) {
      return post<DesktopMcpServerInspection>(baseUrl, "/api/mcps/inspect", { name });
    },
    mcpAppReadResource(request: McpAppReadResourceRequest) {
      return post<McpAppReadResourceResponse>(baseUrl, "/api/mcp-apps/read-resource", request);
    },
    mcpAppCallTool(request: McpAppCallToolRequest) {
      return post<McpAppCallToolResponse>(baseUrl, "/api/mcp-apps/call-tool", request);
    },
    mcpAppUpdateModelContext(request: McpAppUpdateModelContextRequest) {
      return post<{ ok: true }>(baseUrl, "/api/mcp-apps/update-model-context", request);
    },
    importExtension(request: ImportExtensionRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions", request);
    },
    installBuiltInExtension(request: InstallBuiltInExtensionRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/install-built-in", request);
    },
    addMarketplaceSource(request: AddMarketplaceSourceRequest) {
      return post<MarketplaceSourceCommandResult>(baseUrl, "/api/marketplaces/add", request);
    },
    removeMarketplaceSource(request: RemoveMarketplaceSourceRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/marketplaces/remove", request);
    },
    installMarketplaceExtension(request: InstallMarketplaceExtensionRequest) {
      return post<MarketplaceInstallCommandResult>(baseUrl, "/api/extensions/install", request);
    },
    updateExtension(request: UpdateExtensionRequest) {
      return post<MarketplaceUpdateCommandResult>(baseUrl, "/api/extensions/update", request);
    },
    deleteExtension(request: DeleteExtensionRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/remove", request);
    },
    setExtensionEnabled(request: SetExtensionEnabledRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/enabled", request);
    },
    invokeExtensionAction(request) {
      return post<unknown>(baseUrl, "/api/extensions/action", request);
    },
    updateExtensionSettings(request: UpdateExtensionSettingsRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/settings", request);
    },
    createRule(request: CreateRuleRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/rules", request);
    },
    createSkill(request: CreateSkillRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/skills", request);
    },
    deleteRule(request: DeleteRuleRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/rules/remove", request);
    },
    deleteSkill(request: DeleteSkillRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/skills/remove", request);
    },
    submitGitChip(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/chip", request);
    },
    submitStartImplementing() {
      return post<DesktopSnapshot>(baseUrl, "/api/start-implementing");
    },
    compactHistory() {
      return post<DesktopSnapshot>(baseUrl, "/api/compact");
    },
    submitUserTurn(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/submit", withWebViewingSessionId(request)).then(
        (snapshot) => {
          rememberWebViewingSessionAfterSubmit(request, snapshot);
          return snapshot;
        },
      );
    },
    setLoopEnabled(enabled: boolean) {
      return post<DesktopSnapshot>(baseUrl, "/api/loop", { enabled });
    },
    setApprovalLevel(approvalLevel: ApprovalLevel) {
      return post<DesktopSnapshot>(baseUrl, "/api/approval", { approvalLevel });
    },
    setPendingGitBranch(branch: string) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/pending-branch", { branch });
    },
    setWorkLocation(workLocation: WorkLocationKind) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/work-location", { workLocation });
    },
    checkoutGitBranch(request: import("../types.js").CheckoutGitBranchRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/checkout", request);
    },
    mergeWorktreeToMain() {
      return post<DesktopSnapshot>(baseUrl, "/api/git/merge-worktree");
    },
    pushGitBranch() {
      return post<DesktopSnapshot>(baseUrl, "/api/git/push");
    },
    refreshGitSnapshot() {
      return post<DesktopSnapshot | null>(baseUrl, "/api/git/refresh-snapshot", {});
    },
    readGitWorkingTree() {
      return post<GitWorkingTreeSnapshot>(baseUrl, "/api/git/working-tree", {});
    },
    readGitHistory(request: ReadGitHistoryRequest = {}) {
      return post<GitHistorySnapshot>(baseUrl, "/api/git/history", request);
    },
    readGitCommitMessage(request: ReadGitCommitMessageRequest) {
      return post<GitCommitMessageSnapshot>(baseUrl, "/api/git/commit-message", request);
    },

    abortConversation(request?: AbortConversationRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/abort", request ?? {});
    },
    abortShell(toolCallId: string) {
      return post<DesktopSnapshot>(baseUrl, "/api/abort-shell-command", { toolCallId });
    },
    moveToBackground(toolCallId: string) {
      return post<DesktopSnapshot>(baseUrl, "/api/background", { toolCallId });
    },
    continueAssistantCompletion(messageId: number) {
      return post<DesktopSnapshot>(baseUrl, "/api/continue", { messageId });
    },
    rewindAndSubmitMessage(request: RewindAndSubmitMessageRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/rewind-submit", request);
    },
    forkSession(request: ForkSessionRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/fork-session", request);
    },
    reorderQueuedUserTurn(request: QueuedUserTurnRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/queue/reorder", request);
    },
    sendQueuedUserTurnNow(request: QueuedUserTurnRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/queue/send-now", request);
    },
    removeQueuedUserTurn(request: QueuedUserTurnRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/queue/remove", request);
    },
    poll(request?: import("../types.js").PollRequest) {
      const body = withWebViewingSessionId(request ?? {});
      return post<DesktopSnapshot>(baseUrl, "/api/poll", body);
    },
    setSubagentViewerTarget(parentToolCallId: string | null) {
      return post<DesktopSnapshot>(baseUrl, "/api/subagent-viewer-target", { parentToolCallId });
    },
    listDreamsOverview() {
      return get<DesktopDreamOverviewItem[]>(baseUrl, "/api/dreams");
    },
    resolveAutomationTriggerMenu() {
      return Promise.reject(
        new Error("Automation trigger menus are only available in the Electron desktop app."),
      );
    },
    cancelAutomationTriggerMenu() {
      return Promise.resolve();
    },
    validateAutomationTrigger() {
      return Promise.reject(
        new Error("Automation trigger validation is only available in the Electron desktop app."),
      );
    },
    listAutomations() {
      return get<import("../types.js").DesktopAutomationListItem[]>(baseUrl, "/api/automations");
    },
    getAutomation(automationId: string) {
      return get<import("../types.js").DesktopAutomationDetail | null>(
        baseUrl,
        `/api/automations/${encodeURIComponent(automationId)}`,
      ).then((detail) => detail ?? undefined);
    },
    createAutomation(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/automations", request);
    },
    updateAutomation(automationId, patch) {
      return post<DesktopSnapshot>(
        baseUrl,
        `/api/automations/${encodeURIComponent(automationId)}`,
        patch,
      );
    },
    deleteAutomation(automationId) {
      return post<DesktopSnapshot>(
        baseUrl,
        `/api/automations/${encodeURIComponent(automationId)}/delete`,
      );
    },
    setAutomationEnabled(automationId, enabled) {
      return post<DesktopSnapshot>(
        baseUrl,
        `/api/automations/${encodeURIComponent(automationId)}/enabled`,
        { enabled },
      );
    },
    subscribeAutomationsUpdates() {
      return () => {};
    },
    listTaskMenuItems() {
      return Promise.resolve([]);
    },
    resolveTaskForRun() {
      return Promise.resolve({ status: "unsupported" as const });
    },
    resolveTaskByLabel() {
      return Promise.resolve({ status: "unsupported" as const });
    },
    consumeFolderOpenTaskTriggers() {
      return Promise.resolve([]);
    },
    subscribeTasksUpdates() {
      return () => {};
    },
    subscribeDreamUpdates(callback, onError) {
      const entry: DreamListener = { callback, onError };
      dreamListeners.add(entry);
      ensureEventStream();
      return () => {
        dreamListeners.delete(entry);
        stopEventStreamIfUnused();
      };
    },
    subscribeEventStreamHealth(callback) {
      streamHealthListeners.add(callback);
      callback(eventStreamHealthy);
      return () => {
        streamHealthListeners.delete(callback);
      };
    },
    replyPendingApproval(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/approval", request);
    },
    replyPendingQuestions(request: import("../types").ReplyPendingQuestionsRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/questions", request);
    },
    replyWorkspaceCapabilityTrust(
      request: import("../types").ReplyWorkspaceCapabilityTrustRequest,
    ) {
      return post<DesktopSnapshot>(baseUrl, "/api/workspace-capability-trust", request);
    },
    resolveExtensionUi(request: import("../types").ResolveExtensionUiRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/extension-ui", request);
    },
    requestExtensionUiGrant(request: import("../types").RequestExtensionUiGrantRequest) {
      return post<import("../types").RequestExtensionUiGrantResponse>(
        baseUrl,
        "/api/extensions/ui-grant",
        request,
      );
    },
    replyExtensionHostRequest(request: import("../types").ReplyExtensionHostRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/host-reply", request);
    },
    getWorkspaceToolTabs() {
      return get<import("../types").DesktopWorkspaceToolsSnapshot>(
        baseUrl,
        "/api/workspace/tool-tabs",
      );
    },
    syncWorkspaceToolTabs(request: {
      expectedRevision: number;
      tabs: import("../types").DesktopWorkspaceToolTab[];
      activeTabId: string;
    }) {
      return post<import("../types").DesktopWorkspaceToolsSnapshot>(
        baseUrl,
        "/api/workspace/tool-tabs",
        request,
      );
    },
    subscribeWorkspaceToolTabsUpdates(callback) {
      workspaceToolTabsListeners.add(callback);
      ensureEventStream();
      return () => {
        workspaceToolTabsListeners.delete(callback);
        stopEventStreamIfUnused();
      };
    },
    invokeExtensionViewRequest(request) {
      return post<unknown>(baseUrl, "/api/extensions/view-request", request);
    },
    openExtensionLink(request) {
      return post<boolean>(baseUrl, "/api/extensions/open-link", request);
    },
    invokeExtensionTabRequest(request) {
      return post<unknown>(baseUrl, "/api/extensions/tab-request", request);
    },
    async setExtensionTabChrome(request) {
      await post<unknown>(baseUrl, "/api/extensions/tab-chrome", request);
    },
    subscribeExtensionTabEvents(callback) {
      extensionTabEventListeners.add(callback);
      ensureEventStream();
      return () => {
        extensionTabEventListeners.delete(callback);
        stopEventStreamIfUnused();
      };
    },
    invokeExtensionWebView() {
      const error = Object.assign(
        new Error(
          'HostCapabilityUnavailable: Native <webview> ("webViews") is physically unavailable in browsers.',
        ),
        {
          name: "HostCapabilityUnavailableError",
          code: "HOST_CAPABILITY_UNAVAILABLE",
          domainError: {
            code: "HOST_CAPABILITY_UNAVAILABLE",
            params: { capability: "webViews" },
          },
        },
      );
      return Promise.reject(error);
    },
    openPathInDefaultApp() {
      return Promise.reject(new Error("openPathInDefaultApp is not available on web host"));
    },
    resetSession() {
      return post<DesktopSnapshot>(baseUrl, "/api/reset", withWebClientHost()).then((snapshot) => {
        rememberWebViewingSession(snapshot);
        return snapshot;
      });
    },
    listSessions() {
      return get<SessionListItem[]>(baseUrl, "/api/sessions");
    },
    openSession(sessionId: string) {
      return post<DesktopSnapshot>(
        baseUrl,
        "/api/sessions/open",
        withWebClientHost({ sessionId, activate: false }),
      );
    },
    beginSplitPaneSession(request: BeginSplitPaneSessionRequest) {
      return post<BeginSplitPaneSessionResponse>(baseUrl, "/api/sessions/split/begin", request);
    },
    beginSideChatPaneSession(request: BeginSideChatPaneSessionRequest) {
      return post<BeginSideChatPaneSessionResponse>(
        baseUrl,
        "/api/sessions/side-chat/begin",
        request,
      );
    },
    forkSessionIntoSideChat(request: ForkSessionIntoSideChatRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/side-chat/fork", request);
    },
    setVisiblePaneSessions(request: SetVisiblePaneSessionsRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/visible", request);
    },
    syncSplitPaneSessions(request: SyncSplitPaneSessionsRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/sync", request);
    },
    focusPaneSession(request: FocusPaneSessionRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/focus", request);
    },
    closeSplitPaneSession(request: CloseSplitPaneSessionRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/close", request);
    },
    switchPaneWorkspace(request: import("../types").SwitchPaneWorkspaceRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/workspace", request);
    },
    switchPaneModel(request: import("../types").SwitchPaneModelRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/model", request);
    },
    setPanePendingGitBranch(request: import("../types").SetPanePendingGitBranchRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/pending-branch", request);
    },
    setPaneWorkLocation(request: import("../types").SetPaneWorkLocationRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/work-location", request);
    },
    checkoutPaneGitBranch(request: import("../types").CheckoutPaneGitBranchRequest) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/checkout-branch", request);
    },
    deleteSession(sessionId: string) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/delete", { sessionId });
    },
    renameSession(sessionId: string, displayName: string) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/rename", { sessionId, displayName });
    },
    setSessionPinned(sessionId: string, pinned: boolean) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/pin", { sessionId, pinned });
    },
    listWorkspaceFileReferenceSuggestions(request: QueryWorkspaceFileReferenceSuggestionsRequest) {
      return post<WorkspaceFileReferenceSuggestionsResponse>(
        baseUrl,
        "/api/workspace/file-reference-suggestions",
        request,
      );
    },
    requestCodeCompletion(request: import("../types").RequestCodeCompletionRequest) {
      return post<import("../types").CodeCompletionResponse>(
        baseUrl,
        "/api/workspace/code-completion/request",
        request,
      );
    },
    abortCodeCompletion() {
      return post<void>(baseUrl, "/api/workspace/code-completion/abort");
    },
    recordCodeCompletionFileState(
      request: import("../types").RecordCodeCompletionFileStateRequest,
    ) {
      return post<void>(baseUrl, "/api/workspace/code-completion/record-file-state", request);
    },
    primeWorkspaceFileReferenceIndex() {
      return post<void>(baseUrl, "/api/workspace/file-reference-index/prime");
    },
    getWorkspaceFileReferenceIndex() {
      return post<import("../types").WorkspaceFileReferenceIndexSnapshot>(
        baseUrl,
        "/api/workspace/file-reference-index",
      );
    },
    listWorkspaceExplorerChildren(relativePath: string) {
      return post<WorkspaceExplorerListResult>(baseUrl, "/api/workspace/explorer", {
        relativePath,
      });
    },
    readWorkspaceTextFile(
      relativePath: string,
      options?: import("../types").ReadWorkspaceTextFileOptions,
    ) {
      return post<WorkspaceReadTextFileResult>(baseUrl, "/api/workspace/file", {
        relativePath,
        ...(options?.optional ? { optional: true } : {}),
      });
    },
    searchWorkspaceContent(request: import("../types").WorkspaceContentSearchRequest) {
      return post<import("../types").WorkspaceContentSearchResult>(
        baseUrl,
        "/api/workspace/search",
        request,
      );
    },
    writeWorkspaceTextFile(request: WriteWorkspaceTextFileRequest) {
      return post<void>(baseUrl, "/api/workspace/file/write", request);
    },
    revealWorkspaceEntry() {
      return Promise.reject(
        new Error("Workspace file shell actions are only available in the Electron desktop app."),
      );
    },
    renameWorkspaceEntry() {
      return Promise.reject(
        new Error("Workspace file shell actions are only available in the Electron desktop app."),
      );
    },
    createWorkspaceEntry() {
      return Promise.reject(
        new Error("Workspace file shell actions are only available in the Electron desktop app."),
      );
    },
    moveWorkspaceEntry() {
      return Promise.reject(
        new Error("Workspace file shell actions are only available in the Electron desktop app."),
      );
    },
    trashWorkspaceEntry() {
      return Promise.reject(
        new Error("Workspace file shell actions are only available in the Electron desktop app."),
      );
    },
    forceDeleteWorkspaceEntry() {
      return Promise.reject(
        new Error("Workspace file shell actions are only available in the Electron desktop app."),
      );
    },
    readHostTextFile(absolutePath: string) {
      return post<WorkspaceReadTextFileResult>(baseUrl, "/api/host/file", { absolutePath });
    },
    writeHostTextFile(request: WriteHostTextFileRequest) {
      return post<void>(baseUrl, "/api/host/file/write", request);
    },
    statHostTextFile(absolutePath: string) {
      return post<HostTextFileStatResult>(baseUrl, "/api/host/file/stat", { absolutePath });
    },
    classifyLocalFileComposerRoute(absolutePath: string) {
      return post<LocalFileComposerRoute>(baseUrl, "/api/host/file/classify-composer-route", {
        absolutePath,
      });
    },
    async readLocalImagePreviewDataUrl() {
      return null;
    },
    async readManagedImagePreviewDataUrl() {
      return null;
    },
    async readLocalVideoPreviewUrl() {
      return null;
    },
    async readManagedVideoPreviewUrl() {
      return null;
    },
    async saveLocalImageAs() {
      return false;
    },
  };
}

async function get<T>(baseUrl: string, path: string): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    headers: authHeaders(),
  });
  if (!response.ok) {
    throw await responseError(response);
  }
  return (await response.json()) as T;
}

async function post<T>(baseUrl: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  if (!response.ok) {
    throw await responseError(response);
  }

  return (await response.json()) as T;
}

async function postWithApprovalRetry<T>(baseUrl: string, path: string, body?: unknown): Promise<T> {
  for (;;) {
    try {
      return await post<T>(baseUrl, path, body);
    } catch (error) {
      if (!isResponseErrorWithCode(error, "DEVICE_APPROVAL_REQUIRED")) throw error;
      await new Promise((resolve) => setTimeout(resolve, DEVICE_APPROVAL_RETRY_MS));
    }
  }
}

function authHeaders(): Record<string, string> {
  const token = readWebHostToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

function readWebHostToken(): string | undefined {
  try {
    return localStorage.getItem(WEB_HOST_TOKEN_STORAGE_KEY)?.trim() || undefined;
  } catch {
    return undefined;
  }
}

function storeWebHostToken(token: string): void {
  try {
    localStorage.setItem(WEB_HOST_TOKEN_STORAGE_KEY, token);
  } catch {
    /* storage unavailable */
  }
}

function clearWebHostToken(): void {
  try {
    localStorage.removeItem(WEB_HOST_TOKEN_STORAGE_KEY);
  } catch {
    /* storage unavailable */
  }
}

function consumeWebHostQueryToken(): void {
  if (typeof window === "undefined") {
    return;
  }
  const url = new URL(window.location.href);
  if (!url.searchParams.has("token")) {
    return;
  }
  const token = url.searchParams.get("token")?.trim();
  if (token) {
    storeWebHostToken(token);
  } else {
    clearWebHostToken();
  }
  url.searchParams.delete("token");
  window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
}

async function consumeEventStream(
  baseUrl: string,
  handlers: {
    onLiveUpdate: (update: import("../types").DesktopLiveUpdate) => void;
    hasSnapshotListeners: () => boolean;
    onStreamHealthChange: (healthy: boolean) => void;
    onWorkspaceToolTabs: (
      windowId: string | undefined,
      snapshot: import("../types").DesktopWorkspaceToolsSnapshot,
    ) => void;
    onExtensionTabEvent: (event: import("../types").DesktopExtensionTabEvent) => void;
    onError?: (error: unknown) => void;
  },
  signal: AbortSignal,
): Promise<void> {
  let retryDelayMs = 250;
  let hasConnectedBefore = false;

  // Single-flight coalesced full resync: used only on sequence gap, reconnect, or when the
  // remote client's isolated viewing session differs from the host's broadcast session.
  let resyncInFlight = false;
  let resyncPending = false;
  let awaitingResync = false;
  let lastAppliedSessionId = "";
  let lastAppliedConversationRevision = -1;
  const recordAppliedState = (sessionId: string | undefined, revision: number | undefined) => {
    if (typeof sessionId === "string" && sessionId.trim().length > 0) {
      lastAppliedSessionId = sessionId.trim();
    }
    if (typeof revision === "number") {
      lastAppliedConversationRevision = revision;
    }
  };
  const scheduleFullResync = (markOutOfSync = false) => {
    if (signal.aborted || !handlers.hasSnapshotListeners()) {
      return;
    }
    if (markOutOfSync) {
      awaitingResync = true;
    }
    if (resyncInFlight) {
      resyncPending = true;
      return;
    }
    resyncInFlight = true;
    void (async () => {
      let consecutiveErrors = 0;
      try {
        do {
          resyncPending = false;
          if (signal.aborted || !handlers.hasSnapshotListeners()) {
            return;
          }
          try {
            const snapshot = await post<DesktopSnapshot>(
              baseUrl,
              "/api/poll",
              withWebViewingSessionId({}),
            );
            consecutiveErrors = 0;
            if (signal.aborted) {
              return;
            }
            const snapSessionId = snapshot.activeSession?.sessionId?.trim() || "";
            const snapRevision = snapshot.conversation?.revision;
            const isStaleComparedToStream =
              !awaitingResync &&
              snapSessionId.length > 0 &&
              snapSessionId === lastAppliedSessionId &&
              typeof snapRevision === "number" &&
              snapRevision < lastAppliedConversationRevision;
            if (!isStaleComparedToStream) {
              awaitingResync = false;
              rememberWebViewingSession(snapshot);
              recordAppliedState(snapSessionId, snapRevision);
              handlers.onLiveUpdate({ kind: "full", snapshot });
            }
          } catch (error) {
            consecutiveErrors += 1;
            if (!signal.aborted && isResponseErrorWithStatus(error, 401)) {
              handlers.onError?.(error);
              return;
            }
            if (consecutiveErrors >= 2) {
              return;
            }
          }
        } while (resyncPending && !signal.aborted);
      } finally {
        resyncInFlight = false;
      }
    })();
  };

  while (!signal.aborted) {
    try {
      const response = await fetch(`${baseUrl}/api/events`, {
        headers: authHeaders(),
        signal,
      });
      if (!response.ok) {
        throw await responseError(response);
      }
      if (!response.body) {
        throw new Error("Web Host update stream is unavailable.");
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffered = "";
      let lastEventSeq: number | undefined;
      retryDelayMs = 250;
      handlers.onStreamHealthChange(true);
      if (hasConnectedBefore) {
        scheduleFullResync(true);
      }
      hasConnectedBefore = true;
      try {
        while (!signal.aborted) {
          const { value, done } = await reader.read();
          if (done) {
            break;
          }
          buffered += value;
          const lines = buffered.split("\n");
          buffered = lines.pop() ?? "";
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed) {
              continue;
            }
            const parsed = JSON.parse(trimmed) as Record<string, unknown> | null;
            if (!parsed) {
              continue;
            }
            if (parsed.kind === "workspace-tool-tabs" && parsed.snapshot) {
              handlers.onWorkspaceToolTabs(
                typeof parsed.windowId === "string" ? parsed.windowId : undefined,
                parsed.snapshot as import("../types").DesktopWorkspaceToolsSnapshot,
              );
              continue;
            }
            if (parsed.kind === "extension-tab-event" && parsed.event) {
              handlers.onExtensionTabEvent(
                parsed.event as import("../types").DesktopExtensionTabEvent,
              );
              continue;
            }
            if (!handlers.hasSnapshotListeners()) {
              continue;
            }

            const seq = typeof parsed.seq === "number" ? parsed.seq : undefined;
            const hasSeqGap =
              seq !== undefined && lastEventSeq !== undefined && seq !== lastEventSeq + 1;
            if (seq !== undefined) {
              lastEventSeq = seq;
            }
            if (hasSeqGap) {
              scheduleFullResync(true);
              continue;
            }

            if (parsed.kind === "conversation-delta") {
              if (awaitingResync) {
                continue;
              }
              const delta = parsed as unknown as import("../types").DesktopConversationDelta;
              const viewingId = webViewingSessionId.trim();
              if (!viewingId || delta.sessionId === viewingId) {
                recordAppliedState(delta.sessionId, delta.revision);
                handlers.onLiveUpdate(delta);
              } else {
                scheduleFullResync();
              }
              continue;
            }

            const snapshot =
              parsed.kind === "full" &&
              typeof parsed.snapshot === "object" &&
              parsed.snapshot !== null
                ? (parsed.snapshot as DesktopSnapshot)
                : typeof parsed.sessionListRevision === "number"
                  ? (parsed as unknown as DesktopSnapshot)
                  : undefined;

            if (snapshot) {
              const viewingId = webViewingSessionId.trim();
              const snapSessionId = snapshot.activeSession?.sessionId?.trim() || "";
              if (!viewingId || !snapSessionId || snapSessionId === viewingId) {
                awaitingResync = false;
                rememberWebViewingSession(snapshot);
                recordAppliedState(snapSessionId, snapshot.conversation?.revision);
                handlers.onLiveUpdate({ kind: "full", snapshot });
              } else {
                scheduleFullResync();
              }
              continue;
            }

            scheduleFullResync(true);
          }
        }
      } finally {
        handlers.onStreamHealthChange(false);
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    } catch (error) {
      handlers.onStreamHealthChange(false);
      if (signal.aborted) {
        return;
      }
      if (isResponseErrorWithStatus(error, 401)) {
        handlers.onError?.(error);
        return;
      }
      if (isResponseErrorWithCode(error, "DEVICE_APPROVAL_REQUIRED")) {
        retryDelayMs = DEVICE_APPROVAL_RETRY_MS;
      } else {
        retryDelayMs = Math.min(retryDelayMs * 2, 5_000);
      }
      if (!isResponseErrorWithCode(error, "DEVICE_APPROVAL_REQUIRED")) {
        console.error("[web-host] update stream failed", error);
      }
    }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, retryDelayMs);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timer);
          resolve();
        },
        { once: true },
      );
    });
  }
}

async function responseError(response: Response): Promise<Error> {
  if (response.status === 401) {
    clearWebHostToken();
  }
  const text = await response.text();
  try {
    const parsed = JSON.parse(text) as { error?: string; code?: string };
    const error = new Error(parsed.error ?? text) as Error & {
      code?: string;
      status?: number;
    };
    error.code = parsed.code;
    error.status = response.status;
    return error;
  } catch {
    const error = new Error(text) as Error & { status?: number };
    error.status = response.status;
    return error;
  }
}

function isResponseErrorWithStatus(error: unknown, status: number): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status?: unknown }).status === status
  );
}

function isResponseErrorWithCode(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}
