import type { HostApi } from "../host-api";
import type {
  DesktopAutomationDetail,
  DesktopAutomationListItem,
  DesktopConversationDelta,
  DesktopDreamOverviewItem,
  DesktopExtensionTabEvent,
  DesktopLiveUpdate,
  DesktopMcpServerInspection,
  DesktopSnapshot,
  DesktopWorkspaceToolsSnapshot,
  GitCommitMessageSnapshot,
  GitHistorySnapshot,
  GitWorkingTreeSnapshot,
  HostTextFileStatResult,
  LinkPreviewDocument,
  LocalFileComposerRoute,
  MarketplaceInstallCommandResult,
  MarketplaceSourceCommandResult,
  MarketplaceUpdateCommandResult,
  McpAppCallToolResponse,
  McpAppReadResourceResponse,
  ProviderAuthBeginResponse,
  ProviderAuthCancelResponse,
  ProviderAuthPollResponse,
  ProviderConnectResponse,
  ProviderDisconnectResponse,
  ProviderListCatalogResponse,
  ProviderListInstancesResponse,
  ProviderManualModelsAddResponse,
  ProviderManualModelsRemoveResponse,
  ProviderModelsRefreshResponse,
  ProviderModelsUpdatePreferencesResponse,
  RequestExtensionUiGrantResponse,
  SessionListItem,
  WorkspaceContentSearchResult,
  WorkspaceExplorerListResult,
  WorkspaceFileReferenceIndexSnapshot,
  WorkspaceFileReferenceSuggestionsResponse,
  WorkspaceReadTextFileResult,
  BeginSideChatPaneSessionResponse,
  BeginSplitPaneSessionResponse,
  CodeCompletionResponse,
} from "@spiritagent/api/types";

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

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDesktopConversationDeltaPayload(value: unknown): value is DesktopConversationDelta {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    value.kind === "conversation-delta" &&
    typeof value.sessionId === "string" &&
    typeof value.baseRevision === "number" &&
    Number.isFinite(value.baseRevision) &&
    typeof value.revision === "number" &&
    Number.isFinite(value.revision) &&
    typeof value.fromIndex === "number" &&
    Number.isInteger(value.fromIndex) &&
    typeof value.totalCount === "number" &&
    Number.isInteger(value.totalCount) &&
    Array.isArray(value.tailMessages) &&
    isPlainRecord(value.conversationHead)
  );
}

function isDesktopSnapshotPayload(value: unknown): value is DesktopSnapshot {
  if (!isPlainRecord(value)) {
    return false;
  }
  return (
    typeof value.sessionListRevision === "number" &&
    Number.isFinite(value.sessionListRevision) &&
    isPlainRecord(value.conversation) &&
    Array.isArray(value.conversation.messages) &&
    (value.config === undefined || isPlainRecord(value.config))
  );
}

