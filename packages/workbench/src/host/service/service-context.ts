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
  ProviderListInstancesResponse,
  ProviderModelsListResponse,
  WorkspaceContentInvalidation,
} from "@spiritagent/api/types";
import type { WorkspaceCapabilityTrustRequest } from "@spiritagent/api/workspace-trust";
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
import type { PaneWorkspaceHostContext } from "@spiritagent/sessions/host/host-pane-workspace";
import type { SessionActivationContext } from "@spiritagent/sessions/host/session-activation";
import type { ContextUsageModelProfile } from "@spiritagent/sessions/lib/context-usage";
import type { HostRecordedFileChange } from "@spiritagent/workspace";
import type { listDesktopMcpServersFromDisk } from "@spiritagent/sessions/host/service-mcp";
import type { listDesktopHookListItems } from "@spiritagent/sessions/host/hooks";
import type { ConversationMessageSnapshot, ConversationSnapshot } from "@spiritagent/api/types";
import type { SessionRewindResult } from "@spiritagent/api/stored-sessions";

import type { SessionWorkspace } from "./session-scope.js";

export interface HostState {
  workspaceRoot: string;
  workspaceBinding: DesktopWorkspaceBinding;
  availableWorkspaces: DesktopWorkspaceListItem[];
  config: DesktopConfigFile;
  git: DesktopGitSnapshot;
  metadata: HostMetadataSummary;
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

export interface RuntimeRefreshOptions {
  /** A picker action must either bind this model now or fail the command. */
  selectedModel?: ModelRef;
  preferenceModel?: ModelRef;
  refreshDaemonConfig?: boolean;
  skipMetadataRefresh?: boolean;
}

/** What one snapshot shows. */
export interface SnapshotView {
  bundle: SessionBundle;
  paneSessionIds: readonly string[];
  subagentToolCallId?: string;
  /** A page's thread gets its runtime with the first command that needs one. */
  isPage?: boolean;
}

/** Parts shared by the snapshots of one emission. */
export interface SnapshotBuild {
  revision: number;
  conversations: Map<SessionBundle, ConversationSnapshot>;
}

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

  // Core serialization and initialization
  runSerialized<T>(work: () => Promise<T>, label?: string): Promise<T>;
  ensureInitialized(
    workspaceRootOverride?: string,
    options?: EnsureInitializedOptions,
  ): Promise<void>;

  // Runtime & snapshot operations
  runtime: {
    refreshRuntime(
      options?: { refreshDaemonConfig?: boolean; skipMetadataRefresh?: boolean },
      bundle?: SessionBundle,
    ): Promise<void>;
    prepareTurn(bundle: SessionBundle): Promise<void>;
    refreshActiveModelTransportConfig(): Promise<void>;
    refreshRuntimeForBundle(bundle: SessionBundle, options?: RuntimeRefreshOptions): Promise<void>;
    flushDeferredRuntimeRefreshIfIdle(bundle?: SessionBundle): Promise<void>;
    ensureToolExecutor(
      bundle?: SessionBundle,
      options?: { ensureMcpToolingReady?: boolean },
    ): Promise<DesktopToolExecutor>;
    invalidateToolExecutors(): void;
    refreshLspSnapshot(): Promise<void>;
    disposeAllLspServices(): Promise<void>;
    applyWebToolExposureToRuntimes(exposure: { webFetchEnabled: boolean }): Promise<void>;
    refreshHostMetadata(): Promise<void>;
    /** Rules and skills of a workspace a page views; empty until they are loaded. */
    workspaceMetadata(workspace: SessionWorkspace): HostMetadataSummary;
    hasWorkspaceMetadata(workspace: SessionWorkspace): boolean;
    loadWorkspaceMetadata(workspace: SessionWorkspace): Promise<void>;
    keepWorkspaceForSessions(): void;
    reloadConfig(): Promise<void>;
    /** Reloads the metadata of the host workspace and of every workspace a page views. */
    refreshAllWorkspaceMetadata(): Promise<void>;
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
    desktopMessages(bundle?: SessionBundle): ConversationMessageSnapshot[];
    createMessageTimelineFromMessages(
      messages: ConversationMessageSnapshot[],
      timelineSnapshot?: DesktopTimelineTurnSnapshot[],
    ): DesktopMessageTimeline;
    rebuildMessageTimelineFromMessages(bundle?: SessionBundle): void;
    takeNextTimelineAssistantSegmentKind(bundle: SessionBundle): DesktopTimelineSegmentKind;
    allocateMessageId(bundle?: SessionBundle): number;
    resetStreamingPlacementState(full: boolean, bundle?: SessionBundle): void;
    clearAssistantContinuationMarkers(bundle?: SessionBundle): void;
    markAssistantMessageContinuable(content: string, bundle?: SessionBundle): void;
    latestContinuableAssistantMessage(
      bundle?: SessionBundle,
    ): ConversationMessageSnapshot | undefined;
    markLatestRenderableAssistantMessageContinuableInCurrentTurn(bundle?: SessionBundle): void;
    markInterruptedToolsInCurrentTurn(bundle?: SessionBundle): void;
    insertUserApprovalReplyMessage(
      content: string,
      pendingToolCallId?: string,
      bundle?: SessionBundle,
    ): void;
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
    buildSnapshot(): DesktopSnapshot;
    buildViewSnapshot(view: SnapshotView, build?: SnapshotBuild): DesktopSnapshot;
    beginSnapshotBuild(): SnapshotBuild;
    prepareSubagentViewer(bundle: SessionBundle, parentToolCallId: string): Promise<void>;
    emitLiveSnapshotUpdate(): void;
    requestThrottledLiveSnapshotEmit(): void;
    notifySessionListUpdated(): void;
    observeSessionActivity(): void;
    ensurePumpRunning(): void;
    /** Tries refused refreshes again after the daemon released a background run. */
    retryRefusedRuntimeRefreshes(): void;
    dreamUpdateListeners(): ReadonlySet<(snapshot: DesktopSnapshot) => void>;
    emitDreamUpdate(): void;
  };

