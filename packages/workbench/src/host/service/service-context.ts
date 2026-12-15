import { lstat, readFile } from "node:fs/promises";

import type {
  ToolAgentExtensionSystemPrompt,
  McpService,
  McpUiOpenRequest,
  McpUiOpenResult,
  PendingWorkspaceFile,
  RuntimeApprovalDecision,
  SessionEndHookInput,
  SessionStartHookInput,
} from "@spiritagent/agent-core";
import type {
  DesktopApprovalDecision,
  DesktopAutomationListItem,
  DesktopDreamCollectorSnapshot,
  DesktopExtensionCssLayer,
  DesktopExtensionListItem,
  DesktopGitSnapshot,
  DesktopMarketplaceCatalogEntry,
  DesktopMarketplaceSource,
  DesktopPendingExtensionHostRequest,
  DesktopPendingExtensionUi,
  DesktopSnapshot,
  DesktopWorkspaceListItem,
  ModelRef,
  PaneSessionSlice,
  PlanSnapshot,
  ProviderListInstancesResponse,
  ProviderModelsListResponse,
  ProviderWorktreeGenerateNamesRequest,
  ProviderWorktreeGenerateNamesResponse,
  WorkspaceContentInvalidation,
} from "@spiritagent/api/types";
import type {
  WorkspaceCapabilityTrustDecision,
  WorkspaceCapabilityTrustRequest,
} from "@spiritagent/api/workspace-trust";
import type {
  HostExtensionEvent,
  HostExtensionInstructionContributions,
} from "@spiritagent/extensions";
import i18n from "@spiritagent/i18n/host";
import type { DesktopConversationSnapshotView } from "@spiritagent/sessions/host/conversation-snapshot";
import type { ExtensionWarmupTrigger } from "@spiritagent/sessions/host/extension-warmup";
import type {
  DesktopMessageTimeline,
  DesktopTimelineSegmentKind,
  DesktopTimelineTurnSnapshot,
} from "@spiritagent/sessions/host/message-timeline";
import type { RemoteDesktopRuntime } from "@spiritagent/sessions/host/remote-runtime";
import type { DesktopRuntimeEventOrchestrator } from "@spiritagent/sessions/host/runtime-event-orchestrator";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import type { SessionRegistry } from "@spiritagent/sessions/host/session-registry";
import type { EphemeralSessionRecord } from "@spiritagent/sessions/host/sessions";
import type {
  DesktopConfigFile,
  DesktopWorkspaceBinding,
  HostMetadataSummary,
} from "@spiritagent/sessions/host/storage";
import type { DesktopToolExecutor } from "@spiritagent/sessions/host/tool-executor";
import type {
  SessionTurnOrchestratorContext,
  SubmitUserTurnAfterInitializedOptions,
} from "@spiritagent/sessions/host/session-turn-orchestrator";
import type { WorktreeBootstrapHostContext } from "@spiritagent/sessions/host/worktree-bootstrap-orchestrator";
import type { PaneSessionScopeHostContext } from "@spiritagent/sessions/host/host-pane-session-scope";
import type { PaneWorkspaceHostContext } from "@spiritagent/sessions/host/host-pane-workspace";
import type { SessionActivationContext } from "@spiritagent/sessions/host/session-activation";
import type { ContextUsageModelProfile } from "@spiritagent/sessions/lib/context-usage";
import type { HostRecordedFileChange } from "@spiritagent/workspace";
import type { listDesktopMcpServersFromDisk } from "@spiritagent/sessions/host/service-mcp";
import type { listDesktopHookListItems } from "@spiritagent/sessions/host/hooks";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import type { SessionRewindResult } from "@spiritagent/api/stored-sessions";

export interface HostState {
  workspaceRoot: string;
  workspaceBinding: DesktopWorkspaceBinding;
  availableWorkspaces: DesktopWorkspaceListItem[];
  config: DesktopConfigFile;
  git: DesktopGitSnapshot;
  metadata: HostMetadataSummary;
  plan: PlanSnapshot;
  extensionsList: DesktopExtensionListItem[];
  marketplaceSources: DesktopMarketplaceSource[];
  marketplaceCatalogs: Record<string, DesktopMarketplaceCatalogEntry[]>;
  marketplaceCatalogAll: DesktopMarketplaceCatalogEntry[];
  marketplaceWarnings: string[];
  extensionCss: DesktopExtensionCssLayer[];
  extensionInstructionContributions: HostExtensionInstructionContributions;
  ephemeralSessions: EphemeralSessionRecord[];
}

