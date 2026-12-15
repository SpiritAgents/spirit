import type { RemoteDesktopRuntime } from "@spiritagent/sessions/host/remote-runtime";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import type { SessionRegistry } from "@spiritagent/sessions/host/session-registry";
import type { DesktopToolExecutor } from "@spiritagent/sessions/host/tool-executor";

import { AutomationsTasksController } from "./automations-tasks-controller.js";
import { BootstrapController } from "./bootstrap-controller.js";
import { ConversationController } from "./conversation-controller.js";
import { ExtensionUiTabsController } from "./extension-ui-tabs-controller.js";
import { ExtensionsMcpController } from "./extensions-mcp-controller.js";
import { GitWorkspaceController } from "./git-workspace-controller.js";
import { ProvidersConfigController } from "./providers-config-controller.js";
import { RemoteControlController } from "./remote-control-controller.js";
import { RuntimeController } from "./runtime-controller.js";
import type { HostState, WorkbenchServiceContext } from "./service-context.js";
import { SessionsController } from "./sessions-controller.js";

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
  requireToolExecutor(): DesktopToolExecutor;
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
  readonly extensionUiTabs: ExtensionUiTabsController;
  readonly gitWorkspace: GitWorkspaceController;
  readonly automationsTasks: AutomationsTasksController;
  readonly remoteControl: RemoteControlController;
}

/**
 * Instantiates and wires the cohesive domain controllers backing `DesktopHostService`.
 */