export function createWebHostApi(): HostApi {
  consumeWebHostQueryToken();
  const baseUrl = DEFAULT_HOST_URL || "";

  type DreamListener = {
    callback: (update: DesktopLiveUpdate) => void;
    onError?: (error: unknown) => void;
  };
  const dreamListeners = new Set<DreamListener>();
  const workspaceToolTabsListeners = new Set<(snapshot: DesktopWorkspaceToolsSnapshot) => void>();
  const extensionTabEventListeners = new Set<(event: DesktopExtensionTabEvent) => void>();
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
    ).finally(() => {
      if (eventStreamController === controller) {
        eventStreamController = undefined;
      }
    });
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

  const rejectDesktopOnlyWorkspaceShellAction = () =>
    Promise.reject(
      new Error("Workspace file shell actions are only available in the Electron desktop app."),
    );

  return {
    kind: "web",
    bootstrap(request) {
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
        if (
          dreamListeners.size > 0 ||
          workspaceToolTabsListeners.size > 0 ||
          extensionTabEventListeners.size > 0
        ) {
          ensureEventStream();
        }
        return snapshot;
      });
    },
    syncLocale(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/locale", request);
    },
    commitChanges(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/commit", request);
    },
    updateConfig(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/config", request);
    },
    providerListCatalog(request) {
      const qs = request?.locale ? `?locale=${encodeURIComponent(request.locale)}` : "";
      return get<ProviderListCatalogResponse>(baseUrl, `/api/providers/catalog${qs}`);
    },
    providerListInstances(request) {
      const qs = request?.locale ? `?locale=${encodeURIComponent(request.locale)}` : "";
      return get<ProviderListInstancesResponse>(baseUrl, `/api/providers/instances${qs}`);
    },
    providerConnect(request) {
      return post<ProviderConnectResponse>(baseUrl, "/api/providers/connect", request);
    },
    providerDisconnect(request) {
      return post<ProviderDisconnectResponse>(baseUrl, "/api/providers/disconnect", request);
    },
    providerModelsRefresh(request) {
      return post<ProviderModelsRefreshResponse>(baseUrl, "/api/providers/models/refresh", request);
    },
    providerManualModelsAdd(request) {
      return post<ProviderManualModelsAddResponse>(
        baseUrl,
        "/api/providers/manual-models/add",
        request,
      );
    },
    providerManualModelsRemove(request) {
      return post<ProviderManualModelsRemoveResponse>(
        baseUrl,
        "/api/providers/manual-models/remove",
        request,
      );
    },
    providerModelsUpdatePreferences(request) {
      return post<ProviderModelsUpdatePreferencesResponse>(
        baseUrl,
        "/api/providers/models/preferences",
        request,
      );
    },
    providerAuthBegin(request) {
      return post<ProviderAuthBeginResponse>(baseUrl, "/api/providers/auth/begin", request);
    },
    providerAuthPoll(request) {
      return post<ProviderAuthPollResponse>(baseUrl, "/api/providers/auth/poll", request);
    },
    providerAuthCancel(request) {
      return post<ProviderAuthCancelResponse>(baseUrl, "/api/providers/auth/cancel", request);
    },
    async openExternalUrl(request) {
      if (typeof window !== "undefined") {
        window.open(request.url, "_blank", "noopener,noreferrer");
      }
    },
    fetchLinkPreview(request) {
      return post<LinkPreviewDocument>(baseUrl, "/api/link-preview", request);
    },
    addMcpServer(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/mcps", request);
    },
    deleteMcpServer(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/mcps/remove", request);
    },
    saveHookEntry(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/hooks", request);
    },
    deleteHookEntry(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/hooks/remove", request);
    },
    inspectMcpServer(name) {
      return post<DesktopMcpServerInspection>(baseUrl, "/api/mcps/inspect", { name });
    },
    mcpAppReadResource(request) {
      return post<McpAppReadResourceResponse>(baseUrl, "/api/mcp-apps/read-resource", request);
    },
    mcpAppCallTool(request) {
      return post<McpAppCallToolResponse>(baseUrl, "/api/mcp-apps/call-tool", request);
    },
    mcpAppUpdateModelContext(request) {
      return post<{ ok: true }>(baseUrl, "/api/mcp-apps/update-model-context", request);
    },
    importExtension(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions", request);
    },
    installBuiltInExtension(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/install-built-in", request);
    },
    addMarketplaceSource(request) {
      return post<MarketplaceSourceCommandResult>(baseUrl, "/api/marketplaces/add", request);
    },
    removeMarketplaceSource(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/marketplaces/remove", request);
    },
    installMarketplaceExtension(request) {
      return post<MarketplaceInstallCommandResult>(baseUrl, "/api/extensions/install", request);
    },
    updateExtension(request) {
      return post<MarketplaceUpdateCommandResult>(baseUrl, "/api/extensions/update", request);
    },
    deleteExtension(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/remove", request);
    },
    setExtensionEnabled(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/enabled", request);
    },
    invokeExtensionAction(request) {
      return post<unknown>(baseUrl, "/api/extensions/action", request);
    },
    updateExtensionSettings(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/settings", request);
    },
    createRule(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/rules", request);
    },
    createSkill(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/skills", request);
    },
    deleteRule(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/rules/remove", request);
    },
    deleteSkill(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/skills/remove", request);
    },
    submitGitChip(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/chip", request);
    },
    submitStartImplementing() {
      return post<DesktopSnapshot>(baseUrl, "/api/start-implementing");
    },
    compactHistory(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/compact", withWebViewingSessionId(request ?? {}));
    },
    submitUserTurn(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/submit", withWebViewingSessionId(request)).then(
        (snapshot) => {
          rememberWebViewingSessionAfterSubmit(request, snapshot);
          return snapshot;
        },
      );
    },
    setLoopEnabled(enabled, sessionId) {
      return post<DesktopSnapshot>(
        baseUrl,
        "/api/loop",
        withWebViewingSessionId({ enabled, ...(sessionId ? { sessionId } : {}) }),
      );
    },
    setApprovalLevel(approvalLevel, sessionId) {
      return post<DesktopSnapshot>(
        baseUrl,
        "/api/approval",
        withWebViewingSessionId({ approvalLevel, ...(sessionId ? { sessionId } : {}) }),
      );
    },
    setPendingGitBranch(branch) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/pending-branch", { branch });
    },
    setWorkLocation(workLocation) {
      return post<DesktopSnapshot>(baseUrl, "/api/git/work-location", { workLocation });
    },
    checkoutGitBranch(request) {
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
    readGitHistory(request = {}) {
      return post<GitHistorySnapshot>(baseUrl, "/api/git/history", request);
    },
    readGitCommitMessage(request) {
      return post<GitCommitMessageSnapshot>(baseUrl, "/api/git/commit-message", request);
    },
    abortConversation(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/abort", request ?? {});
    },
    abortShell(toolCallId) {
      return post<DesktopSnapshot>(baseUrl, "/api/abort-shell-command", { toolCallId });
    },
    moveToBackground(toolCallId) {
      return post<DesktopSnapshot>(baseUrl, "/api/background", { toolCallId });
    },
    continueAssistantCompletion(messageId) {
      return post<DesktopSnapshot>(baseUrl, "/api/continue", { messageId });
    },
    rewindAndSubmitMessage(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/rewind-submit", request);
    },
    forkSession(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/fork-session", withWebViewingSessionId(request));
    },
    reorderQueuedUserTurn(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/queue/reorder", request);
    },
    sendQueuedUserTurnNow(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/queue/send-now", request);
    },
    removeQueuedUserTurn(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/queue/remove", request);
    },
    poll(request) {
      const body = withWebViewingSessionId(request ?? {});
      return post<DesktopSnapshot>(baseUrl, "/api/poll", body);
    },
    setSubagentViewerTarget(parentToolCallId) {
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
      return get<DesktopAutomationListItem[]>(baseUrl, "/api/automations");
    },
    getAutomation(automationId) {
      return get<DesktopAutomationDetail | null>(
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
    replyPendingQuestions(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/questions", request);
    },
    replyWorkspaceCapabilityTrust(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/workspace-capability-trust", request);
    },
    resolveExtensionUi(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extension-ui", request);
    },
    requestExtensionUiGrant(request) {
      return post<RequestExtensionUiGrantResponse>(baseUrl, "/api/extensions/ui-grant", request);
    },
    replyExtensionHostRequest(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/extensions/host-reply", request);
    },
    getWorkspaceToolTabs() {
      return get<DesktopWorkspaceToolsSnapshot>(baseUrl, "/api/workspace/tool-tabs");
    },
    syncWorkspaceToolTabs(request) {
      return post<DesktopWorkspaceToolsSnapshot>(baseUrl, "/api/workspace/tool-tabs", request);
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
    openSession(sessionId) {
      return post<DesktopSnapshot>(
        baseUrl,
        "/api/sessions/open",
        withWebClientHost({ sessionId, activate: false }),
      );
    },
    beginSplitPaneSession(request) {
      return post<BeginSplitPaneSessionResponse>(baseUrl, "/api/sessions/split/begin", request);
    },
    beginSideChatPaneSession(request) {
      return post<BeginSideChatPaneSessionResponse>(
        baseUrl,
        "/api/sessions/side-chat/begin",
        request,
      );
    },
    forkSessionIntoSideChat(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/side-chat/fork", request);
    },
    setVisiblePaneSessions(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/visible", request);
    },
    syncSplitPaneSessions(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/sync", request);
    },
    focusPaneSession(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/focus", request);
    },
    closeSplitPaneSession(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/close", request);
    },
    switchPaneWorkspace(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/workspace", request);
    },
    switchPaneModel(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/model", request);
    },
    setPanePendingGitBranch(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/pending-branch", request);
    },
    setPaneWorkLocation(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/work-location", request);
    },
    checkoutPaneGitBranch(request) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/split/checkout-branch", request);
    },
    deleteSession(sessionId) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/delete", { sessionId });
    },
    renameSession(sessionId, displayName) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/rename", { sessionId, displayName });
    },
    setSessionPinned(sessionId, pinned) {
      return post<DesktopSnapshot>(baseUrl, "/api/sessions/pin", { sessionId, pinned });
    },
    listWorkspaceFileReferenceSuggestions(request) {
      return post<WorkspaceFileReferenceSuggestionsResponse>(
        baseUrl,
        "/api/workspace/file-reference-suggestions",
        request,
      );
    },
    requestCodeCompletion(request) {
      return post<CodeCompletionResponse>(
        baseUrl,
        "/api/workspace/code-completion/request",
        request,
      );
    },
    abortCodeCompletion() {
      return post<void>(baseUrl, "/api/workspace/code-completion/abort");
    },
    recordCodeCompletionFileState(request) {
      return post<void>(baseUrl, "/api/workspace/code-completion/record-file-state", request);
    },
    primeWorkspaceFileReferenceIndex() {
      return post<void>(baseUrl, "/api/workspace/file-reference-index/prime");
    },
    getWorkspaceFileReferenceIndex() {
      return post<WorkspaceFileReferenceIndexSnapshot>(
        baseUrl,
        "/api/workspace/file-reference-index",
      );
    },
    listWorkspaceExplorerChildren(relativePath) {
      return post<WorkspaceExplorerListResult>(baseUrl, "/api/workspace/explorer", {
        relativePath,
      });
    },
    readWorkspaceTextFile(relativePath, options) {
      return post<WorkspaceReadTextFileResult>(baseUrl, "/api/workspace/file", {
        relativePath,
        ...(options?.optional ? { optional: true } : {}),
      });
    },
    searchWorkspaceContent(request) {
      return post<WorkspaceContentSearchResult>(baseUrl, "/api/workspace/search", request);
    },
    writeWorkspaceTextFile(request) {
      return post<void>(baseUrl, "/api/workspace/file/write", request);
    },
    revealWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    renameWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    createWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    moveWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    trashWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    forceDeleteWorkspaceEntry: rejectDesktopOnlyWorkspaceShellAction,
    readHostTextFile(absolutePath) {
      return post<WorkspaceReadTextFileResult>(baseUrl, "/api/host/file", { absolutePath });
    },
    writeHostTextFile(request) {
      return post<void>(baseUrl, "/api/host/file/write", request);
    },
    statHostTextFile(absolutePath) {
      return post<HostTextFileStatResult>(baseUrl, "/api/host/file/stat", { absolutePath });
    },
    classifyLocalFileComposerRoute(absolutePath) {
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
  } satisfies HostApi;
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

export function extractWebHostPairingToken(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith("?")) {
    try {
      const parsed = new URL(
        trimmed.startsWith("?") ? `http://localhost/${trimmed}` : trimmed,
        typeof window !== "undefined" ? window.location.href : "http://localhost/",
      );
      return parsed.searchParams.get("token")?.trim() || null;
    } catch {
      return null;
    }
  }
  if (trimmed.includes("token=")) {
    const queryPart = trimmed.includes("?") ? trimmed.slice(trimmed.indexOf("?") + 1) : trimmed;
    const hashIndex = queryPart.indexOf("#");
    const params = new URLSearchParams(hashIndex >= 0 ? queryPart.slice(0, hashIndex) : queryPart);
    return params.get("token")?.trim() || null;
  }
  return /\s/.test(trimmed) ? null : trimmed;
}

export function applyWebHostPairingToken(rawInput: string): boolean {
  const token = extractWebHostPairingToken(rawInput);
  if (!token) {
    return false;
  }
  storeWebHostToken(token);
  return true;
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
    onLiveUpdate: (update: DesktopLiveUpdate) => void;
    hasSnapshotListeners: () => boolean;
    onStreamHealthChange: (healthy: boolean) => void;
    onWorkspaceToolTabs: (
      windowId: string | undefined,
      snapshot: DesktopWorkspaceToolsSnapshot,
    ) => void;
    onExtensionTabEvent: (event: DesktopExtensionTabEvent) => void;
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
                parsed.snapshot as DesktopWorkspaceToolsSnapshot,
              );
              continue;
            }
            if (parsed.kind === "extension-tab-event" && parsed.event) {
              handlers.onExtensionTabEvent(parsed.event as DesktopExtensionTabEvent);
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
              if (!isDesktopConversationDeltaPayload(parsed)) {
                scheduleFullResync(true);
                continue;
              }
              const delta = parsed;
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
              parsed.kind === "full" && isDesktopSnapshotPayload(parsed.snapshot)
                ? parsed.snapshot
                : isDesktopSnapshotPayload(parsed)
                  ? parsed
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