export interface EnsureInitializedOptions {
  fastPath?: boolean;
  preserveRecentWorkspaces?: boolean;
  /** Skip global runtime rebuild after workspace switch; caller will activate a session bundle. */
  deferRuntimeRefresh?: boolean;
  /** Skip extension warmup scheduling; caller will schedule after serialized work completes. */
  deferExtensionWarmup?: boolean;
  workspaceBinding?: DesktopWorkspaceBinding;
}

export interface BundleOrchestration {
  runtimeEvents: DesktopRuntimeEventOrchestrator;
  conversationSnapshotView: DesktopConversationSnapshotView;
}

/**
 * Shared state and narrow cross-controller ports owned by `DesktopHostService`.
 * Each controller receives this typed context rather than mutating arbitrary host internals.
 */
export interface WorkbenchServiceContext {
  // Core host state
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

  // Core serialization and initialization
  runSerialized<T>(work: () => Promise<T>, label?: string): Promise<T>;
  ensureInitialized(
    workspaceRootOverride?: string,
    options?: EnsureInitializedOptions,
  ): Promise<void>;

  // Runtime & snapshot operations
  runtime: {
    refreshRuntime(options?: {
      refreshDaemonConfig?: boolean;
      skipPlanSync?: boolean;
    }): Promise<void>;
    refreshActiveModelTransportConfig(): Promise<void>;
    refreshRuntimeForBundle(
      bundle: SessionBundle,
      options?: {
        inferencePreferenceOnly?: boolean;
        refreshDaemonConfig?: boolean;
        skipPlanSync?: boolean;
      },
    ): Promise<void>;
    flushDeferredRuntimeRefreshIfIdle(bundle?: SessionBundle): Promise<void>;
    ensureToolExecutor(
      bundle?: SessionBundle,
      options?: { ensureMcpToolingReady?: boolean },
    ): Promise<DesktopToolExecutor>;
    invalidateToolExecutors(): void;
    refreshLspSnapshot(): Promise<void>;
    disposeAllLspServices(): Promise<void>;
    applyWebToolExposureToRuntimes(exposure: { webFetchEnabled: boolean }): Promise<void>;
    syncPlanStateForBundle(bundle: SessionBundle): Promise<void>;
    runSessionStartForBundle(
      bundle: SessionBundle,
      source: SessionStartHookInput["source"],
    ): Promise<void>;
    runSessionEndForBundle(
      bundle: SessionBundle,
      reason: SessionEndHookInput["reason"],
    ): Promise<void>;
    scheduleSessionStartForBundle(
      bundle: SessionBundle,
      source: SessionStartHookInput["source"],
    ): void;
    orchestrationFor(bundle: SessionBundle): BundleOrchestration;
    activeOrchestration(): BundleOrchestration;
    deleteBundleOrchestration(bundle: SessionBundle): void;
    desktopMessages(): ConversationMessageSnapshot[];
    createMessageTimelineFromMessages(
      messages: ConversationMessageSnapshot[],
      timelineSnapshot?: DesktopTimelineTurnSnapshot[],
    ): DesktopMessageTimeline;
    rebuildMessageTimelineFromMessages(bundle?: SessionBundle): void;
    takeNextTimelineAssistantSegmentKind(bundle: SessionBundle): DesktopTimelineSegmentKind;
    allocateMessageId(bundle?: SessionBundle): number;
    resetStreamingPlacementState(full: boolean, bundle?: SessionBundle): void;
    clearAssistantContinuationMarkers(bundle?: SessionBundle): void;
    markAssistantMessageContinuable(content: string): void;
    latestContinuableAssistantMessage(): ConversationMessageSnapshot | undefined;
    markLatestRenderableAssistantMessageContinuableInCurrentTurn(): void;
    markInterruptedToolsInCurrentTurn(): void;
    insertUserApprovalReplyMessage(content: string, pendingToolCallId?: string): void;
    syncSubagentToolStreamingOutput(bundle: SessionBundle): void;
    refreshArchiveFromRuntime(bundle?: SessionBundle): void;
    applyRewindResult(bundle: SessionBundle, result: SessionRewindResult): void;
    persistCurrentSessionIfNeeded(bundle?: SessionBundle): Promise<void>;
    persistSessionBundle(bundle: SessionBundle): Promise<void>;
    prepareNewSessionBundle(bundle: SessionBundle): Promise<void>;
    refreshTodoSnapshotForBundle(bundle: SessionBundle): Promise<void>;
    projectRemoteUserTurn(
      bundle: SessionBundle,
      input: { text: string; explicitWorkspaceFiles: PendingWorkspaceFile[] },
    ): void;
    applyRemoteSessionTitle(sessionId: string, title: string): void;
    clearSubagentViewerTarget(): void;
    buildSnapshot(): DesktopSnapshot;
    buildSnapshotProjectedForBundle(bundle: SessionBundle): DesktopSnapshot;
    emitLiveSnapshotUpdate(): void;
    emitCapabilityTrustSnapshotUpdate(): void;
    requestThrottledLiveSnapshotEmit(): void;
    notifySessionListUpdated(): void;
    observeSessionActivity(): void;
    ensurePumpRunning(): void;
    dreamUpdateListeners(): ReadonlySet<(snapshot: DesktopSnapshot) => void>;
    emitDreamUpdate(): void;
  };

