import type { RemoteDesktopRuntime } from "@spiritagent/sessions/host/remote-runtime";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import type { SessionRegistry } from "@spiritagent/sessions/host/session-registry";
import type { DesktopToolExecutor } from "@spiritagent/sessions/host/tool-executor";

import { DreamsController } from "./dreams-controller.js";
import { BootstrapController } from "./bootstrap-controller.js";
import { ConversationController } from "./conversation-controller.js";
import { ExtensionUiTabsController } from "./extension-ui-tabs-controller.js";
import { ExtensionsMcpController } from "./extensions-mcp-controller.js";
import { GitWorkspaceController } from "./git-workspace-controller.js";
import { PagesController } from "./pages-controller.js";
import { ProvidersConfigController } from "./providers-config-controller.js";
import { RemoteControlController } from "./remote-control-controller.js";
import { RuntimeController } from "./runtime-controller.js";
import type { HostState, WorkbenchServiceContext } from "./service-context.js";
import { SessionsController } from "./sessions-controller.js";
import { WorkspaceCapabilitiesController } from "./workspace-capabilities-controller.js";

export interface WorkbenchHostCore {
  readonly sessionRegistry: SessionRegistry;
  state(): HostState | undefined;
  requireState(): HostState;
  setState(next: HostState): void;
  initialized(): boolean;
  setInitialized(next: boolean): void;
  lastRuntimeError(): string;
  setLastRuntimeError(error: string): void;
  activeApiKeyConfigured(): boolean;
  setActiveApiKeyConfigured(configured: boolean): void;
  toolExecutor(): DesktopToolExecutor | undefined;
  setToolExecutor(executor: DesktopToolExecutor | undefined): void;
  activeBundle(): SessionBundle;
  activeRuntime(): RemoteDesktopRuntime | undefined;
  requireRuntime(): RemoteDesktopRuntime;
  isActiveRuntimeBusy(): boolean;
  runSerialized<T>(work: () => Promise<T>, label?: string): Promise<T>;
}

export interface WorkbenchControllers {
  readonly ctx: WorkbenchServiceContext;
  readonly bootstrap: BootstrapController;
  readonly runtime: RuntimeController;
  readonly sessions: SessionsController;
  readonly conversation: ConversationController;
  readonly providers: ProvidersConfigController;
  readonly extensionsMcp: ExtensionsMcpController;
  readonly workspaceCapabilities: WorkspaceCapabilitiesController;
  readonly extensionUiTabs: ExtensionUiTabsController;
  readonly gitWorkspace: GitWorkspaceController;
  readonly dreams: DreamsController;
  readonly remoteControl: RemoteControlController;
  readonly pages: PagesController;
}