  // Sessions & split-pane operations
  sessions: {
    sessionActivationContext(): SessionActivationContext;
    paneWorkspaceContext(): PaneWorkspaceHostContext;
    visiblePaneSessionIds(): readonly string[];
    /** Keeps the sessions of the host's panes and of every open page loaded. */
    protectViewedSessions(): void;
    clearPaneSessionSliceCache(): void;
    buildPaneSessionsSnapshot(
      activeBundle: SessionBundle,
      paneSessionIds: readonly string[],
    ): Record<string, PaneSessionSlice> | undefined;
    ensureVisiblePaneScopedGit(): Promise<void>;
    adoptActiveModelForForeground(modelRef: ModelRef): Promise<void>;
    syncHostActiveModelToActiveBundle(bundle?: SessionBundle): Promise<boolean>;
    isBundleConversationBusy(bundle: SessionBundle): boolean;
    findEphemeralSession(sessionId: string): EphemeralSessionRecord | undefined;
    runtimeActivationSignature(bundle: SessionBundle): string;
    openSession(sessionId: string): Promise<DesktopSnapshot>;
    listSessions(): Promise<import("@spiritagent/api/types").SessionListItem[]>;
    reloadBackgroundSession(sessionId: string): Promise<void>;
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
  };

  // Provider and config operations
  providers: {
    providerRevision(): number;
    isModelReadyForSnapshot(ref: ModelRef): boolean;
    callDaemonProviderRpc<Result = unknown>(method: string, params?: unknown): Promise<Result>;
    providerListInstances(): Promise<ProviderListInstancesResponse>;
    invalidateProviderInstancesCache?(): void;
    providerModelsList(request: { instanceId: string }): Promise<ProviderModelsListResponse>;
    resolveCachedContextLength(ref: ModelRef): number | undefined;
    hasAttemptedContextUsageCatalog(ref: ModelRef): boolean;
    refreshContextUsageCatalogForBundle(
      bundle: SessionBundle,
      usage: { inputTokens: number },
      activeModel: ContextUsageModelProfile,
    ): Promise<void>;
    clearActiveBundleContextUsage(): void;
  };

  // Extensions, MCP, hooks & UI/tabs operations
  extensions: {
    callDaemonExtensionRpc<Result = unknown>(method: string, params?: unknown): Promise<Result>;
    listInstalledExtensionsMetadata(
      locale?: string,
    ): Promise<
      Awaited<ReturnType<typeof import("@spiritagent/extensions").listInstalledExtensions>>
    >;
    extensionCommandContext(
      scope?: WorkbenchServiceContext,
    ): import("@spiritagent/sessions/host/host-extension-commands").HostExtensionCommandContext;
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
    clientGitSnapshot(bundle: SessionBundle, git: DesktopGitSnapshot): DesktopGitSnapshot;
    /** `scope` selects the workspace of one session instead of the host's. */
    refreshGitState(
      options?: { resetRevision?: boolean; forceFresh?: boolean },
      scope?: WorkbenchServiceContext,
    ): Promise<void>;
    runCoalescedGitRefresh(
      options?: { resetRevision?: boolean },
      scope?: WorkbenchServiceContext,
    ): Promise<void>;
    workspaceContentInvalidationFor(
      workspaceRoot: string,
    ): WorkspaceContentInvalidation | undefined;
    applyRecordedWorkspaceFileChange(change: HostRecordedFileChange, bundle: SessionBundle): void;
    executeWorktreeBootstrap(bundle: SessionBundle, userPrompt: string): Promise<void>;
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

  // Browser pages
  pages: {
    /** Sends every page the snapshot of its own view. */
    emit(): void;
    viewedSessionIds(): Iterable<string>;
    /** The session a page shows, by the owner of its tool tabs. */
    sessionIdForWindow(windowId: string): string | undefined;
    /** The page used last. */
    latestWindowId(): string | undefined;
  };

  // Dreams operations
  dreams: {
    dreamCollectorStatus(): DesktopDreamCollectorSnapshot;
    startDreamCollectorIfNeeded(): void;
    startDreamCollectorMonitorIfNeeded(): void;
  };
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