  // Sessions & split-pane operations
  sessions: {
    sessionActivationContext(): SessionActivationContext;
    paneSessionScopeContext(): PaneSessionScopeHostContext;
    paneWorkspaceContext(): PaneWorkspaceHostContext;
    visiblePaneSessionIds(): readonly string[];
    clearPaneSessionSliceCache(): void;
    buildPaneSessionsSnapshot(
      activeBundle: SessionBundle,
    ): Record<string, PaneSessionSlice> | undefined;
    ensureVisiblePaneScopedGit(): Promise<void>;
    adoptActiveModelForForeground(modelRef: ModelRef): Promise<void>;
    syncHostActiveModelToActiveBundle(bundle?: SessionBundle): Promise<boolean>;
    isBundleConversationBusy(bundle: SessionBundle): boolean;
    findEphemeralSession(sessionId: string): EphemeralSessionRecord | undefined;
    runtimeActivationSignature(bundle: SessionBundle): string;
    openSession(sessionId: string): Promise<DesktopSnapshot>;
    listSessions(): Promise<import("@spiritagent/api/types").SessionListItem[]>;
    reloadAutomationSession(sessionId: string): Promise<void>;
  };

  // Conversation, turns & capability trust operations
  conversation: {
    sessionTurnContext(): SessionTurnOrchestratorContext;
    worktreeBootstrapHost(): WorktreeBootstrapHostContext;
    submitUserTurnAfterInitialized(
      text: string,
      options?: SubmitUserTurnAfterInitializedOptions,
    ): Promise<DesktopSnapshot>;
    tickSession(bundle: SessionBundle, options?: { light?: boolean }): Promise<void>;
    enqueueRemoteWorkspaceCapabilityTrust(
      requestId: string,
      request: WorkspaceCapabilityTrustRequest,
      runtime: RemoteDesktopRuntime,
    ): void;
    pendingWorkspaceCapabilityTrust(): WorkspaceCapabilityTrustRequest | undefined;
    requestTasksCapabilityTrust(
      payload: NonNullable<WorkspaceCapabilityTrustRequest["tasks"]>,
      workspaceRoot: string,
    ): void;
    evaluateWorkspaceMcpTrust(): Promise<void>;
    applyMcpCapabilityTrustDecision(
      waiter: { workspaceRoot: string; contentHash: string },
      decision: WorkspaceCapabilityTrustDecision,
    ): Promise<void>;
  };