export function createWorkbenchControllers(core: WorkbenchHostCore): WorkbenchControllers {
  const controllers = {} as {
    bootstrap: BootstrapController;
    runtime: RuntimeController;
    sessions: SessionsController;
    conversation: ConversationController;
    providers: ProvidersConfigController;
    extensionsMcp: ExtensionsMcpController;
    workspaceCapabilities: WorkspaceCapabilitiesController;
    extensionUiTabs: ExtensionUiTabsController;
    gitWorkspace: GitWorkspaceController;
    dreams: DreamsController;
    remoteControl: RemoteControlController;
    pages: PagesController;
  };

  const ctx: WorkbenchServiceContext = {
    ...core,
    ensureInitialized: (workspaceRootOverride, options) =>
      controllers.bootstrap.ensureInitialized(workspaceRootOverride, options),
    runtime: {
      refreshRuntime: (options, bundle) => controllers.runtime.refreshRuntime(options, bundle),
      prepareTurn: (bundle) => controllers.runtime.prepareTurn(bundle),
      refreshActiveModelTransportConfig: () =>
        controllers.runtime.refreshActiveModelTransportConfig(),
      refreshRuntimeForBundle: (bundle, options) =>
        controllers.runtime.refreshRuntimeForBundle(bundle, options),
      flushDeferredRuntimeRefreshIfIdle: (bundle) =>
        controllers.runtime.flushDeferredRuntimeRefreshIfIdle(bundle),
      ensureToolExecutor: (bundle, options) =>
        controllers.runtime.ensureToolExecutor(bundle, options),
      invalidateToolExecutors: () => controllers.runtime.invalidateToolExecutors(),
      refreshLspSnapshot: () => controllers.runtime.refreshLspSnapshot(),
      disposeAllLspServices: () => controllers.runtime.disposeAllLspServices(),
      applyWebToolExposureToRuntimes: (exposure) =>
        controllers.runtime.applyWebToolExposureToRuntimes(exposure),
      refreshHostMetadata: () => controllers.runtime.refreshHostMetadata(),
      workspaceMetadata: (workspace) => controllers.runtime.workspaceMetadata(workspace),
      hasWorkspaceMetadata: (workspace) => controllers.runtime.hasWorkspaceMetadata(workspace),
      loadWorkspaceMetadata: (workspace) => controllers.runtime.loadWorkspaceMetadata(workspace),
      keepWorkspaceForSessions: () => controllers.runtime.keepWorkspaceForSessions(),
      reloadConfig: () => controllers.runtime.reloadConfig(),
      refreshAllWorkspaceMetadata: () => controllers.runtime.refreshAllWorkspaceMetadata(),
      runSessionStartForBundle: (bundle, source) =>
        controllers.runtime.runSessionStartForBundle(bundle, source),
      runSessionEndForBundle: (bundle, reason) =>
        controllers.runtime.runSessionEndForBundle(bundle, reason),
      scheduleSessionStartForBundle: (bundle, source) =>
        controllers.runtime.scheduleSessionStartForBundle(bundle, source),
      orchestrationFor: (bundle) => controllers.runtime.orchestrationFor(bundle),
      activeOrchestration: () => controllers.runtime.activeOrchestration(),
      deleteBundleOrchestration: (bundle) => controllers.runtime.deleteBundleOrchestration(bundle),
      desktopMessages: (bundle) => controllers.runtime.desktopMessages(bundle),
      createMessageTimelineFromMessages: (messages, timelineSnapshot) =>
        controllers.runtime.createMessageTimelineFromMessages(messages, timelineSnapshot),
      rebuildMessageTimelineFromMessages: (bundle) =>
        controllers.runtime.rebuildMessageTimelineFromMessages(bundle),
      takeNextTimelineAssistantSegmentKind: (bundle) =>
        controllers.runtime.takeNextTimelineAssistantSegmentKind(bundle),
      allocateMessageId: (bundle) => controllers.runtime.allocateMessageId(bundle),
      resetStreamingPlacementState: (full, bundle) =>
        controllers.runtime.resetStreamingPlacementState(full, bundle),
      clearAssistantContinuationMarkers: (bundle) =>
        controllers.runtime.clearAssistantContinuationMarkers(bundle),
      markAssistantMessageContinuable: (content, bundle) =>
        controllers.runtime.markAssistantMessageContinuable(content, bundle),
      latestContinuableAssistantMessage: (bundle) =>
        controllers.runtime.latestContinuableAssistantMessage(bundle),
      markLatestRenderableAssistantMessageContinuableInCurrentTurn: (bundle) =>
        controllers.runtime.markLatestRenderableAssistantMessageContinuableInCurrentTurn(bundle),
      markInterruptedToolsInCurrentTurn: (bundle) =>
        controllers.runtime.markInterruptedToolsInCurrentTurn(bundle),
      insertUserApprovalReplyMessage: (content, pendingToolCallId, bundle) =>
        controllers.runtime.insertUserApprovalReplyMessage(content, pendingToolCallId, bundle),
      syncSubagentToolStreamingOutput: (bundle) =>
        controllers.runtime.syncSubagentToolStreamingOutput(bundle),
      refreshArchiveFromRuntime: (bundle) => controllers.runtime.refreshArchiveFromRuntime(bundle),
      applyRewindResult: (bundle, result) => controllers.runtime.applyRewindResult(bundle, result),
      persistCurrentSessionIfNeeded: (bundle) =>
        controllers.runtime.persistCurrentSessionIfNeeded(bundle),
      persistSessionBundle: (bundle) => controllers.runtime.persistSessionBundle(bundle),
      prepareNewSessionBundle: (bundle) => controllers.runtime.prepareNewSessionBundle(bundle),
      refreshTodoSnapshotForBundle: (bundle) =>
        controllers.runtime.refreshTodoSnapshotForBundle(bundle),
      projectRemoteUserTurn: (bundle, input) =>
        controllers.runtime.projectRemoteUserTurn(bundle, input),
      applyRemoteSessionTitle: (sessionId, title) =>
        controllers.runtime.applyRemoteSessionTitle(sessionId, title),
      buildSnapshot: () => controllers.runtime.buildSnapshot(),
      buildViewSnapshot: (view, build) => controllers.runtime.buildViewSnapshot(view, build),
      beginSnapshotBuild: () => controllers.runtime.beginSnapshotBuild(),
      prepareSubagentViewer: (bundle, parentToolCallId) =>
        controllers.runtime.prepareSubagentViewer(bundle, parentToolCallId),
      emitLiveSnapshotUpdate: () => controllers.runtime.emitLiveSnapshotUpdate(),
      requestThrottledLiveSnapshotEmit: () =>
        controllers.runtime.requestThrottledLiveSnapshotEmit(),
      notifySessionListUpdated: () => controllers.runtime.notifySessionListUpdated(),
      observeSessionActivity: () => controllers.runtime.observeSessionActivity(),
      ensurePumpRunning: () => controllers.runtime.ensurePumpRunning(),
      retryRefusedRuntimeRefreshes: () => controllers.runtime.retryRefusedRuntimeRefreshes(),
      dreamUpdateListeners: () => controllers.runtime.dreamUpdateListeners(),
      emitDreamUpdate: () => controllers.runtime.emitDreamUpdate(),
    },

    sessions: {
      sessionActivationContext: () => controllers.sessions.sessionActivationContext(),
      paneWorkspaceContext: () => controllers.sessions.paneWorkspaceContext(),
      visiblePaneSessionIds: () => controllers.sessions.visiblePaneSessionIds(),
      protectViewedSessions: () => controllers.sessions.protectViewedSessions(),
      clearPaneSessionSliceCache: () => controllers.sessions.clearPaneSessionSliceCache(),
      buildPaneSessionsSnapshot: (activeBundle, paneSessionIds) =>
        controllers.sessions.buildPaneSessionsSnapshot(activeBundle, paneSessionIds),
      ensureVisiblePaneScopedGit: () => controllers.sessions.ensureVisiblePaneScopedGit(),
      adoptActiveModelForForeground: (modelRef) =>
        controllers.sessions.adoptActiveModelForForeground(modelRef),
      syncHostActiveModelToActiveBundle: (bundle) =>
        controllers.sessions.syncHostActiveModelToActiveBundle(bundle),
      isBundleConversationBusy: (bundle) => controllers.sessions.isBundleConversationBusy(bundle),
      findEphemeralSession: (sessionId) => controllers.sessions.findEphemeralSession(sessionId),
      runtimeActivationSignature: (bundle) =>
        controllers.sessions.runtimeActivationSignature(bundle),
      openSession: (sessionId) => controllers.sessions.openSession(sessionId),
      listSessions: () => controllers.sessions.listSessions(),
      reloadBackgroundSession: (sessionId) =>
        controllers.sessions.reloadBackgroundSession(sessionId),
    },

    conversation: {
      sessionTurnContext: () => controllers.conversation.sessionTurnContext(),
      worktreeBootstrapHost: () => controllers.conversation.worktreeBootstrapHost(),
      submitUserTurnAfterInitialized: (text, options) =>
        controllers.conversation.submitUserTurnAfterInitialized(text, options),
      tickSession: (bundle, options) => controllers.conversation.tickSession(bundle, options),
      enqueueRemoteWorkspaceCapabilityTrust: (requestId, request, runtime) =>
        controllers.conversation.enqueueRemoteWorkspaceCapabilityTrust(requestId, request, runtime),
      pendingWorkspaceCapabilityTrust: () =>
        controllers.conversation.pendingWorkspaceCapabilityTrust(),
    },

    providers: {
      providerRevision: () => controllers.providers.providerRevision(),
      isModelReadyForSnapshot: (ref) => controllers.providers.isModelReadyForSnapshot(ref),
      callDaemonProviderRpc: (method, params) =>
        controllers.providers.callDaemonProviderRpc(method, params),
      providerListInstances: () => controllers.providers.providerListInstances(),
      invalidateProviderInstancesCache: () =>
        controllers.providers.invalidateProviderInstancesCache(),
      providerModelsList: (request) => controllers.providers.providerModelsList(request),
      resolveCachedContextLength: (ref) => controllers.providers.resolveCachedContextLength(ref),
      hasAttemptedContextUsageCatalog: (ref) =>
        controllers.providers.hasAttemptedContextUsageCatalog(ref),
      refreshContextUsageCatalogForBundle: (bundle, usage, activeModel) =>
        controllers.providers.refreshContextUsageCatalogForBundle(bundle, usage, activeModel),
      clearActiveBundleContextUsage: () => controllers.providers.clearActiveBundleContextUsage(),
    },

    extensions: {
      callDaemonExtensionRpc: (method, params) =>
        controllers.extensionsMcp.callDaemonExtensionRpc(method, params),
      listInstalledExtensionsMetadata: (locale) =>
        controllers.extensionsMcp.listInstalledExtensionsMetadata(locale),
      extensionCommandContext: (scope) => controllers.extensionsMcp.extensionCommandContext(scope),
      refreshExtensionsList: (options) => controllers.extensionsMcp.refreshExtensionsList(options),
      relocalizeExtensionsForLocale: () =>
        controllers.extensionsMcp.relocalizeExtensionsForLocale(),
      projectExtensionsForLocale: (locale) =>
        controllers.extensionsMcp.projectExtensionsForLocale(locale),
      collectExtensionSystemPrompts: () =>
        controllers.extensionsMcp.collectExtensionSystemPrompts(),
      refreshRuntimeAfterExtensionMutation: () =>
        controllers.extensionsMcp.refreshRuntimeAfterExtensionMutation(),
      refreshSharedMcpConfigAfterExtensionMutation: () =>
        controllers.extensionsMcp.refreshSharedMcpConfigAfterExtensionMutation(),
      invalidateExtensionWarmup: () => controllers.extensionsMcp.invalidateExtensionWarmup(),
      scheduleExtensionWarmup: (trigger) =>
        controllers.extensionsMcp.scheduleExtensionWarmup(trigger),
      notifyWorkspaceStartup: (workspaceRoot) =>
        controllers.extensionsMcp.notifyWorkspaceStartup(workspaceRoot),
      extensionsLoading: () => controllers.extensionsMcp.extensionsLoading(),
      dispatchExtensionEvent: (event, options) =>
        controllers.extensionsMcp.dispatchExtensionEvent(event, options),
      sharedMcpServiceForWorkspace: (workspaceRoot, workspaceBinding) =>
        controllers.extensionsMcp.sharedMcpServiceForWorkspace(workspaceRoot, workspaceBinding),
      mcpServiceMap: () => controllers.extensionsMcp.mcpServiceMap(),
      mcpAppSandboxUrl: () => controllers.extensionsMcp.mcpAppSandboxUrl(),
      flushPendingMcpAppContexts: (bundle, runtime) =>
        controllers.extensionsMcp.flushPendingMcpAppContexts(bundle, runtime),
      listMcpServersCached: (workspaceRoot, workspaceBinding) =>
        controllers.extensionsMcp.listMcpServersCached(workspaceRoot, workspaceBinding),
      listHooksCached: (workspaceRoot, workspaceBinding) =>
        controllers.extensionsMcp.listHooksCached(workspaceRoot, workspaceBinding),
      invalidateConfigListCaches: () => controllers.extensionsMcp.invalidateConfigListCaches(),
      openLocalExtensionUi: (request) => controllers.extensionUiTabs.openLocalExtensionUi(request),
      handleRemoteExtensionUiRequested: (request, runtime) =>
        controllers.extensionUiTabs.handleRemoteExtensionUiRequested(request, runtime),
      pendingExtensionUi: () => controllers.extensionUiTabs.pendingExtensionUi(),
      pendingExtensionHostRequests: () =>
        controllers.extensionUiTabs.pendingExtensionHostRequests(),
      reconcileWorkspaceToolTabs: (extensions) =>
        controllers.extensionUiTabs.reconcileWorkspaceToolTabs(extensions),
      prepareWorkspaceToolTabsRestore: () =>
        controllers.extensionUiTabs.prepareWorkspaceToolTabsRestore(),
    },

    gitWorkspace: {
      workspaceGitCommandContext: () => controllers.gitWorkspace.workspaceGitCommandContext(),
      clientGitSnapshot: (bundle, git) => controllers.gitWorkspace.clientGitSnapshot(bundle, git),
      refreshGitState: (options, scope) => controllers.gitWorkspace.refreshGitState(options, scope),
      runCoalescedGitRefresh: (options, scope) =>
        controllers.gitWorkspace.runCoalescedGitRefresh(options, scope),
      workspaceContentInvalidationFor: (workspaceRoot) =>
        controllers.gitWorkspace.workspaceContentInvalidationFor(workspaceRoot),
      applyRecordedWorkspaceFileChange: (change, bundle) =>
        controllers.gitWorkspace.applyRecordedWorkspaceFileChange(change, bundle),
      executeWorktreeBootstrap: (bundle, userPrompt) =>
        controllers.gitWorkspace.executeWorktreeBootstrap(bundle, userPrompt),
      syncHostWorkspaceRootToActiveBundle: (bundle) =>
        controllers.gitWorkspace.syncHostWorkspaceRootToActiveBundle(bundle),
      adoptWorkspaceRootForActiveBundle: (workspaceRoot, options) =>
        controllers.gitWorkspace.adoptWorkspaceRootForActiveBundle(workspaceRoot, options),
      adoptNoWorkspaceBindingForActiveBundle: (options) =>
        controllers.gitWorkspace.adoptNoWorkspaceBindingForActiveBundle(options),
      listAvailableWorkspaces: () => controllers.gitWorkspace.listAvailableWorkspaces(),
      rememberWorkspaceInDaemon: (workspaceRoot) =>
        controllers.gitWorkspace.rememberWorkspaceInDaemon(workspaceRoot),
      forgetWorkspaceInDaemon: (workspaceRoot) =>
        controllers.gitWorkspace.forgetWorkspaceInDaemon(workspaceRoot),
    },

    pages: {
      emit: () => controllers.pages.emit(),
      viewedSessionIds: () => controllers.pages.viewedSessionIds(),
      sessionIdForWindow: (windowId) => controllers.pages.sessionIdForWindow(windowId),
      latestWindowId: () => controllers.pages.latestWindowId(),
    },

    dreams: {
      dreamCollectorStatus: () => controllers.dreams.dreamCollectorStatus(),
      startDreamCollectorIfNeeded: () => controllers.dreams.startDreamCollectorIfNeeded(),
      startDreamCollectorMonitorIfNeeded: () =>
        controllers.dreams.startDreamCollectorMonitorIfNeeded(),
    },
  };

  controllers.runtime = new RuntimeController(ctx);
  controllers.sessions = new SessionsController(ctx);
  controllers.conversation = new ConversationController(ctx);
  controllers.providers = new ProvidersConfigController(ctx);
  controllers.extensionsMcp = new ExtensionsMcpController(ctx);
  controllers.workspaceCapabilities = new WorkspaceCapabilitiesController(ctx);
  controllers.extensionUiTabs = new ExtensionUiTabsController(ctx, {
    resolveExtensionUiAsset: (request) =>
      controllers.extensionsMcp.resolveExtensionUiAsset(request),
    enableWebExtensionHostCapabilities: () =>
      controllers.extensionsMcp.enableWebExtensionHostCapabilities(),
  });
  controllers.gitWorkspace = new GitWorkspaceController(ctx);
  controllers.dreams = new DreamsController(ctx);
  controllers.remoteControl = new RemoteControlController(ctx);
  controllers.bootstrap = new BootstrapController(ctx, {
    lastRelocalizedExtensionsLocale: () =>
      controllers.extensionsMcp.lastRelocalizedExtensionsLocale(),
  });

  controllers.pages = new PagesController(ctx, {
    bootstrap: controllers.bootstrap,
    sessions: controllers.sessions,
  });

  return { ctx, ...controllers };
}