export function createWorkbenchControllers(core: WorkbenchHostCore): WorkbenchControllers {
  const controllers = {} as {
    bootstrap: BootstrapController;
    runtime: RuntimeController;
    sessions: SessionsController;
    conversation: ConversationController;
    providers: ProvidersConfigController;
    extensionsMcp: ExtensionsMcpController;
    extensionUiTabs: ExtensionUiTabsController;
    gitWorkspace: GitWorkspaceController;
    automationsTasks: AutomationsTasksController;
    remoteControl: RemoteControlController;
  };

  const ctx: WorkbenchServiceContext = {
    ...core,
    ensureInitialized: (workspaceRootOverride, options) =>
      controllers.bootstrap.ensureInitialized(workspaceRootOverride, options),
    runtime: {
      refreshRuntime: (options) => controllers.runtime.refreshRuntime(options),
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
      syncPlanStateForBundle: (bundle) => controllers.runtime.syncPlanStateForBundle(bundle),
      runSessionStartForBundle: (bundle, source) =>
        controllers.runtime.runSessionStartForBundle(bundle, source),
      runSessionEndForBundle: (bundle, reason) =>
        controllers.runtime.runSessionEndForBundle(bundle, reason),
      scheduleSessionStartForBundle: (bundle, source) =>
        controllers.runtime.scheduleSessionStartForBundle(bundle, source),
      orchestrationFor: (bundle) => controllers.runtime.orchestrationFor(bundle),
      activeOrchestration: () => controllers.runtime.activeOrchestration(),
      deleteBundleOrchestration: (bundle) => controllers.runtime.deleteBundleOrchestration(bundle),
      desktopMessages: () => controllers.runtime.desktopMessages(),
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
      markAssistantMessageContinuable: (content) =>
        controllers.runtime.markAssistantMessageContinuable(content),
      latestContinuableAssistantMessage: () =>
        controllers.runtime.latestContinuableAssistantMessage(),
      markLatestRenderableAssistantMessageContinuableInCurrentTurn: () =>
        controllers.runtime.markLatestRenderableAssistantMessageContinuableInCurrentTurn(),
      markInterruptedToolsInCurrentTurn: () =>
        controllers.runtime.markInterruptedToolsInCurrentTurn(),
      insertUserApprovalReplyMessage: (content, pendingToolCallId) =>
        controllers.runtime.insertUserApprovalReplyMessage(content, pendingToolCallId),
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
      clearSubagentViewerTarget: () => controllers.runtime.clearSubagentViewerTarget(),
      buildSnapshot: () => controllers.runtime.buildSnapshot(),
      buildSnapshotProjectedForBundle: (bundle) =>
        controllers.runtime.buildSnapshotProjectedForBundle(bundle),
      emitLiveSnapshotUpdate: () => controllers.runtime.emitLiveSnapshotUpdate(),
      emitCapabilityTrustSnapshotUpdate: () =>
        controllers.runtime.emitCapabilityTrustSnapshotUpdate(),
      requestThrottledLiveSnapshotEmit: () =>
        controllers.runtime.requestThrottledLiveSnapshotEmit(),
      notifySessionListUpdated: () => controllers.runtime.notifySessionListUpdated(),
      observeSessionActivity: () => controllers.runtime.observeSessionActivity(),
      ensurePumpRunning: () => controllers.runtime.ensurePumpRunning(),
      dreamUpdateListeners: () => controllers.runtime.dreamUpdateListeners(),
      emitDreamUpdate: () => controllers.runtime.emitDreamUpdate(),
    },

    sessions: {
      sessionActivationContext: () => controllers.sessions.sessionActivationContext(),
      paneSessionScopeContext: () => controllers.sessions.paneSessionScopeContext(),
      paneWorkspaceContext: () => controllers.sessions.paneWorkspaceContext(),
      visiblePaneSessionIds: () => controllers.sessions.visiblePaneSessionIds(),
      clearPaneSessionSliceCache: () => controllers.sessions.clearPaneSessionSliceCache(),
      buildPaneSessionsSnapshot: (activeBundle) =>
        controllers.sessions.buildPaneSessionsSnapshot(activeBundle),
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
      reloadAutomationSession: (sessionId) =>
        controllers.sessions.reloadAutomationSession(sessionId),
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
      requestTasksCapabilityTrust: (payload, workspaceRoot) =>
        controllers.conversation.requestTasksCapabilityTrust(payload, workspaceRoot),
      evaluateWorkspaceMcpTrust: () => controllers.conversation.evaluateWorkspaceMcpTrust(),
      applyMcpCapabilityTrustDecision: (waiter, decision) =>
        controllers.conversation.applyMcpCapabilityTrustDecision(waiter, decision),
    },

    providers: {
      providerRevision: () => controllers.providers.providerRevision(),
      callDaemonProviderRpc: (method, params) =>
        controllers.providers.callDaemonProviderRpc(method, params),
      providerListInstances: () => controllers.providers.providerListInstances(),
      providerModelsList: (request) => controllers.providers.providerModelsList(request),
      providerWorktreeGenerateNames: (request) =>
        controllers.providers.providerWorktreeGenerateNames(request),
      resolveModelCapabilities: (ref) => controllers.providers.resolveModelCapabilities(ref),
      resolveCachedContextLength: (ref) => controllers.providers.resolveCachedContextLength(ref),
      hasAttemptedContextUsageCatalog: (ref) =>
        controllers.providers.hasAttemptedContextUsageCatalog(ref),
      refreshContextUsageCatalogForBundle: (bundle, usage, activeModel) =>
        controllers.providers.refreshContextUsageCatalogForBundle(bundle, usage, activeModel),
      clearActiveBundleContextUsage: () => controllers.providers.clearActiveBundleContextUsage(),
      clearCodeCompletionState: (workspaceRoot) =>
        controllers.providers.clearCodeCompletionState(workspaceRoot),
    },

    extensions: {
      callDaemonExtensionRpc: (method, params) =>
        controllers.extensionsMcp.callDaemonExtensionRpc(method, params),
      listInstalledExtensionsMetadata: (locale) =>
        controllers.extensionsMcp.listInstalledExtensionsMetadata(locale),
      extensionCommandContext: () => controllers.extensionsMcp.extensionCommandContext(),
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
      buildClientGitSnapshot: () => controllers.gitWorkspace.buildClientGitSnapshot(),
      refreshGitState: (options) => controllers.gitWorkspace.refreshGitState(options),
      runCoalescedGitRefresh: (options) => controllers.gitWorkspace.runCoalescedGitRefresh(options),
      workspaceContentInvalidationFor: (workspaceRoot) =>
        controllers.gitWorkspace.workspaceContentInvalidationFor(workspaceRoot),
      applyRecordedWorkspaceFileChange: (bundle, change) =>
        controllers.gitWorkspace.applyRecordedWorkspaceFileChange(bundle, change),
      executeWorktreeBootstrapForActiveBundle: (userPrompt) =>
        controllers.gitWorkspace.executeWorktreeBootstrapForActiveBundle(userPrompt),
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

    automationsTasks: {
      dreamCollectorStatus: () => controllers.automationsTasks.dreamCollectorStatus(),
      automationsListCache: () => controllers.automationsTasks.automationsListCache(),
      startDreamCollectorIfNeeded: () => controllers.automationsTasks.startDreamCollectorIfNeeded(),
      startDreamCollectorMonitorIfNeeded: () =>
        controllers.automationsTasks.startDreamCollectorMonitorIfNeeded(),
      startAutomationSchedulerMonitorIfNeeded: () =>
        controllers.automationsTasks.startAutomationSchedulerMonitorIfNeeded(),
      refreshAutomationsListCache: () => controllers.automationsTasks.refreshAutomationsListCache(),
      emitAutomationUpdate: () => controllers.automationsTasks.emitAutomationUpdate(),
      validateAutomationTrigger: (request) =>
        controllers.automationsTasks.validateAutomationTrigger(request),
      updateAutomationTriggerContribution: (request) =>
        controllers.automationsTasks.updateAutomationTriggerContribution(request),
      withAutomationTriggerOverrides: (items) =>
        controllers.automationsTasks.withAutomationTriggerOverrides(items),
      applyAutomationTriggerOverrides: () =>
        controllers.automationsTasks.applyAutomationTriggerOverrides(),
      abortAutomationTriggerPolls: (ownerId) =>
        controllers.automationsTasks.abortAutomationTriggerPolls(ownerId),
      syncTasksWatcher: () => controllers.automationsTasks.syncTasksWatcher(),
      evaluateWorkspaceTasksTrust: (reason) =>
        controllers.automationsTasks.evaluateWorkspaceTasksTrust(reason),
      applyTasksCapabilityTrustDecision: (waiter, decision) =>
        controllers.automationsTasks.applyTasksCapabilityTrustDecision(waiter, decision),
    },

    remoteControl: {
      notifyDaemonWorkspaceMcpTrust: (workspaceRoot, contentHash, decision) =>
        controllers.remoteControl.notifyDaemonWorkspaceMcpTrust(
          workspaceRoot,
          contentHash,
          decision,
        ),
    },
  };

  controllers.runtime = new RuntimeController(ctx);
  controllers.sessions = new SessionsController(ctx);
  controllers.conversation = new ConversationController(ctx);
  controllers.providers = new ProvidersConfigController(ctx);
  controllers.extensionsMcp = new ExtensionsMcpController(ctx);
  controllers.extensionUiTabs = new ExtensionUiTabsController(ctx, {
    resolveExtensionViewFile: (extensionId, viewId) =>
      controllers.extensionsMcp.resolveExtensionViewFile(extensionId, viewId),
    enableWebExtensionHostCapabilities: () =>
      controllers.extensionsMcp.enableWebExtensionHostCapabilities(),
  });
  controllers.gitWorkspace = new GitWorkspaceController(ctx);
  controllers.automationsTasks = new AutomationsTasksController(ctx);
  controllers.remoteControl = new RemoteControlController(ctx);
  controllers.bootstrap = new BootstrapController(ctx, {
    lastRelocalizedExtensionsLocale: () =>
      controllers.extensionsMcp.lastRelocalizedExtensionsLocale(),
  });

  return { ctx, ...controllers };
}