  // Providers, config & code completion operations
  providers: {
    providerRevision(): number;
    callDaemonProviderRpc<Result = unknown>(method: string, params?: unknown): Promise<Result>;
    providerListInstances(): Promise<ProviderListInstancesResponse>;
    providerModelsList(request: { instanceId: string }): Promise<ProviderModelsListResponse>;
    providerWorktreeGenerateNames(
      request: ProviderWorktreeGenerateNamesRequest,
    ): Promise<ProviderWorktreeGenerateNamesResponse>;
    resolveModelCapabilities(ref: ModelRef): readonly string[] | undefined;
    resolveCachedContextLength(ref: ModelRef): number | undefined;
    hasAttemptedContextUsageCatalog(ref: ModelRef): boolean;
    refreshContextUsageCatalogForBundle(
      bundle: SessionBundle,
      usage: { inputTokens: number },
      activeModel: ContextUsageModelProfile,
    ): Promise<void>;
    clearActiveBundleContextUsage(): void;
    clearCodeCompletionState(workspaceRoot: string): void;
  };

  // Extensions, MCP, hooks & UI/tabs operations
  extensions: {
    callDaemonExtensionRpc<Result = unknown>(method: string, params?: unknown): Promise<Result>;
    listInstalledExtensionsMetadata(
      locale?: string,
    ): Promise<
      Awaited<ReturnType<typeof import("@spiritagent/extensions").listInstalledExtensions>>
    >;
    extensionCommandContext(): import("@spiritagent/sessions/host/host-extension-commands").HostExtensionCommandContext;
    refreshExtensionsList(options?: { metadataOnly?: boolean }): Promise<void>;
    relocalizeExtensionsForLocale(): Promise<void>;
    projectExtensionsForLocale(locale: string): Promise<{
      extensionsList: DesktopExtensionListItem[];
      marketplaceCatalogs: Record<string, DesktopMarketplaceCatalogEntry[]>;
      marketplaceCatalogAll: DesktopMarketplaceCatalogEntry[];
    }>;
    collectExtensionSystemPrompts(): Promise<ToolAgentExtensionSystemPrompt[]>;
    refreshRuntimeAfterExtensionMutation(): Promise<void>;
    refreshSharedMcpConfigAfterExtensionMutation(): Promise<void>;
    invalidateExtensionWarmup(): void;
    scheduleExtensionWarmup(trigger: ExtensionWarmupTrigger): void;
    notifyWorkspaceStartup(workspaceRoot: string): void;
    extensionsLoading(): boolean;
    dispatchExtensionEvent(
      event: HostExtensionEvent,
      options?: { targetExtensionIds?: readonly string[] },
    ): Promise<void>;
    sharedMcpServiceForWorkspace(
      workspaceRoot: string,
      workspaceBinding?: DesktopWorkspaceBinding,
    ): McpService;
    mcpServiceMap(): Map<string, McpService>;
    mcpAppSandboxUrl(): string | undefined;
    flushPendingMcpAppContexts(bundle: SessionBundle, runtime: RemoteDesktopRuntime): void;
    listMcpServersCached(
      workspaceRoot: string,
      workspaceBinding: DesktopWorkspaceBinding,
    ): { items: ReturnType<typeof listDesktopMcpServersFromDisk>; errorMessage?: string };
    listHooksCached(
      workspaceRoot: string,
      workspaceBinding: DesktopWorkspaceBinding,
    ): ReturnType<typeof listDesktopHookListItems>;
    invalidateConfigListCaches(): void;
    openLocalExtensionUi(request: McpUiOpenRequest): Promise<McpUiOpenResult>;
    handleRemoteExtensionUiRequested(
      request: DesktopPendingExtensionUi,
      runtime: RemoteDesktopRuntime,
    ): void;
    pendingExtensionUi(): DesktopPendingExtensionUi | undefined;
    pendingExtensionHostRequests(): DesktopPendingExtensionHostRequest[];
    reconcileWorkspaceToolTabs(extensions: DesktopExtensionListItem[]): Promise<void>;
    prepareWorkspaceToolTabsRestore(): Promise<void>;
  };

  // Git & workspace operations
  gitWorkspace: {
    workspaceGitCommandContext(): import("@spiritagent/sessions/host/host-workspace-git-commands").HostWorkspaceGitCommandContext;
    buildClientGitSnapshot(): DesktopGitSnapshot;
    refreshGitState(options?: { resetRevision?: boolean }): Promise<void>;
    runCoalescedGitRefresh(options?: { resetRevision?: boolean }): Promise<void>;
    workspaceContentInvalidationFor(
      workspaceRoot: string,
    ): WorkspaceContentInvalidation | undefined;
    applyRecordedWorkspaceFileChange(bundle: SessionBundle, change: HostRecordedFileChange): void;
    executeWorktreeBootstrapForActiveBundle(userPrompt: string): Promise<void>;
    syncHostWorkspaceRootToActiveBundle(bundle?: SessionBundle): Promise<boolean>;
    adoptWorkspaceRootForActiveBundle(
      workspaceRoot: string,
      options?: { deferHeavyWork?: boolean },
    ): Promise<void>;
    adoptNoWorkspaceBindingForActiveBundle(options?: { deferHeavyWork?: boolean }): Promise<void>;
    listAvailableWorkspaces(): Promise<DesktopWorkspaceListItem[]>;
    rememberWorkspaceInDaemon(workspaceRoot: string): Promise<DesktopWorkspaceListItem[]>;
    forgetWorkspaceInDaemon(workspaceRoot: string): Promise<DesktopWorkspaceListItem[]>;
  };

  // Automations, dreams & tasks operations
  automationsTasks: {
    dreamCollectorStatus(): DesktopDreamCollectorSnapshot;
    automationsListCache(): DesktopAutomationListItem[];
    startDreamCollectorIfNeeded(): void;
    startDreamCollectorMonitorIfNeeded(): void;
    startAutomationSchedulerMonitorIfNeeded(): void;
    refreshAutomationsListCache(): Promise<void>;
    emitAutomationUpdate(): void;
    validateAutomationTrigger(
      request: import("@spiritagent/api/types").ValidateAutomationTriggerRequest,
    ): Promise<import("@spiritagent/api/automations").DesktopAutomationTrigger>;
    updateAutomationTriggerContribution(request: {
      extensionId: string;
      contributionId: string;
      patch: {
        name?: string;
        icon?: import("@spiritagent/api/types").DesktopExtensionDesktopTabRuntimeIcon;
      };
    }): Promise<void>;
    withAutomationTriggerOverrides(
      items: readonly DesktopExtensionListItem[],
    ): DesktopExtensionListItem[];
    applyAutomationTriggerOverrides(): void;
    abortAutomationTriggerPolls(ownerId?: string): void;
    syncTasksWatcher(): void;
    evaluateWorkspaceTasksTrust(reason: string): Promise<void>;
    applyTasksCapabilityTrustDecision(
      waiter: { workspaceRoot: string; contentHash: string },
      decision: WorkspaceCapabilityTrustDecision,
    ): Promise<void>;
  };

  // Remote control operations
  remoteControl: {
    notifyDaemonWorkspaceMcpTrust(
      workspaceRoot: string,
      contentHash: string,
      decision: WorkspaceCapabilityTrustDecision,
    ): Promise<void>;
  };
}

export async function loadDesktopPlanSnapshot(
  planPath: string,
  _existsHint?: boolean,
): Promise<PlanSnapshot> {
  try {
    const stat = await lstat(planPath);
    if (!stat.isFile()) {
      return {
        path: planPath,
        exists: false,
      };
    }

    const content = await readFile(planPath, "utf8");
    return {
      path: planPath,
      exists: true,
      content,
      modifiedAtUnixMs: stat.mtimeMs,
    };
  } catch {
    return {
      path: planPath,
      exists: false,
    };
  }
}

export function normalizeApprovalDecision(
  decision: DesktopApprovalDecision | undefined,
): RuntimeApprovalDecision {
  switch (decision?.kind) {
    case "allow":
      return {
        kind: "allow",
        ...(decision.remember ? { remember: decision.remember } : {}),
      };
    case "deny":
      return {
        kind: "deny",
        ...(decision.resultText?.trim() ? { resultText: decision.resultText.trim() } : {}),
      };
    case "guidance": {
      const userMessage = decision.userMessage.trim();
      if (!userMessage) {
        throw new Error(i18n.t("error.enterGuidance"));
      }
      return {
        kind: "guidance",
        userMessage,
        ...(decision.resultText?.trim() ? { resultText: decision.resultText.trim() } : {}),
      };
    }
    default:
      throw new Error(i18n.t("error.invalidApproval"));
  }
}
