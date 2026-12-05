import { lstat, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { fetchLinkPreviewDocument } from "@spiritagent/http/link-preview";
import { configureServerConnector } from "@spiritagent/sessions/host/server-connector";
import { connectOrSpawnServer } from "@spiritagent/server/client";
import type { SessionRewindResult } from "@spiritagent/api/stored-sessions";
import {
  hydrateTimelineSnapshotFromPersistence,
  timelinePersistedSnapshotToMessages,
  validateTimelineSnapshotV2,
  type PersistedDesktopTimelineTurnSnapshot,
} from "@spiritagent/sessions/host/chat-schema";

import {
  deleteFileBaselineTextForPath,
  lineDeltaForDeleteFilePath,
} from "@spiritagent/sessions/host/delete-file-line-delta";
import i18n from "@spiritagent/i18n/host";
import { resolveDesktopAgentMode } from "@spiritagent/ui/composer";
import {
  buildBasicInfoSystemMessage,
  buildDreamsSystemMessage,
  buildExtensionsSystemMessage,
  buildAgentModeSystemMessage,
  buildRulesSystemMessage,
  buildSkillsCatalogSystemMessage,
  buildMcpCatalogSystemMessage,
  buildToolAgentHostPrompt,
  exportNeutralHistory,
  type AssistantAuxArchiveEntry,
  type ChatArchive,
  type LlmExtensionSystemPrompt,
  type McpService,
  type RuntimeApprovalDecision,
  type RuntimeEvent,
  type PendingWorkspaceFile,
  McpAppToolApprovalRequiredError,
  type LlmActiveSkill,
  type McpUiOpenRequest,
  type McpUiOpenResult,
} from "@spiritagent/agent-core";
import { extractActivePlanPathFromLlmHistory } from "@spiritagent/instructions/plans";
import {
  localFileAttachmentFromPath,
  workspaceFileReferenceAttachmentFromPath,
  classifyLocalFileComposerRoute as resolveLocalFileComposerRoute,
  type HostRecordedFileChange,
  gitBranchLabelForBasicInfo,
} from "@spiritagent/workspace";
import { type LocalFileComposerRoute } from "@spiritagent/api/local-file-composer-route";
import { type HostDreamScope } from "@spiritagent/automations/dreams";
import { type HostTodoRecord } from "@spiritagent/api/tools";
import { type ApprovalLevel } from "@spiritagent/api/approval-level";
import { normalizeApprovalLevel } from "@spiritagent/permissions/approval-level";
import { normalizeWorkLocationKind } from "@spiritagent/workspace/git-workspace";
import { applyWorkspaceTasksTrustDecision } from "@spiritagent/tasks/trust";
import { canonicalizeWorkspaceRoot } from "@spiritagent/hooks";
import { type WorkLocationKind } from "@spiritagent/api/work-location";
import {
  type WorkspaceCapabilityTrustDecision,
  type WorkspaceCapabilityTrustRequest,
} from "@spiritagent/api/workspace-trust";
import {
  collectAutomationTriggerContributions,
  collectEnabledExtensionInstructionContributions,
  listAllMarketplaceSources,
  listInstalledExtensions,
  compareMarketplaceDisplayOrder,
  readMarketplaceCatalogForSource,
  type HostExtensionEvent,
  type HostExtensionInstructionContributions,
  type MarketplaceCatalogItem,
  assertHostExtensionJsonValue,
  parseHostExtensionTabRuntimeIcon,
} from "@spiritagent/extensions";
import {
  ALL_EXTENSION_HOST_CAPABILITIES,
  WEB_EXTENSION_HOST_CAPABILITIES,
  ExtensionHostBridgeClient,
  type ExtensionHostCapability,
} from "@spiritagent/sessions/host/extension-host-bridge-client";
import { assertExtensionExternalUrl } from "@spiritagent/extensions/ui-protocol";
import { DomainError } from "@spiritagent/api/errors";
import type { ServerRpcClient } from "@spiritagent/sessions/host/server-connector";
import {
  computeWorkspaceTasksContentHash,
  loadTaskFiles,
  type LoadedTaskFile,
} from "@spiritagent/tasks";
import { overlayExtensionRulesAndSkills } from "@spiritagent/instructions/contributions";

import type {
  AddMcpServerRequest,
  BootstrapRequest,
  SyncLocaleRequest,
  DesktopClientHost,
  CommitChangesRequest,
  CheckoutGitBranchRequest,
  ConversationMessageSnapshot,
  CreateRuleRequest,
  CreateSkillRequest,
  DeleteExtensionRequest,
  DeleteRuleRequest,
  DeleteMcpServerRequest,
  DeleteHookEntryRequest,
  DesktopAutomationDetail,
  DesktopAutomationListItem,
  DesktopCreateAutomationRequest,
  DesktopResolveTaskForRunResult,
  DesktopTaskMenuItem,
  DesktopDreamOverviewItem,
  DesktopUpdateAutomationRequest,
  DesktopApprovalDecision,
  DesktopMcpServerInspection,
  DesktopExtensionListItem,
  DesktopMarketplaceCatalogEntry,
  DesktopMarketplaceSource,
  DesktopExtensionCssLayer,
  DesktopGitSnapshot,
  GitHistorySnapshot,
  GitCommitMessageSnapshot,
  GitWorkingTreeSnapshot,
  HostTextFileStatResult,
  ReadGitHistoryRequest,
  ReadGitCommitMessageRequest,
  DesktopDreamCollectorSnapshot,
  PlanSnapshot,
  DeleteSkillRequest,
  DesktopSnapshot,
  WorkspaceContentInvalidation,
  InvokeExtensionActionRequest,
  SaveHookEntryRequest,
  UpdateExtensionSettingsRequest,
  PendingAssistantAux,
  QueuedUserTurnRequest,
  RewindAndSubmitMessageRequest,
  ReplyPendingApprovalRequest,
  ReplyPendingQuestionsRequest,
  ReplyWorkspaceCapabilityTrustRequest,
  DesktopPendingExtensionUi,
  DesktopPendingExtensionHostRequest,
  ResolveExtensionUiRequest,
  ResolveExtensionUiAssetRequest,
  ResolvedExtensionUiAsset,
  ReplyExtensionHostRequest,
  ForkSessionRequest,
  RememberWorkspaceRequest,
  ForgetWorkspaceRequest,
  QueryWorkspaceFileReferenceSuggestionsRequest,
  RecordCodeCompletionFileStateRequest,
  RequestCodeCompletionRequest,
  CodeCompletionResponse,
  SessionListItem,
  AddMarketplaceSourceRequest,
  ImportExtensionRequest,
  InstallBuiltInExtensionRequest,
  InstallMarketplaceExtensionRequest,
  MarketplaceInstallCommandResult,
  MarketplaceSourceCommandResult,
  MarketplaceUpdateCommandResult,
  RemoveMarketplaceSourceRequest,
  UpdateExtensionRequest,
  SetExtensionEnabledRequest,
  SubmitUserTurnRequest,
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
  SwitchPaneWorkspaceRequest,
  SwitchPaneModelRequest,
  SetPanePendingGitBranchRequest,
  SetPaneWorkLocationRequest,
  CheckoutPaneGitBranchRequest,
  PaneSessionSlice,
  SubmitGitChipRequest,
  SubmitSkillSlashRequest,
  UpdateConfigRequest,
  WorkspaceExplorerListResult,
  WorkspaceFileReferenceSuggestionsResponse,
  WorkspaceReadTextFileResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
} from "@spiritagent/api/types";

import type { DesktopToolRequest, HostCommandName } from "@spiritagent/sessions/host/contracts";
import { createHostInvokeDispatch } from "./host-invoke-dispatch.js";
import {
  updateConfigCommand,
  type HostModelCommandContext,
} from "@spiritagent/sessions/host/host-model-commands";
import {
  addMcpServerCommand,
  createRuleCommand,
  createSkillCommand,
  deleteExtensionCommand,
  deleteRuleCommand,
  deleteMcpServerCommand,
  addMarketplaceSourceCommand,
  deleteHookEntryCommand,
  deleteSkillCommand,
  importExtensionCommand,
  installBuiltInExtensionCommand,
  installMarketplaceExtensionCommand,
  inspectMcpServerCommand,
  removeMarketplaceSourceCommand,
  invokeExtensionActionCommand,
  setExtensionEnabledCommand,
  saveHookEntryCommand,
  submitSkillSlashCommand,
  updateExtensionCommand,
  updateExtensionSettingsCommand,
  type HostExtensionCommandContext,
} from "@spiritagent/sessions/host/host-extension-commands";
import { submitGitChipCommand } from "@spiritagent/sessions/host/host-git-chip-commands";
import {
  checkoutGitBranchCommand,
  commitChangesCommand,
  listDreamsOverviewCommand,
  listSessionsCommand,
  listWorkspaceExplorerChildrenCommand,
  getWorkspaceFileReferenceIndexCommand,
  listWorkspaceFileReferenceSuggestionsCommand,
  primeWorkspaceFileReferenceIndexCommand,
  mergeWorktreeToMainCommand,
  pushGitBranchCommand,
  readGitHistoryCommand,
  readGitCommitMessageCommand,
  readGitWorkingTreeCommand,
  readHostTextFileCommand,
  readWorkspaceTextFileCommand,
  searchWorkspaceContentCommand,
  refreshGitSnapshotCommand,
  rememberWorkspaceRootCommand,
  forgetWorkspaceRootCommand,
  statHostTextFileCommand,
  writeHostTextFileCommand,
  writeWorkspaceTextFileCommand,
  revealWorkspaceEntryCommand,
  openPathInDefaultAppCommand,
  renameWorkspaceEntryCommand,
  createWorkspaceEntryCommand,
  moveWorkspaceEntryCommand,
  trashWorkspaceEntryCommand,
  forceDeleteWorkspaceEntryCommand,
  type HostWorkspaceGitCommandContext,
} from "@spiritagent/sessions/host/host-workspace-git-commands";

import {
  abortConversationCommand,
  abortConversationInContext,
  applyDrainedRuntimeHostEvents,
  continueAssistantCompletionCommand,
  pollCommand,
  pumpSessionsCommand,
  replyPendingApprovalCommand,
  replyPendingQuestionsCommand,
  sendQueuedUserTurnNowCommand,
  submitUserTurnAfterInitializedCommand,
  tickSessionCommand,
  type SessionTurnOrchestratorContext,
  type SubmitUserTurnAfterInitializedOptions,
} from "@spiritagent/sessions/host/session-turn-orchestrator";
import {
  LIVE_SNAPSHOT_BUSY_HEARTBEAT_MS,
  LIVE_SNAPSHOT_EMIT_THROTTLE_MS,
  SESSION_LIST_NOTIFY_INTERVAL_MS,
  SessionPump,
  pumpDebugEnabled,
  sessionBundleNeedsPumpTick,
} from "@spiritagent/sessions/host/session-pump";
import {
  startWorktreeBootstrapTurnCommand,
  type WorktreeBootstrapHostContext,
} from "@spiritagent/sessions/host/worktree-bootstrap-orchestrator";
import { isSessionBundleBusy } from "@spiritagent/sessions/host/direct-media-turn";
import { latestTurnFinalReply } from "@spiritagent/sessions/host/turn-final-reply";
import {
  appendQueuedUserTurnSnapshots,
  canEnqueueUserTurn,
  enqueueUserTurnCommand,
  removeQueuedUserTurnCommand,
  reorderQueuedUserTurnCommand,
} from "@spiritagent/sessions/host/message-queue";
import {
  ensureStoredSessionBundleRegistered,
  openSessionBackgroundCommand,
  openSessionCommand,
  resetSessionBackgroundCommand,
  resetSessionCommand,
  type SessionActivationContext,
} from "@spiritagent/sessions/host/session-activation";
import {
  forkSessionCommand,
  type ForkSessionHostContext,
} from "@spiritagent/sessions/host/fork-session-host";
import {
  beginSideChatPaneSessionCommand,
  forkSessionIntoSideChatCommand,
  type SideChatSessionHostContext,
} from "@spiritagent/sessions/host/side-chat-session-host";
import {
  beginSplitPaneSessionCommand,
  closeSplitPaneSessionCommand,
  focusPaneSessionCommand,
  setVisiblePaneSessionsCommand,
  syncSplitPaneSessionsCommand,
  type SessionSplitHostContext,
} from "@spiritagent/sessions/host/session-split";
import { buildPaneSessionSlice } from "@spiritagent/sessions/host/pane-snapshot";
import {
  switchPaneWorkspaceCommand,
  setPanePendingGitBranchCommand,
  setPaneWorkLocationCommand,
  checkoutPaneGitBranchCommand,
  resolvePaneWorkspaceProjection,
  ensureVisiblePaneScopedGitSnapshots,
  prefetchScopedGitBeforeGlobalWorkspaceChange,
  type PaneWorkspaceHostContext,
} from "@spiritagent/sessions/host/host-pane-workspace";
import {
  withOptionalPaneSessionActivation,
  type PaneSessionScopeHostContext,
} from "@spiritagent/sessions/host/host-pane-session-scope";
import { resolvePendingApprovalSessionId } from "@spiritagent/sessions/lib/pane-pending-turn-routing";
import {
  switchPaneModelCommand,
  type PaneModelHostContext,
} from "@spiritagent/sessions/host/host-pane-model";
import {
  needsHostActiveModelSync,
  resolveEffectivePaneActiveModel,
  resolvePaneModelProjection,
} from "@spiritagent/sessions/host/active-model-sync";
import { resolveModelProfile } from "@spiritagent/sessions/host/model-config-access";
import {
  deleteSessionCommand,
  type SessionDeleteContext,
} from "@spiritagent/sessions/host/session-delete";
import { findProviderEntry, modelRefKey, modelRefsEqual } from "@spiritagent/config";
import type { ModelRef } from "@spiritagent/api/types";
import {
  renameSessionCommand,
  type SessionRenameContext,
} from "@spiritagent/sessions/host/session-rename";
import {
  setSessionPinnedCommand,
  type SessionPinContext,
} from "@spiritagent/sessions/host/session-pin";
import {
  finishSessionActivationCommand,
  isBundleRuntimeFresh,
  runtimeActivationSignature,
} from "@spiritagent/sessions/host/runtime-lifecycle";
import {
  startDreamCollectorIfNeeded as startDreamCollectorIfNeededFromService,
  startDreamCollectorMonitorIfNeeded as startDreamCollectorMonitorIfNeededFromService,
  type DreamCollectorServiceContext,
} from "./dream-collector-service.js";
import {
  startAutomationSchedulerMonitorIfNeeded as startAutomationSchedulerMonitorIfNeededFromService,
  type AutomationSchedulerServiceContext,
} from "./automation-scheduler-service.js";

import { assertAutomationMenuConfig } from "./automation-menu-values.js";
import {
  notifyAutomationRunFinished,
  notifyAutomationTriggerError,
  notifySessionTaskComplete,
  createSessionSettleTracker,
  setDesktopNotificationsEnabledSource,
  syncSessionPendingNotifications,
  type SessionPendingAttention,
} from "./desktop-notifications.js";
import {
  createAutomationCommand,
  deleteAutomationCommand,
  getAutomationCommand,
  listAutomationsCommand,
  setAutomationEnabledCommand,
  updateAutomationCommand,
} from "./host-automation-commands.js";
import {
  createTaskRunResolver,
  evaluateAndFilterTaskFiles,
  listTaskMenuItemsCommand,
  resolveTaskMenuItems,
  resolveTaskFiles,
  tasksDebugEnabled,
  type TaskRunResolver,
} from "@spiritagent/sessions/host/host-tasks-commands";
import { TasksWatcher } from "@spiritagent/sessions/host/tasks-watcher";
import { WorkspaceTasksTrustPromptQueue } from "@spiritagent/sessions/host/tasks-trust-prompt";
import {
  WorkspaceMcpTrustPromptQueue,
  applyWorkspaceMcpTrustDecision,
  computeWorkspaceMcpContentHash,
  evaluateWorkspaceMcpTrustGate,
  readWorkspaceMcpRawText,
  syncWorkspaceMcpTrustAfterHostEdit,
} from "@spiritagent/sessions/host/mcp-trust-prompt";
import { callDesktopRemoteControl } from "@spiritagent/sessions/host/remote-control-client";
import {
  clearAssistantContinuationMarkers as clearAssistantContinuationMarkersFromService,
  latestContinuableAssistantMessage as latestContinuableAssistantMessageFromService,
  logContinuationSnapshotState as logContinuationSnapshotStateFromService,
  logToolSnapshotState as logToolSnapshotStateFromService,
  markAssistantMessageContinuable as markAssistantMessageContinuableFromService,
  markLatestRenderableAssistantMessageContinuableInCurrentTurn as markLatestRenderableAssistantMessageContinuableInCurrentTurnFromService,
  refreshArchiveFromRuntime as refreshArchiveFromRuntimeFromService,
  syncSubagentToolStreamingOutput as syncSubagentToolStreamingOutputFromService,
  type ConversationContinuationContext,
} from "@spiritagent/sessions/host/conversation-continuation";
import { syncLivePendingAuxSnapshot } from "@spiritagent/sessions/host/live-snapshot-sync";
import {
  cancelTodoClearing as cancelTodoClearingFromService,
  refreshTodoSnapshotForBundle as refreshTodoSnapshotForBundleFromService,
  type SessionTodosHostContext,
} from "@spiritagent/sessions/host/session-todos-host";
import { applyToolFileChange } from "@spiritagent/sessions/host/tool-file-change";
import { ensureInitializedCommand, type HostInitializationContext } from "./host-initialization.js";
import {
  buildArchiveAssistantAuxFromConversation,
  buildArchiveMessagesFromConversation,
  buildLlmHistoryFallbackFromDesktopMessages,
  type EphemeralSessionRecord,
  nextMessageIdFromMessages,
  removeEphemeralSessionRecord,
} from "@spiritagent/sessions/host/sessions";
import { CodeCompletionEditJournal } from "@spiritagent/code-completion";
import {
  buildContextUsagePercent,
  type ContextUsageModelProfile,
} from "@spiritagent/sessions/lib/context-usage";
import {
  loadHostMetadata,
  modelSecretKeyPresence,
  resolveApiKeyForConfigModel,
  createDesktopExtensionStateStore,
  loadConfig,
  saveConfig,
  spiritDataDir,
  normalizeWorkspaceBinding,
  resolveDesktopHomeDirectory,
  mergeRecentWorkspaceRoots,
  type DesktopConfigFile,
  type DesktopWorkspaceBinding,
  type HostMetadataSummary,
} from "@spiritagent/sessions/host/storage";
import { DesktopToolExecutor } from "@spiritagent/sessions/host/tool-executor";
import {
  buildDesktopRuntimeBasicInfo,
  type DesktopHostRuntime,
} from "@spiritagent/sessions/host/runtime";
import { hydrateSessionReferenceWiresInUserText } from "@spiritagent/sessions/host/hydrate-session-reference-wires";
import {
  abortRemoteDesktopShell,
  moveRemoteDesktopTaskToBackground,
  closeRemoteDesktopRuntime,
  closeSharedDesktopServerClient,
  notifyDesktopServerRefreshExtensions,
  onSharedDesktopServerClientConnected,
  disposeRemoteDesktopRuntime,
  ensureRemoteChildSessionArchivesFresh,
  resolveRemoteUserSessionTarget,
  exportRemoteDesktopState,
  openRemoteDesktopRuntime,
  replyRemoteWorkspaceCapabilityTrust,
  replyRemoteExtensionUi,
  remoteDesktopRuntimeNeedsProjection,
  runRemoteDesktopSessionEnd,
  runRemoteDesktopSessionStart,
  setRemoteDesktopApprovalLevel,
  sharedDesktopServerClient,
} from "@spiritagent/sessions/host/remote-runtime";
import { buildDesktopUiMarkdownPromptSection } from "@spiritagent/sessions/host/desktop-ui-markdown-prompt";
import { buildActiveSkillPayload } from "@spiritagent/sessions/host/skills";
import { buildDreamContextText, emptyDreamCollectorSnapshot } from "./dreams.js";
import { resolveSecondaryLanguageModelProfile } from "@spiritagent/sessions/host/secondary-language-model";
import {
  buildDesktopExtensionListItems,
  buildDesktopMarketplaceCatalogEntries,
  collectDesktopExtensionCssLayers,
} from "@spiritagent/sessions/host/extensions";
import {
  getDesktopExtensionHostAdapter,
  requireDesktopExtensionHostAdapter,
  setDesktopExtensionHostAdapter,
  type DesktopExtensionHostAdapter,
  type DesktopExtensionViewSession,
} from "@spiritagent/sessions/host/extension-host-adapter";
import {
  ExtensionWarmupCoordinator,
  type ExtensionWarmupTrigger,
} from "@spiritagent/sessions/host/extension-warmup";
import {
  emptyMcpStatusSnapshot,
  listDesktopMcpServersFromDisk,
} from "@spiritagent/sessions/host/mcp-config";
import { listDesktopHookListItems } from "@spiritagent/sessions/host/hooks";
import type { SessionEndHookInput, SessionStartHookInput } from "@spiritagent/agent-core";
import {
  disposeAllMcpServices,
  disposeMcpServicesExcept,
  refreshMcpServices,
  sharedMcpServiceForWorkspace,
} from "@spiritagent/sessions/host/service-mcp";
import {
  disposeAllLspServices,
  disposeLspServicesExcept,
  ensureLspServiceReady,
  lspUserConfigFromEnabled,
  sharedLspServiceForWorkspace,
} from "@spiritagent/lsp";
import {
  buildDesktopLspSnapshot,
  defaultDesktopLspSnapshot,
} from "@spiritagent/sessions/host/lsp-snapshot";
import {
  basicInfoHostFromClientHost,
  buildAvailableWorkspaces,
  cloneArchiveHistory,
  cloneArchiveSubagentSessions,
  currentApiBase,
  mapPendingQuestions,
  sameDreamCollectorSnapshot,
  sameWorkspaceRoot,
} from "@spiritagent/sessions/host/service-utils";
import {
  needsHostWorkspaceRootSync,
  resolveEffectiveWorkspaceRoot,
} from "@spiritagent/sessions/host/workspace-root-sync";
import { DesktopConversationSnapshotView } from "@spiritagent/sessions/host/conversation-snapshot";
import { buildDesktopSnapshot } from "./snapshot.js";
import {
  gitWorkingTreeFingerprint,
  nextWorkspaceContentInvalidation,
  toWorkspaceRelativePosixPath,
} from "@spiritagent/sessions/lib/workspace-content-invalidation";
import { applyToolCallSummaryCopy } from "@spiritagent/sessions/host/message-ordering";
import {
  mapPendingAuxState,
  mapPendingMcpResources,
  mapPendingToolApproval,
} from "@spiritagent/sessions/host/snapshot-mappers";
import { DesktopRuntimeEventOrchestrator } from "@spiritagent/sessions/host/runtime-event-orchestrator";
import {
  DesktopMessageTimeline,
  type DesktopTimelineSegmentKind,
  type DesktopTimelineTurnSnapshot,
} from "@spiritagent/sessions/host/message-timeline";
import {
  createWorkspaceGitWorktree,
  applyGitRevision,
  readPrimaryRepoRoot,
  readWorkspaceGitSnapshot,
} from "@spiritagent/sessions/host/git";
import { buildSubagentViewerSnapshot } from "@spiritagent/sessions/host/subagent-viewer";
import {
  markTimelinesPersisted,
  persistDesktopSessionBundle,
} from "@spiritagent/sessions/host/session-persistence";
import { releaseSessionBundle } from "@spiritagent/sessions/host/session-release";
import { rewindDaemonSession } from "@spiritagent/sessions/host/daemon-sessions";
import { SessionRegistry } from "@spiritagent/sessions/host/session-registry";
import { WorkspaceToolTabsStore } from "@spiritagent/sessions/host/workspace-tool-tabs-store";
import { markSessionStarted, type SessionBundle } from "@spiritagent/sessions/host/session-bundle";

export { setDesktopExtensionHostAdapter };

interface HostState {
  workspaceRoot: string;
  workspaceBinding: DesktopWorkspaceBinding;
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

async function loadDesktopPlanSnapshot(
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

configureServerConnector(connectOrSpawnServer);

export class DesktopHostService {
  constructor() {
    setDesktopNotificationsEnabledSource(() => this.state?.config?.systemNotifications !== false);
  }

  private readonly invokeDispatch = createHostInvokeDispatch(this);
  private readonly pendingSecretRefreshExtensionIds = new Set<string>();
  private secretRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  /** Raw per-source marketplace catalog items from the last full refresh, reused for zero-I/O locale switches. */
  private lastMarketplaceCatalogItemsBySource:
    | Record<string, readonly MarketplaceCatalogItem[]>
    | undefined;
  /** Host locale of the last completed extension/marketplace projection. */
  private lastRelocalizedExtensionsLocale: string | undefined;
  private readonly extensionStateStore = createDesktopExtensionStateStore(
    {
      spiritDataDir: spiritDataDir(),
      hostKind: "desktop",
    },
    (extensionId) => {
      if (!this.state) return;
      this.scheduleCoalescedExtensionSecretRefresh(extensionId);
    },
  );

  private scheduleCoalescedExtensionSecretRefresh(extensionId: string): void {
    this.pendingSecretRefreshExtensionIds.add(extensionId);
    if (this.secretRefreshTimer !== undefined) {
      return;
    }
    this.secretRefreshTimer = setTimeout(() => {
      this.secretRefreshTimer = undefined;
      if (!this.state || this.pendingSecretRefreshExtensionIds.size === 0) {
        this.pendingSecretRefreshExtensionIds.clear();
        return;
      }
      const extensionIds = [...this.pendingSecretRefreshExtensionIds];
      this.pendingSecretRefreshExtensionIds.clear();
      void this.runSerialized(async () => {
        for (const id of extensionIds) {
          await this.refreshExtensionAuthorizationState(id);
        }
        await this.refreshSharedMcpConfigAfterExtensionMutation();
        if (this.runtime?.isBusy()) {
          this.activeBundle().deferredRuntimeRefreshWhileBusy = true;
        } else {
          await this.refreshRuntime();
        }
      }, "extension-secret-refresh")
        .then(() => this.emitLiveSnapshotUpdate())
        .catch((error) =>
          console.error("[extensions] failed to refresh authorization and MCP state", error),
        );
    }, 50);
    this.secretRefreshTimer.unref?.();
  }
  private readonly extensionWarmup = new ExtensionWarmupCoordinator();
  private extensionHostCapabilities: readonly ExtensionHostCapability[] =
    ALL_EXTENSION_HOST_CAPABILITIES;
  /** Attaches Electron main's or Web Host's capability adapter to Daemon's reverse Host RPC bridge. */
  private readonly extensionHostBridgeClient = new ExtensionHostBridgeClient({
    capabilities: () => this.extensionHostCapabilities,
    resolveAdapter: () => getDesktopExtensionHostAdapter(),
    log: (message) => console.error(message),
  });
  private extensionHostAttachedClient: ServerRpcClient | undefined;
  private extensionHostAttachPromise: Promise<void> | undefined;
  private readonly stopExtensionHostBridge = onSharedDesktopServerClientConnected((client) => {
    if (!getDesktopExtensionHostAdapter()) return;
    void this.ensureExtensionHostAttached(client).catch((error: unknown) => {
      console.error("[extensions] failed to attach reverse extension host", error);
    });
  });

  private async ensureExtensionHostAttached(client: ServerRpcClient): Promise<void> {
    if (!getDesktopExtensionHostAdapter()) {
      return;
    }
    if (this.extensionHostBridgeClient.attachedClient === client) {
      return;
    }
    if (this.extensionHostAttachedClient === client && this.extensionHostAttachPromise) {
      await this.extensionHostAttachPromise;
      return;
    }
    this.extensionHostAttachedClient = client;
    const attachTask = this.extensionHostBridgeClient.attach(client).catch((error: unknown) => {
      if (this.extensionHostAttachedClient === client) {
        this.extensionHostAttachedClient = undefined;
        this.extensionHostAttachPromise = undefined;
      }
      throw error;
    });
    this.extensionHostAttachPromise = attachTask;
    await attachTask;
  }

  private async callDaemonExtensionRpc<Result = unknown>(
    method: string,
    params?: unknown,
  ): Promise<Result> {
    const client = await sharedDesktopServerClient(spiritDataDir());
    await this.ensureExtensionHostAttached(client);
    return client.call<Result>(method, params ?? {});
  }

  private async callDaemonProviderRpc<Result = unknown>(
    method: string,
    params?: unknown,
  ): Promise<Result> {
    const client = await sharedDesktopServerClient(spiritDataDir());
    return client.call<Result>(method, params ?? {});
  }

  private async listInstalledExtensionsMetadata(locale = i18n.language) {
    return listInstalledExtensions({
      spiritDataDir: spiritDataDir(),
      locale,
    });
  }

  private daemonExtensionCommandClient(): ReturnType<
    HostExtensionCommandContext["extensionManager"]
  > {
    const toInstalledSummary = (serialized: Record<string, unknown>) => {
      const id = String(serialized["id"] ?? "");
      const nameFromId = id.includes("/") ? id.slice(id.indexOf("/") + 1) : id;
      return {
        id,
        manifest: {
          name:
            typeof serialized["name"] === "string" && serialized["name"]
              ? serialized["name"]
              : nameFromId,
          version: typeof serialized["version"] === "string" ? serialized["version"] : "0.0.0",
        },
      };
    };
    return {
      importArchive: async ({ archiveBase64, fileName }) => {
        const result = await this.callDaemonExtensionRpc<Record<string, unknown>>(
          "host.importExtension",
          {
            archiveBase64,
            ...(fileName ? { fileName } : {}),
          },
        );
        return toInstalledSummary(result);
      },
      installBuiltIn: async (id) => {
        const result = await this.callDaemonExtensionRpc<Record<string, unknown>>(
          "host.installBuiltInExtension",
          { id },
        );
        return toInstalledSummary(result);
      },
      addMarketplaceSource: async ({ locator, ref }) => {
        const result = await this.callDaemonExtensionRpc<{ id: string }>(
          "host.addMarketplaceSource",
          {
            locator,
            ...(ref ? { ref } : {}),
          },
        );
        return { id: result.id };
      },
      removeMarketplaceSource: async (name) => {
        await this.callDaemonExtensionRpc("host.removeMarketplaceSource", { name });
      },
      installMarketplaceExtension: async ({ name, marketplace }) => {
        const result = await this.callDaemonExtensionRpc<{
          status: "installed";
          extension: Record<string, unknown>;
        }>("host.installMarketplaceExtension", {
          name,
          ...(marketplace ? { marketplace } : {}),
        });
        return { status: "installed", extension: toInstalledSummary(result.extension) };
      },
      updateExtension: async ({ id }) => {
        const result = await this.callDaemonExtensionRpc<
          { status: "up-to-date" } | { status: "updated" }
        >("host.updateExtension", { id });
        if (result.status === "up-to-date") {
          return result;
        }
        return { status: "updated" };
      },
      remove: async (id) => {
        await this.callDaemonExtensionRpc("host.deleteExtension", { id });
      },
      setEnabled: async (id, enabled) => {
        await this.callDaemonExtensionRpc("host.setExtensionEnabled", { id, enabled });
      },
      invokeAction: async ({ extensionId, actionId, params }) =>
        this.callDaemonExtensionRpc("host.invokeExtensionAction", {
          extensionId,
          actionId,
          ...(params !== undefined ? { params } : {}),
        }),
      setSettingsValues: async ({ id, values }) =>
        this.callDaemonExtensionRpc("host.updateExtensionSettings", { id, values }),
    };
  }
  private readonly extensionWebViewEventListeners = new Set<
    (event: import("@spiritagent/api/types").DesktopExtensionWebViewEvent) => void
  >();
  private readonly extensionPageRequests = new Map<
    string,
    { windowId: string; instanceId: string; controller: AbortController }
  >();
  private readonly extensionTabEventListeners = new Set<
    (event: import("@spiritagent/api/types").DesktopExtensionTabEvent) => void
  >();
  private readonly workspaceToolTabs = new WorkspaceToolTabsStore(
    path.join(spiritDataDir(), "workspace-tool-tabs.json"),
  );
  private mcpAppSandboxUrlProvider: (() => string | undefined) | undefined;
  private readonly pendingMcpAppContextsBySessionId = new Map<
    string,
    Map<string, import("@spiritagent/agent-core").ToolAgentMcpAppContext>
  >();
  private state: HostState | undefined;
  private readonly sessionSettled = createSessionSettleTracker<SessionBundle>();
  private readonly sessionRegistry = new SessionRegistry((bundle) => {
    void releaseSessionBundle(bundle).catch((error) => {
      console.warn("[desktop-host] releasing a session failed", error);
    });
  });
  /** Active bundle runtime mirror for legacy call sites; use `bundle.runtime` in session ticks. */
  private runtime: DesktopHostRuntime | undefined;
  /** One refresh at a time so parallel opens cannot leak extra WS listeners for the same daemon session. */
  private runtimeRefreshTail: Promise<void> = Promise.resolve();
  private toolExecutor: DesktopToolExecutor | undefined;
  private initialized = false;
  private lastRuntimeError = "";
  private activeApiKeyConfigured = false;
  private modelKeyPresence: Record<string, boolean> = {};
  private readonly providerModelProfilesByRef = new Map<
    string,
    { contextLength?: number; capabilities?: readonly string[] }
  >();
  private readonly contextUsageCatalogAttempted = new Set<string>();
  private readonly codeCompletionJournalsByWorkspaceRoot = new Map<
    string,
    CodeCompletionEditJournal
  >();
  private readonly activeCodeCompletionRequestIdByWorkspaceRoot = new Map<string, string>();
  private readonly bundleOrchestrations = new WeakMap<
    SessionBundle,
    {
      runtimeEvents: DesktopRuntimeEventOrchestrator;
      conversationSnapshotView: DesktopConversationSnapshotView;
    }
  >();
  private serialized = Promise.resolve();
  /** Turn advancement for busy sessions is driven by the main-process pump, not the renderer poll. */
  private readonly sessionPump = new SessionPump({
    hasPumpWork: () => this.hasSessionPumpWork(),
    runTick: () => this.runSessionPumpTick(),
    onTickError: (error) => {
      console.error("[desktop-host][pump] tick failed", error);
    },
  });
  private liveSnapshotEmitTimer: ReturnType<typeof setTimeout> | undefined;
  private lastLiveSnapshotEmitAtMs = 0;
  private debugLiveSnapshotEmitCount = 0;
  private debugLiveSnapshotEmitWindowStartedAtMs = 0;
  private lastSessionListNotifyAtMs = 0;
  private sessionListRevision = 0;
  private dreamCollectorStatus: DesktopDreamCollectorSnapshot =
    emptyDreamCollectorSnapshot("disabled");
  private dreamCollectorRunning = false;
  private dreamCollectorLastTickUnixMs = 0;
  private dreamCollectorMonitorTimer: ReturnType<typeof setInterval> | undefined;
  private automationMonitorTimer: ReturnType<typeof setInterval> | undefined;
  private readonly runningAutomationIds = new Set<string>();
  private readonly automationTriggerPollControllers = new Map<string, Set<AbortController>>();
  private readonly automationTriggerMenuSessions = new Map<
    string,
    { kind: string; controllers: Set<AbortController> }
  >();
  private readonly automationTriggerOverrides = new Map<
    string,
    { name?: string; icon?: import("@spiritagent/api/types").DesktopExtensionDesktopTabRuntimeIcon }
  >();
  private automationsListCache: DesktopAutomationListItem[] = [];
  private readonly dreamUpdateListeners = new Set<(snapshot: DesktopSnapshot) => void>();
  private readonly automationUpdateListeners = new Set<(snapshot: DesktopSnapshot) => void>();
  private readonly sessionListUpdateListeners = new Set<() => void>();
  private readonly tasksUpdateListeners = new Set<(items: DesktopTaskMenuItem[]) => void>();
  private readonly taskRunResolver: TaskRunResolver = createTaskRunResolver();
  private pendingFolderOpenTaskKeys: string[] = [];
  private folderOpenTriggerRoot: string | undefined;
  private readonly tasksWatcher = new TasksWatcher(() => {
    void this.refreshTasksFromDisk();
  });
  private subagentViewerTargetToolCallId: string | null = null;
  private gitRefreshInFlight: Promise<void> | null = null;
  private workspaceContentInvalidation: WorkspaceContentInvalidation | undefined;
  private workspaceContentInvalidationWorkspaceRoot = "";
  private contextUsageCatalogRefreshInFlight: Promise<void> | null = null;
  private pendingContextUsageCatalogRefresh:
    | {
        bundle: SessionBundle;
        usage: { inputTokens: number };
        activeModel: ContextUsageModelProfile;
      }
    | undefined;
  private gitRefreshQueued = false;
  private readonly todoClearingBySession = new Map<
    string,
    {
      untilUnixMs: number;
      items: HostTodoRecord[];
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private lastToolSnapshotLogSignature: string | undefined;
  /** buildSnapshot is called at high frequency; the MCP servers / hooks lists are cached by workspace+binding key and explicitly invalidated where config add/remove commands run. */
  private mcpServersListCache:
    | { key: string; items: ReturnType<typeof listDesktopMcpServersFromDisk> }
    | undefined;
  private hooksListCache:
    | { key: string; items: ReturnType<typeof listDesktopHookListItems> }
    | undefined;
  /** One MCP catalog per workspace — survives per-session DesktopToolExecutor rebuilds. */
  private readonly mcpServiceByWorkspaceRoot = new Map<string, McpService>();
  private readonly lspServiceByWorkspaceRoot = new Map<
    string,
    import("@spiritagent/lsp").LspService
  >();
  private lspSnapshot = defaultDesktopLspSnapshot();
  private visiblePaneSessionIds: string[] = [];
  private readonly paneSessionSliceCache = new Map<
    string,
    { signature: string; slice: PaneSessionSlice }
  >();
  private pendingWorkspaceCapabilityTrust: WorkspaceCapabilityTrustRequest | undefined;
  private pendingExtensionUi: DesktopPendingExtensionUi | undefined;
  private pendingExtensionUiWaiter:
    | { requestId: string; resolve: (result: unknown) => void }
    | undefined;
  private pendingExtensionHostRequests: DesktopPendingExtensionHostRequest[] = [];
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
        runtime: unknown;
      }
    | undefined;
  private pendingRemoteWorkspaceCapabilityTrust:
    | {
        requestId: string;
        runtime: unknown;
        finish: () => void;
      }
    | undefined;
  /** True once the current pending trust prompt has had a macrotask to reach the renderer. */
  private capabilityTrustPromptShown = false;
  private readonly tasksTrustPromptQueue = new WorkspaceTasksTrustPromptQueue({
    getPending: () => this.pendingWorkspaceCapabilityTrust,
    setPending: (request) => {
      this.setCapabilityTrustPending(request);
    },
    isPromptShown: () => this.capabilityTrustPromptShown,
    getTail: () => this.workspaceCapabilityTrustTail,
    setTail: (tail) => {
      this.workspaceCapabilityTrustTail = tail;
    },
    emit: () => this.emitCapabilityTrustSnapshotUpdate(),
    apply: (waiter, decision) => this.applyTasksCapabilityTrustDecision(waiter, decision),
  });
  private readonly mcpTrustPromptQueue = new WorkspaceMcpTrustPromptQueue({
    getPending: () => this.pendingWorkspaceCapabilityTrust,
    setPending: (request) => {
      this.setCapabilityTrustPending(request);
    },
    isPromptShown: () => this.capabilityTrustPromptShown,
    getTail: () => this.workspaceCapabilityTrustTail,
    setTail: (tail) => {
      this.workspaceCapabilityTrustTail = tail;
    },
    emit: () => this.emitCapabilityTrustSnapshotUpdate(),
    apply: (waiter, decision) => this.applyMcpCapabilityTrustDecision(waiter, decision),
  });
  /** Serialize trust prompts so one reply cannot authorize multiple workspaces. */
  private workspaceCapabilityTrustTail: Promise<void> = Promise.resolve();
  /** sessionStart may await interactive trust; never run it while holding runSerialized. */
  private sessionStartTail: Promise<void> = Promise.resolve();

  private orchestrationFor(bundle: SessionBundle): {
    runtimeEvents: DesktopRuntimeEventOrchestrator;
    conversationSnapshotView: DesktopConversationSnapshotView;
  } {
    let existing = this.bundleOrchestrations.get(bundle);
    if (existing) {
      return existing;
    }
    existing = this.createBundleOrchestration(bundle);
    this.bundleOrchestrations.set(bundle, existing);
    return existing;
  }

  private activeOrchestration() {
    return this.orchestrationFor(this.activeBundle());
  }

  private modelCommandContext(): HostModelCommandContext {
    return {
      runSerialized: <T>(work: () => Promise<T>, label?: string) => this.runSerialized(work, label),
      ensureInitialized: (options) => this.ensureInitialized(undefined, options),
      requireState: () => this.requireState(),
      activeBundle: () => this.activeBundle(),
      isRuntimeBusy: () => this.runtime?.isBusy() === true,
      refreshRuntime: () => this.refreshRuntime(),
      refreshActiveModelTransportConfig: () => this.refreshActiveModelTransportConfig(),
      refreshModelKeyPresence: () => this.refreshModelKeyPresence(),
      flushDeferredRuntimeRefreshIfIdle: () => this.flushDeferredRuntimeRefreshIfIdle(),
      persistCurrentSessionIfNeeded: () => this.persistCurrentSessionIfNeeded(),
      clearActiveContextUsage: () => this.clearActiveBundleContextUsage(),
      setLastRuntimeError: (error) => {
        this.lastRuntimeError = error;
      },
      buildSnapshot: () => this.buildSnapshot(),
      disposeAllLspServices: () => this.disposeAllLspServices(),
      invalidateToolExecutors: () => this.invalidateToolExecutors(),
      applyWebToolExposureToRuntimes: (exposure) => this.applyWebToolExposureToRuntimes(exposure),
      refreshLspSnapshot: () => this.refreshLspSnapshot(),
      updateProviderModel: async (instanceId, model) => {
        await this.callDaemonProviderRpc("provider.models.update", { instanceId, model });
      },
    };
  }

  private async refreshLspSnapshot(): Promise<void> {
    const state = this.state;
    this.lspSnapshot = state
      ? await buildDesktopLspSnapshot(state.config)
      : defaultDesktopLspSnapshot();
  }

  private async disposeAllLspServices(): Promise<void> {
    await disposeAllLspServices(this.lspServiceByWorkspaceRoot);
  }

  private invalidateToolExecutors(): void {
    this.toolExecutor = undefined;
    for (const bundle of this.sessionRegistry.all()) {
      bundle.toolExecutor = undefined;
    }
  }

  /**
   * Best-effort live push of the web tool toggles to every attached daemon
   * session; a failed push is logged and dropped (the next attach re-syncs).
   */
  private async applyWebToolExposureToRuntimes(exposure: {
    webFetchEnabled: boolean;
  }): Promise<void> {
    const runtimes = new Set<DesktopHostRuntime>();
    if (this.runtime) {
      runtimes.add(this.runtime);
    }
    for (const bundle of this.sessionRegistry.all()) {
      if (bundle.runtime) {
        runtimes.add(bundle.runtime);
      }
    }
    await Promise.all(
      [...runtimes].map(async (runtime) => {
        try {
          await runtime.clientCall("session.setWebToolExposure", {
            webFetchEnabled: exposure.webFetchEnabled,
          });
        } catch (error) {
          console.warn("[desktop-host] setWebToolExposure push failed", error);
        }
      }),
    );
  }

  private extensionCommandContext(): HostExtensionCommandContext {
    return {
      runSerialized: <T>(work: () => Promise<T>, label?: string) => this.runSerialized(work, label),
      ensureInitialized: (workspaceRootOverride, options) =>
        this.ensureInitialized(workspaceRootOverride, options),
      isInitialized: () => this.initialized,
      requireState: () => this.requireState(),
      isRuntimeBusy: () => this.runtime?.isBusy() === true,
      requireRuntime: () => this.requireRuntime(),
      requireToolExecutor: () => this.requireToolExecutor(),
      toolExecutor: () => this.toolExecutor,
      sharedMcpServiceForWorkspace: (workspaceRoot, workspaceBinding) =>
        this.sharedMcpServiceForWorkspace(workspaceRoot, workspaceBinding),
      extensionManager: () => this.daemonExtensionCommandClient(),
      refreshExtensionsList: () => this.refreshExtensionsList(),
      refreshRuntime: () => this.refreshRuntime(),
      refreshRuntimeAfterExtensionMutation: () => this.refreshRuntimeAfterExtensionMutation(),
      persistCurrentSessionIfNeeded: () => this.persistCurrentSessionIfNeeded(),
      dispatchExtensionEvent: (event, options) => this.dispatchExtensionEvent(event, options),
      requireEnabledSkillEntry: (skillName) => this.requireEnabledSkillEntry(skillName),
      submitUserTurnAfterInitialized: (text, options) =>
        this.submitUserTurnAfterInitialized(text, options),
      appendInlineAssistantReply: (displayText, assistantText) =>
        this.appendInlineAssistantReply(displayText, assistantText),
      setLastRuntimeError: (error) => {
        this.lastRuntimeError = error;
      },
      invalidateConfigListCaches: () => this.invalidateConfigListCaches(),
      buildSnapshot: () => this.buildSnapshot(),
    };
  }

  private workspaceGitCommandContext(): HostWorkspaceGitCommandContext {
    return {
      runSerialized: <T>(work: () => Promise<T>, label?: string) => this.runSerialized(work, label),
      ensureInitialized: (workspaceRootOverride, options) =>
        this.ensureInitialized(workspaceRootOverride, options),
      requireState: () => this.requireState(),
      isRuntimeBusy: () => this.runtime?.isBusy() === true,
      activeBundle: () => this.activeBundle(),
      activeSessionId: () => this.sessionRegistry.activeSessionId(),
      bundleRuntimeIsBusy: (sessionId) => isSessionBundleBusy(this.sessionRegistry.get(sessionId)),
      bundleForSessionId: (sessionId) => this.sessionRegistry.get(sessionId),
      refreshGitState: () => this.refreshGitState(),
      refreshRuntimeForActiveBundle: () => this.refreshRuntimeForBundle(this.activeBundle()),
      syncActiveRuntimePointer: () => this.syncActiveRuntimePointer(),
      startDreamCollectorIfNeeded: () => this.startDreamCollectorIfNeeded(),
      runCoalescedGitRefresh: () => this.runCoalescedGitRefresh(),
      hasState: () => Boolean(this.state),
      buildSnapshot: () => this.buildSnapshot(),
      clearCodeCompletionStateForWorkspace: (workspaceRoot) =>
        this.clearCodeCompletionState(workspaceRoot),
      allowedHostFileRoots: () => this.collectAllowedHostFileRoots(),
    };
  }

  private collectAllowedHostFileRoots(): string[] {
    const roots = new Set<string>();
    if (this.state?.workspaceRoot?.trim()) {
      roots.add(this.state.workspaceRoot.trim());
    }
    for (const root of this.state?.config.recentWorkspaces ?? []) {
      if (root?.trim()) {
        roots.add(root.trim());
      }
    }
    for (const bundle of this.sessionRegistry.all()) {
      if (bundle.workspaceRoot?.trim()) {
        roots.add(bundle.workspaceRoot.trim());
      }
      if (bundle.worktreePath?.trim()) {
        roots.add(bundle.worktreePath.trim());
      }
    }
    return [...roots];
  }

  private getCodeCompletionJournal(workspaceRoot: string): CodeCompletionEditJournal {
    let journal = this.codeCompletionJournalsByWorkspaceRoot.get(workspaceRoot);
    if (!journal) {
      journal = new CodeCompletionEditJournal();
      this.codeCompletionJournalsByWorkspaceRoot.set(workspaceRoot, journal);
    }
    return journal;
  }

  private clearCodeCompletionState(workspaceRoot: string): void {
    this.codeCompletionJournalsByWorkspaceRoot.delete(workspaceRoot);
    const activeRequestId = this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot);
    if (activeRequestId) {
      this.activeCodeCompletionRequestIdByWorkspaceRoot.delete(workspaceRoot);
      void this.callDaemonProviderRpc("provider.codeCompletion.abort", {
        requestId: activeRequestId,
      }).catch(() => undefined);
    }
  }

  private sessionTurnContext(): SessionTurnOrchestratorContext {
    return {
      runSerialized: <T>(work: () => Promise<T>, label?: string) => this.runSerialized(work, label),
      ensureInitialized: (workspaceRootOverride, options) =>
        this.ensureInitialized(workspaceRootOverride, options),
      requireRuntime: () => this.requireRuntime(),
      requireState: () => this.requireState(),
      requireConfig: () => this.requireState().config,
      resolveApiKeyForConfigModel: (model) =>
        resolveApiKeyForConfigModel(this.requireState().config, model),
      resolveModelCapabilities: (ref) =>
        this.providerModelProfilesByRef.get(modelRefKey(ref))?.capabilities,
      activeBundle: () => this.activeBundle(),
      allBundles: () => this.sessionRegistry.all(),
      bundleNeedsRuntimeProjection: (bundle) => remoteDesktopRuntimeNeedsProjection(bundle.runtime),
      getActiveBundle: () => this.sessionRegistry.getActive(),
      activeSessionId: () => this.sessionRegistry.activeSessionId(),
      emitLiveSnapshotUpdate: () => this.emitLiveSnapshotUpdate(),
      requestLiveSnapshotEmit: () => this.requestThrottledLiveSnapshotEmit(),
      notifySessionListUpdated: () => this.notifySessionListUpdated(),
      refreshRuntimeForBundle: (bundle) => this.refreshRuntimeForBundle(bundle),
      syncActiveRuntimePointer: () => this.syncActiveRuntimePointer(),
      clearAssistantContinuationMarkers: (bundle) => this.clearAssistantContinuationMarkers(bundle),
      allocateMessageId: (bundle) => this.allocateMessageId(bundle),
      resetStreamingPlacementState: (full, bundle) =>
        this.resetStreamingPlacementState(full, bundle),
      persistCurrentSessionIfNeeded: (bundle) => this.persistCurrentSessionIfNeeded(bundle),
      dispatchUserMessageExtensionEvent: (text, displayText, messageId) =>
        this.dispatchExtensionEvent({
          type: "onUserMessage",
          detail: {
            text,
            displayText,
            messageId,
          },
        }),
      ensureToolExecutor: (bundle) => this.ensureToolExecutor(bundle),
      refreshArchiveFromRuntime: (bundle) => this.refreshArchiveFromRuntime(bundle),
      orchestrationFor: (bundle) => this.orchestrationFor(bundle),
      rebuildMessageTimelineFromMessages: (bundle) =>
        this.rebuildMessageTimelineFromMessages(bundle),
      flushDeferredRuntimeRefreshIfIdle: (bundle) => this.flushDeferredRuntimeRefreshIfIdle(bundle),
      refreshTodoSnapshotForBundle: (bundle) => this.refreshTodoSnapshotForBundle(bundle),
      buildSnapshot: () => this.buildSnapshot(),
      startDreamCollectorIfNeeded: () => this.startDreamCollectorIfNeeded(),
      persistSessionBundle: (bundle) => this.persistSessionBundle(bundle),
      syncSubagentToolStreamingOutput: (bundle) => this.syncSubagentToolStreamingOutput(bundle),
      markInterruptedToolsInCurrentTurn: () => this.markInterruptedToolsInCurrentTurn(),
      markAssistantMessageContinuable: (content) => this.markAssistantMessageContinuable(content),
      markLatestRenderableAssistantMessageContinuableInCurrentTurn: () =>
        this.markLatestRenderableAssistantMessageContinuableInCurrentTurn(),
      latestContinuableAssistantMessage: () => this.latestContinuableAssistantMessage(),
      insertUserApprovalReplyMessage: (content, pendingToolCallId) =>
        this.insertUserApprovalReplyMessage(content, pendingToolCallId),
      normalizeApprovalDecision,
      runSessionEndForActive: (reason) => this.runSessionEndForBundle(this.activeBundle(), reason),
      worktreeBootstrapHost: this.worktreeBootstrapHost(),
    };
  }

  private worktreeBootstrapHost(): WorktreeBootstrapHostContext {
    return {
      validateWorktreeBootstrapPreconditions: () => this.validateWorktreeBootstrapPreconditions(),
      executeWorktreeBootstrap: (userPrompt) =>
        this.executeWorktreeBootstrapForActiveBundle(userPrompt),
      setLastRuntimeError: (error) => {
        this.lastRuntimeError = error;
      },
    };
  }

  private validateWorktreeBootstrapPreconditions(): void {
    const state = this.requireState();
    const bundle = this.activeBundle();

    if (!state.git.isRepository) {
      throw new Error(i18n.t("error.notGitRepoForWorktree"));
    }

    const baseBranch = bundle.pendingGitBranch ?? state.git.branch;
    if (!baseBranch) {
      throw new Error(i18n.t("error.cannotDetermineBaseBranch"));
    }
    if (!state.git.branches.includes(baseBranch)) {
      throw new Error(i18n.t("error.baseBranchNotFound", { branch: baseBranch }));
    }
  }

  private async runSessionEndForBundle(
    bundle: SessionBundle,
    reason: SessionEndHookInput["reason"],
  ): Promise<void> {
    await runRemoteDesktopSessionEnd(bundle.runtime, reason);
  }

  private async runSessionStartForBundle(
    bundle: SessionBundle,
    source: SessionStartHookInput["source"],
  ): Promise<void> {
    await runRemoteDesktopSessionStart(bundle.runtime, source);
  }

  // Merging new content into a trust prompt is only safe before the user can see it; the
  // flag flips one macrotask after the pending request is emitted (identity-guarded so a
  // replaced pending request never flips an older marker).
  private setCapabilityTrustPending(request: WorkspaceCapabilityTrustRequest): void {
    this.pendingWorkspaceCapabilityTrust = request;
    this.capabilityTrustPromptShown = false;
    setImmediate(() => {
      if (this.pendingWorkspaceCapabilityTrust === request) {
        this.capabilityTrustPromptShown = true;
      }
    });
  }

  private enqueueRemoteWorkspaceCapabilityTrust(
    requestId: string,
    request: WorkspaceCapabilityTrustRequest,
    runtime: unknown,
  ): void {
    this.workspaceCapabilityTrustTail = this.workspaceCapabilityTrustTail
      .catch(() => undefined)
      .then(
        () =>
          new Promise<void>((finish) => {
            this.setCapabilityTrustPending(request);
            this.pendingRemoteWorkspaceCapabilityTrust = {
              requestId,
              runtime,
              finish,
            };
            this.emitLiveSnapshotUpdate();
          }),
      );
    void this.workspaceCapabilityTrustTail;
  }

  /**
   * Queue sessionStart off the runSerialized critical section. Trust prompts await the
   * user and must not hold the host mutex (otherwise openSession / bootstrap stall).
   */
  private scheduleSessionStartForBundle(
    bundle: SessionBundle,
    source: SessionStartHookInput["source"],
  ): void {
    const bundleId = bundle.id;
    this.sessionStartTail = this.sessionStartTail
      .catch(() => undefined)
      .then(async () => {
        const target = this.sessionRegistry.get(bundleId);
        if (!target) {
          return;
        }
        try {
          await this.runSessionStartForBundle(target, source);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error("[desktop-host] sessionStart failed", { bundleId, source, error });
          this.lastRuntimeError = message;
          this.emitLiveSnapshotUpdate();
        }
      });
    void this.sessionStartTail;
  }

  private sessionActivationContext(): SessionActivationContext {
    return {
      runSerialized: <T>(work: () => Promise<T>, label?: string) => this.runSerialized(work, label),
      ensureInitialized: (workspaceRootOverride, options) =>
        this.ensureInitialized(workspaceRootOverride, options),
      requireState: () => this.requireState(),
      isInitialized: () => this.initialized,
      currentWorkspaceRoot: () => this.state?.workspaceRoot,
      currentRuntime: () => this.runtime,
      sessionRegistry: () => this.sessionRegistry,
      persistSessionBundle: (bundle) => this.persistSessionBundle(bundle),
      prepareNewSessionBundle: (bundle) => this.prepareNewSessionBundle(bundle),
      resetStreamingPlacementState: (full, bundle) =>
        this.resetStreamingPlacementState(full, bundle),
      findEphemeralSession: (sessionId) => this.findEphemeralSession(sessionId),
      createMessageTimelineFromMessages: (messages, timelineSnapshot) =>
        this.createMessageTimelineFromMessages(messages, timelineSnapshot),
      syncPlanStateForBundle: (bundle) => this.syncPlanStateForBundle(bundle),
      syncHostWorkspaceRootToActiveBundle: (bundle) =>
        this.syncHostWorkspaceRootToActiveBundle(bundle),
      syncHostActiveModelToActiveBundle: (bundle) => this.syncHostActiveModelToActiveBundle(bundle),
      tickSession: (bundle) => this.tickSession(bundle),
      syncActiveRuntimePointer: () => this.syncActiveRuntimePointer(),
      refreshTodoSnapshotForBundle: (bundle) => this.refreshTodoSnapshotForBundle(bundle),
      flushDeferredRuntimeRefreshIfIdle: (bundle) => this.flushDeferredRuntimeRefreshIfIdle(bundle),
      ensureToolExecutor: (bundle) => this.ensureToolExecutor(bundle),
      refreshRuntimeForBundle: (bundle) => this.refreshRuntimeForBundle(bundle),
      setLastRuntimeError: (error) => {
        this.lastRuntimeError = error;
      },
      scheduleSessionExtensionWarmup: (event) =>
        this.scheduleExtensionWarmup({ type: "session", event }),
      buildSnapshot: () => this.buildSnapshot(),
      buildSnapshotProjectedForBundle: (bundle) => this.buildSnapshotProjectedForBundle(bundle),
      clearSubagentViewerTarget: () => this.clearSubagentViewerTarget(),
      runSessionEndForBundle: (bundle, reason) => this.runSessionEndForBundle(bundle, reason),
      runSessionStartForBundle: async (bundle, source) => {
        this.scheduleSessionStartForBundle(bundle, source);
      },
    };
  }

  private paneSessionScopeContext(): PaneSessionScopeHostContext {
    return {
      sessionRegistry: () => this.sessionRegistry,
      syncActiveRuntimePointer: () => this.syncActiveRuntimePointer(),
    };
  }

  private sessionSplitContext(): SessionSplitHostContext {
    return {
      ...this.sessionActivationContext(),
      visiblePaneSessionIds: () => this.visiblePaneSessionIds,
      setVisiblePaneSessionIds: (sessionIds) => {
        this.visiblePaneSessionIds = [...sessionIds];
        this.sessionRegistry.setProtectedSessionIds(sessionIds);
      },
    };
  }

  private paneWorkspaceContext(): PaneWorkspaceHostContext {
    return {
      ...this.sessionSplitContext(),
      adoptProjectWorkspaceForForeground: async (workspaceRoot, options) => {
        await this.adoptWorkspaceRootForActiveBundle(workspaceRoot, options);
        const state = this.requireState();
        state.workspaceBinding = "project";
        state.config = {
          ...state.config,
          workspaceBinding: "project",
          recentWorkspaces: mergeRecentWorkspaceRoots(state.config.recentWorkspaces, workspaceRoot),
          lastProjectWorkspaceRoot: workspaceRoot,
        };
        await saveConfig(state.config);
      },
      adoptNoWorkspaceForForeground: (options) =>
        this.adoptNoWorkspaceBindingForActiveBundle(options),
      refreshRuntimeForBundle: (bundle) => this.refreshRuntimeForBundle(bundle),
      invalidatePaneSessionSliceCache: (sessionId) => {
        this.paneSessionSliceCache.delete(sessionId);
      },
      invalidateAllPaneSessionSliceCache: () => {
        this.paneSessionSliceCache.clear();
      },
    };
  }

  private async ensureVisiblePaneScopedGit(): Promise<void> {
    if (this.visiblePaneSessionIds.length <= 1) {
      return;
    }
    await ensureVisiblePaneScopedGitSnapshots(this.paneWorkspaceContext());
    this.paneSessionSliceCache.clear();
  }

  private paneModelContext(): PaneModelHostContext {
    return {
      ...this.sessionSplitContext(),
      adoptActiveModelForForeground: (modelRef) => this.adoptActiveModelForForeground(modelRef),
      refreshRuntimeForBundle: (bundle) => this.refreshRuntimeForBundle(bundle),
      invalidatePaneSessionSliceCache: (sessionId) => {
        this.paneSessionSliceCache.delete(sessionId);
      },
      invalidateAllPaneSessionSliceCache: () => {
        this.paneSessionSliceCache.clear();
      },
      persistCurrentSessionIfNeeded: () => this.persistCurrentSessionIfNeeded(),
    };
  }

  private async adoptActiveModelForForeground(modelRef: ModelRef): Promise<void> {
    const state = this.requireState();
    const bundle = this.activeBundle();
    const activeProfile = resolveModelProfile(state.config, modelRef);
    if (!activeProfile) {
      throw new Error(i18n.t("error.modelNotFound", { model: modelRef.name }));
    }
    const resolvedRef = activeProfile.ref;

    const modelChanged = !modelRefsEqual(state.config.activeModel, resolvedRef);
    bundle.activeModel = resolvedRef;
    const runtimeBusy = bundle.runtime?.isBusy() === true;
    if (!modelChanged) {
      if (!runtimeBusy) {
        await this.refreshRuntimeForBundle(bundle);
      }
      this.syncActiveRuntimePointer();
      return;
    }

    state.config.activeModel = resolvedRef;
    await saveConfig(state.config);
    this.clearActiveBundleContextUsage();
    if (runtimeBusy) {
      bundle.deferredRuntimeRefreshWhileBusy = true;
    } else {
      await this.refreshRuntimeForBundle(bundle);
    }
    this.syncActiveRuntimePointer();
  }

  private async syncHostActiveModelToActiveBundle(
    bundle: SessionBundle = this.activeBundle(),
  ): Promise<boolean> {
    const state = this.requireState();
    if (!needsHostActiveModelSync(bundle, state)) {
      return false;
    }
    await this.adoptActiveModelForForeground(resolveEffectivePaneActiveModel(bundle, state));
    return true;
  }

  private sideChatSessionContext(): SideChatSessionHostContext {
    const split = this.sessionSplitContext();
    return {
      ...split,
      requireRuntime: () => this.requireRuntime(),
      currentRuntime: () => this.runtime,
      isBundleConversationBusy: (bundle) => this.isBundleConversationBusy(bundle),
      isBundleReadOnly: (bundle) => bundle.activeSession?.readOnly === true,
    };
  }

  private isBundleConversationBusy(bundle: SessionBundle): boolean {
    if (this.sessionRegistry.isBundleBusy(bundle)) {
      return true;
    }
    if (isSessionBundleBusy(bundle)) {
      return true;
    }
    return bundle.queuedUserTurns.length > 0;
  }

  private forkSessionContext(): ForkSessionHostContext {
    const activation = this.sessionActivationContext();
    return {
      ...activation,
      requireRuntime: () => this.requireRuntime(),
      isConversationBusy: () => {
        const runtime = this.runtime;
        const bundle = this.sessionRegistry.getActive();
        if (!runtime || !bundle) {
          return false;
        }
        if (runtime.isBusy()) {
          return true;
        }
        const snapshot = this.buildSnapshot();
        return (
          snapshot.conversation.pendingToolApproval !== undefined ||
          snapshot.conversation.pendingQuestions !== undefined
        );
      },
      isActiveSessionReadOnly: () => this.activeBundle().activeSession?.readOnly === true,
      notifySessionListUpdated: () => this.notifySessionListUpdated(),
    };
  }

  private dreamCollectorContext(): DreamCollectorServiceContext {
    return {
      state: () => this.state,
      initialized: () => this.initialized,
      runtimeBusy: () => this.runtime?.isBusy() === true,
      running: () => this.dreamCollectorRunning,
      setRunning: (running) => {
        this.dreamCollectorRunning = running;
      },
      lastTickUnixMs: () => this.dreamCollectorLastTickUnixMs,
      setLastTickUnixMs: (value) => {
        this.dreamCollectorLastTickUnixMs = value;
      },
      status: () => this.dreamCollectorStatus,
      setStatus: (next) => this.setDreamCollectorStatus(next),
      runSerialized: <T>(work: () => Promise<T>, label?: string) => this.runSerialized(work, label),
      activeBundle: () => this.activeBundle(),
      refreshRuntime: () => this.refreshRuntime(),
      clearLastRuntimeError: () => {
        this.lastRuntimeError = "";
      },
    };
  }

  /** When a bundle is passed, the context applies to that bundle (background queue drain); otherwise it defaults to the foreground active one. */
  private conversationContinuationContext(bundle?: SessionBundle): ConversationContinuationContext {
    return {
      activeBundle: () => bundle ?? this.activeBundle(),
      activeSessionId: () => this.sessionRegistry.activeSessionId(),
      lastToolSnapshotLogSignature: () => this.lastToolSnapshotLogSignature,
      setLastToolSnapshotLogSignature: (signature) => {
        this.lastToolSnapshotLogSignature = signature;
      },
    };
  }

  private sessionTodosContext(): SessionTodosHostContext {
    return {
      todoClearingBySession: () => this.todoClearingBySession,
      runSerialized: <T>(work: () => Promise<T>, label?: string) => this.runSerialized(work, label),
      getActiveBundle: () => this.sessionRegistry.getActive(),
      emitLiveSnapshotUpdate: () => this.emitLiveSnapshotUpdate(),
    };
  }

  private hostInitializationContext(): HostInitializationContext {
    return {
      initialized: () => this.initialized,
      state: () => this.state,
      setState: (state) => {
        this.state = state;
      },
      setInitialized: (initialized) => {
        this.initialized = initialized;
      },
      setLastRuntimeError: (error) => {
        this.lastRuntimeError = error;
      },
      setToolExecutor: (executor) => {
        this.toolExecutor = executor;
      },
      sessionRegistry: () => this.sessionRegistry,
      resetStreamingPlacementState: (full) => this.resetStreamingPlacementState(full),
      refreshExtensionsList: (options) => this.refreshExtensionsList(options),
      seedBuiltInExtensions: async () => {
        await this.callDaemonExtensionRpc("host.ensureBuiltInExtensions", {});
      },
      refreshRuntime: () => this.refreshRuntime(),
      refreshLspSnapshot: () => this.refreshLspSnapshot(),
      deactivateExtensions: async () => {},
      invalidateExtensionWarmup: () => this.invalidateExtensionWarmup(),
      scheduleExtensionWarmup: (trigger) => this.scheduleExtensionWarmup(trigger),
      loadDesktopPlanSnapshot,
      evaluateWorkspaceTasksTrust: (reason) => {
        void this.evaluateWorkspaceTasksTrust(reason);
        void this.evaluateWorkspaceMcpTrust();
      },
      clearCodeCompletionState: (workspaceRoot) => this.clearCodeCompletionState(workspaceRoot),
    };
  }

  private createBundleOrchestration(bundle: SessionBundle): {
    runtimeEvents: DesktopRuntimeEventOrchestrator;
    conversationSnapshotView: DesktopConversationSnapshotView;
  } {
    const conversationSnapshotView = new DesktopConversationSnapshotView();
    const runtimeEvents = new DesktopRuntimeEventOrchestrator({
      runtime: () => bundle.runtime,
      messageTimeline: () => bundle.messageTimeline,
      takeNextAssistantSegmentKind: () => this.takeNextTimelineAssistantSegmentKind(bundle),
      currentWorkspaceRoot: () => bundle.workspaceRoot,
      mcpToolDisplayTitles: (server, tool) =>
        (bundle.toolExecutor ?? this.toolExecutor)?.mcpToolDisplayTitles(server, tool),
      clearCurrentTurnSkills: () => {
        bundle.currentTurnSkills = [];
      },
      setLastRuntimeError: (error) => {
        this.lastRuntimeError = error;
      },
      refreshArchiveFromRuntime: () => this.refreshArchiveFromRuntime(bundle),
      dispatchExtensionEvent: (event) => {
        void this.dispatchExtensionEvent(event);
      },
      onTodoStoreMutated: () => {
        void this.runSerialized(async () => {
          await this.refreshTodoSnapshotForBundle(bundle);
          if (bundle.id === this.sessionRegistry.activeSessionId()) {
            this.emitLiveSnapshotUpdate();
          }
        });
      },
      todoItemsBeforeWrite: () =>
        bundle.cachedTodoSnapshot?.items.map(({ title, status }) => ({ title, status })) ?? [],
      lineDeltaForDeleteFile: (inputPath) =>
        lineDeltaForDeleteFilePath(
          { workspaceRoot: bundle.workspaceRoot, spiritDataDir: spiritDataDir() },
          inputPath,
        ),
      deleteFileBaselineForPath: (inputPath) =>
        deleteFileBaselineTextForPath(
          { workspaceRoot: bundle.workspaceRoot, spiritDataDir: spiritDataDir() },
          inputPath,
        ),
      resolveActiveModel: () => {
        const state = this.state;
        if (!state) {
          return undefined;
        }
        const activeModelRef = resolveEffectivePaneActiveModel(bundle, state);
        const profile = resolveModelProfile(state.config, activeModelRef);
        if (!profile) {
          return undefined;
        }
        if (profile.contextLength === undefined) {
          const cached = this.providerModelProfilesByRef.get(modelRefKey(activeModelRef));
          if (cached?.contextLength !== undefined) {
            return { ...profile, contextLength: cached.contextLength };
          }
        }
        return profile;
      },
      resolveCatalogHints: () => [],
      supportsCatalogRefresh: (model) =>
        model.providerId !== undefined &&
        !this.contextUsageCatalogAttempted.has(
          modelRefKey({ providerId: model.providerId, name: model.name }),
        ),
      setLastInputTokens: (inputTokens) => {
        bundle.lastInputTokens = inputTokens;
      },
      setContextUsage: (usage) => {
        bundle.contextUsage = usage;
      },
      refreshContextUsageCatalog: ({ usage, activeModel }) => {
        void this.refreshContextUsageCatalogForBundle(bundle, usage, activeModel);
      },
    });
    return { runtimeEvents, conversationSnapshotView };
  }

  private syncActiveRuntimePointer(): void {
    this.runtime = this.sessionRegistry.getActive()?.runtime;
  }

  async bootstrap(request?: BootstrapRequest): Promise<DesktopSnapshot> {
    const requestedLocale = request?.locale?.trim() || undefined;
    const snapshot = await this.runSerialized(async () => {
      const wasInitialized = Boolean(this.state);
      const allowLocaleChange = !wasInitialized || !request?.isolateSession;
      if (allowLocaleChange && requestedLocale && i18n.language !== requestedLocale) {
        await i18n.changeLanguage(requestedLocale);
      }
      await this.ensureInitialized(request?.workspaceRoot, {
        workspaceBinding: request?.workspaceBinding,
        deferExtensionWarmup: true,
        ...(request?.workspaceBinding === "none" ? { preserveRecentWorkspaces: true } : {}),
      });
      if (wasInitialized && this.lastRelocalizedExtensionsLocale !== i18n.language) {
        await this.relocalizeExtensionsForLocale();
        this.emitLiveSnapshotUpdate();
      }
      this.startDreamCollectorMonitorIfNeeded();
      this.startAutomationSchedulerMonitorIfNeeded();
      await this.refreshAutomationsListCache();
      if (request?.isolateSession) {
        this.clearSubagentViewerTarget();
        const state = this.requireState();
        const bundle = this.sessionRegistry.beginNewBackground(state.workspaceRoot);
        const basicInfoHost = basicInfoHostFromClientHost(request.clientHost);
        if (basicInfoHost) {
          bundle.basicInfoHost = basicInfoHost;
        }
        await this.prepareNewSessionBundle(bundle);
        this.lastRuntimeError = "";
        const projected = this.buildSnapshotProjectedForBundle(bundle);
        if (wasInitialized && requestedLocale && requestedLocale !== i18n.language) {
          const localized = await this.projectExtensionsForLocale(requestedLocale);
          return {
            ...projected,
            ...localized,
          };
        }
        return projected;
      }
      const active = this.activeBundle();
      const basicInfoHost = basicInfoHostFromClientHost(request?.clientHost);
      if (basicInfoHost) {
        active.basicInfoHost = basicInfoHost;
      }
      return this.buildSnapshot();
    }, "bootstrap");
    await this.prepareWorkspaceToolTabsRestore();
    this.scheduleExtensionWarmup({ type: "startup", workspaceRoot: snapshot.workspaceRoot });
    return snapshot;
  }

  async syncLocale(request: SyncLocaleRequest): Promise<DesktopSnapshot> {
    const nextLocale = request?.locale?.trim();
    return this.runSerialized(async () => {
      if (nextLocale && i18n.language !== nextLocale) {
        await i18n.changeLanguage(nextLocale);
      }
      if (!this.state) {
        await this.ensureInitialized();
      } else {
        await this.relocalizeExtensionsForLocale();
      }
      const snapshot = this.buildSnapshot();
      this.emitLiveSnapshotUpdate();
      return snapshot;
    }, "sync-locale");
  }

  subscribeDreamUpdates(listener: (snapshot: DesktopSnapshot) => void): () => void {
    this.dreamUpdateListeners.add(listener);
    this.startDreamCollectorMonitorIfNeeded();
    return () => {
      this.dreamUpdateListeners.delete(listener);
    };
  }

  publishSnapshot(): void {
    this.emitLiveSnapshotUpdate();
  }

  async refreshRemoteControlConfig(): Promise<void> {
    if (!this.state) return;
    const config = await loadConfig();
    const state = this.requireState();
    state.config.webHost = config.webHost;
    this.emitLiveSnapshotUpdate();
  }

  subscribeAutomationsUpdates(listener: (snapshot: DesktopSnapshot) => void): () => void {
    this.automationUpdateListeners.add(listener);
    this.startAutomationSchedulerMonitorIfNeeded();
    return () => {
      this.automationUpdateListeners.delete(listener);
    };
  }

  subscribeTasksUpdates(listener: (items: DesktopTaskMenuItem[]) => void): () => void {
    this.tasksUpdateListeners.add(listener);
    this.syncTasksWatcher();
    return () => {
      this.tasksUpdateListeners.delete(listener);
    };
  }

  subscribeSessionListUpdates(listener: () => void): () => void {
    this.sessionListUpdateListeners.add(listener);
    return () => {
      this.sessionListUpdateListeners.delete(listener);
    };
  }

  async rememberWorkspaceRoot(request: RememberWorkspaceRequest): Promise<DesktopSnapshot> {
    return rememberWorkspaceRootCommand(this.workspaceGitCommandContext(), request);
  }

  async forgetWorkspace(request: ForgetWorkspaceRequest): Promise<DesktopSnapshot> {
    return forgetWorkspaceRootCommand(this.workspaceGitCommandContext(), request);
  }

  async commitChanges(request: CommitChangesRequest): Promise<DesktopSnapshot> {
    return commitChangesCommand(this.workspaceGitCommandContext(), request);
  }

  async updateConfig(request: UpdateConfigRequest): Promise<DesktopSnapshot> {
    return updateConfigCommand(this.modelCommandContext(), request);
  }

  private cacheProfilesFromInstances(
    instances: readonly import("@spiritagent/api/types").ProviderInspectedInstanceDto[],
  ): void {
    for (const instance of instances) {
      for (const model of instance.models) {
        if (!model.profile) {
          continue;
        }
        const key = modelRefKey({ providerId: instance.id, name: model.name });
        this.providerModelProfilesByRef.set(key, {
          ...(model.profile.contextLength !== undefined
            ? { contextLength: model.profile.contextLength }
            : {}),
          ...(model.profile.capabilities !== undefined
            ? { capabilities: [...model.profile.capabilities] }
            : {}),
        });
      }
    }
  }

  private cacheProfilesFromModelsList(
    response: import("@spiritagent/api/types").ProviderModelsListResponse,
  ): void {
    for (const model of response.catalogModels) {
      const key = modelRefKey({ providerId: response.instanceId, name: model.name });
      this.providerModelProfilesByRef.set(key, {
        ...(model.contextLength !== undefined ? { contextLength: model.contextLength } : {}),
        ...(model.capabilities !== undefined ? { capabilities: [...model.capabilities] } : {}),
      });
    }
    for (const model of response.models) {
      if (!model.profile) {
        continue;
      }
      const key = modelRefKey({ providerId: response.instanceId, name: model.name });
      this.providerModelProfilesByRef.set(key, {
        ...(model.profile.contextLength !== undefined
          ? { contextLength: model.profile.contextLength }
          : {}),
        ...(model.profile.capabilities !== undefined
          ? { capabilities: [...model.profile.capabilities] }
          : {}),
      });
    }
  }

  private cacheProfilesFromModelsRefresh(
    response: import("@spiritagent/api/types").ProviderModelsRefreshResponse,
  ): void {
    for (const model of response.models) {
      const key = modelRefKey({ providerId: response.instanceId, name: model.name });
      this.providerModelProfilesByRef.set(key, {
        ...(model.contextLength !== undefined ? { contextLength: model.contextLength } : {}),
        ...(model.capabilities !== undefined ? { capabilities: [...model.capabilities] } : {}),
      });
      this.contextUsageCatalogAttempted.delete(key);
    }
  }

  private invalidateProviderProfileCache(): void {
    this.providerModelProfilesByRef.clear();
    this.contextUsageCatalogAttempted.clear();
  }

  private async syncAfterProviderMutation(options?: {
    inferencePreferenceOnly?: boolean;
  }): Promise<void> {
    if (!this.state) {
      return;
    }
    await this.runSerialized(async () => {
      const state = this.state;
      if (!state) {
        return;
      }
      const prevActiveModel = state.config.activeModel;
      const nextConfig = await loadConfig();
      state.config = nextConfig;
      this.invalidateProviderProfileCache();
      await this.refreshModelKeyPresence();
      const activeModelChanged = !modelRefsEqual(prevActiveModel, nextConfig.activeModel);
      if (activeModelChanged) {
        this.clearActiveBundleContextUsage();
        this.activeBundle().activeModel = nextConfig.activeModel;
      }
      const inferencePreferenceOnly =
        options?.inferencePreferenceOnly === true && !activeModelChanged;
      if (inferencePreferenceOnly) {
        await this.refreshActiveModelTransportConfig();
      } else if (this.runtime?.isBusy()) {
        this.activeBundle().deferredRuntimeRefreshWhileBusy = true;
        const effectiveActiveModel = resolveEffectivePaneActiveModel(this.activeBundle(), state);
        const listed = effectiveActiveModel.providerId
          ? await this.providerListInstances().catch(() => ({ instances: [] }))
          : { instances: [] };
        const activeInstance = listed.instances.find(
          (entry) => entry.id === effectiveActiveModel.providerId,
        );
        this.activeApiKeyConfigured = Boolean(
          activeInstance && activeInstance.enabled && activeInstance.status === "ready",
        );
      } else {
        this.activeBundle().deferredRuntimeRefreshWhileBusy = false;
        await this.refreshRuntime({ refreshDaemonConfig: true });
      }
      this.emitLiveSnapshotUpdate();
    }, "provider.sync");
  }

  async providerListCatalog(
    request?: import("@spiritagent/api/types").ProviderListCatalogRequest,
  ): Promise<import("@spiritagent/api/types").ProviderListCatalogResponse> {
    return this.callDaemonProviderRpc("provider.listCatalog", request ?? {});
  }

  async providerListInstances(
    request?: import("@spiritagent/api/types").ProviderListInstancesRequest,
  ): Promise<import("@spiritagent/api/types").ProviderListInstancesResponse> {
    const response = await this.callDaemonProviderRpc<
      import("@spiritagent/api/types").ProviderListInstancesResponse
    >("provider.listInstances", request ?? {});
    this.cacheProfilesFromInstances(response.instances);
    return response;
  }

  async providerConnect(
    request: import("@spiritagent/api/types").ProviderConnectRequest,
  ): Promise<import("@spiritagent/api/types").ProviderConnectResponse> {
    const response = await this.callDaemonProviderRpc<
      import("@spiritagent/api/types").ProviderConnectResponse
    >("provider.connect", request);
    await this.syncAfterProviderMutation();
    return response;
  }

  async providerUpdateInstance(
    request: import("@spiritagent/api/types").ProviderUpdateInstanceRequest,
  ): Promise<import("@spiritagent/api/types").ProviderUpdateInstanceResponse> {
    const response = await this.callDaemonProviderRpc<
      import("@spiritagent/api/types").ProviderUpdateInstanceResponse
    >("provider.updateInstance", request);
    await this.syncAfterProviderMutation();
    return response;
  }

  async providerDisconnect(
    request: import("@spiritagent/api/types").ProviderDisconnectRequest,
  ): Promise<import("@spiritagent/api/types").ProviderDisconnectResponse> {
    const response = await this.callDaemonProviderRpc<
      import("@spiritagent/api/types").ProviderDisconnectResponse
    >("provider.disconnect", request);
    await this.syncAfterProviderMutation();
    return response;
  }

  async providerTestConnection(
    request: import("@spiritagent/api/types").ProviderTestConnectionRequest,
  ): Promise<import("@spiritagent/api/types").ProviderTestConnectionResponse> {
    return this.callDaemonProviderRpc("provider.testConnection", request);
  }

  async providerModelsList(
    request: import("@spiritagent/api/types").ProviderModelsListRequest,
  ): Promise<import("@spiritagent/api/types").ProviderModelsListResponse> {
    const response = await this.callDaemonProviderRpc<
      import("@spiritagent/api/types").ProviderModelsListResponse
    >("provider.models.list", request);
    this.cacheProfilesFromModelsList(response);
    return response;
  }

  async providerModelsRefresh(
    request: import("@spiritagent/api/types").ProviderModelsRefreshRequest,
  ): Promise<import("@spiritagent/api/types").ProviderModelsRefreshResponse> {
    const response = await this.callDaemonProviderRpc<
      import("@spiritagent/api/types").ProviderModelsRefreshResponse
    >("provider.models.refresh", request);
    this.cacheProfilesFromModelsRefresh(response);
    return response;
  }

  async providerModelsAdd(
    request: import("@spiritagent/api/types").ProviderModelsAddRequest,
  ): Promise<import("@spiritagent/api/types").ProviderModelsAddResponse> {
    const response = await this.callDaemonProviderRpc<
      import("@spiritagent/api/types").ProviderModelsAddResponse
    >("provider.models.add", request);
    await this.syncAfterProviderMutation();
    return response;
  }

  async providerModelsRemove(
    request: import("@spiritagent/api/types").ProviderModelsRemoveRequest,
  ): Promise<import("@spiritagent/api/types").ProviderModelsRemoveResponse> {
    const response = await this.callDaemonProviderRpc<
      import("@spiritagent/api/types").ProviderModelsRemoveResponse
    >("provider.models.remove", request);
    await this.syncAfterProviderMutation();
    return response;
  }

  async providerModelsUpdate(
    request: import("@spiritagent/api/types").ProviderModelsUpdateRequest,
  ): Promise<import("@spiritagent/api/types").ProviderModelsUpdateResponse> {
    const response = await this.callDaemonProviderRpc<
      import("@spiritagent/api/types").ProviderModelsUpdateResponse
    >("provider.models.update", request);
    await this.syncAfterProviderMutation({ inferencePreferenceOnly: true });
    return response;
  }

  async providerAuthBegin(
    request: import("@spiritagent/api/types").ProviderAuthBeginRequest,
  ): Promise<import("@spiritagent/api/types").ProviderAuthBeginResponse> {
    const response = await this.callDaemonProviderRpc<
      import("@spiritagent/api/types").ProviderAuthBeginResponse
    >("provider.auth.begin", request);
    if (response.status === "completed" || response.step?.type === "completed") {
      await this.syncAfterProviderMutation();
    }
    return response;
  }

  async providerAuthPoll(
    request: import("@spiritagent/api/types").ProviderAuthPollRequest,
  ): Promise<import("@spiritagent/api/types").ProviderAuthPollResponse> {
    const response = await this.callDaemonProviderRpc<
      import("@spiritagent/api/types").ProviderAuthPollResponse
    >("provider.auth.poll", request);
    if (response.status === "completed" || response.step?.type === "completed") {
      await this.syncAfterProviderMutation();
    }
    return response;
  }

  async providerAuthCancel(
    request: import("@spiritagent/api/types").ProviderAuthCancelRequest,
  ): Promise<import("@spiritagent/api/types").ProviderAuthCancelResponse> {
    return this.callDaemonProviderRpc("provider.auth.cancel", request);
  }

  async providerMediaGenerateImage(
    request: import("@spiritagent/api/types").ProviderMediaGenerateImageRequest,
  ): Promise<import("@spiritagent/api/types").ProviderMediaGenerateImageResponse> {
    return this.callDaemonProviderRpc("provider.media.generateImage", request);
  }

  async providerMediaGenerateVideo(
    request: import("@spiritagent/api/types").ProviderMediaGenerateVideoRequest,
  ): Promise<import("@spiritagent/api/types").ProviderMediaGenerateVideoResponse> {
    return this.callDaemonProviderRpc("provider.media.generateVideo", request);
  }

  async providerCodeCompletionRequest(
    request: import("@spiritagent/api/types").ProviderCodeCompletionRpcRequest,
  ): Promise<CodeCompletionResponse> {
    return this.callDaemonProviderRpc("provider.codeCompletion.request", request);
  }

  async providerWorktreeGenerateNames(
    request: import("@spiritagent/api/types").ProviderWorktreeGenerateNamesRequest,
  ): Promise<import("@spiritagent/api/types").ProviderWorktreeGenerateNamesResponse> {
    return this.callDaemonProviderRpc("provider.worktree.generateNames", request);
  }

  async openExternalUrl(
    request: import("@spiritagent/api/types").OpenExternalUrlRequest,
  ): Promise<void> {
    const raw = request.url?.trim();
    if (!raw) {
      throw new Error("A URL is required.");
    }
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(`Unsupported external URL protocol: ${parsed.protocol}`);
    }
    const adapter = getDesktopExtensionHostAdapter();
    if (adapter) {
      await adapter.openExternal(parsed.href);
    }
  }

  async fetchLinkPreview(
    request: import("@spiritagent/api/types").LinkPreviewRequest,
  ): Promise<import("@spiritagent/api/types").LinkPreviewDocument> {
    return fetchLinkPreviewDocument(request.url);
  }

  async createSkill(request: CreateSkillRequest): Promise<DesktopSnapshot> {
    return createSkillCommand(this.extensionCommandContext(), request);
  }

  async createRule(request: CreateRuleRequest): Promise<DesktopSnapshot> {
    return createRuleCommand(this.extensionCommandContext(), request);
  }

  async deleteRule(request: DeleteRuleRequest): Promise<DesktopSnapshot> {
    return deleteRuleCommand(this.extensionCommandContext(), request);
  }

  async addMcpServer(request: AddMcpServerRequest): Promise<DesktopSnapshot> {
    const snapshot = await addMcpServerCommand(this.extensionCommandContext(), request);
    if ((request.scope ?? "workspace") === "workspace") {
      await this.evaluateWorkspaceMcpTrust();
      return this.buildSnapshot();
    }
    return snapshot;
  }

  async deleteMcpServer(request: DeleteMcpServerRequest): Promise<DesktopSnapshot> {
    const workspaceRoot = this.state?.workspaceRoot;
    const beforeRawText =
      request.scope === "workspace" && workspaceRoot
        ? readWorkspaceMcpRawText(workspaceRoot)
        : undefined;
    const snapshot = await deleteMcpServerCommand(this.extensionCommandContext(), request);
    if (request.scope === "workspace" && workspaceRoot) {
      const preserved = await syncWorkspaceMcpTrustAfterHostEdit({
        spiritDataDir: spiritDataDir(),
        workspaceRoot,
        beforeRawText,
        afterRawText: readWorkspaceMcpRawText(workspaceRoot),
      });
      if (preserved) {
        await refreshMcpServices(this.mcpServiceByWorkspaceRoot.values());
      } else {
        await this.evaluateWorkspaceMcpTrust();
      }
      return this.buildSnapshot();
    }
    return snapshot;
  }

  async saveHookEntry(request: SaveHookEntryRequest): Promise<DesktopSnapshot> {
    return saveHookEntryCommand(this.extensionCommandContext(), request);
  }

  async deleteHookEntry(request: DeleteHookEntryRequest): Promise<DesktopSnapshot> {
    return deleteHookEntryCommand(this.extensionCommandContext(), request);
  }

  async inspectMcpServer(name: string): Promise<DesktopMcpServerInspection> {
    return inspectMcpServerCommand(this.extensionCommandContext(), name);
  }

  setMcpAppSandboxUrlProvider(provider: (() => string | undefined) | undefined): void {
    this.mcpAppSandboxUrlProvider = provider;
  }

  private resolveMcpAppTargetBundle(sessionId?: string): SessionBundle {
    const trimmed = sessionId?.trim();
    if (trimmed) {
      const bundle = this.sessionRegistry.get(trimmed);
      if (!bundle) {
        throw new Error(`Session not found: ${trimmed}`);
      }
      return bundle;
    }
    return this.activeBundle();
  }

  async mcpAppReadResource(
    request: import("@spiritagent/api/types").McpAppReadResourceRequest,
  ): Promise<import("@spiritagent/api/types").McpAppReadResourceResponse> {
    await this.ensureInitialized();
    const state = this.requireState();
    const bundle = this.resolveMcpAppTargetBundle(request.sessionId);
    if (bundle.runtime) {
      return bundle.runtime.mcpAppReadResource(request.server, request.uri);
    }
    const workspaceRoot = bundle.workspaceRoot || state.workspaceRoot;
    const mcp = this.sharedMcpServiceForWorkspace(workspaceRoot, state.workspaceBinding);
    return mcp.readAppResource(request.server, request.uri);
  }

  async mcpAppCallTool(
    request: import("@spiritagent/api/types").McpAppCallToolRequest,
  ): Promise<import("@spiritagent/api/types").McpAppCallToolResponse> {
    await this.ensureInitialized();
    const state = this.requireState();
    const bundle = this.resolveMcpAppTargetBundle(request.sessionId);
    if (bundle.runtime) {
      return bundle.runtime.mcpAppCallTool(
        request.server,
        request.tool,
        request.arguments,
        request.approved,
      );
    }
    const workspaceRoot = bundle.workspaceRoot || state.workspaceRoot;
    const mcp = this.sharedMcpServiceForWorkspace(workspaceRoot, state.workspaceBinding);
    try {
      const result = await mcp.callAppTool(request.server, request.tool, request.arguments ?? {}, {
        approvalLevel: bundle.approvalLevel,
        ...(request.approved === true ? { approved: true } : {}),
      });
      return { status: "ok", result };
    } catch (error) {
      if (error instanceof McpAppToolApprovalRequiredError) {
        return {
          status: "approval-required",
          server: error.server,
          tool: error.toolName,
          ...(error.serverTitle ? { serverTitle: error.serverTitle } : {}),
          ...(error.toolTitle ? { toolTitle: error.toolTitle } : {}),
        };
      }
      throw error;
    }
  }

  async mcpAppUpdateModelContext(
    request: import("@spiritagent/api/types").McpAppUpdateModelContextRequest,
  ): Promise<{ ok: true }> {
    await this.ensureInitialized();
    const bundle = this.resolveMcpAppTargetBundle(request.sessionId);
    const entry: import("@spiritagent/agent-core").ToolAgentMcpAppContext = {
      appId: request.appId,
      server: request.server,
      ...(request.toolName ? { toolName: request.toolName } : {}),
      ...(request.text !== undefined ? { text: request.text } : {}),
      ...(request.structuredContent !== undefined
        ? { structuredContent: request.structuredContent }
        : {}),
    };
    if (bundle.runtime) {
      await bundle.runtime.mcpAppUpdateModelContext(entry);
      return { ok: true };
    }
    let entries = this.pendingMcpAppContextsBySessionId.get(bundle.id);
    if (!entries) {
      entries = new Map();
      this.pendingMcpAppContextsBySessionId.set(bundle.id, entries);
    }
    if (!entry.text?.trim() && !entry.structuredContent) {
      entries.delete(entry.appId);
    } else {
      entries.set(entry.appId, entry);
    }
    return { ok: true };
  }

  async importExtension(request: ImportExtensionRequest): Promise<DesktopSnapshot> {
    return importExtensionCommand(this.extensionCommandContext(), request);
  }

  async installBuiltInExtension(request: InstallBuiltInExtensionRequest): Promise<DesktopSnapshot> {
    return installBuiltInExtensionCommand(this.extensionCommandContext(), request);
  }

  async addMarketplaceSource(
    request: AddMarketplaceSourceRequest,
  ): Promise<MarketplaceSourceCommandResult> {
    return addMarketplaceSourceCommand(this.extensionCommandContext(), request);
  }

  async removeMarketplaceSource(request: RemoveMarketplaceSourceRequest): Promise<DesktopSnapshot> {
    return removeMarketplaceSourceCommand(this.extensionCommandContext(), request);
  }

  async installMarketplaceExtension(
    request: InstallMarketplaceExtensionRequest,
  ): Promise<MarketplaceInstallCommandResult> {
    return installMarketplaceExtensionCommand(this.extensionCommandContext(), request);
  }

  async updateExtension(request: UpdateExtensionRequest): Promise<MarketplaceUpdateCommandResult> {
    return updateExtensionCommand(this.extensionCommandContext(), request);
  }

  async deleteExtension(request: DeleteExtensionRequest): Promise<DesktopSnapshot> {
    this.abortAutomationTriggerPolls(request.id);
    return deleteExtensionCommand(this.extensionCommandContext(), request);
  }

  async setExtensionEnabled(request: SetExtensionEnabledRequest): Promise<DesktopSnapshot> {
    if (!request.enabled) {
      this.abortAutomationTriggerPolls(request.id);
    }
    return setExtensionEnabledCommand(this.extensionCommandContext(), request);
  }

  async invokeExtensionAction(request: InvokeExtensionActionRequest): Promise<unknown> {
    return invokeExtensionActionCommand(this.extensionCommandContext(), request);
  }

  async updateExtensionSettings(request: UpdateExtensionSettingsRequest): Promise<DesktopSnapshot> {
    return updateExtensionSettingsCommand(this.extensionCommandContext(), request);
  }

  async deleteSkill(request: DeleteSkillRequest): Promise<DesktopSnapshot> {
    return deleteSkillCommand(this.extensionCommandContext(), request);
  }

  async submitSkillSlash(request: SubmitSkillSlashRequest): Promise<DesktopSnapshot> {
    return submitSkillSlashCommand(this.extensionCommandContext(), request);
  }

  async submitGitChip(request: SubmitGitChipRequest): Promise<DesktopSnapshot> {
    const snapshot = await submitGitChipCommand(this.extensionCommandContext(), request);
    void this.runCoalescedGitRefresh();
    return snapshot;
  }

  async submitStartImplementing(): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });
      const runtime = this.requireRuntime();
      if (
        runtime.isBusy() ||
        runtime.currentPendingApproval() ||
        runtime.currentPendingQuestions()
      ) {
        throw new Error(i18n.t("error.runtimeBusy"));
      }

      const state = this.requireState();
      const bundle = this.activeBundle();
      if (resolveDesktopAgentMode(state.config) !== "agent") {
        state.config.agentMode = "agent";
        await saveConfig(state.config);
        state.metadata = await loadHostMetadata(state.workspaceRoot, "agent", {
          activePlanPath: bundle.activePlanPath,
          workspaceBinding: state.workspaceBinding,
        });
      }
      return this.submitUserTurnAfterInitialized(i18n.t("workspace.startImplementing"), {
        startImplementing: true,
      });
    });
  }

  async compactHistory(): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });
      const runtime = this.requireRuntime();
      if (this.activeBundle().activeSession?.readOnly) {
        throw new Error(i18n.t("error.readonlySessionCompact"));
      }
      if (runtime.currentPendingApproval() || runtime.currentPendingQuestions()) {
        throw new Error(i18n.t("error.pendingApprovalCompact"));
      }
      if (runtime.isBusy()) {
        throw new Error(i18n.t("error.runtimeBusy"));
      }

      // Match CLI `/compact`: start async compaction and let poll() stream aux updates.
      await runtime.startManualHistoryCompaction();
      try {
        await runtime.poll();
        this.activeOrchestration().runtimeEvents.applyRuntimeHostEvents(runtime.drainEvents());
      } catch (error) {
        runtime.abort();
        this.activeBundle().messageTimeline.abortActiveAssistantSegment();
        this.activeOrchestration().runtimeEvents.applyRuntimeHostEvents(runtime.drainEvents());
        throw error;
      }

      this.activeOrchestration().runtimeEvents.consumeCompletedTurnResult();
      this.activeOrchestration().runtimeEvents.syncPendingToolStates();
      this.activeOrchestration().runtimeEvents.syncAssistantPrefixFromHistoryBeforeToolRow();
      await this.flushDeferredRuntimeRefreshIfIdle();
      return this.buildSnapshot();
    });
  }

  async exportSession(): Promise<{ snapshot: DesktopSnapshot; path: string }> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });

      const state = this.requireState();
      const runtime = this.requireRuntime();
      const remoteState = await exportRemoteDesktopState(runtime);
      const extensionSystemPrompts = await this.collectExtensionSystemPrompts();
      const overlay = overlayExtensionRulesAndSkills(
        state.metadata.rules.enabledRules,
        state.metadata.skills.enabledSkillCatalog,
        state.extensionInstructionContributions,
      );
      const rulesSystemPrompt = buildRulesSystemMessage(overlay.rules);
      const skillsCatalogSystemPrompt = buildSkillsCatalogSystemMessage(overlay.skills);
      const toolExecutor = await this.ensureToolExecutor(undefined, {
        ensureMcpToolingReady: true,
      });
      const mcpCatalogSystemPrompt = buildMcpCatalogSystemMessage(
        toolExecutor.mcpToolCatalogSnapshot(),
      );
      const agentModeSystemPrompt = buildAgentModeSystemMessage(state.metadata.planMetadata);
      const extensionsSystemPrompt = buildExtensionsSystemMessage(extensionSystemPrompts);
      const dreamsSystemPrompt = buildDreamsSystemMessage(
        await buildDreamContextText({
          workspaceRoot: state.workspaceRoot,
          gitBranch: state.git.branch,
        }),
      );
      const basicInfoSystemPrompt = buildBasicInfoSystemMessage(
        buildDesktopRuntimeBasicInfo(
          state.workspaceRoot,
          toolExecutor,
          gitBranchLabelForBasicInfo(state.git),
          this.activeBundle().id,
        ),
      );
      const exportedAtUnixSecs = Math.floor(Date.now() / 1000);
      const filePath = path.join(
        tmpdir(),
        `spirit-llm-export-${exportedAtUnixSecs}-${process.pid}.json`,
      );
      const exportPayload = {
        export_version: 2,
        exported_at_unix_secs: exportedAtUnixSecs,
        active_model: modelRefKey(state.config.activeModel),
        api_base: currentApiBase(state.config),
        working_directory: state.workspaceRoot,
        system_prompts: remoteState?.systemPrompts ?? {
          tool_agent: buildToolAgentHostPrompt(
            state.config.activeModel.name,
            resolveModelProfile(state.config, state.config.activeModel)?.providerId,
          ),
          ...(rulesSystemPrompt === undefined ? {} : { rules: rulesSystemPrompt }),
          ...(skillsCatalogSystemPrompt === undefined
            ? {}
            : { skillsCatalog: skillsCatalogSystemPrompt }),
          ...(mcpCatalogSystemPrompt === undefined ? {} : { mcpCatalog: mcpCatalogSystemPrompt }),
          agentMode: agentModeSystemPrompt,
          ...(extensionsSystemPrompt === undefined ? {} : { extensions: extensionsSystemPrompt }),
          ...(dreamsSystemPrompt === undefined ? {} : { dreams: dreamsSystemPrompt }),
          ...(basicInfoSystemPrompt === undefined ? {} : { basicInfo: basicInfoSystemPrompt }),
          hostUi: buildDesktopUiMarkdownPromptSection(),
        },
        note: i18n.t("error.exportSessionNote"),
        message_count: remoteState?.apiMessages.length ?? runtime.history().length,
        messages: remoteState?.apiMessages ?? exportNeutralHistory([...runtime.history()]),
        api_request_trace_count: remoteState?.requestTrace.length ?? runtime.requestTrace().length,
        api_request_trace: remoteState?.requestTrace ?? [...runtime.requestTrace()],
      };

      await writeFile(filePath, `${JSON.stringify(exportPayload, null, 2)}\n`, "utf8");

      const snapshot = await this.appendInlineAssistantReply(
        "/export-session",
        [i18n.t("error.exportSessionExported"), filePath].join("\n"),
      );

      return {
        snapshot,
        path: filePath,
      };
    });
  }

  async submitUserTurn(request: SubmitUserTurnRequest): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });
      const trimmed = request.text.trim();
      const hasLocalFiles =
        Array.isArray(request.localFilePaths) && request.localFilePaths.length > 0;
      const hasReferencedPaths =
        Array.isArray(request.referencedWorkspaceFilePaths) &&
        request.referencedWorkspaceFilePaths.length > 0;
      if (!trimmed && !hasLocalFiles && !hasReferencedPaths) {
        throw new Error(i18n.t("error.messageRequired"));
      }

      const targetSessionId = request.sessionId?.trim();
      const previousActive = this.sessionRegistry.getActive();
      const previousActiveId = this.sessionRegistry.activeSessionId();
      let restoredActive = false;

      const restorePreviousActive = () => {
        if (!restoredActive && previousActive && previousActiveId) {
          this.sessionRegistry.activate(previousActive);
          this.syncActiveRuntimePointer();
          restoredActive = true;
        }
      };

      try {
        if (targetSessionId) {
          const targetBundle = this.sessionRegistry.get(targetSessionId);
          if (!targetBundle) {
            throw new Error("Session not found.");
          }
          if (this.sessionRegistry.getActive() !== targetBundle) {
            this.sessionRegistry.activate(targetBundle);
            this.syncActiveRuntimePointer();
          }
        }

        const hydratedText = await hydrateSessionReferenceWiresInUserText(request.text);
        const bundle = this.activeBundle();
        const explicitWorkspaceFiles = await this.resolveMergedExplicitWorkspaceFiles(request);
        const turnSkills = await this.resolveTurnSkillsFromChipAliases(request.skillChipAliases);
        let snapshot: DesktopSnapshot;
        if (canEnqueueUserTurn(bundle)) {
          snapshot = await enqueueUserTurnCommand(this.sessionTurnContext(), {
            text: hydratedText,
            explicitWorkspaceFiles,
            turnSkills,
            chipNavigateMeta: request.chipNavigateMeta,
          });
        } else if (bundle.messages.length === 0 && bundle.workLocation === "worktree") {
          snapshot = await startWorktreeBootstrapTurnCommand(
            this.sessionTurnContext(),
            this.worktreeBootstrapHost(),
            hydratedText,
            { explicitWorkspaceFiles, turnSkills, chipNavigateMeta: request.chipNavigateMeta },
          );
        } else {
          snapshot = await this.submitUserTurnAfterInitialized(hydratedText, {
            explicitWorkspaceFiles,
            turnSkills,
            chipNavigateMeta: request.chipNavigateMeta,
          });
        }

        if (targetSessionId) {
          restorePreviousActive();
          return this.buildSnapshotProjectedForBundle(bundle);
        }

        restorePreviousActive();
        return snapshot;
      } catch (error) {
        restorePreviousActive();
        throw error;
      }
    }, "submit-user-turn");
  }

  async setLoopEnabled(enabled: boolean): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });
      const bundle = this.activeBundle();
      bundle.loopEnabled = enabled;
      const toolExecutor = await this.ensureToolExecutor(bundle);
      toolExecutor.setLoopToolExposure(enabled);
      this.runtime?.setLoopEnabled(enabled);
      await this.persistCurrentSessionIfNeeded();
      return this.buildSnapshot();
    });
  }

  async setApprovalLevel(approvalLevel: ApprovalLevel): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });
      const normalized = normalizeApprovalLevel(approvalLevel);
      const bundle = this.activeBundle();
      bundle.approvalLevel = normalized;
      const toolExecutor = await this.ensureToolExecutor(bundle);
      toolExecutor.setApprovalLevel(normalized);
      await setRemoteDesktopApprovalLevel(bundle.runtime, normalized);
      await this.persistCurrentSessionIfNeeded();
      return this.buildSnapshot();
    });
  }

  async setPendingGitBranch(branch: string): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });
      const state = this.requireState();
      const normalized = branch.trim();
      if (!state.git.isRepository) {
        throw new Error(i18n.t("error.notGitRepo"));
      }
      if (!normalized) {
        throw new Error(i18n.t("error.branchNameRequired"));
      }
      if (!state.git.branches.includes(normalized)) {
        throw new Error(i18n.t("error.branchNotFound", { branch: normalized }));
      }
      this.activeBundle().pendingGitBranch = normalized;
      return this.buildSnapshot();
    });
  }

  async setWorkLocation(workLocation: WorkLocationKind): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });
      this.activeBundle().workLocation = normalizeWorkLocationKind(workLocation);
      return this.buildSnapshot();
    });
  }

  async checkoutGitBranch(request: CheckoutGitBranchRequest): Promise<DesktopSnapshot> {
    return checkoutGitBranchCommand(this.workspaceGitCommandContext(), request);
  }

  async mergeWorktreeToMain(): Promise<DesktopSnapshot> {
    return mergeWorktreeToMainCommand(this.workspaceGitCommandContext());
  }

  async pushGitBranch(): Promise<DesktopSnapshot> {
    return pushGitBranchCommand(this.workspaceGitCommandContext());
  }

  async abortConversation(request: AbortConversationRequest = {}): Promise<DesktopSnapshot> {
    await this.ensureInitialized(undefined, { fastPath: true });

    const targetSessionId = request.sessionId?.trim();
    const previousActive = this.sessionRegistry.getActive();
    const previousActiveId = this.sessionRegistry.activeSessionId();
    let restoredActive = false;

    const restorePreviousActive = () => {
      if (!restoredActive && previousActive && previousActiveId) {
        this.sessionRegistry.activate(previousActive);
        this.syncActiveRuntimePointer();
        restoredActive = true;
      }
    };

    try {
      if (targetSessionId) {
        const targetBundle = this.sessionRegistry.get(targetSessionId);
        if (!targetBundle) {
          throw new Error("Session not found.");
        }
        if (this.sessionRegistry.getActive() !== targetBundle) {
          this.sessionRegistry.activate(targetBundle);
          this.syncActiveRuntimePointer();
        }
      }

      const snapshot = await abortConversationCommand(this.sessionTurnContext());
      if (targetSessionId) {
        restorePreviousActive();
        return this.buildSnapshot();
      }
      restorePreviousActive();
      return snapshot;
    } catch (error) {
      restorePreviousActive();
      throw error;
    }
  }

  async reorderQueuedUserTurn(request: QueuedUserTurnRequest): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });
      return reorderQueuedUserTurnCommand(this.sessionTurnContext(), request.queueId);
    });
  }

  async sendQueuedUserTurnNow(request: QueuedUserTurnRequest): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });
      return sendQueuedUserTurnNowCommand(this.sessionTurnContext(), request.queueId);
    });
  }

  async removeQueuedUserTurn(request: QueuedUserTurnRequest): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });
      return removeQueuedUserTurnCommand(this.sessionTurnContext(), request.queueId);
    });
  }

  async continueAssistantCompletion(messageId: number): Promise<DesktopSnapshot> {
    return continueAssistantCompletionCommand(this.sessionTurnContext(), messageId);
  }

  async forkSession(request: ForkSessionRequest): Promise<DesktopSnapshot> {
    return forkSessionCommand(this.forkSessionContext(), request);
  }

  async rewindAndSubmitMessage(request: RewindAndSubmitMessageRequest): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await this.ensureInitialized(undefined, { fastPath: true });
      const runtime = this.requireRuntime();
      if (runtime.isBusy()) {
        const aborted = await abortConversationInContext(this.sessionTurnContext());
        if (!aborted && this.requireRuntime().isBusy()) {
          throw new Error(i18n.t("error.runtimeBusy"));
        }
      }
      if (!Number.isFinite(request.messageId)) {
        throw new Error(i18n.t("error.invalidMessageId"));
      }

      const bundle = this.activeBundle();
      if (!bundle.rewindableMessageIds.has(request.messageId)) {
        throw new Error(i18n.t("error.noCheckpoint"));
      }
      // Changes still on their way to the daemon would be stored on top of the rewound session.
      await bundle.runtime?.timelinePushesSettled();
      this.applyRewindResult(bundle, await rewindDaemonSession(bundle.id, request.messageId));
      await this.refreshTodoSnapshotForBundle(bundle);
      return this.submitUserTurnAfterInitialized(request.text, {
        preserveRewindWarnings: true,
        explicitWorkspaceFiles: await this.resolveExplicitLocalFileAttachments(
          request.localFilePaths,
        ),
        chipNavigateMeta: request.chipNavigateMeta,
      });
    });
  }

  private async submitUserTurnAfterInitialized(
    text: string,
    options: SubmitUserTurnAfterInitializedOptions = {},
  ): Promise<DesktopSnapshot> {
    return submitUserTurnAfterInitializedCommand(this.sessionTurnContext(), text, options);
  }

  private async resolveExplicitLocalFileAttachments(
    localFilePaths: readonly string[] | undefined,
  ): Promise<PendingWorkspaceFile[]> {
    if (!Array.isArray(localFilePaths) || localFilePaths.length === 0) {
      return [];
    }

    const attachments: PendingWorkspaceFile[] = [];
    for (const localFilePath of localFilePaths) {
      try {
        attachments.push(await localFileAttachmentFromPath(localFilePath));
      } catch {
        // Consistent with @ file references: silently ignore files that do not exist, are unreadable, or are unsupported.
      }
    }
    return attachments;
  }

  private async resolveReferencedWorkspaceFileAttachments(
    referencePaths: readonly string[] | undefined,
  ): Promise<PendingWorkspaceFile[]> {
    if (!Array.isArray(referencePaths) || referencePaths.length === 0) {
      return [];
    }

    const state = this.requireState();
    const attachments: PendingWorkspaceFile[] = [];
    for (const referencePath of referencePaths) {
      try {
        attachments.push(
          await workspaceFileReferenceAttachmentFromPath(state.workspaceRoot, referencePath),
        );
      } catch {
        // Only workspaceFile chips explicitly inserted by the composer reach this path; silently ignore parse failures.
      }
    }
    return attachments;
  }

  private mergeExplicitWorkspaceFiles(
    ...groups: readonly PendingWorkspaceFile[][]
  ): PendingWorkspaceFile[] {
    const seen = new Set<string>();
    const merged: PendingWorkspaceFile[] = [];
    for (const group of groups) {
      for (const file of group) {
        const key = file.path.replace(/\\/gu, "/").toLowerCase();
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        merged.push(file);
      }
    }
    return merged;
  }

  private async resolveMergedExplicitWorkspaceFiles(
    request: Pick<SubmitUserTurnRequest, "localFilePaths" | "referencedWorkspaceFilePaths">,
  ): Promise<PendingWorkspaceFile[]> {
    return this.mergeExplicitWorkspaceFiles(
      await this.resolveExplicitLocalFileAttachments(request.localFilePaths),
      await this.resolveReferencedWorkspaceFileAttachments(request.referencedWorkspaceFilePaths),
    );
  }

  private skillNameFromChipAlias(alias: string): string {
    const trimmed = alias.trim();
    if (!trimmed.startsWith("/")) {
      throw new Error(i18n.t("error.skillNameRequired"));
    }
    return trimmed.slice(1);
  }

  private async resolveTurnSkillsFromChipAliases(
    aliases: readonly string[] | undefined,
  ): Promise<LlmActiveSkill[]> {
    if (!Array.isArray(aliases) || aliases.length === 0) {
      return [];
    }

    const turnSkills: LlmActiveSkill[] = [];
    const seen = new Set<string>();
    for (const alias of aliases) {
      let skillName: string;
      try {
        skillName = this.skillNameFromChipAlias(alias);
      } catch {
        continue;
      }
      const key = skillName.toLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      try {
        const skill = this.requireEnabledSkillEntry(skillName);
        turnSkills.push(await buildActiveSkillPayload(skill));
      } catch {
        // Silently ignore skill chips that are not enabled or do not exist.
      }
    }
    return turnSkills;
  }

  private async appendInlineAssistantReply(
    displayText: string,
    assistantText: string,
  ): Promise<DesktopSnapshot> {
    this.activeBundle().rewindWarnings = [];
    this.clearAssistantContinuationMarkers();
    markSessionStarted(this.activeBundle());
    const userMessage: ConversationMessageSnapshot = {
      id: this.allocateMessageId(),
      role: "user",
      content: displayText,
      pending: false,
    };
    this.activeBundle().messages.push(userMessage);
    this.activeBundle().messageTimeline.beginUserTurn(userMessage.content, {
      messageId: userMessage.id,
    });
    this.resetStreamingPlacementState(false);
    this.activeBundle().messageTimeline.beginAssistantSegment("initial");
    this.activeBundle().messageTimeline.materializeCompletedAssistantText(assistantText);
    this.activeBundle().messages = this.desktopMessages();
    await this.persistCurrentSessionIfNeeded();
    return this.buildSnapshot();
  }

  async poll(request?: import("@spiritagent/api/types").PollRequest): Promise<DesktopSnapshot> {
    await pollCommand(this.sessionTurnContext());
    const sessionId = request?.sessionId?.trim();
    if (!sessionId) {
      return this.buildSnapshot();
    }
    const bundle = this.sessionRegistry.get(sessionId);
    if (!bundle) {
      return this.buildSnapshot();
    }
    const projected = this.buildSnapshotProjectedForBundle(bundle);
    return projected;
  }

  async setSubagentViewerTarget(parentToolCallId: string | null): Promise<DesktopSnapshot> {
    const trimmed = parentToolCallId?.trim();
    this.subagentViewerTargetToolCallId = trimmed && trimmed.length > 0 ? trimmed : null;
    if (this.subagentViewerTargetToolCallId) {
      const bundle = this.activeBundle();
      await ensureRemoteChildSessionArchivesFresh(bundle.runtime);
      const userSession = await resolveRemoteUserSessionTarget(
        bundle.runtime,
        this.subagentViewerTargetToolCallId,
      );
      if (userSession) {
        this.subagentViewerTargetToolCallId = null;
        return this.openSession(userSession);
      }
      this.refreshArchiveFromRuntime(bundle);
    }
    const snapshot = await this.buildSnapshot();
    return snapshot;
  }

  async abortShell(toolCallId: string): Promise<DesktopSnapshot> {
    const bundle = this.activeBundle();
    await abortRemoteDesktopShell(bundle.runtime, toolCallId);
    return this.buildSnapshot();
  }

  async moveToBackground(toolCallId: string): Promise<DesktopSnapshot> {
    const bundle = this.activeBundle();
    await moveRemoteDesktopTaskToBackground(bundle.runtime, toolCallId);
    return this.buildSnapshot();
  }

  private clearSubagentViewerTarget(): void {
    this.subagentViewerTargetToolCallId = null;
  }

  private applyDrainedRuntimeHostEvents(
    bundle: SessionBundle,
    drained: RuntimeEvent<DesktopToolRequest>[],
  ): void {
    applyDrainedRuntimeHostEvents(this.sessionTurnContext(), bundle, drained);
  }

  private async tickSession(
    bundle: SessionBundle,
    options: { light?: boolean } = {},
  ): Promise<void> {
    return tickSessionCommand(this.sessionTurnContext(), bundle, options);
  }

  async replyPendingApproval(request: ReplyPendingApprovalRequest): Promise<DesktopSnapshot> {
    const sessionId =
      request.sessionId?.trim() ?? resolvePendingApprovalSessionId(this.buildSnapshot());
    if (sessionId) {
      await withOptionalPaneSessionActivation(
        this.paneSessionScopeContext(),
        sessionId,
        async () => {
          await replyPendingApprovalCommand(
            this.sessionTurnContext(),
            request.decision,
            request.requestId,
          );
        },
      );
      await this.refreshConfigAfterRememberedApproval(request.decision);
      await this.ensureInitialized(undefined, { fastPath: true });
      return this.buildSnapshot();
    }
    const snapshot = await replyPendingApprovalCommand(
      this.sessionTurnContext(),
      request.decision,
      request.requestId,
    );
    await this.refreshConfigAfterRememberedApproval(request.decision);
    return snapshot;
  }

  /**
   * A config-scope remembered approval is written to config.json inside the built-in tool
   * service (`savePermissionRule`), bypassing desktop storage. Reload the in-memory config so
   * later desktop saves do not clobber the new rule.
   */
  private async refreshConfigAfterRememberedApproval(
    decision: DesktopApprovalDecision,
  ): Promise<void> {
    if (decision.kind !== "allow" || decision.remember !== "config") {
      return;
    }
    this.requireState().config = await loadConfig();
  }

  async replyPendingQuestions(request: ReplyPendingQuestionsRequest): Promise<DesktopSnapshot> {
    const sessionId = request.sessionId?.trim();
    if (sessionId) {
      await withOptionalPaneSessionActivation(
        this.paneSessionScopeContext(),
        sessionId,
        async () => {
          await replyPendingQuestionsCommand(
            this.sessionTurnContext(),
            request.result,
            request.requestId,
          );
        },
      );
      await this.ensureInitialized(undefined, { fastPath: true });
      return this.buildSnapshot();
    }
    return replyPendingQuestionsCommand(
      this.sessionTurnContext(),
      request.result,
      request.requestId,
    );
  }

  async replyWorkspaceCapabilityTrust(
    request: ReplyWorkspaceCapabilityTrustRequest,
  ): Promise<DesktopSnapshot> {
    const remote = this.pendingRemoteWorkspaceCapabilityTrust;
    const pending = this.pendingWorkspaceCapabilityTrust;
    if (!remote && !pending) {
      throw new Error("No pending workspace capability trust request");
    }
    // Consume synchronously before any await: a second reply must find nothing pending.
    this.pendingRemoteWorkspaceCapabilityTrust = undefined;
    this.pendingWorkspaceCapabilityTrust = undefined;
    this.capabilityTrustPromptShown = false;
    this.emitLiveSnapshotUpdate();

    await this.tasksTrustPromptQueue.handleReply(request.decision, pending);
    await this.mcpTrustPromptQueue.handleReply(request.decision, pending);
    if (remote) {
      try {
        await replyRemoteWorkspaceCapabilityTrust(
          remote.runtime,
          remote.requestId,
          request.decision,
        );
      } finally {
        remote.finish();
      }
    }
    return this.buildSnapshot();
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
      void replyRemoteExtensionUi(previousRemote.runtime, previousRemote.requestId, {
        dismissed: true,
      });
    }
    const requestId = crypto.randomUUID();
    const result = new Promise<unknown>((resolve) => {
      this.pendingExtensionUiWaiter = { requestId, resolve };
    });
    this.pendingExtensionUi = {
      requestId,
      extensionId: request.extensionId,
      viewId: request.viewId,
      ...(request.params === undefined ? {} : { params: request.params }),
    };
    this.emitLiveSnapshotUpdate();
    return {
      requestId,
      result,
      update: (params) => {
        if (this.pendingExtensionUi?.requestId !== requestId) return;
        assertHostExtensionJsonValue(params, "View parameters");
        this.pendingExtensionUi = { ...this.pendingExtensionUi, params };
        this.emitLiveSnapshotUpdate();
      },
      close: (closeResult) => {
        this.settleLocalExtensionUi(requestId, closeResult);
      },
    };
  }

  private settleLocalExtensionUi(requestId: string, result: unknown): boolean {
    if (this.pendingExtensionUiWaiter?.requestId !== requestId) {
      return false;
    }
    this.abortExtensionPageRequests(requestId);
    this.pendingExtensionUi = undefined;
    this.pendingExtensionUiWaiter.resolve(result);
    this.pendingExtensionUiWaiter = undefined;
    this.pendingRemoteExtensionUi = undefined;
    this.emitLiveSnapshotUpdate();
    return true;
  }

  async resolveExtensionUi(request: ResolveExtensionUiRequest): Promise<DesktopSnapshot> {
    const pending = this.pendingExtensionUi;
    if (!pending || pending.requestId !== request.requestId) {
      return this.buildSnapshot();
    }
    this.pendingExtensionUi = undefined;
    if (this.settleLocalExtensionUi(request.requestId, request.result)) {
      return this.buildSnapshot();
    }
    const remote = this.pendingRemoteExtensionUi;
    this.pendingRemoteExtensionUi = undefined;
    if (remote && remote.requestId === request.requestId) {
      await replyRemoteExtensionUi(remote.runtime, request.requestId, request.result);
    }
    this.emitLiveSnapshotUpdate();
    return this.buildSnapshot();
  }

  private enqueueExtensionHostRequest(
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
          this.pendingExtensionHostRequests = this.pendingExtensionHostRequests.filter(
            (item) => item.requestId !== requestId,
          );
          this.emitLiveSnapshotUpdate();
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
    this.pendingExtensionHostRequests = [...this.pendingExtensionHostRequests, pending];
    this.emitLiveSnapshotUpdate();
    return promise;
  }

  async replyExtensionHostRequest(request: ReplyExtensionHostRequest): Promise<DesktopSnapshot> {
    const requestId = request.requestId.trim();
    if (!requestId) {
      return this.buildSnapshot();
    }
    const waiter = this.pendingExtensionHostWaiters.get(requestId);
    if (waiter) {
      if (waiter.timer) {
        clearTimeout(waiter.timer);
      }
      this.pendingExtensionHostWaiters.delete(requestId);
      this.pendingExtensionHostRequests = this.pendingExtensionHostRequests.filter(
        (item) => item.requestId !== requestId,
      );
      if (request.ok === false) {
        waiter.reject(new Error(request.error || "Extension host request failed."));
      } else {
        waiter.resolve(request.result);
      }
      this.emitLiveSnapshotUpdate();
      return this.buildSnapshot();
    }
    if (this.pendingExtensionUi?.requestId === requestId) {
      return this.resolveExtensionUi({ requestId, result: request.result });
    }
    return this.buildSnapshot();
  }

  installWebExtensionHostAdapter(): void {
    this.extensionHostCapabilities = WEB_EXTENSION_HOST_CAPABILITIES;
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
            const view = await this.resolveExtensionViewFile(boundExtensionId, viewId);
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
            await this.updateAutomationTriggerContribution({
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
    void sharedDesktopServerClient(spiritDataDir())
      .then((client) => this.ensureExtensionHostAttached(client))
      .catch((error: unknown) => {
        console.error("[extensions] failed to attach Web Host to extension host bridge", error);
      });
  }

  async resetSession(options?: {
    activate?: boolean;
    clientHost?: DesktopClientHost;
  }): Promise<DesktopSnapshot> {
    if (options?.activate === false) {
      return resetSessionBackgroundCommand(this.sessionActivationContext(), {
        clientHost: options.clientHost,
      });
    }
    const snapshot = await resetSessionCommand(this.sessionActivationContext());
    const basicInfoHost = basicInfoHostFromClientHost(options?.clientHost);
    if (basicInfoHost) {
      this.activeBundle().basicInfoHost = basicInfoHost;
    }
    return snapshot;
  }

  async listSessions(): Promise<SessionListItem[]> {
    return listSessionsCommand(this.workspaceGitCommandContext());
  }

  async getWorkspaceToolTabs(
    windowId: string,
  ): Promise<import("@spiritagent/api/types").DesktopWorkspaceToolsSnapshot> {
    await this.ensureInitialized();
    return this.workspaceToolTabs.getSnapshot(windowId);
  }

  async syncWorkspaceToolTabs(request: {
    windowId: string;
    expectedRevision: number;
    tabs: import("@spiritagent/api/types").DesktopWorkspaceToolTab[];
    activeTabId: string;
  }): Promise<import("@spiritagent/api/types").DesktopWorkspaceToolsSnapshot> {
    await this.ensureInitialized(undefined, { fastPath: true });
    const snapshot = await this.workspaceToolTabs.setSnapshot(request);
    for (const operation of this.extensionPageRequests.values()) {
      if (
        operation.windowId === request.windowId &&
        !snapshot.tabs.some(
          (tab) => tab.kind === "extension" && tab.instanceId === operation.instanceId,
        )
      )
        operation.controller.abort();
    }
    return snapshot;
  }

  subscribeWorkspaceToolTabsUpdates(
    listener: (
      windowId: string,
      snapshot: import("@spiritagent/api/types").DesktopWorkspaceToolsSnapshot,
    ) => void,
  ): () => void {
    return this.workspaceToolTabs.subscribe(listener);
  }

  async openExtensionTab(
    request: import("@spiritagent/api/types").DesktopExtensionTabOpenRequest & {
      extensionId: string;
      windowId: string;
    },
  ): Promise<import("@spiritagent/api/types").DesktopWorkspaceExtensionToolTab> {
    await this.ensureInitialized(undefined, { fastPath: true });
    if (request.initialParams !== undefined) {
      assertHostExtensionJsonValue(request.initialParams, "initialParams");
    }
    const { contribution } = await this.requireExtensionTabContribution(
      request.extensionId,
      request.contributionId,
    );
    const state = this.requireState();
    const requestedScope = request.scope?.kind ?? contribution.defaultScope ?? "window-shared";
    const scope: import("@spiritagent/api/types").DesktopWorkspaceExtensionToolTab["scope"] =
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
                  ? (request.scope.sessionKey ?? this.activeBundle().id)
                  : this.activeBundle().id,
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
    await this.ensureInitialized(undefined, { fastPath: true });
    return this.workspaceToolTabs.listExtensionTabs({ extensionId, windowIds });
  }

  async focusExtensionTab(request: {
    extensionId: string;
    windowId: string;
    instanceId: string;
  }): Promise<void> {
    await this.ensureInitialized(undefined, { fastPath: true });
    await this.workspaceToolTabs.focusExtensionTab(request);
  }

  async closeExtensionTab(request: {
    extensionId: string;
    windowId: string;
    instanceId: string;
  }): Promise<void> {
    await this.ensureInitialized(undefined, { fastPath: true });
    this.abortExtensionPageRequests(request.instanceId);
    await this.workspaceToolTabs.closeExtensionTab(request);
  }

  async updateExtensionTab(request: {
    extensionId: string;
    windowId: string;
    instanceId: string;
    patch: import("@spiritagent/api/types").DesktopExtensionTabChromePatch;
  }): Promise<void> {
    await this.ensureInitialized(undefined, { fastPath: true });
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
    await this.ensureInitialized(undefined, { fastPath: true });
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
    const host = this.requireExtensionHostAdapter().forExtension(
      request.extensionId,
      request.windowId,
    );
    if (method === "host.openExternal") {
      const url = (request.params as { url?: unknown } | undefined)?.url;
      if (typeof url !== "string") throw new Error("A URL is required.");
      return host.openExternal(url);
    }
    return this.runExtensionPageRequest(request.windowId, request.instanceId, () =>
      this.callDaemonExtensionRpc("host.invokeExtensionTabRequest", {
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

  private extensionPageContext(
    scope?: import("@spiritagent/api/types").DesktopWorkspaceExtensionToolTabScope,
  ) {
    const state = this.requireState();
    return {
      workspaceRoot: scope?.kind === "workspace" ? scope.workspaceRoot : state.workspaceRoot,
      sessionKey: scope?.kind === "session" ? scope.sessionKey : this.activeBundle().id,
      branch:
        scope?.kind === "workspace" && scope.workspaceRoot !== state.workspaceRoot
          ? ""
          : state.git.selectedBranch?.trim() || state.git.branch?.trim() || "",
    };
  }

  async invokeExtensionViewRequest(
    request: import("@spiritagent/api/types").DesktopExtensionViewRequest & { windowId: string },
  ): Promise<unknown> {
    await this.ensureInitialized(undefined, { fastPath: true });
    const pending = this.pendingExtensionUi;
    if (
      !pending ||
      pending.requestId !== request.requestId ||
      pending.extensionId !== request.extensionId ||
      pending.viewId !== request.viewId
    ) {
      throw new Error("Extension view identity does not match a live instance.");
    }
    if (!(await this.resolveExtensionViewFile(request.extensionId, request.viewId)))
      throw new Error("The extension view is unavailable.");
    const host = this.requireExtensionHostAdapter().forExtension(
      request.extensionId,
      request.windowId,
    );
    if (request.method === "host.openExternal") {
      const url = (request.params as { url?: unknown } | undefined)?.url;
      if (typeof url !== "string") throw new Error("A URL is required.");
      return host.openExternal(url);
    }
    return this.runExtensionPageRequest(request.windowId, request.requestId, () =>
      this.callDaemonExtensionRpc("host.invokeExtensionViewRequest", {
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
    request: import("@spiritagent/api/types").DesktopExtensionOpenLinkRequest & {
      windowId: string;
    },
  ): Promise<boolean> {
    await this.ensureInitialized(undefined, { fastPath: true });
    if (!URL.canParse(request.url)) return false;
    return this.callDaemonExtensionRpc<boolean>("host.openExtensionLink", {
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
        const event: import("@spiritagent/api/types").DesktopExtensionTabEvent = {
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

  subscribeExtensionTabEvents(
    listener: (event: import("@spiritagent/api/types").DesktopExtensionTabEvent) => void,
  ): () => void {
    this.extensionTabEventListeners.add(listener);
    return () => this.extensionTabEventListeners.delete(listener);
  }

  async resolveExtensionWebViewOwner(request: {
    extensionId: string;
    instanceId: string;
    windowId: string;
  }): Promise<
    | import("@spiritagent/sessions/host/extension-web-view-contracts").DesktopExtensionWebViewOwner
    | null
  > {
    await this.ensureInitialized(undefined, { fastPath: true });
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

  publishExtensionWebViewEvent(
    event: import("@spiritagent/api/types").DesktopExtensionWebViewEvent,
  ): void {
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
    void this.callDaemonExtensionRpc("host.dispatchExtensionWebViewEvent", {
      event: backendEvent,
      windowId: event.windowId,
    }).catch((error: unknown) => {
      console.error("[extensions] WebView backend event failed", error);
    });
  }

  subscribeExtensionWebViewEvents(
    listener: (event: import("@spiritagent/api/types").DesktopExtensionWebViewEvent) => void,
  ): () => void {
    this.extensionWebViewEventListeners.add(listener);
    return () => this.extensionWebViewEventListeners.delete(listener);
  }

  private async requireExtensionTabContribution(extensionId: string, contributionId: string) {
    const installed = await this.listInstalledExtensionsMetadata();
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

  private async prepareWorkspaceToolTabsRestore(): Promise<void> {
    const state = this.requireState();
    const sessions = await this.listSessions();
    const sessionKeys = new Set(sessions.map((session) => session.sessionId));
    sessionKeys.add(this.activeBundle().id);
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

  async listDreamsOverview(): Promise<DesktopDreamOverviewItem[]> {
    return listDreamsOverviewCommand(this.workspaceGitCommandContext());
  }

  async listAutomations(): Promise<DesktopAutomationListItem[]> {
    return listAutomationsCommand();
  }

  async getAutomation(automationId: string): Promise<DesktopAutomationDetail | undefined> {
    return getAutomationCommand(automationId);
  }

  async listTaskMenuItems(): Promise<DesktopTaskMenuItem[]> {
    return listTaskMenuItemsCommand({ workspaceRoot: this.state?.workspaceRoot });
  }

  async resolveTaskForRun(key: string): Promise<DesktopResolveTaskForRunResult> {
    return this.taskRunResolver.resolveTaskForRun({
      workspaceRoot: this.state?.workspaceRoot,
      key,
    });
  }

  async resolveTaskByLabel(label: string): Promise<DesktopResolveTaskForRunResult> {
    return this.taskRunResolver.resolveTaskByLabel({
      workspaceRoot: this.state?.workspaceRoot,
      label,
    });
  }

  async createAutomation(request: DesktopCreateAutomationRequest): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await createAutomationCommand(request);
      await this.refreshAutomationsListCache();
      this.emitAutomationUpdate();
      return this.buildSnapshot();
    });
  }

  async updateAutomation(
    automationId: string,
    patch: DesktopUpdateAutomationRequest,
  ): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await updateAutomationCommand(automationId, patch);
      await this.refreshAutomationsListCache();
      this.emitAutomationUpdate();
      return this.buildSnapshot();
    });
  }

  async deleteAutomation(automationId: string): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await deleteAutomationCommand(automationId);
      await this.refreshAutomationsListCache();
      this.emitAutomationUpdate();
      return this.buildSnapshot();
    });
  }

  async setAutomationEnabled(automationId: string, enabled: boolean): Promise<DesktopSnapshot> {
    return this.runSerialized(async () => {
      await setAutomationEnabledCommand(automationId, enabled);
      await this.refreshAutomationsListCache();
      this.emitAutomationUpdate();
      return this.buildSnapshot();
    });
  }

  async listWorkspaceExplorerChildren(relativePath: string): Promise<WorkspaceExplorerListResult> {
    return listWorkspaceExplorerChildrenCommand(this.workspaceGitCommandContext(), relativePath);
  }

  async readGitWorkingTree(): Promise<GitWorkingTreeSnapshot> {
    return readGitWorkingTreeCommand(this.workspaceGitCommandContext());
  }

  async readGitHistory(request: ReadGitHistoryRequest = {}): Promise<GitHistorySnapshot> {
    return readGitHistoryCommand(this.workspaceGitCommandContext(), request);
  }

  async readGitCommitMessage(
    request: ReadGitCommitMessageRequest,
  ): Promise<GitCommitMessageSnapshot> {
    return readGitCommitMessageCommand(this.workspaceGitCommandContext(), request);
  }

  async listWorkspaceFileReferenceSuggestions(
    request: QueryWorkspaceFileReferenceSuggestionsRequest,
  ): Promise<WorkspaceFileReferenceSuggestionsResponse> {
    return listWorkspaceFileReferenceSuggestionsCommand(this.workspaceGitCommandContext(), request);
  }

  async requestCodeCompletion(
    request: RequestCodeCompletionRequest,
  ): Promise<CodeCompletionResponse> {
    const state = this.requireState();
    if (!state.config.agents.codeCompletion.enabled) {
      return { operations: [] };
    }
    const workspaceRoot = state.workspaceRoot;
    const previousRequestId = this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot);
    if (previousRequestId) {
      void this.callDaemonProviderRpc("provider.codeCompletion.abort", {
        requestId: previousRequestId,
      }).catch(() => undefined);
    }
    const requestId = crypto.randomUUID();
    this.activeCodeCompletionRequestIdByWorkspaceRoot.set(workspaceRoot, requestId);
    const recentEdits = this.codeCompletionJournalsByWorkspaceRoot
      .get(workspaceRoot)
      ?.formatRecentEdits() ?? { text: "", truncated: false };
    try {
      const response = await this.providerCodeCompletionRequest({
        workspaceRoot,
        relativePath: request.relativePath,
        languageId: request.languageId,
        documentText: request.documentText,
        cursorLine: request.cursorLine,
        cursorColumn: request.cursorColumn,
        recentEditsText: recentEdits.text,
        recentEditsTruncated: recentEdits.truncated,
        requestId,
      });
      if (this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot) !== requestId) {
        return { operations: [] };
      }
      return response;
    } catch (error) {
      if (this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot) !== requestId) {
        return { operations: [] };
      }
      throw error;
    } finally {
      if (this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot) === requestId) {
        this.activeCodeCompletionRequestIdByWorkspaceRoot.delete(workspaceRoot);
      }
    }
  }

  async abortCodeCompletion(): Promise<void> {
    const workspaceRoot = this.requireState().workspaceRoot;
    const activeRequestId = this.activeCodeCompletionRequestIdByWorkspaceRoot.get(workspaceRoot);
    if (!activeRequestId) {
      return;
    }
    this.activeCodeCompletionRequestIdByWorkspaceRoot.delete(workspaceRoot);
    await this.callDaemonProviderRpc("provider.codeCompletion.abort", {
      requestId: activeRequestId,
    }).catch(() => undefined);
  }

  async recordCodeCompletionFileState(
    request: RecordCodeCompletionFileStateRequest,
  ): Promise<void> {
    const state = this.requireState();
    if (!state.config.agents.codeCompletion.enabled) {
      return;
    }
    this.getCodeCompletionJournal(state.workspaceRoot).recordFileState({
      relativePath: request.relativePath,
      baselineText: request.baselineText,
      currentText: request.currentText,
    });
  }

  async resetCodeCompletionJournal(): Promise<void> {
    const state = this.requireState();
    this.codeCompletionJournalsByWorkspaceRoot.get(state.workspaceRoot)?.clear();
  }

  async primeWorkspaceFileReferenceIndex(): Promise<void> {
    return primeWorkspaceFileReferenceIndexCommand(this.workspaceGitCommandContext());
  }

  async getWorkspaceFileReferenceIndex(): Promise<
    import("@spiritagent/api/types").WorkspaceFileReferenceIndexSnapshot
  > {
    return getWorkspaceFileReferenceIndexCommand(this.workspaceGitCommandContext());
  }

  async readWorkspaceTextFile(
    relativePath: string,
    options?: import("@spiritagent/api/types").ReadWorkspaceTextFileOptions,
  ): Promise<WorkspaceReadTextFileResult> {
    return readWorkspaceTextFileCommand(this.workspaceGitCommandContext(), relativePath, options);
  }

  async searchWorkspaceContent(
    request: import("@spiritagent/api/types").WorkspaceContentSearchRequest,
  ): Promise<import("@spiritagent/api/types").WorkspaceContentSearchResult> {
    return searchWorkspaceContentCommand(this.workspaceGitCommandContext(), request);
  }

  async writeWorkspaceTextFile(request: WriteWorkspaceTextFileRequest): Promise<void> {
    return writeWorkspaceTextFileCommand(this.workspaceGitCommandContext(), request);
  }

  async revealWorkspaceEntry(relativePath: string, workspaceRoot?: string): Promise<void> {
    return revealWorkspaceEntryCommand(
      this.workspaceGitCommandContext(),
      relativePath,
      workspaceRoot,
    );
  }

  async openPathInDefaultApp(absolutePath: string): Promise<void> {
    return openPathInDefaultAppCommand(this.workspaceGitCommandContext(), absolutePath);
  }

  async renameWorkspaceEntry(
    relativePath: string,
    newName: string,
  ): Promise<{ relativePath: string }> {
    return renameWorkspaceEntryCommand(this.workspaceGitCommandContext(), relativePath, newName);
  }

  async createWorkspaceEntry(
    parentDirectoryRel: string,
    name: string,
    kind: "file" | "dir",
  ): Promise<{ relativePath: string }> {
    return createWorkspaceEntryCommand(
      this.workspaceGitCommandContext(),
      parentDirectoryRel,
      name,
      kind,
    );
  }

  async moveWorkspaceEntry(
    relativePath: string,
    targetDirectoryRel: string,
  ): Promise<{ relativePath: string }> {
    return moveWorkspaceEntryCommand(
      this.workspaceGitCommandContext(),
      relativePath,
      targetDirectoryRel,
    );
  }

  async trashWorkspaceEntry(relativePath: string): Promise<void> {
    return trashWorkspaceEntryCommand(this.workspaceGitCommandContext(), relativePath);
  }

  async forceDeleteWorkspaceEntry(relativePath: string): Promise<void> {
    return forceDeleteWorkspaceEntryCommand(this.workspaceGitCommandContext(), relativePath);
  }

  async readHostTextFile(absolutePath: string): Promise<WorkspaceReadTextFileResult> {
    return readHostTextFileCommand(this.workspaceGitCommandContext(), absolutePath);
  }

  async writeHostTextFile(request: WriteHostTextFileRequest): Promise<void> {
    return writeHostTextFileCommand(this.workspaceGitCommandContext(), request);
  }

  async statHostTextFile(absolutePath: string): Promise<HostTextFileStatResult> {
    return statHostTextFileCommand(this.workspaceGitCommandContext(), absolutePath);
  }

  async classifyLocalFileComposerRoute(absolutePath: string): Promise<LocalFileComposerRoute> {
    await this.ensureInitialized(undefined, { fastPath: true });
    const { assertAllowedHostFilePath } = await import("@spiritagent/workspace/host-text-file");
    const canonical = await assertAllowedHostFilePath(absolutePath, {
      allowedRoots: this.collectAllowedHostFileRoots(),
      spiritDataDir: spiritDataDir(),
    });
    return resolveLocalFileComposerRoute(canonical);
  }

  async openSession(
    sessionId: string,
    options?: { activate?: boolean; clientHost?: DesktopClientHost },
  ): Promise<DesktopSnapshot> {
    if (options?.activate === false) {
      return openSessionBackgroundCommand(this.sessionActivationContext(), sessionId, {
        clientHost: options.clientHost,
      });
    }
    const snapshot = await openSessionCommand(this.sessionActivationContext(), sessionId);
    const basicInfoHost = basicInfoHostFromClientHost(options?.clientHost);
    if (basicInfoHost) {
      this.activeBundle().basicInfoHost = basicInfoHost;
    }
    return snapshot;
  }

  async beginSplitPaneSession(
    request: BeginSplitPaneSessionRequest,
  ): Promise<BeginSplitPaneSessionResponse> {
    return beginSplitPaneSessionCommand(this.sessionSplitContext(), request);
  }

  async beginSideChatPaneSession(
    request: BeginSideChatPaneSessionRequest,
  ): Promise<BeginSideChatPaneSessionResponse> {
    return beginSideChatPaneSessionCommand(this.sessionSplitContext(), request);
  }

  async forkSessionIntoSideChat(request: ForkSessionIntoSideChatRequest): Promise<DesktopSnapshot> {
    return forkSessionIntoSideChatCommand(this.sideChatSessionContext(), request);
  }

  async setVisiblePaneSessions(request: SetVisiblePaneSessionsRequest): Promise<DesktopSnapshot> {
    return setVisiblePaneSessionsCommand(this.sessionSplitContext(), request);
  }

  async focusPaneSession(request: FocusPaneSessionRequest): Promise<DesktopSnapshot> {
    return focusPaneSessionCommand(this.sessionSplitContext(), request);
  }

  async syncSplitPaneSessions(request: SyncSplitPaneSessionsRequest): Promise<DesktopSnapshot> {
    return syncSplitPaneSessionsCommand(this.sessionSplitContext(), request);
  }

  async closeSplitPaneSession(request: CloseSplitPaneSessionRequest): Promise<DesktopSnapshot> {
    return closeSplitPaneSessionCommand(this.sessionSplitContext(), request);
  }

  async switchPaneWorkspace(request: SwitchPaneWorkspaceRequest): Promise<DesktopSnapshot> {
    return switchPaneWorkspaceCommand(this.paneWorkspaceContext(), request);
  }

  async switchPaneModel(request: SwitchPaneModelRequest): Promise<DesktopSnapshot> {
    return switchPaneModelCommand(this.paneModelContext(), request);
  }

  async setPanePendingGitBranch(request: SetPanePendingGitBranchRequest): Promise<DesktopSnapshot> {
    return setPanePendingGitBranchCommand(this.paneWorkspaceContext(), request);
  }

  async setPaneWorkLocation(request: SetPaneWorkLocationRequest): Promise<DesktopSnapshot> {
    return setPaneWorkLocationCommand(this.paneWorkspaceContext(), request);
  }

  async checkoutPaneGitBranch(request: CheckoutPaneGitBranchRequest): Promise<DesktopSnapshot> {
    return checkoutPaneGitBranchCommand(this.paneWorkspaceContext(), request);
  }

  async deleteSession(sessionId: string): Promise<DesktopSnapshot> {
    return deleteSessionCommand(this.sessionDeleteContext(), sessionId);
  }

  async renameSession(sessionId: string, displayName: string): Promise<DesktopSnapshot> {
    return renameSessionCommand(this.sessionRenameContext(), sessionId, displayName);
  }

  async setSessionPinned(sessionId: string, pinned: boolean): Promise<DesktopSnapshot> {
    return setSessionPinnedCommand(this.sessionPinContext(), sessionId, pinned);
  }

  private sessionPinContext(): SessionPinContext {
    return {
      ...this.sessionActivationContext(),
      notifySessionListUpdated: () => this.notifySessionListUpdated(),
      emitLiveSnapshotUpdate: () => this.emitLiveSnapshotUpdate(),
    };
  }

  private sessionRenameContext(): SessionRenameContext {
    return {
      ...this.sessionActivationContext(),
      bundleRuntimeIsBusy: (sessionId) => isSessionBundleBusy(this.sessionRegistry.get(sessionId)),
      notifySessionListUpdated: () => this.notifySessionListUpdated(),
      emitLiveSnapshotUpdate: () => this.emitLiveSnapshotUpdate(),
    };
  }

  private sessionDeleteContext(): SessionDeleteContext {
    const split = this.sessionSplitContext();
    return {
      ...this.sessionActivationContext(),
      visiblePaneSessionIds: split.visiblePaneSessionIds,
      setVisiblePaneSessionIds: split.setVisiblePaneSessionIds,
      removeEphemeralSession: (sessionId) => {
        const state = this.requireState();
        state.ephemeralSessions = removeEphemeralSessionRecord(state.ephemeralSessions, sessionId);
      },
      bundleRuntimeIsBusy: (sessionId) => isSessionBundleBusy(this.sessionRegistry.get(sessionId)),
      disposeSessionRuntime: async (bundle) => {
        const runtime = bundle.runtime;
        bundle.runtime = undefined;
        await closeRemoteDesktopRuntime(runtime);
      },
    };
  }

  private runtimeActivationSignature(bundle: SessionBundle): string {
    return runtimeActivationSignature(this.sessionActivationContext(), bundle);
  }

  private isBundleRuntimeFresh(bundle: SessionBundle): boolean {
    return isBundleRuntimeFresh(this.sessionActivationContext(), bundle);
  }

  /** After registry switch: wire runtime for new loads, resume in-flight runs without resetting timeline. */
  private async finishSessionActivation(bundle: SessionBundle): Promise<void> {
    return finishSessionActivationCommand(this.sessionActivationContext(), bundle);
  }

  async invoke(command: HostCommandName, payload?: unknown): Promise<unknown> {
    return this.invokeDispatch(command, payload);
  }

  private async ensureInitialized(
    workspaceRootOverride?: string,
    options: {
      fastPath?: boolean;
      preserveRecentWorkspaces?: boolean;
      /** Skip global runtime rebuild after workspace switch; caller will activate a session bundle. */
      deferRuntimeRefresh?: boolean;
      /** Skip extension warmup scheduling; caller will schedule after serialized work completes. */
      deferExtensionWarmup?: boolean;
      workspaceBinding?: DesktopWorkspaceBinding;
    } = {},
  ): Promise<void> {
    return ensureInitializedCommand(
      this.hostInitializationContext(),
      workspaceRootOverride,
      options,
    );
  }

  private async refreshRuntime(options?: { refreshDaemonConfig?: boolean }): Promise<void> {
    const bundle = this.activeBundle();
    const hadRuntime = bundle.runtime !== undefined;
    await this.refreshRuntimeForBundle(bundle, options);
    this.syncActiveRuntimePointer();
    // First runtime creation (e.g. bootstrap) must still fire sessionStart so workspace
    // hook trust can prompt; previously only re-refresh of an existing runtime did.
    // Schedule unlocked: trust await must not hold runSerialized.
    if (bundle.runtime) {
      this.scheduleSessionStartForBundle(bundle, hadRuntime ? "resume" : "startup");
    }
  }

  private async refreshActiveModelTransportConfig(): Promise<void> {
    const bundle = this.activeBundle();
    await this.refreshRuntimeForBundle(bundle, { inferencePreferenceOnly: true });
    this.syncActiveRuntimePointer();
  }

  private resolveBundleActivePlanPath(bundle: SessionBundle): string | undefined {
    const existing = bundle.activePlanPath?.trim();
    if (existing) {
      return existing;
    }
    const fromArchive = extractActivePlanPathFromLlmHistory(bundle.archiveHistory);
    if (fromArchive) {
      bundle.activePlanPath = fromArchive;
    }
    return fromArchive;
  }

  private async syncPlanStateForBundle(bundle: SessionBundle): Promise<void> {
    const state = this.requireState();
    const activePlanPath = this.resolveBundleActivePlanPath(bundle);
    state.metadata = await loadHostMetadata(
      state.workspaceRoot,
      resolveDesktopAgentMode(state.config),
      { activePlanPath, workspaceBinding: state.workspaceBinding },
    );
    state.plan = await loadDesktopPlanSnapshot(
      state.metadata.planMetadata.path,
      state.metadata.planMetadata.exists,
    );
  }

  private enqueueRuntimeRefresh(work: () => Promise<void>): Promise<void> {
    const queued = this.runtimeRefreshTail.then(work, work);
    this.runtimeRefreshTail = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  private async refreshRuntimeForBundle(
    bundle: SessionBundle,
    options: { inferencePreferenceOnly?: boolean; refreshDaemonConfig?: boolean } = {},
  ): Promise<void> {
    return this.enqueueRuntimeRefresh(() => this.refreshRuntimeForBundleExclusive(bundle, options));
  }

  private async refreshRuntimeForBundleExclusive(
    bundle: SessionBundle,
    options: { inferencePreferenceOnly?: boolean; refreshDaemonConfig?: boolean } = {},
  ): Promise<void> {
    const state = this.requireState();
    // In-memory debug sessions are read-only views; nothing in the daemon backs them.
    if (bundle.activeSession?.kind === "ephemeral") {
      return;
    }
    const inferencePreferenceOnly = options.inferencePreferenceOnly === true;
    const hadRuntime = bundle.runtime !== undefined;
    if (hadRuntime && !inferencePreferenceOnly) {
      await this.runSessionEndForBundle(bundle, "switch");
    }
    if (!inferencePreferenceOnly) {
      await this.syncPlanStateForBundle(bundle);
    }
    // Preserve bundle.currentTurnSkills: slash-activated turn skills must be injected into the user message meta at startUserTurnStreaming
    const effectiveActiveModel = resolveEffectivePaneActiveModel(bundle, state);
    if (inferencePreferenceOnly && bundle.runtime?.isBusy()) {
      bundle.deferredInferencePreferenceRefreshWhileBusy = true;
      return;
    }
    const desktopMessages = bundle.messageTimeline.toMessages();
    const llmHistoryForRuntime =
      bundle.archiveHistory.length > 0
        ? bundle.archiveHistory
        : buildLlmHistoryFallbackFromDesktopMessages(desktopMessages);
    const archive = {
      messages: buildArchiveMessagesFromConversation(desktopMessages),
      assistantAux: buildArchiveAssistantAuxFromConversation(desktopMessages),
      llmHistory: llmHistoryForRuntime,
      subagentSessions: bundle.archiveSubagentSessions ?? [],
      loopEnabled: bundle.loopEnabled,
      approvalLevel: bundle.approvalLevel,
    } satisfies ChatArchive;
    const previousRuntime = bundle.runtime;
    const remoteRuntimeInput = {
      restorePresentation: true,
      dataDir: spiritDataDir(),
      sessionId: bundle.id,
      ...(bundle.sessionKind === "side-chat" ? { sessionKind: "side-chat" as const } : {}),
      workspaceRoot: bundle.workspaceRoot || state.workspaceRoot,
      modelRef: effectiveActiveModel,
      agentMode: resolveDesktopAgentMode(state.config),
      archive,
      approvalLevel: normalizeApprovalLevel(bundle.approvalLevel),
      workLocation: bundle.workLocation,
      ...(bundle.worktreePath ? { worktreePath: bundle.worktreePath } : {}),
      ...(bundle.worktreeBranch ? { worktreeBranch: bundle.worktreeBranch } : {}),
      webToolExposure: {
        webFetchEnabled: state.config.agents.webFetch.enabled,
      },
      ...(bundle.basicInfoHost ? { basicInfoHost: bundle.basicInfoHost } : {}),
      // Inference-preference-only updates (reasoning/thinking/service tier) and provider config
      // mutations must reach the daemon even when the model ref is unchanged; attach forces
      // `session.replaceConfig`.
      ...(inferencePreferenceOnly || options.refreshDaemonConfig === true
        ? { refreshDaemonConfig: true }
        : {}),
      onActivity: () => {
        this.sessionPump.ensureRunning();
        this.requestThrottledLiveSnapshotEmit();
      },
      onWorkspaceCapabilityTrustRequested: (
        requestId: string,
        request: WorkspaceCapabilityTrustRequest,
      ) => {
        this.enqueueRemoteWorkspaceCapabilityTrust(requestId, request, bundle.runtime);
      },
      onExtensionUiRequested: (request: DesktopPendingExtensionUi) => {
        const previousRemote = this.pendingRemoteExtensionUi;
        if (previousRemote && previousRemote.requestId !== request.requestId) {
          void replyRemoteExtensionUi(previousRemote.runtime, previousRemote.requestId, {
            dismissed: true,
          });
        }
        const previousLocal = this.pendingExtensionUiWaiter;
        if (previousLocal) {
          previousLocal.resolve({ dismissed: true });
          this.pendingExtensionUiWaiter = undefined;
        }
        this.pendingExtensionUi = request;
        this.pendingRemoteExtensionUi = {
          requestId: request.requestId,
          runtime: bundle.runtime,
        };
        this.emitLiveSnapshotUpdate();
      },
      onRemoteUserTurnSubmitted: (input: {
        text: string;
        explicitWorkspaceFiles: PendingWorkspaceFile[];
      }) => {
        this.projectRemoteUserTurn(bundle, input);
      },
      onFileChange: (change: unknown) => {
        this.applyRecordedWorkspaceFileChange(bundle, change as HostRecordedFileChange);
      },
      onSessionTitleUpdated: (sessionId: string, title: string) => {
        this.applyRemoteSessionTitle(sessionId, title);
      },
    };
    try {
      const runtime = await openRemoteDesktopRuntime(remoteRuntimeInput);
      runtime.setLoopEnabled(bundle.loopEnabled);
      bundle.runtime = runtime;
      bundle.storedInDaemon = true;
      const queuedContexts = this.pendingMcpAppContextsBySessionId.get(bundle.id);
      if (queuedContexts) {
        this.pendingMcpAppContextsBySessionId.delete(bundle.id);
        for (const entry of queuedContexts.values()) {
          void runtime.mcpAppUpdateModelContext(entry).catch((error) => {
            console.warn("[mcp-apps] failed to flush queued model context to runtime", error);
          });
        }
      }
      const restoredPresentation = runtime.takeRestoredPresentation();
      if (restoredPresentation) {
        if (restoredPresentation.timeline) {
          // A new or reset daemon session has an empty timeline.
          if (restoredPresentation.timeline.length !== 0) {
            validateTimelineSnapshotV2(restoredPresentation.timeline);
          }
          bundle.messages = timelinePersistedSnapshotToMessages(restoredPresentation.timeline);
          bundle.messageTimeline = this.createMessageTimelineFromMessages(
            bundle.messages,
            hydrateTimelineSnapshotFromPersistence(restoredPresentation.timeline),
          );
          bundle.messageIdCounter = nextMessageIdFromMessages(bundle.messages);
          this.bundleOrchestrations.delete(bundle);
          // This is the timeline the daemon holds; what the journal adds below is pushed later.
          markTimelinesPersisted(bundle, restoredPresentation.timelineSequence);
        } else {
          bundle.persisted.timeline = undefined;
        }
        const projection = this.orchestrationFor(bundle).runtimeEvents;
        for (const entry of restoredPresentation.entries) {
          if (entry.kind === "user") {
            this.projectRemoteUserTurn(bundle, {
              text: entry.text,
              explicitWorkspaceFiles: (entry.explicitWorkspaceFiles ??
                []) as PendingWorkspaceFile[],
            });
          } else {
            projection.applyRuntimeHostEvents([entry.event as RuntimeEvent<DesktopToolRequest>]);
          }
        }
        const knownNotices = new Set(
          bundle.messageTimeline
            .toMessages()
            .flatMap((message) =>
              message.tool?.taskNotification ? [message.tool.taskNotification.eventId] : [],
            ),
        );
        for (const notice of restoredPresentation.notifications) {
          if (notice.task.terminalEventId && !knownNotices.has(notice.task.terminalEventId)) {
            projection.applyRuntimeHostEvents([
              { kind: "background-task-notification", ...notice },
            ]);
          }
        }
        bundle.messages = bundle.messageTimeline.toMessages();
      }
      if (bundle.messages.length > 0) {
        markSessionStarted(bundle);
      }
      await this.persistSessionBundle(bundle);
      // The new runtime is attached to the same daemon session, so the old one only stops listening.
      await disposeRemoteDesktopRuntime(previousRuntime);
      if (bundle.id === this.sessionRegistry.activeSessionId()) {
        this.runtime = runtime;
      }
      const listed = effectiveActiveModel.providerId
        ? await this.providerListInstances().catch(() => ({ instances: [] }))
        : { instances: [] };
      const activeInstance = listed.instances.find(
        (entry) => entry.id === effectiveActiveModel.providerId,
      );
      this.activeApiKeyConfigured = Boolean(
        activeInstance && activeInstance.enabled && activeInstance.status === "ready",
      );
      this.lastRuntimeError = "";
      await this.refreshTodoSnapshotForBundle(bundle);
      bundle.runtimeActivationSignature = this.runtimeActivationSignature(bundle);
    } catch (error) {
      console.error("[desktop-host] runtime refresh failed", {
        bundleId: bundle.id,
        workspaceRoot: bundle.workspaceRoot || state.workspaceRoot,
        inferencePreferenceOnly,
        error,
      });
      if (bundle.runtime !== previousRuntime) {
        await closeRemoteDesktopRuntime(bundle.runtime);
      }
      await closeRemoteDesktopRuntime(previousRuntime);
      bundle.runtime = undefined;
      if (bundle.id === this.sessionRegistry.activeSessionId()) {
        this.runtime = undefined;
      }
      this.activeApiKeyConfigured = false;
      this.lastRuntimeError = error instanceof Error ? error.message : String(error);
    }
  }

  private async ensureToolExecutor(
    bundle: SessionBundle = this.activeBundle(),
    options?: { ensureMcpToolingReady?: boolean },
  ): Promise<DesktopToolExecutor> {
    const state = this.requireState();
    const isActive = bundle.id === this.sessionRegistry.activeSessionId();
    const workspaceRoot = bundle.workspaceRoot || state.workspaceRoot;
    const dreamScope: HostDreamScope | undefined =
      isActive && state.git.branch
        ? {
            workspaceRoot,
            gitBranch: state.git.branch,
          }
        : undefined;
    const needsRebuild =
      !bundle.toolExecutor ||
      bundle.toolExecutorWorkspaceRoot !== workspaceRoot ||
      !bundle.toolExecutor.matchesDreamAccess(dreamScope, dreamScope ? "read-only" : undefined);

    if (needsRebuild) {
      if (bundle.toolExecutorWorkspaceRoot && bundle.toolExecutorWorkspaceRoot !== workspaceRoot) {
        await disposeLspServicesExcept(this.lspServiceByWorkspaceRoot, workspaceRoot);
        disposeMcpServicesExcept(this.mcpServiceByWorkspaceRoot, workspaceRoot);
      }
      bundle.toolExecutor = await this.buildToolExecutorForBundle(bundle, dreamScope);
      bundle.toolExecutorWorkspaceRoot = workspaceRoot;
    }
    if (isActive) {
      this.toolExecutor = bundle.toolExecutor;
    }
    if (!bundle.toolExecutor) {
      throw new Error(i18n.t("error.mcpExecutorNotInitialized"));
    }
    bundle.toolExecutor.setApprovalLevel(bundle.approvalLevel);
    bundle.toolExecutor.setLoopToolExposure(bundle.loopEnabled);
    bundle.toolExecutor.setAgentModeToolExposure(
      resolveDesktopAgentMode(this.requireState().config),
    );
    // Live turns and MCP tool execution run in the server daemon, which warms its
    // own McpService during bootstrap. Only await Workbench-local MCP discovery when
    // a caller explicitly needs the local catalog (e.g. session export).
    if (options?.ensureMcpToolingReady === true) {
      await bundle.toolExecutor.ensureMcpToolingReady();
    }
    return bundle.toolExecutor;
  }

  private sharedMcpServiceForWorkspace(
    workspaceRoot: string,
    workspaceBinding: DesktopWorkspaceBinding = "project",
  ): McpService {
    return sharedMcpServiceForWorkspace(
      this.mcpServiceByWorkspaceRoot,
      workspaceRoot,
      workspaceBinding,
      async () => {
        const contributions = await collectEnabledExtensionInstructionContributions(
          await this.listInstalledExtensionsMetadata(),
          undefined,
          {
            loadSecret: (extensionId, key) =>
              this.extensionStateStore.loadSecret?.(extensionId, key) ?? Promise.resolve(undefined),
          },
        );
        return {
          servers: contributions.mcp.servers,
          extensionServerOwnership: contributions.mcpOwnership,
        };
      },
      { autoBackgroundRefresh: false },
    );
  }

  private sharedLspServiceForWorkspace(workspaceRoot: string) {
    const userConfig = lspUserConfigFromEnabled(this.requireState().config.agents.lsp.enabled);
    return sharedLspServiceForWorkspace(this.lspServiceByWorkspaceRoot, workspaceRoot, userConfig);
  }

  private async buildToolExecutorForBundle(
    bundle: SessionBundle,
    dreamScope?: HostDreamScope,
  ): Promise<DesktopToolExecutor> {
    const state = this.requireState();
    const workspaceRoot = bundle.workspaceRoot || state.workspaceRoot;
    const lsp = await ensureLspServiceReady(this.sharedLspServiceForWorkspace(workspaceRoot));
    return new DesktopToolExecutor(workspaceRoot, {
      mcp: this.sharedMcpServiceForWorkspace(workspaceRoot, state.workspaceBinding),
      mcpUiOpener: (request) => this.openLocalExtensionUi(request),
      webFetchEnabled: state.config.agents.webFetch.enabled,
      ...(lsp ? { lsp } : {}),
      fileChangeObserver: {
        recordFileChange: (change) => {
          void lsp?.syncFromRecordedChange(change);
          this.applyRecordedWorkspaceFileChange(bundle, change);
        },
      },
      ...(dreamScope
        ? {
            dreamScope,
            dreamToolMode: "read-only" as const,
          }
        : {}),
      hostContributedToolsEnabled: true,
      automationTriggerContributions: () =>
        this.requireState()
          .extensionsList.filter((extension) => extension.enabled)
          .flatMap((extension) =>
            (extension.automationTriggers ?? []).map((trigger) => ({
              kind: trigger.kind,
              inputSchema: trigger.inputSchema,
            })),
          ),
      validateAutomationTrigger: (request) => {
        if (request.kind === "time") {
          return Promise.resolve(request);
        }

        return this.validateAutomationTrigger({ kind: request.kind, config: request.config });
      },
      getAutomationCreateDefaults: () => {
        const currentState = this.requireState();
        const secondaryModel = resolveSecondaryLanguageModelProfile(currentState.config);
        if (!secondaryModel) {
          throw new Error(i18n.t("error.secondaryLanguageModelNotConfigured"));
        }
        return {
          workspaceRoot,
          modelRef: secondaryModel.profile.ref,
          ...(secondaryModel.profile.effortSemantics === "output"
            ? secondaryModel.profile.effort !== undefined
              ? { effort: secondaryModel.profile.effort }
              : {}
            : secondaryModel.profile.reasoningEffort
              ? { reasoningEffort: secondaryModel.profile.reasoningEffort }
              : {}),
        };
      },
      onAutomationCreated: () => {
        void this.runSerialized(async () => {
          await this.refreshAutomationsListCache();
          this.emitAutomationUpdate();
        });
      },
      todoToolsEnabled: true,
    });
  }

  private buildClientGitSnapshot(): DesktopGitSnapshot {
    const state = this.requireState();
    const bundle = this.activeBundle();
    const selectedBranch = bundle.pendingGitBranch ?? state.git.branch;
    return {
      ...state.git,
      ...(selectedBranch ? { selectedBranch } : {}),
      workLocation: bundle.workLocation,
    };
  }

  private async refreshGitState(options: { resetRevision?: boolean } = {}): Promise<void> {
    const state = this.state;
    if (!state) {
      return;
    }
    const previousFingerprint = gitWorkingTreeFingerprint(state.git);
    const snapshot = await readWorkspaceGitSnapshot(state.workspaceRoot);
    state.git = applyGitRevision(snapshot, state.git.revision ?? 0, {
      reset: options.resetRevision === true,
    });
    if (gitWorkingTreeFingerprint(state.git) !== previousFingerprint) {
      this.noteWorkspaceContentInvalidation([], "git-working-tree");
    }
  }

  private noteWorkspaceContentInvalidation(
    paths: readonly string[],
    reason: WorkspaceContentInvalidation["reason"],
  ): void {
    const workspaceRoot = this.state?.workspaceRoot ?? "";
    const current =
      workspaceRoot === this.workspaceContentInvalidationWorkspaceRoot
        ? this.workspaceContentInvalidation
        : undefined;
    this.workspaceContentInvalidationWorkspaceRoot = workspaceRoot;
    this.workspaceContentInvalidation = nextWorkspaceContentInvalidation(current, paths, reason);
  }

  private applyRecordedWorkspaceFileChange(
    bundle: SessionBundle,
    change: HostRecordedFileChange,
  ): void {
    void applyToolFileChange(
      {
        state: () => this.state,
        activeSessionId: () => this.sessionRegistry.activeSessionId(),
      },
      bundle,
      change,
    ).then(() => {
      this.publishWorkspaceFileMutation(change);
    });
  }

  private publishWorkspaceFileMutation(change: HostRecordedFileChange): void {
    const state = this.state;
    if (!state) {
      return;
    }
    const relativePath = toWorkspaceRelativePosixPath(state.workspaceRoot, change.resolvedPath);
    this.noteWorkspaceContentInvalidation(relativePath ? [relativePath] : [], "agent-file-change");
    void this.runCoalescedGitRefresh()
      .catch(() => {})
      .finally(() => {
        this.emitLiveSnapshotUpdate();
      });
  }

  private async runCoalescedGitRefresh(options: { resetRevision?: boolean } = {}): Promise<void> {
    if (this.gitRefreshInFlight) {
      this.gitRefreshQueued = true;
      return this.gitRefreshInFlight;
    }

    this.gitRefreshInFlight = (async () => {
      try {
        do {
          this.gitRefreshQueued = false;
          await this.refreshGitState(options);
        } while (this.gitRefreshQueued);
      } finally {
        this.gitRefreshInFlight = null;
      }
    })();

    return this.gitRefreshInFlight;
  }

  async refreshGitSnapshot(): Promise<DesktopSnapshot> {
    return refreshGitSnapshotCommand(this.workspaceGitCommandContext());
  }

  private startDreamCollectorIfNeeded(): void {
    startDreamCollectorIfNeededFromService(this.dreamCollectorContext());
  }

  private startDreamCollectorMonitorIfNeeded(): void {
    startDreamCollectorMonitorIfNeededFromService(
      this.dreamCollectorMonitorTimer,
      (timer) => {
        this.dreamCollectorMonitorTimer = timer;
      },
      this.dreamCollectorContext(),
    );
  }

  private startAutomationSchedulerMonitorIfNeeded(): void {
    startAutomationSchedulerMonitorIfNeededFromService(
      this.automationMonitorTimer,
      (timer) => {
        this.automationMonitorTimer = timer;
      },
      this.automationSchedulerContext(),
    );
  }

  async resolveAutomationTriggerMenu(
    request: import("@spiritagent/api/types").ResolveAutomationTriggerMenuRequest,
  ): Promise<import("@spiritagent/api/types").DesktopAutomationTriggerMenuPage> {
    const kind = request.kind.trim();
    const sessionId = request.sessionId.trim();
    if (!kind || !sessionId || !Number.isInteger(request.page) || request.page < 1) {
      throw new Error("Invalid Automation trigger menu request.");
    }
    if (request.path.some((entry) => !entry.trim())) {
      throw new Error("Automation trigger menu path ids must not be empty.");
    }
    const existing = this.automationTriggerMenuSessions.get(sessionId);
    if (existing && existing.kind !== kind) {
      throw new Error("Automation trigger menu session provider cannot change.");
    }
    if (existing) {
      for (const controller of existing.controllers) {
        controller.abort();
      }
      existing.controllers.clear();
    }
    const controller = new AbortController();
    const session = existing ?? { kind, controllers: new Set<AbortController>() };
    session.controllers.add(controller);
    this.automationTriggerMenuSessions.set(sessionId, session);
    try {
      const page = await this.resolveExtensionAutomationTriggerMenu(
        kind,
        request,
        controller.signal,
      );
      if (controller.signal.aborted) {
        throw new Error("Automation trigger menu request was cancelled.");
      }
      return page;
    } finally {
      session.controllers.delete(controller);
    }
  }

  private async resolveExtensionAutomationTriggerMenu(
    kind: string,
    request: import("@spiritagent/api/types").ResolveAutomationTriggerMenuRequest,
    signal: AbortSignal,
  ) {
    const contribution = collectAutomationTriggerContributions(
      await this.listInstalledExtensionsMetadata(),
    ).find((entry) => entry.kind === kind);
    if (!contribution) {
      throw new Error(`Unknown Automation trigger contribution: ${kind}`);
    }
    if (contribution.configuration !== "menu") {
      throw new Error(`Automation trigger does not have a configuration menu: ${kind}`);
    }
    if (signal.aborted) {
      throw new Error("Automation trigger menu request was cancelled.");
    }
    const page = await this.callDaemonExtensionRpc<
      import("@spiritagent/automations/trigger-provider").AutomationTriggerMenuPage
    >("host.invokeExtensionAutomationTriggerMenu", {
      locale: i18n.language,
      extensionId: contribution.extensionId,
      contributionId: contribution.contributionId,
      path: request.path,
      ...(request.query === undefined ? {} : { query: request.query }),
      page: request.page,
    });
    return {
      items: page.items.map((item) => ({
        ...item,
        ...(item.icon ? { icon: parseHostExtensionTabRuntimeIcon(item.icon) } : {}),
        ...(item.action === "select" ? { config: assertAutomationMenuConfig(item.config) } : {}),
      })),
      ...(page.searchPlaceholder ? { searchPlaceholder: page.searchPlaceholder } : {}),
      ...(page.hasMore !== undefined ? { hasMore: page.hasMore } : {}),
    };
  }

  async cancelAutomationTriggerMenu(
    request: import("@spiritagent/api/types").CancelAutomationTriggerMenuRequest,
  ): Promise<void> {
    const session = this.automationTriggerMenuSessions.get(request.sessionId);
    if (!session) {
      return;
    }
    for (const controller of session.controllers) {
      controller.abort();
    }
    this.automationTriggerMenuSessions.delete(request.sessionId);
  }

  async validateAutomationTrigger(
    request: import("@spiritagent/api/types").ValidateAutomationTriggerRequest,
  ): Promise<import("@spiritagent/api/automations").DesktopAutomationTrigger> {
    assertHostExtensionJsonValue(request.config, "Automation trigger config");

    const contribution = collectAutomationTriggerContributions(
      await this.listInstalledExtensionsMetadata(),
    ).find((entry) => entry.kind === request.kind);
    if (!contribution) {
      throw new Error(`Unknown Automation trigger contribution: ${request.kind}`);
    }
    const validation = await this.callDaemonExtensionRpc<
      import("@spiritagent/automations/trigger-provider").AutomationTriggerValidation
    >("host.validateExtensionAutomationTrigger", {
      locale: i18n.language,
      extensionId: contribution.extensionId,
      contributionId: contribution.contributionId,
      config: request.config,
    });
    return {
      kind: contribution.kind as `extension:${string}`,
      config: validation.config,
      label: validation.label,
    };
  }

  async updateAutomationTriggerContribution(request: {
    extensionId: string;
    contributionId: string;
    patch: {
      name?: string;
      icon?: import("@spiritagent/api/types").DesktopExtensionDesktopTabRuntimeIcon;
    };
  }): Promise<void> {
    const contribution = collectAutomationTriggerContributions(
      await this.listInstalledExtensionsMetadata(),
    ).find(
      (entry) =>
        entry.extensionId === request.extensionId &&
        entry.contributionId === request.contributionId,
    );
    if (!contribution) {
      throw new Error(`Unknown Automation trigger contribution: ${request.contributionId}`);
    }
    const name = request.patch.name?.trim();
    this.automationTriggerOverrides.set(contribution.kind, {
      ...(name ? { name } : {}),
      ...(request.patch.icon ? { icon: parseHostExtensionTabRuntimeIcon(request.patch.icon) } : {}),
    });
    this.applyAutomationTriggerOverrides();
    this.emitLiveSnapshotUpdate();
  }

  private withAutomationTriggerOverrides(
    items: readonly import("@spiritagent/api/types").DesktopExtensionListItem[],
  ): import("@spiritagent/api/types").DesktopExtensionListItem[] {
    return items.map((extension) => ({
      ...extension,
      ...(extension.automationTriggers
        ? {
            automationTriggers: extension.automationTriggers.map((trigger) => ({
              ...trigger,
              ...this.automationTriggerOverrides.get(trigger.kind),
            })),
          }
        : {}),
    }));
  }

  private applyAutomationTriggerOverrides(): void {
    const state = this.requireState();
    state.extensionsList = this.withAutomationTriggerOverrides(state.extensionsList);
  }

  private automationSchedulerContext(): AutomationSchedulerServiceContext {
    return {
      initialized: () => this.initialized,
      config: () => this.state?.config,
      runningAutomationIds: () => this.runningAutomationIds,
      markAutomationRunning: (automationId, running) => {
        if (running) {
          this.runningAutomationIds.add(automationId);
        } else {
          this.runningAutomationIds.delete(automationId);
        }
      },
      listAutomationTriggerContributions: async () => {
        if (!getDesktopExtensionHostAdapter()) {
          return [];
        }
        return collectAutomationTriggerContributions(await this.listInstalledExtensionsMetadata());
      },
      pollAutomationTrigger: (request) =>
        this.callDaemonExtensionRpc<
          import("@spiritagent/automations/trigger-provider").AutomationTriggerPollOutput
        >("host.invokeExtensionAutomationTriggerPoll", {
          extensionId: request.extensionId,
          contributionId: request.contributionId,
          triggers: request.triggers,
          locale: i18n.language,
        }),
      trackAutomationTriggerPoll: (ownerId, controller) =>
        this.trackAutomationTriggerPoll(ownerId, controller),
      onAutomationRunFinished: (definition, run, finalReply) => {
        void notifyAutomationRunFinished(definition, run, finalReply);
      },
      onAutomationTriggerError: (definition, error) => {
        void notifyAutomationTriggerError(definition, error);
      },
      onAutomationUpdated: (automationId) => {
        void this.runSerialized(async () => {
          await this.refreshAutomationsListCache();
          this.emitAutomationUpdate();
          void automationId;
        });
      },
      notifySessionListUpdated: () => {
        this.notifySessionListUpdated();
      },
      reloadSession: (sessionId) => this.reloadAutomationSession(sessionId),
    };
  }

  private trackAutomationTriggerPoll(ownerId: string, controller: AbortController): () => void {
    const controllers = this.automationTriggerPollControllers.get(ownerId) ?? new Set();
    controllers.add(controller);
    this.automationTriggerPollControllers.set(ownerId, controllers);
    return () => {
      controllers.delete(controller);
      if (controllers.size === 0) {
        this.automationTriggerPollControllers.delete(ownerId);
      }
    };
  }

  private abortAutomationTriggerPolls(ownerId?: string): void {
    const groups = ownerId
      ? [this.automationTriggerPollControllers.get(ownerId)]
      : [...this.automationTriggerPollControllers.values()];
    for (const controllers of groups) {
      for (const controller of controllers ?? []) {
        controller.abort();
      }
    }
    for (const [sessionId, session] of this.automationTriggerMenuSessions) {
      if (ownerId && !session.kind.startsWith(`extension:${ownerId}/`)) {
        continue;
      }
      for (const controller of session.controllers) {
        controller.abort();
      }
      this.automationTriggerMenuSessions.delete(sessionId);
    }
    for (const kind of this.automationTriggerOverrides.keys()) {
      if (!ownerId || kind.startsWith(`extension:${ownerId}/`)) {
        this.automationTriggerOverrides.delete(kind);
      }
    }
    if (ownerId) {
      this.automationTriggerPollControllers.delete(ownerId);
    } else {
      this.automationTriggerPollControllers.clear();
    }
  }

  /** Shows what an automation run stored in a session this host has loaded without a runtime. */
  private async reloadAutomationSession(sessionId: string): Promise<void> {
    const bundle = this.sessionRegistry.get(sessionId);
    // A bundle with a runtime follows its daemon session live.
    if (!bundle || bundle.runtime) {
      return;
    }
    this.sessionRegistry.remove(sessionId);
    const reloaded = await ensureStoredSessionBundleRegistered(
      this.sessionActivationContext(),
      sessionId,
    );
    if (reloaded && this.sessionRegistry.activeSessionId() === undefined) {
      this.sessionRegistry.activate(reloaded);
      this.syncActiveRuntimePointer();
      this.emitLiveSnapshotUpdate();
    }
  }

  private async refreshAutomationsListCache(): Promise<void> {
    this.automationsListCache = await listAutomationsCommand();
  }

  private emitAutomationUpdate(): void {
    if (!this.state || this.automationUpdateListeners.size === 0) {
      return;
    }
    const snapshot = this.buildSnapshot();
    for (const listener of this.automationUpdateListeners) {
      listener(snapshot);
    }
  }

  private syncTasksWatcher(): void {
    this.tasksWatcher.sync({
      workspaceRoot: this.state?.workspaceRoot,
      spiritDataDir: spiritDataDir(),
    });
  }

  // Evaluates workspace task trust and enqueues a prompt when the content hash is unknown.
  // Runs on workspace adoption and on every watched-file change; the verdict is never cached.
  private async evaluateWorkspaceTasksTrust(reason: string): Promise<void> {
    const workspaceRoot = this.state?.workspaceRoot;
    if (workspaceRoot === undefined) {
      return;
    }
    const { files, gate } = await evaluateAndFilterTaskFiles({ workspaceRoot });
    if (tasksDebugEnabled()) {
      console.warn(`[desktop-host][tasks] trust gate ${gate.status} (${reason})`);
    }
    if (gate.status === "needsPrompt") {
      this.tasksTrustPromptQueue.request(gate.tasks, workspaceRoot);
      return;
    }
    // User-level tasks are implicitly trusted, so noWorkspaceFiles arms them the same way.
    if (gate.status === "allow" || gate.status === "noWorkspaceFiles") {
      this.armFolderOpenTasks(workspaceRoot, files, false);
    }
  }

  // folderOpen tasks arm once per activation round: adopting the same root again within a
  // stay never re-arms, a different root starts a new round, and a trust-allow always arms
  // (it is this session's deferred folder-open). Watcher refreshes never call this.
  private armFolderOpenTasks(
    workspaceRoot: string,
    files: LoadedTaskFile[],
    always: boolean,
  ): void {
    const canonical = canonicalizeWorkspaceRoot(workspaceRoot);
    if (!always && this.folderOpenTriggerRoot === canonical) {
      return;
    }
    const { tasks } = resolveTaskFiles({ workspaceRoot }, files);
    const armed = tasks.filter((task) => task.runOptions.runOn === "folderOpen");
    this.pendingFolderOpenTaskKeys = armed.map((task) => task.key);
    this.folderOpenTriggerRoot = canonical;
    if (tasksDebugEnabled()) {
      for (const task of armed) {
        console.warn(
          `[desktop-host][tasks] folder-open armed ${task.label} ${task.key} (${task.sourceFile})`,
        );
      }
    }
  }

  async consumeFolderOpenTaskTriggers(): Promise<string[]> {
    const keys = this.pendingFolderOpenTaskKeys;
    this.pendingFolderOpenTaskKeys = [];
    return keys;
  }

  private async refreshTasksFromDisk(): Promise<void> {
    this.taskRunResolver.invalidate();
    const workspaceRoot = this.state?.workspaceRoot;
    if (workspaceRoot === undefined) {
      const items = await listTaskMenuItemsCommand({ workspaceRoot });
      this.emitTasksUpdate(items);
      return;
    }
    const { files, gate } = await evaluateAndFilterTaskFiles({ workspaceRoot });
    if (tasksDebugEnabled()) {
      console.warn(`[desktop-host][tasks] trust gate ${gate.status} (watch)`);
    }
    if (gate.status === "needsPrompt") {
      this.tasksTrustPromptQueue.request(gate.tasks, workspaceRoot);
    }
    this.emitTasksUpdate(resolveTaskMenuItems({ workspaceRoot }, files));
  }

  // Mid-prompt tamper guard: apply the decision only when the file content still matches
  // what was prompted; a hash change drops the decision (deny-without-record).
  private async applyTasksCapabilityTrustDecision(
    waiter: { workspaceRoot: string; contentHash: string },
    decision: WorkspaceCapabilityTrustDecision,
  ): Promise<void> {
    const files = await loadTaskFiles({
      workspaceRoot: waiter.workspaceRoot,
      spiritDataDir: spiritDataDir(),
    });
    if (computeWorkspaceTasksContentHash(files) !== waiter.contentHash) {
      return;
    }
    await applyWorkspaceTasksTrustDecision({
      spiritDataDir: spiritDataDir(),
      workspaceRoot: waiter.workspaceRoot,
      contentHash: waiter.contentHash,
      decision,
    });
    if (decision !== "deny") {
      // The just-allowed folderOpen tasks are this session's deferred folder-open run.
      this.armFolderOpenTasks(waiter.workspaceRoot, files, true);
      await this.refreshTasksFromDisk();
    }
  }

  // Evaluates workspace MCP trust and enqueues a prompt when .spirit/mcp.json defines
  // servers whose content hash is not yet trusted.
  private async evaluateWorkspaceMcpTrust(): Promise<void> {
    const state = this.state;
    const workspaceRoot = state?.workspaceRoot;
    if (!workspaceRoot || state.workspaceBinding === "none") {
      return;
    }
    const gate = await evaluateWorkspaceMcpTrustGate({
      spiritDataDir: spiritDataDir(),
      workspaceRoot,
    });
    if (gate.status === "needsPrompt") {
      this.mcpTrustPromptQueue.request(gate.mcp, workspaceRoot);
    }
  }

  // Mid-prompt tamper guard: apply the MCP trust decision only when .spirit/mcp.json still
  // matches the prompted hash; propagate session/permanent decision to daemon so both
  // Workbench and Daemon MCP registries stay aligned.
  private async applyMcpCapabilityTrustDecision(
    waiter: { workspaceRoot: string; contentHash: string },
    decision: WorkspaceCapabilityTrustDecision,
  ): Promise<void> {
    const rawText = readWorkspaceMcpRawText(waiter.workspaceRoot);
    if (rawText === undefined || computeWorkspaceMcpContentHash(rawText) !== waiter.contentHash) {
      return;
    }
    await applyWorkspaceMcpTrustDecision({
      spiritDataDir: spiritDataDir(),
      workspaceRoot: waiter.workspaceRoot,
      contentHash: waiter.contentHash,
      decision,
    });
    await callDesktopRemoteControl(spiritDataDir(), "host.mcp", {
      workspaceRoot: waiter.workspaceRoot,
      action: "applyWorkspaceMcpTrust",
      params: {
        contentHash: waiter.contentHash,
        decision,
      },
    }).catch(() => undefined);
    if (decision !== "deny") {
      await refreshMcpServices(this.mcpServiceByWorkspaceRoot.values());
      this.emitLiveSnapshotUpdate();
    }
  }

  private emitTasksUpdate(items: DesktopTaskMenuItem[]): void {
    for (const listener of this.tasksUpdateListeners) {
      listener(items);
    }
  }

  private setDreamCollectorStatus(next: DesktopDreamCollectorSnapshot): void {
    if (sameDreamCollectorSnapshot(this.dreamCollectorStatus, next)) {
      return;
    }
    this.dreamCollectorStatus = next;
    this.emitDreamUpdate();
  }

  private emitDreamUpdate(): void {
    if (!this.state || this.dreamUpdateListeners.size === 0) {
      return;
    }
    const snapshot = this.buildSnapshot();
    for (const listener of this.dreamUpdateListeners) {
      listener(snapshot);
    }
  }

  /**
   * Trust prompt emissions must never be the launch's first live snapshot: an
   * early emit trips the splash's `snapshot != null` exit condition while the
   * rest of init is still loading. Before anything has been emitted, the
   * pending request already lives in host state, so the natural first emission
   * carries it to the renderer with no extra push.
   */
  private emitCapabilityTrustSnapshotUpdate(): void {
    if (this.lastLiveSnapshotEmitAtMs === 0) {
      return;
    }
    this.emitLiveSnapshotUpdate();
  }

  private emitLiveSnapshotUpdate(): void {
    this.lastLiveSnapshotEmitAtMs = Date.now();
    this.observeSessionActivity();
    if (!this.state || this.dreamUpdateListeners.size === 0) {
      return;
    }
    const snapshot = this.buildSnapshot();
    for (const listener of this.dreamUpdateListeners) {
      listener(snapshot);
    }
    if (pumpDebugEnabled()) {
      this.debugLiveSnapshotEmitCount += 1;
      const windowMs = Date.now() - this.debugLiveSnapshotEmitWindowStartedAtMs;
      if (windowMs >= 5_000) {
        const hz = (this.debugLiveSnapshotEmitCount / Math.max(1, windowMs)) * 1_000;
        console.warn(
          `[desktop-host][pump] snapshot emits=${this.debugLiveSnapshotEmitCount} rate=${hz.toFixed(1)}/s`,
        );
        this.debugLiveSnapshotEmitCount = 0;
        this.debugLiveSnapshotEmitWindowStartedAtMs = Date.now();
      }
    }
  }

  private notifySessionListUpdated(): void {
    this.sessionListRevision += 1;
    this.requestThrottledLiveSnapshotEmit();
    if (this.sessionListUpdateListeners.size === 0) {
      return;
    }
    for (const listener of this.sessionListUpdateListeners) {
      listener();
    }
  }

  /** The daemon names sessions; a loaded session shows the name it reports. */
  private applyRemoteSessionTitle(sessionId: string, title: string): void {
    const trimmed = title.trim();
    const bundle = this.sessionRegistry.get(sessionId);
    if (!trimmed || !bundle?.activeSession) {
      return;
    }
    bundle.activeSession.displayName = trimmed;
    if (sessionId === this.sessionRegistry.activeSessionId()) {
      this.emitLiveSnapshotUpdate();
    }
    this.notifySessionListUpdated();
  }

  private async flushDeferredRuntimeRefreshIfIdle(
    bundle: SessionBundle = this.activeBundle(),
  ): Promise<void> {
    const fullRefreshDeferred = bundle.deferredRuntimeRefreshWhileBusy;
    const inferencePreferenceDeferred = bundle.deferredInferencePreferenceRefreshWhileBusy;
    if (!fullRefreshDeferred && !inferencePreferenceDeferred) {
      return;
    }
    if (bundle.runtime?.isBusy()) {
      return;
    }
    bundle.deferredRuntimeRefreshWhileBusy = false;
    bundle.deferredInferencePreferenceRefreshWhileBusy = false;
    // A full refresh supersedes a pending inference-preference refresh (a changed model re-resolves
    // the daemon transport via session.replaceConfig on attach); the light path forces that same
    // replaceConfig so a same-model preference change still reaches the daemon.
    await this.refreshRuntimeForBundle(
      bundle,
      fullRefreshDeferred ? {} : { inferencePreferenceOnly: true },
    );
    if (bundle.id === this.sessionRegistry.activeSessionId()) {
      this.syncActiveRuntimePointer();
    }
    this.lastRuntimeError = "";
  }

  private async refreshModelKeyPresence(): Promise<void> {
    const state = this.state;
    if (!state) {
      this.modelKeyPresence = {};
      return;
    }
    this.modelKeyPresence = await modelSecretKeyPresence(state.config);
  }

  private clearActiveBundleContextUsage(): void {
    const bundle = this.sessionRegistry.getActive();
    if (!bundle) {
      return;
    }
    bundle.contextUsage = undefined;
  }

  private async refreshContextUsageCatalogForBundle(
    bundle: SessionBundle,
    usage: { inputTokens: number },
    activeModel: ContextUsageModelProfile,
  ): Promise<void> {
    if (!activeModel.providerId) {
      return;
    }
    this.pendingContextUsageCatalogRefresh = { bundle, usage, activeModel };
    await this.runCoalescedContextUsageCatalogRefresh();
  }

  private async runCoalescedContextUsageCatalogRefresh(): Promise<void> {
    if (this.contextUsageCatalogRefreshInFlight) {
      return this.contextUsageCatalogRefreshInFlight;
    }

    this.contextUsageCatalogRefreshInFlight = (async () => {
      try {
        while (this.pendingContextUsageCatalogRefresh) {
          const pending = this.pendingContextUsageCatalogRefresh;
          this.pendingContextUsageCatalogRefresh = undefined;
          await this.runSerialized(async () => {
            await this.applyContextUsageCatalogRefresh(pending);
          });
        }
      } finally {
        this.contextUsageCatalogRefreshInFlight = null;
      }
    })();

    return this.contextUsageCatalogRefreshInFlight;
  }

  private async applyContextUsageCatalogRefresh(input: {
    bundle: SessionBundle;
    usage: { inputTokens: number };
    activeModel: ContextUsageModelProfile;
  }): Promise<void> {
    const { bundle, usage, activeModel } = input;
    const state = this.state;
    if (!state || !activeModel.providerId) {
      return;
    }
    const provider = findProviderEntry(state.config.providers, activeModel.providerId);
    if (!provider) {
      return;
    }
    const cacheKey = modelRefKey({ providerId: provider.id, name: activeModel.name });
    let contextLength = this.providerModelProfilesByRef.get(cacheKey)?.contextLength;
    if (contextLength === undefined && !this.contextUsageCatalogAttempted.has(cacheKey)) {
      this.contextUsageCatalogAttempted.add(cacheKey);
      const listed = await this.providerModelsList({
        instanceId: provider.id,
      }).catch(() => undefined);
      contextLength =
        this.providerModelProfilesByRef.get(cacheKey)?.contextLength ??
        listed?.models.find((entry) => entry.name === activeModel.name)?.profile?.contextLength ??
        listed?.catalogModels.find((entry) => entry.name === activeModel.name)?.contextLength;
    }
    if (contextLength === undefined) {
      return;
    }
    bundle.contextUsage = {
      inputTokens: usage.inputTokens,
      contextLength,
      percent: buildContextUsagePercent(usage.inputTokens, contextLength),
    };
    if (bundle.id === this.sessionRegistry.activeSessionId()) {
      this.emitLiveSnapshotUpdate();
    }
  }

  private flushRuntimeHostEventsForBundle(bundle: SessionBundle): void {
    const runtime = bundle.runtime;
    if (!runtime) {
      return;
    }
    const changed = applyDrainedRuntimeHostEvents(
      this.sessionTurnContext(),
      bundle,
      runtime.drainEvents(),
    );
    if (changed) {
      this.emitLiveSnapshotUpdate();
    }
  }

  /** Makes a new empty session usable: no todos yet, and a tool executor for its workspace. */
  private async prepareNewSessionBundle(bundle: SessionBundle): Promise<void> {
    cancelTodoClearingFromService(this.sessionTodosContext(), bundle.id);
    bundle.cachedTodoSnapshot = undefined;
    await this.ensureToolExecutor(bundle);
  }

  private async refreshTodoSnapshotForBundle(bundle: SessionBundle): Promise<void> {
    return refreshTodoSnapshotForBundleFromService(this.sessionTodosContext(), bundle);
  }

  private buildSnapshotProjectedForBundle(bundle: SessionBundle): DesktopSnapshot {
    const base = this.buildSnapshot();
    const orchestration = this.orchestrationFor(bundle);
    const bundleRuntime = bundle.runtime;
    const pendingApproval = bundleRuntime?.currentPendingApproval();
    const pendingQuestions = bundleRuntime?.currentPendingQuestions();
    const pendingAux = bundleRuntime?.pendingAuxState();
    const slice = buildPaneSessionSlice({
      bundle,
      conversationSnapshotView: orchestration.conversationSnapshotView,
      livePendingAux: pendingAux,
      isForegroundActive: false,
      ...(pendingApproval
        ? {
            pendingApproval: {
              requestId: pendingApproval.requestId,
              toolName: pendingApproval.toolName,
              request: pendingApproval.request as DesktopToolRequest,
              prompt: pendingApproval.prompt,
              rememberTarget: pendingApproval.rememberTarget,
              subagentSessionId: pendingApproval.subagentSessionId,
              autoReviewBlockReason: pendingApproval.autoReviewBlockReason,
            },
          }
        : {}),
      ...(pendingQuestions ? { pendingQuestions } : {}),
      pendingImagePaths: [...(bundleRuntime?.pendingImagePaths() ?? [])],
      pendingMcpResources: mapPendingMcpResources(bundleRuntime?.pendingMcpResources() ?? []),
      ...(bundleRuntime?.pendingUserTurn()
        ? { pendingUserTurn: bundleRuntime.pendingUserTurn() }
        : {}),
    });
    const {
      conversation: _foregroundConversation,
      activeSession: _foregroundActiveSession,
      ...sharedSnapshot
    } = base;
    const projectedActiveSession =
      slice.activeSession ?? (bundle.activeSession ? { ...bundle.activeSession } : undefined);
    return {
      ...sharedSnapshot,
      conversation: slice.conversation,
      ...(projectedActiveSession ? { activeSession: projectedActiveSession } : {}),
    };
  }

  private listMcpServersCached(
    workspaceRoot: string,
    workspaceBinding: DesktopWorkspaceBinding,
  ): ReturnType<typeof listDesktopMcpServersFromDisk> {
    const key = `${path.resolve(workspaceRoot)}|${workspaceBinding}`;
    if (this.mcpServersListCache?.key !== key) {
      this.mcpServersListCache = {
        key,
        items: listDesktopMcpServersFromDisk(workspaceRoot, workspaceBinding),
      };
    }
    return this.mcpServersListCache.items;
  }

  private listHooksCached(
    workspaceRoot: string,
    workspaceBinding: DesktopWorkspaceBinding,
  ): ReturnType<typeof listDesktopHookListItems> {
    const key = `${path.resolve(workspaceRoot)}|${workspaceBinding}`;
    if (this.hooksListCache?.key !== key) {
      this.hooksListCache = {
        key,
        items: listDesktopHookListItems(workspaceRoot, workspaceBinding),
      };
    }
    return this.hooksListCache.items;
  }

  /** Called after a command writes the MCP / hooks config file; workspace switches invalidate naturally via key change. */
  private invalidateConfigListCaches(): void {
    this.mcpServersListCache = undefined;
    this.hooksListCache = undefined;
  }

  private buildSnapshot(): DesktopSnapshot {
    const state = this.requireState();
    const activeBundle = this.activeBundle();
    const activeRuntime = activeBundle.runtime;
    const pendingApproval = activeRuntime?.currentPendingApproval();
    const pendingQuestions = activeRuntime?.currentPendingQuestions();
    const pendingAux = activeRuntime?.pendingAuxState();
    syncLivePendingAuxSnapshot({
      pendingAux,
      activeBundle,
    });

    const rawMessages = activeBundle.messages;
    const rawConversationMessages = this.desktopMessages();

    const conversationMessages = appendQueuedUserTurnSnapshots(
      this.activeOrchestration().conversationSnapshotView.buildMessagesWithPendingAssistant({
        messages: rawConversationMessages,
        livePendingAux: pendingAux,
        rewindableMessageIds: activeBundle.rewindableMessageIds,
      }),
      activeBundle.queuedUserTurns,
    );
    const conversationBusy = isSessionBundleBusy(activeBundle);

    this.logContinuationSnapshotState({
      rawMessages: rawConversationMessages,
      visibleMessages: conversationMessages,
      isBusy: conversationBusy,
      pendingAux,
    });
    this.logToolSnapshotState({
      rawMessages,
      timelineMessages: rawConversationMessages,
      visibleMessages: conversationMessages,
      isBusy: conversationBusy,
    });

    const mcpAppSandboxUrl = this.mcpAppSandboxUrlProvider?.();
    return buildDesktopSnapshot({
      sessionListRevision: this.sessionListRevision,
      ...(mcpAppSandboxUrl ? { mcpAppSandboxUrl } : {}),
      workspaceRoot: state.workspaceRoot,
      config: state.config,
      git: this.buildClientGitSnapshot(),
      ...(this.workspaceContentInvalidation &&
      this.workspaceContentInvalidationWorkspaceRoot === state.workspaceRoot
        ? { workspaceContentInvalidation: this.workspaceContentInvalidation }
        : {}),
      metadata: state.metadata,
      plan: state.plan,
      extensionsList: state.extensionsList,
      marketplaceSources: state.marketplaceSources,
      marketplaceCatalogs: state.marketplaceCatalogs,
      marketplaceCatalogAll: state.marketplaceCatalogAll,
      ...(state.marketplaceWarnings.length > 0
        ? { marketplaceWarnings: state.marketplaceWarnings }
        : {}),
      extensionCss: state.extensionCss,
      extensionSkills: state.extensionInstructionContributions.skills.map((skill) => ({
        id: skill.id,
        name: skill.name,
        description: skill.description,
        path: skill.path,
      })),
      ...(this.extensionWarmup.extensionsLoading ? { extensionsLoading: true } : {}),
      dreamCollectorStatus: this.dreamCollectorStatus,
      runtimeReady: activeRuntime !== undefined || activeBundle.activeSession?.kind === "ephemeral",
      runtimeError: this.lastRuntimeError,
      modelKeyPresence: this.modelKeyPresence,
      activeApiKeyConfigured: this.activeApiKeyConfigured,
      mcpStatus:
        this.activeBundle().toolExecutor?.mcpStatusSnapshot() ??
        this.toolExecutor?.mcpStatusSnapshot() ??
        emptyMcpStatusSnapshot(),
      mcpServers: this.listMcpServersCached(state.workspaceRoot, state.workspaceBinding),
      hooksList: this.listHooksCached(state.workspaceRoot, state.workspaceBinding),
      lsp: this.lspSnapshot,
      conversation: {
        revision: activeBundle.conversationRevision,
        messages: conversationMessages,
        loopEnabled: this.activeBundle().loopEnabled,
        approvalLevel: this.activeBundle().approvalLevel,
        ...(activeRuntime?.pendingUserTurn()
          ? { pendingUserTurn: activeRuntime.pendingUserTurn() }
          : {}),
        pendingImagePaths: [...(activeRuntime?.pendingImagePaths() ?? [])],
        pendingMcpResources: mapPendingMcpResources(activeRuntime?.pendingMcpResources() ?? []),
        ...(pendingAux ? { pendingAuxState: mapPendingAuxState(pendingAux)! } : {}),
        ...(pendingApproval
          ? {
              pendingToolApproval: mapPendingToolApproval({
                requestId: pendingApproval.requestId,
                toolName: pendingApproval.toolName,
                request: pendingApproval.request as DesktopToolRequest,
                prompt: pendingApproval.prompt,
                rememberTarget: pendingApproval.rememberTarget,
                subagentSessionId: pendingApproval.subagentSessionId,
                autoReviewBlockReason: pendingApproval.autoReviewBlockReason,
              }),
            }
          : {}),
        ...(pendingQuestions ? { pendingQuestions: mapPendingQuestions(pendingQuestions) } : {}),
        isBusy: conversationBusy,
        ...(this.activeBundle().rewindWarnings.length > 0
          ? {
              rewindWarnings: this.activeBundle().rewindWarnings.map((warning) => ({ ...warning })),
            }
          : {}),
        ...(activeBundle.cachedTodoSnapshot ? { todos: activeBundle.cachedTodoSnapshot } : {}),
        ...(activeBundle.contextUsage ? { contextUsage: { ...activeBundle.contextUsage } } : {}),
        ...(activeBundle.lastInputTokens !== undefined
          ? { lastInputTokens: activeBundle.lastInputTokens }
          : {}),
      },
      ...(activeBundle.activeSession ? { activeSession: activeBundle.activeSession } : {}),
      ...(this.subagentViewerTargetToolCallId
        ? (() => {
            const subagentViewer = buildSubagentViewerSnapshot(
              activeBundle,
              this.subagentViewerTargetToolCallId,
            );
            return subagentViewer ? { subagentViewer } : {};
          })()
        : {}),
      automationsList: this.automationsListCache.map((item) => ({ ...item })),
      ...(() => {
        const paneSessions = this.buildPaneSessionsSnapshot(activeBundle);
        return paneSessions ? { paneSessions } : {};
      })(),
      ...(this.pendingWorkspaceCapabilityTrust
        ? { pendingWorkspaceCapabilityTrust: this.pendingWorkspaceCapabilityTrust }
        : {}),
      ...(this.pendingExtensionUi ? { pendingExtensionUi: this.pendingExtensionUi } : {}),
      ...(this.pendingExtensionHostRequests.length > 0
        ? { pendingExtensionHostRequests: this.pendingExtensionHostRequests }
        : {}),
    });
  }

  private buildPaneSessionsSnapshot(
    activeBundle: SessionBundle,
  ): Record<string, PaneSessionSlice> | undefined {
    if (this.visiblePaneSessionIds.length === 0) {
      return undefined;
    }

    const paneSessions: Record<string, PaneSessionSlice> = {};

    for (const sessionId of this.visiblePaneSessionIds) {
      const bundle = this.sessionRegistry.get(sessionId);
      if (!bundle) {
        continue;
      }

      const isForegroundActive = bundle === activeBundle;
      const orchestration = this.orchestrationFor(bundle);
      const bundleRuntime = isForegroundActive ? this.runtime : bundle.runtime;
      const pendingApproval = bundleRuntime?.currentPendingApproval();
      const pendingQuestions = bundleRuntime?.currentPendingQuestions();
      const pendingAux = bundleRuntime?.pendingAuxState();

      if (isForegroundActive && pendingAux) {
        syncLivePendingAuxSnapshot({
          pendingAux,
          activeBundle: bundle,
        });
      }

      const conversationView = orchestration.conversationSnapshotView;
      const paneWorkspace = resolvePaneWorkspaceProjection({
        bundle,
        state: this.requireState(),
        isForegroundActive,
      });
      const paneModel = resolvePaneModelProjection({
        bundle,
        state: this.requireState(),
        isForegroundActive,
      });
      const sliceSignature = [
        sessionId,
        isForegroundActive ? 1 : 0,
        bundle.conversationRevision,
        bundle.messageTimeline.toMessages().length,
        isSessionBundleBusy(bundle) ? 1 : 0,
        bundle.draft ? 1 : 0,
        bundle.activeSession?.displayName ?? "",
        pendingApproval?.toolCallId ?? "",
        pendingApproval?.requestId ?? "",
        pendingQuestions?.requestId ?? "",
        pendingQuestions ? JSON.stringify(pendingQuestions.request) : "",
        bundleRuntime?.pendingUserTurn() ?? "",
        bundleRuntime?.pendingImagePaths()?.length ?? 0,
        paneWorkspace?.workspaceRoot ?? "",
        paneWorkspace?.workspaceBinding ?? "",
        paneWorkspace?.git?.revision ?? 0,
        paneWorkspace?.git?.selectedBranch ?? paneWorkspace?.git?.branch ?? "",
        bundle.approvalLevel,
        paneModel?.activeModel
          ? modelRefKey(paneModel.activeModel)
          : modelRefKey(resolveEffectivePaneActiveModel(bundle, this.requireState())),
      ].join("\0");
      const cached = this.paneSessionSliceCache.get(sessionId);
      // During a streaming turn the messageTimeline content changes while the revision/msgCount signature often stays the same; disable the cache while busy (19a224c6 regression).
      if (!isSessionBundleBusy(bundle) && cached?.signature === sliceSignature) {
        paneSessions[sessionId] = cached.slice;
        continue;
      }

      const slice = buildPaneSessionSlice({
        bundle,
        conversationSnapshotView: conversationView,
        livePendingAux: pendingAux,
        isForegroundActive,
        ...(paneWorkspace ? { paneWorkspace } : {}),
        ...(paneModel ? { paneModel } : {}),
        ...(pendingApproval
          ? {
              pendingApproval: {
                requestId: pendingApproval.requestId,
                toolName: pendingApproval.toolName,
                request: pendingApproval.request as DesktopToolRequest,
                prompt: pendingApproval.prompt,
                rememberTarget: pendingApproval.rememberTarget,
                subagentSessionId: pendingApproval.subagentSessionId,
                autoReviewBlockReason: pendingApproval.autoReviewBlockReason,
              },
            }
          : {}),
        ...(pendingQuestions ? { pendingQuestions } : {}),
        pendingImagePaths: [...(bundleRuntime?.pendingImagePaths() ?? [])],
        pendingMcpResources: [...(bundleRuntime?.pendingMcpResources() ?? [])],
        ...(bundleRuntime?.pendingUserTurn()
          ? { pendingUserTurn: bundleRuntime.pendingUserTurn() }
          : {}),
      });
      this.paneSessionSliceCache.set(sessionId, { signature: sliceSignature, slice });
      paneSessions[sessionId] = slice;
    }

    for (const key of this.paneSessionSliceCache.keys()) {
      if (!paneSessions[key]) {
        this.paneSessionSliceCache.delete(key);
      }
    }

    return Object.keys(paneSessions).length > 0 ? paneSessions : undefined;
  }

  private findEphemeralSession(sessionId: string): EphemeralSessionRecord | undefined {
    return this.state?.ephemeralSessions.find((session) => session.sessionId === sessionId);
  }

  private async executeWorktreeBootstrapForActiveBundle(userPrompt: string): Promise<void> {
    const state = this.requireState();
    const bundle = this.activeBundle();

    const repoRoot = await readPrimaryRepoRoot(state.workspaceRoot);
    const worktreeContext = await readWorkspaceGitSnapshot(state.workspaceRoot);
    if (worktreeContext.isWorktreeSession) {
      throw new Error(i18n.t("error.alreadyInWorktree"));
    }

    const baseBranch = bundle.pendingGitBranch ?? state.git.branch;
    if (!baseBranch) {
      throw new Error(i18n.t("error.cannotDetermineBaseBranch"));
    }

    const names = await this.generateWorktreeNamesFromModel(userPrompt, baseBranch, repoRoot);
    const created = await createWorkspaceGitWorktree(repoRoot, names, baseBranch);

    bundle.pendingGitBranch = undefined;
    bundle.workLocation = "local";
    bundle.workspaceRoot = created.worktreePath;

    await this.adoptWorkspaceRootForActiveBundle(created.worktreePath);
    this.startDreamCollectorIfNeeded();
  }

  private async syncHostWorkspaceRootToActiveBundle(
    bundle: SessionBundle = this.activeBundle(),
  ): Promise<boolean> {
    const state = this.requireState();
    if (!needsHostWorkspaceRootSync(bundle, state)) {
      return false;
    }
    await this.adoptWorkspaceRootForActiveBundle(resolveEffectiveWorkspaceRoot(bundle, state));
    return true;
  }

  private async adoptWorkspaceRootForActiveBundle(
    workspaceRoot: string,
    options?: { deferHeavyWork?: boolean },
  ): Promise<void> {
    const resolved = path.resolve(workspaceRoot);
    const state = this.requireState();
    const bundle = this.activeBundle();
    const switchingWorkspace = !sameWorkspaceRoot(state.workspaceRoot, resolved);

    if (this.visiblePaneSessionIds.length > 1) {
      await prefetchScopedGitBeforeGlobalWorkspaceChange(
        this.paneWorkspaceContext(),
        resolved,
        "project",
      );
      this.paneSessionSliceCache.clear();
    }

    if (switchingWorkspace) {
      this.invalidateExtensionWarmup();
      this.lastRuntimeError = "";
      this.toolExecutor = undefined;
      this.resetStreamingPlacementState(true);
    }

    state.workspaceRoot = resolved;
    state.git = applyGitRevision(await readWorkspaceGitSnapshot(resolved), 0, { reset: true });
    bundle.workspaceRoot = resolved;
    this.syncTasksWatcher();
    void this.evaluateWorkspaceTasksTrust("adopt");
    void this.evaluateWorkspaceMcpTrust();
    await this.syncPlanStateForBundle(bundle);

    if (options?.deferHeavyWork) {
      await this.ensureVisiblePaneScopedGit();
      void this.runSerialized(async () => {
        await this.completeWorkspaceAdoptionFollowUp(bundle, resolved, switchingWorkspace);
      });
      return;
    }

    await this.refreshRuntimeForBundle(bundle);
    this.syncActiveRuntimePointer();
    if (switchingWorkspace) {
      await this.refreshExtensionsList({ metadataOnly: true });
      this.scheduleExtensionWarmup({ type: "startup", workspaceRoot: resolved });
    }
    await this.ensureVisiblePaneScopedGit();
  }

  private async completeWorkspaceAdoptionFollowUp(
    bundle: SessionBundle,
    workspaceRoot: string,
    switchingWorkspace: boolean,
  ): Promise<void> {
    await this.refreshRuntimeForBundle(bundle);
    this.syncActiveRuntimePointer();
    if (switchingWorkspace) {
      await this.refreshExtensionsList({ metadataOnly: true });
      this.scheduleExtensionWarmup({ type: "startup", workspaceRoot });
    }
  }

  private async adoptNoWorkspaceBindingForActiveBundle(options?: {
    deferHeavyWork?: boolean;
  }): Promise<void> {
    const state = this.requireState();
    const bundle = this.activeBundle();
    const home = resolveDesktopHomeDirectory();
    const switchingWorkspace = !sameWorkspaceRoot(state.workspaceRoot, home);
    const previousBinding = normalizeWorkspaceBinding(state.workspaceBinding);

    if (this.visiblePaneSessionIds.length > 1) {
      await prefetchScopedGitBeforeGlobalWorkspaceChange(this.paneWorkspaceContext(), home, "none");
      this.paneSessionSliceCache.clear();
    }

    if (switchingWorkspace) {
      this.invalidateExtensionWarmup();
      this.lastRuntimeError = "";
      this.toolExecutor = undefined;
      this.resetStreamingPlacementState(true);
    }

    const git = applyGitRevision(await readWorkspaceGitSnapshot(home), 0, { reset: true });
    git.workLocation = bundle.workLocation;

    let lastProjectWorkspaceRoot = state.config.lastProjectWorkspaceRoot;
    if (
      previousBinding === "project" &&
      state.workspaceRoot &&
      !sameWorkspaceRoot(state.workspaceRoot, home)
    ) {
      lastProjectWorkspaceRoot = state.workspaceRoot;
    }

    state.workspaceBinding = "none";
    state.workspaceRoot = home;
    state.git = git;
    bundle.workspaceRoot = home;
    bundle.workspaceBinding = "none";
    bundle.scopedGit = undefined;
    this.syncTasksWatcher();
    void this.evaluateWorkspaceTasksTrust("adopt");

    state.config = {
      ...state.config,
      workspaceBinding: "none",
      ...(lastProjectWorkspaceRoot ? { lastProjectWorkspaceRoot } : {}),
    };
    await saveConfig(state.config);

    await this.syncPlanStateForBundle(bundle);

    if (options?.deferHeavyWork) {
      await this.ensureVisiblePaneScopedGit();
      void this.runSerialized(async () => {
        await this.completeWorkspaceAdoptionFollowUp(bundle, home, switchingWorkspace);
      });
      return;
    }

    await this.refreshRuntimeForBundle(bundle);
    this.syncActiveRuntimePointer();
    if (switchingWorkspace) {
      await this.refreshExtensionsList({ metadataOnly: true });
      this.scheduleExtensionWarmup({ type: "startup", workspaceRoot: home });
    }
    await this.ensureVisiblePaneScopedGit();
  }

  private async generateWorktreeNamesFromModel(
    userPrompt: string,
    baseBranch: string,
    repoRoot: string,
  ): Promise<{ worktreeName: string; branchName: string }> {
    const state = this.requireState();
    return this.providerWorktreeGenerateNames({
      task: userPrompt,
      baseBranch,
      repoRoot,
      workspaceRoot: state.workspaceRoot,
    });
  }

  private daemonExtensionStateReader() {
    return {
      getAuthorizationConfigurations: (id: string) =>
        this.callDaemonExtensionRpc<Record<string, boolean>>("host.getExtensionAuthorizations", {
          id,
        }),
      getSettingsValues: (id: string) =>
        this.callDaemonExtensionRpc<import("@spiritagent/extensions").HostExtensionSettingsValues>(
          "host.getExtensionSettings",
          { id },
        ),
    };
  }

  async resolveExtensionViewFile(
    extensionId: string,
    viewId: string,
  ): Promise<{ filePath: string; extensionRoot: string } | null> {
    return this.callDaemonExtensionRpc<{ filePath: string; extensionRoot: string } | null>(
      "host.resolveExtensionUiAsset",
      { kind: "view", extensionId, id: viewId },
    );
  }

  async resolveExtensionTabFile(
    extensionId: string,
    contributionId: string,
  ): Promise<{ filePath: string; extensionRoot: string } | null> {
    return this.callDaemonExtensionRpc<{ filePath: string; extensionRoot: string } | null>(
      "host.resolveExtensionUiAsset",
      { kind: "tab", extensionId, id: contributionId },
    );
  }

  async resolveExtensionIconFile(
    extensionId: string,
    iconPath: string,
  ): Promise<{ filePath: string; extensionRoot: string } | null> {
    return this.callDaemonExtensionRpc<{ filePath: string; extensionRoot: string } | null>(
      "host.resolveExtensionUiAsset",
      { kind: "icon", extensionId, path: iconPath },
    );
  }

  async resolveExtensionUiAsset(
    request: ResolveExtensionUiAssetRequest,
  ): Promise<ResolvedExtensionUiAsset | null> {
    if (request.kind === "view") {
      return this.resolveExtensionViewFile(request.extensionId, request.id);
    }
    if (request.kind === "tab") {
      return this.resolveExtensionTabFile(request.extensionId, request.id);
    }
    return this.resolveExtensionIconFile(request.extensionId, request.path);
  }

  private async refreshExtensionAuthorizationState(extensionId: string): Promise<void> {
    const state = this.requireState();
    const installed = (await this.listInstalledExtensionsMetadata()).find(
      (item) => item.id === extensionId,
    );
    if (!installed) return;
    const [updated] = await buildDesktopExtensionListItems(this.daemonExtensionStateReader(), [
      installed,
    ]);
    if (!updated) return;
    state.extensionsList = state.extensionsList.map((item) =>
      item.id === extensionId ? updated : item,
    );
    this.applyAutomationTriggerOverrides();
    const patch = (item: import("@spiritagent/api/types").DesktopMarketplaceCatalogEntry) =>
      item.id === extensionId
        ? {
            ...item,
            ...(updated.authorizations ? { authorizations: updated.authorizations } : {}),
            ...(updated.automationTriggers
              ? { automationTriggers: updated.automationTriggers }
              : {}),
          }
        : item;
    state.marketplaceCatalogs = Object.fromEntries(
      Object.entries(state.marketplaceCatalogs).map(([key, items]) => [key, items.map(patch)]),
    );
    state.marketplaceCatalogAll = state.marketplaceCatalogAll.map(patch);
  }

  private collectCachedMarketplaceIconUrls(): Map<string, string> {
    const cached = new Map<string, string>();
    const state = this.state;
    if (!state) return cached;
    for (const entries of Object.values(state.marketplaceCatalogs)) {
      for (const entry of entries) {
        if (entry.iconUrl) {
          cached.set(`${entry.sourceId}/${entry.name}@${entry.version}`, entry.iconUrl);
        }
      }
    }
    return cached;
  }

  private async projectExtensionsForLocale(locale: string): Promise<{
    extensionsList: import("@spiritagent/api/types").DesktopExtensionListItem[];
    marketplaceCatalogs: Record<string, DesktopMarketplaceCatalogEntry[]>;
    marketplaceCatalogAll: DesktopMarketplaceCatalogEntry[];
  }> {
    const state = this.requireState();
    const cachedIconUrls = this.collectCachedMarketplaceIconUrls();
    const extensions = await this.listInstalledExtensionsMetadata(locale);
    const nextExtensionsList = this.withAutomationTriggerOverrides(
      await buildDesktopExtensionListItems(this.daemonExtensionStateReader(), extensions, {
        previousItems: state.extensionsList,
      }),
    );
    let rawBySource = this.lastMarketplaceCatalogItemsBySource;
    if (!rawBySource) {
      const marketplaceContext = {
        spiritDataDir: spiritDataDir(),
        locale: () => locale,
      };
      const sources = await listAllMarketplaceSources(marketplaceContext);
      const readEntries = await Promise.all(
        sources.map(async (source) => {
          try {
            const read = await readMarketplaceCatalogForSource(marketplaceContext, source);
            return [source.id, read.items as readonly MarketplaceCatalogItem[]] as const;
          } catch {
            return [source.id, [] as readonly MarketplaceCatalogItem[]] as const;
          }
        }),
      );
      rawBySource = Object.fromEntries(readEntries);
    }
    const sourceEntries = await Promise.all(
      Object.entries(rawBySource).map(async ([sourceId, items]) => {
        const localized = await buildDesktopMarketplaceCatalogEntries(items, nextExtensionsList, {
          locale,
          cachedIconUrls,
        });
        localized.sort((left, right) => compareMarketplaceDisplayOrder(left, right, locale));
        return [sourceId, localized] as const;
      }),
    );
    const marketplaceCatalogs: Record<string, DesktopMarketplaceCatalogEntry[]> =
      Object.fromEntries(sourceEntries);
    const marketplaceCatalogAll = Object.values(marketplaceCatalogs)
      .flat()
      .sort((left, right) => compareMarketplaceDisplayOrder(left, right, locale));
    return {
      extensionsList: nextExtensionsList,
      marketplaceCatalogs,
      marketplaceCatalogAll,
    };
  }

  private async relocalizeExtensionsForLocale(): Promise<void> {
    if (!this.lastMarketplaceCatalogItemsBySource) {
      await this.refreshExtensionsList();
      return;
    }
    const state = this.requireState();
    const locale = i18n.language;
    const projected = await this.projectExtensionsForLocale(locale);
    const displayNameById = new Map(
      projected.extensionsList.map((entry) => [entry.id, entry.displayName] as const),
    );
    state.extensionsList = projected.extensionsList;
    state.marketplaceCatalogs = projected.marketplaceCatalogs;
    state.marketplaceCatalogAll = projected.marketplaceCatalogAll;
    state.extensionInstructionContributions = {
      ...state.extensionInstructionContributions,
      skills: state.extensionInstructionContributions.skills.map((skill) => {
        const nextName = displayNameById.get(skill.extensionId);
        return nextName ? { ...skill, extensionName: nextName } : skill;
      }),
      rules: state.extensionInstructionContributions.rules.map((rule) => {
        const nextName = displayNameById.get(rule.extensionId);
        return nextName
          ? { ...rule, extensionName: nextName, title: `Extension ${nextName} rules` }
          : rule;
      }),
    };
    this.lastRelocalizedExtensionsLocale = locale;
  }

  private async refreshExtensionsList(options?: { metadataOnly?: boolean }): Promise<void> {
    const state = this.requireState();
    const locale = i18n.language;
    const extensions = await this.listInstalledExtensionsMetadata(locale);
    const nextExtensionsList = this.withAutomationTriggerOverrides(
      await buildDesktopExtensionListItems(this.daemonExtensionStateReader(), extensions, options),
    );

    // Multi-source marketplace: refresh every source in parallel, then localize each catalog.
    const marketplaceContext = {
      spiritDataDir: spiritDataDir(),
      locale: () => locale,
    };
    const sources = await listAllMarketplaceSources(marketplaceContext);
    const nextMarketplaceSources = sources.map((source) => ({
      id: source.id,
      name: source.name,
      displayName: source.displayName,
      kind: source.kind,
      locator: source.locator,
      ...(source.ref ? { ref: source.ref } : {}),
      internal: source.id === "built-in" || source.id === "personal",
    }));
    const [results, extensionCss, extensionInstructionContributions] = await Promise.all([
      Promise.all(
        sources.map(async (source) => {
          try {
            const read = await readMarketplaceCatalogForSource(marketplaceContext, source);
            const entries = await buildDesktopMarketplaceCatalogEntries(
              read.items,
              nextExtensionsList,
              { locale },
            );
            return {
              ok: true,
              sourceId: source.id,
              rawItems: read.items as readonly MarketplaceCatalogItem[],
              entries,
              warning: read.warning,
            };
          } catch (error) {
            return {
              ok: false,
              sourceId: source.id,
              rawItems: [] as readonly MarketplaceCatalogItem[],
              entries: [] as DesktopMarketplaceCatalogEntry[],
              warning: `Failed to read marketplace "${source.displayName}": ${error instanceof Error ? error.message : String(error)}`,
            };
          }
        }),
      ),
      collectDesktopExtensionCssLayers(extensions),
      collectEnabledExtensionInstructionContributions(extensions, undefined, {
        loadSecret: (extensionId, key) =>
          this.extensionStateStore.loadSecret?.(extensionId, key) ?? Promise.resolve(undefined),
      }),
    ]);
    const rawItemsBySource: Record<string, readonly MarketplaceCatalogItem[]> = {};
    const catalogs: Record<string, DesktopMarketplaceCatalogEntry[]> = {};
    const warnings: string[] = [];
    for (const result of results) {
      rawItemsBySource[result.sourceId] = result.rawItems;
      catalogs[result.sourceId] = result.entries;
      if (result.warning) {
        warnings.push(result.warning);
      }
    }
    state.extensionsList = nextExtensionsList;
    state.marketplaceSources = nextMarketplaceSources;
    this.lastMarketplaceCatalogItemsBySource = results.every((result) => result.ok)
      ? rawItemsBySource
      : undefined;
    state.marketplaceCatalogs = catalogs;
    // The All view's merged catalog: per-source rows concatenated and sorted
    // with the backend's comparator, so the renderer never re-sorts.
    state.marketplaceCatalogAll = Object.values(catalogs)
      .flat()
      .sort((left, right) => compareMarketplaceDisplayOrder(left, right, locale));
    state.marketplaceWarnings = warnings;
    state.extensionCss = extensionCss;
    state.extensionInstructionContributions = extensionInstructionContributions;
    this.lastRelocalizedExtensionsLocale = locale;
    await this.workspaceToolTabs.reconcileExtensions(state.extensionsList);
  }

  private async collectExtensionSystemPrompts(): Promise<LlmExtensionSystemPrompt[]> {
    return this.callDaemonExtensionRpc<LlmExtensionSystemPrompt[]>(
      "host.collectExtensionSystemPrompts",
      {},
    );
  }

  private async refreshRuntimeAfterExtensionMutation(): Promise<void> {
    await this.refreshExtensionSystemPromptsCache();
    await this.refreshExtensionsList();
    await this.refreshSharedMcpConfigAfterExtensionMutation();

    if (this.runtime?.isBusy()) {
      this.activeBundle().deferredRuntimeRefreshWhileBusy = true;
      return;
    }

    this.activeBundle().deferredRuntimeRefreshWhileBusy = false;
    await this.refreshRuntime();
    this.lastRuntimeError = "";
  }

  private async refreshSharedMcpConfigAfterExtensionMutation(): Promise<void> {
    if (this.mcpServiceByWorkspaceRoot.size > 0) {
      await refreshMcpServices(this.mcpServiceByWorkspaceRoot.values());
    }
    await notifyDesktopServerRefreshExtensions(spiritDataDir());
  }

  private invalidateExtensionWarmup(): void {
    this.extensionWarmup.invalidate();
  }

  private scheduleExtensionWarmup(trigger: ExtensionWarmupTrigger): void {
    this.extensionWarmup.schedule(trigger, {
      collectSystemPrompts: () => this.collectExtensionSystemPrompts(),
      refreshExtensionsListFull: () =>
        this.runSerialized(() => this.refreshExtensionsList(), "extension-warmup-refresh"),
      dispatchEvent: (event) => this.dispatchExtensionEvent(event),
      applyWarmupToRuntime: () => this.applyExtensionWarmupToRuntime(),
      emitSnapshotUpdate: () => this.emitLiveSnapshotUpdate(),
    });
  }

  private async refreshExtensionSystemPromptsCache(): Promise<void> {
    await this.extensionWarmup.refreshSystemPromptsCache({
      collectSystemPrompts: () => this.collectExtensionSystemPrompts(),
    });
  }

  private async applyExtensionWarmupToRuntime(): Promise<void> {
    await this.runSerialized(async () => {
      const bundle = this.activeBundle();
      if (bundle.runtime?.isBusy() || this.isBundleConversationBusy(bundle)) {
        bundle.deferredRuntimeRefreshWhileBusy = true;
        return;
      }
      bundle.deferredRuntimeRefreshWhileBusy = false;
      await this.refreshRuntimeForBundle(bundle);
      if (bundle.id === this.sessionRegistry.activeSessionId()) {
        this.syncActiveRuntimePointer();
      }
      this.lastRuntimeError = "";
    }, "extension-warmup-apply");
  }

  private async dispatchExtensionEvent(
    event: HostExtensionEvent,
    options: {
      targetExtensionIds?: readonly string[];
    } = {},
  ): Promise<void> {
    try {
      await this.callDaemonExtensionRpc("host.dispatchExtensionEvent", {
        event,
        ...(options.targetExtensionIds ? { targetExtensionIds: options.targetExtensionIds } : {}),
      });
    } catch (error) {
      this.lastRuntimeError = error instanceof Error ? error.message : String(error);
    }
  }

  private projectRemoteUserTurn(
    bundle: SessionBundle,
    input: { text: string; explicitWorkspaceFiles: PendingWorkspaceFile[] },
  ): void {
    const displayText = input.text.trim();
    if (!displayText && input.explicitWorkspaceFiles.length === 0) {
      return;
    }
    const localFileAttachments =
      input.explicitWorkspaceFiles.length > 0
        ? input.explicitWorkspaceFiles.map((file) => ({
            path: file.path,
            name: path.basename(file.path),
            isImage: file.kind === "image",
          }))
        : undefined;
    this.clearAssistantContinuationMarkers(bundle);
    markSessionStarted(bundle);
    const userMessage: ConversationMessageSnapshot = {
      id: this.allocateMessageId(bundle),
      role: "user",
      content: displayText,
      pending: false,
      ...(localFileAttachments ? { localFileAttachments } : {}),
    };
    bundle.messages.push(userMessage);
    bundle.messageTimeline.beginUserTurn(displayText, {
      messageId: userMessage.id,
      ...(localFileAttachments ? { localFileAttachments } : {}),
    });
    this.resetStreamingPlacementState(false, bundle);
    bundle.conversationRevision += 1;
    this.requestThrottledLiveSnapshotEmit();
    this.notifySessionListUpdated();
  }

  private archiveMessages(): Array<{ role: "user" | "assistant"; content: string }> {
    return buildArchiveMessagesFromConversation(this.desktopMessages());
  }

  private archiveAssistantAux(): AssistantAuxArchiveEntry[] {
    return buildArchiveAssistantAuxFromConversation(this.desktopMessages());
  }

  private desktopMessages(): ConversationMessageSnapshot[] {
    return this.activeBundle().messageTimeline.toMessages();
  }

  private createMessageTimelineFromMessages(
    messages: ConversationMessageSnapshot[],
    timelineSnapshot?: DesktopTimelineTurnSnapshot[],
  ): DesktopMessageTimeline {
    let nextTimelineMessageId = nextMessageIdFromMessages(messages);
    if (timelineSnapshot && timelineSnapshot.length > 0) {
      try {
        return DesktopMessageTimeline.fromSnapshot(timelineSnapshot, {
          allocateMessageId: () => nextTimelineMessageId++,
          reserveMessageId: (messageId) => {
            if (messageId >= nextTimelineMessageId) {
              nextTimelineMessageId = messageId + 1;
            }
          },
        });
      } catch {
        nextTimelineMessageId = nextMessageIdFromMessages(messages);
      }
    }
    return DesktopMessageTimeline.fromMessages(messages, {
      allocateMessageId: () => nextTimelineMessageId++,
      reserveMessageId: (messageId) => {
        if (messageId >= nextTimelineMessageId) {
          nextTimelineMessageId = messageId + 1;
        }
      },
    });
  }

  private rebuildMessageTimelineFromMessages(bundle: SessionBundle = this.activeBundle()): void {
    bundle.messageTimeline = this.createMessageTimelineFromMessages(bundle.messages);
  }

  private takeNextTimelineAssistantSegmentKind(bundle: SessionBundle): DesktopTimelineSegmentKind {
    const kind = bundle.nextTimelineAssistantSegmentKind;
    bundle.nextTimelineAssistantSegmentKind = "initial";
    return kind;
  }

  private markInterruptedToolsInCurrentTurn(): void {
    const messages = this.desktopMessages();
    let lastUser = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index]?.role === "user") {
        lastUser = index;
        break;
      }
    }
    for (let index = lastUser + 1; index < messages.length; index += 1) {
      const message = messages[index];
      const tool = message?.tool;
      if (!tool?.toolCallId) {
        continue;
      }
      if (
        tool.phase !== "preview" &&
        tool.phase !== "running" &&
        tool.phase !== "pending-approval"
      ) {
        continue;
      }
      const headline = i18n.t("error.interrupted", { toolName: tool.toolName });
      const failedTool = applyToolCallSummaryCopy(
        {
          ...tool,
          phase: "failed",
          headline,
          detailLines: [],
        },
        { headline },
      );
      this.activeBundle().messageTimeline.upsertToolMessage(tool.toolCallId, failedTool);
    }
    this.activeBundle().messages = this.desktopMessages();
  }

  private clearAssistantContinuationMarkers(bundle?: SessionBundle): void {
    clearAssistantContinuationMarkersFromService(this.conversationContinuationContext(bundle));
  }

  private markAssistantMessageContinuable(content: string): void {
    markAssistantMessageContinuableFromService(this.conversationContinuationContext(), content);
  }

  private latestContinuableAssistantMessage(): ConversationMessageSnapshot | undefined {
    return latestContinuableAssistantMessageFromService(this.conversationContinuationContext());
  }

  private markLatestRenderableAssistantMessageContinuableInCurrentTurn(): void {
    markLatestRenderableAssistantMessageContinuableInCurrentTurnFromService(
      this.conversationContinuationContext(),
    );
  }

  private logContinuationSnapshotState(input: {
    rawMessages: ConversationMessageSnapshot[];
    visibleMessages: ConversationMessageSnapshot[];
    isBusy: boolean;
    pendingAux: PendingAssistantAux | undefined;
  }): void {
    logContinuationSnapshotStateFromService(input);
  }

  private logToolSnapshotState(input: {
    rawMessages: ConversationMessageSnapshot[];
    timelineMessages: ConversationMessageSnapshot[];
    visibleMessages: ConversationMessageSnapshot[];
    isBusy: boolean;
  }): void {
    logToolSnapshotStateFromService(this.conversationContinuationContext(), input);
  }

  private syncSubagentToolStreamingOutput(bundle: SessionBundle): void {
    syncSubagentToolStreamingOutputFromService(this.conversationContinuationContext(), bundle);
  }

  private refreshArchiveFromRuntime(bundle: SessionBundle = this.activeBundle()): void {
    refreshArchiveFromRuntimeFromService(this.conversationContinuationContext(), bundle);
  }

  /** Rebuilds a bundle from the session as the daemon rewound it. */
  private applyRewindResult(bundle: SessionBundle, result: SessionRewindResult): void {
    const timeline = result.desktopMessageTimeline as PersistedDesktopTimelineTurnSnapshot[];
    bundle.messages = timelinePersistedSnapshotToMessages(timeline);
    bundle.messageTimeline = this.createMessageTimelineFromMessages(
      bundle.messages,
      hydrateTimelineSnapshotFromPersistence(timeline),
    );
    bundle.archiveHistory = cloneArchiveHistory(result.archive.llmHistory);
    bundle.archiveSubagentSessions = cloneArchiveSubagentSessions(
      result.archive.subagentSessions ?? [],
    );
    bundle.loopEnabled = result.archive.loopEnabled === true;
    bundle.rewindableMessageIds = new Set(result.rewindableMessageIds);
    bundle.rewindWarnings = result.warnings.map((warning) => ({ ...warning }));
    bundle.messageIdCounter = nextMessageIdFromMessages(bundle.messages);
    bundle.conversationRevision += 1;
    bundle.contextUsage = undefined;
    cancelTodoClearingFromService(this.sessionTodosContext(), bundle.id);
    this.bundleOrchestrations.delete(bundle);
    this.resetStreamingPlacementState(true, bundle);
    // The daemon cleared its journal with the rewind, so the timeline it returned is settled.
    markTimelinesPersisted(bundle, bundle.runtime?.presentationSequence());
  }

  private async persistCurrentSessionIfNeeded(bundle?: SessionBundle): Promise<void> {
    const target = bundle ?? this.sessionRegistry.getActive();
    if (!target) {
      return;
    }
    await this.persistSessionBundle(target);
  }

  private async persistSessionBundle(bundle: SessionBundle): Promise<void> {
    await persistDesktopSessionBundle(bundle);
  }

  private activeBundle(): SessionBundle {
    return this.sessionRegistry.requireActive();
  }

  private requireState(): HostState {
    if (!this.state) {
      throw new Error(i18n.t("error.hostNotInitialized"));
    }
    return this.state;
  }

  private requireRuntime(): DesktopHostRuntime {
    const runtime = this.activeBundle().runtime ?? this.runtime;
    if (!runtime) {
      throw new Error(this.lastRuntimeError || i18n.t("error.runtimeNotReady"));
    }
    return runtime;
  }

  private allocateMessageId(bundle: SessionBundle = this.activeBundle()): number {
    const next = bundle.messageIdCounter;
    bundle.messageIdCounter += 1;
    return next;
  }

  private insertUserApprovalReplyMessage(content: string, pendingToolCallId?: string): void {
    const trimmed = content.trim();
    if (!trimmed) {
      return;
    }

    const bundle = this.activeBundle();
    const inserted = bundle.messageTimeline.insertApprovalGuidanceUserReply(
      trimmed,
      pendingToolCallId,
      this.allocateMessageId(),
    );
    if (!inserted) {
      return;
    }
    bundle.messages = this.desktopMessages();
  }

  /**
   * @param full `false`: only clear the thinking insertion anchor (new user turn, to avoid inserting into an old tool chain). `true`: also clear finalize dedupe and apply batch counters (session reset / opening an archive).
   */
  private resetStreamingPlacementState(
    full: boolean,
    bundle: SessionBundle = this.activeBundle(),
  ): void {
    const orchestration = this.orchestrationFor(bundle);
    bundle.nextTimelineAssistantSegmentKind = "initial";
    if (!full) {
      return;
    }
    orchestration.runtimeEvents.reset();
  }

  private async runSerialized<T>(work: () => Promise<T>, _label?: string): Promise<T> {
    const previous = this.serialized;
    let release: (() => void) | undefined;
    this.serialized = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release?.();
      this.observeSessionActivity();
      // Sole choke point: every command that makes a session busy (sending a message, approval resume, queue, automation…)
      // funnels through runSerialized, so this is where the pump is ensured to start.
      this.sessionPump.ensureRunning();
    }
  }

  /**
   * Notifies from what a client can observe: busy → idle edges and newly pending requests.
   * Runtime state can flip outside any tick (a daemon-backed runtime finishes its turn in a
   * WebSocket handler), so this compares against the last observation instead of tracking where
   * the flip happened. It runs at both points where host state becomes visible outside: after
   * every serialized command or pump tick, and on every live snapshot push (which also covers
   * work that settles outside `runSerialized`, such as composer direct-media turns).
   */
  private observeSessionActivity(): void {
    for (const bundle of this.sessionRegistry.all()) {
      // A daemon-backed runtime reports idle before its final events are projected into
      // `bundle.messages`; the turn has settled only once nothing is left to apply.
      const active =
        isSessionBundleBusy(bundle) || remoteDesktopRuntimeNeedsProjection(bundle.runtime);
      if (this.sessionSettled(bundle, active)) {
        void notifySessionTaskComplete({
          sessionId: bundle.id,
          sessionName: bundle.activeSession?.displayName ?? "",
          finalReply: latestTurnFinalReply(bundle.messages),
        });
      }
    }
    void syncSessionPendingNotifications(this.collectSessionPendingAttention());
  }

  private collectSessionPendingAttention(): SessionPendingAttention[] {
    const entries: SessionPendingAttention[] = [];
    for (const bundle of this.sessionRegistry.all()) {
      const session = {
        sessionId: bundle.id,
        sessionName: bundle.activeSession?.displayName ?? "",
      };
      const approval = bundle.runtime?.currentPendingApproval();
      if (approval) {
        entries.push({
          ...session,
          kind: "approval",
          key: approval.requestId ?? approval.toolCallId ?? approval.toolName,
          ...(approval.requestId ? { requestId: approval.requestId } : {}),
          approval: {
            prompt: approval.prompt,
            toolName: approval.toolName,
            // Relative tool paths resolve against the executor root (the worktree for
            // worktree sessions), the same root the approved call will write under.
            workspaceRoot: bundle.toolExecutorWorkspaceRoot ?? bundle.workspaceRoot,
          },
        });
      }
      const questions = bundle.runtime?.currentPendingQuestions();
      if (questions) {
        entries.push({
          ...session,
          kind: "ask-questions",
          key: `${questions.requestId ?? ""}:${questions.toolCallId}`,
          questions: () => mapPendingQuestions(questions),
        });
      }
    }
    return entries;
  }

  private hasSessionPumpWork(): boolean {
    for (const bundle of this.sessionRegistry.all()) {
      if (
        sessionBundleNeedsPumpTick(bundle) ||
        remoteDesktopRuntimeNeedsProjection(bundle.runtime)
      ) {
        return true;
      }
    }
    return false;
  }

  private async runSessionPumpTick(): Promise<void> {
    await pumpSessionsCommand(this.sessionTurnContext());
    if (this.hasSessionPumpWork()) {
      // Busy but event-driven pushes may not arrive for a long time (pure network wait); the heartbeat keeps host-state animations like the spinner refreshing.
      if (Date.now() - this.lastLiveSnapshotEmitAtMs >= LIVE_SNAPSHOT_BUSY_HEARTBEAT_MS) {
        this.requestThrottledLiveSnapshotEmit();
      }
      this.maybeNotifySessionListDuringBackgroundActivity();
      return;
    }
    // busy → idle: push the final snapshot and refresh the session list (replacing the listSessions the renderer poll loop used to run on exit).
    this.requestThrottledLiveSnapshotEmit();
    this.notifySessionListUpdated();
  }

  /** When the foreground is idle and other bundles are busy, throttled-refresh the sidebar isBusy state. */
  private maybeNotifySessionListDuringBackgroundActivity(): void {
    const activeId = this.sessionRegistry.activeSessionId();
    let backgroundBusy = false;
    for (const bundle of this.sessionRegistry.all()) {
      if (bundle.id !== activeId && isSessionBundleBusy(bundle)) {
        backgroundBusy = true;
        break;
      }
    }
    if (!backgroundBusy) {
      return;
    }
    const now = Date.now();
    if (now - this.lastSessionListNotifyAtMs < SESSION_LIST_NOTIFY_INTERVAL_MS) {
      return;
    }
    this.lastSessionListNotifyAtMs = now;
    this.notifySessionListUpdated();
  }

  /** Sole push outlet for live snapshots during streaming: leading+trailing throttling. */
  private requestThrottledLiveSnapshotEmit(): void {
    if (this.liveSnapshotEmitTimer !== undefined) {
      return;
    }
    const elapsedMs = Date.now() - this.lastLiveSnapshotEmitAtMs;
    const delayMs = Math.max(0, LIVE_SNAPSHOT_EMIT_THROTTLE_MS - elapsedMs);
    const timer = setTimeout(() => {
      this.liveSnapshotEmitTimer = undefined;
      this.emitLiveSnapshotUpdate();
    }, delayMs);
    timer.unref?.();
    this.liveSnapshotEmitTimer = timer;
  }

  private requireEnabledSkillEntry(skillName: string): {
    source: {
      id: string;
      scope: LlmActiveSkill["scope"];
      name: string;
      description: string;
      path: string;
    };
    content: string;
  } {
    const normalized = skillName.trim();
    const entry = this.requireState().metadata.skills.entries.find(
      (candidate) => candidate.enabled && candidate.source.name === normalized,
    );
    if (entry) {
      return entry;
    }
    const extensionSkill = this.requireState().extensionInstructionContributions.skills.find(
      (candidate) => candidate.name === normalized,
    );
    if (extensionSkill) {
      return {
        source: {
          id: extensionSkill.id,
          scope: "extension",
          name: extensionSkill.name,
          description: extensionSkill.description,
          path: extensionSkill.path,
        },
        content: extensionSkill.content,
      };
    }
    throw new Error(i18n.t("error.skillNotFound", { name: normalized }));
  }

  private requireToolExecutor(): DesktopToolExecutor {
    const executor = this.activeBundle().toolExecutor ?? this.toolExecutor;
    if (!executor) {
      throw new Error(i18n.t("error.mcpExecutorNotInitialized"));
    }
    return executor;
  }

  private requireExtensionHostAdapter(): DesktopExtensionHostAdapter {
    return requireDesktopExtensionHostAdapter();
  }

  async shutdown(): Promise<void> {
    if (this.secretRefreshTimer !== undefined) {
      clearTimeout(this.secretRefreshTimer);
      this.secretRefreshTimer = undefined;
    }
    this.pendingSecretRefreshExtensionIds.clear();
    this.abortAutomationTriggerPolls();
    this.tasksWatcher.close();
    for (const bundle of this.sessionRegistry.all()) {
      if (!bundle.activeSession || bundle.activeSession.kind === "ephemeral") {
        continue;
      }
      try {
        await tickSessionCommand(this.sessionTurnContext(), bundle);
        await this.persistSessionBundle(bundle);
      } catch {
        // Best-effort flush before exit; do not block teardown.
      }
    }
    this.sessionPump.stop();
    // Detaches from every session; a draft that never ran a turn leaves nothing behind.
    await Promise.allSettled(
      [...this.sessionRegistry.all()].map((bundle) => releaseSessionBundle(bundle)),
    );
    await disposeAllMcpServices(this.mcpServiceByWorkspaceRoot);
    // After sessions close, detach the reverse extension host and drop the shared WS so daemon can idle-exit.
    for (const waiter of this.pendingExtensionHostWaiters.values()) {
      if (waiter.timer) {
        clearTimeout(waiter.timer);
      }
      waiter.reject(new Error("Host service is shutting down."));
    }
    this.pendingExtensionHostWaiters.clear();
    this.pendingExtensionHostRequests = [];
    this.stopExtensionHostBridge();
    await this.extensionHostBridgeClient.detach();
    this.extensionHostAttachedClient = undefined;
    this.extensionHostAttachPromise = undefined;
    await closeSharedDesktopServerClient();
  }
}

let desktopHostService: DesktopHostService | undefined;

function getDesktopHostService(): DesktopHostService {
  desktopHostService ??= new DesktopHostService();
  return desktopHostService;
}

export async function invokeDesktopHostCommand(
  command: HostCommandName,
  payload?: unknown,
): Promise<unknown> {
  return getDesktopHostService().invoke(command, payload);
}

export function publishDesktopSnapshot(): void {
  getDesktopHostService().publishSnapshot();
}

export function setDesktopMcpAppSandboxUrlProvider(
  provider: (() => string | undefined) | undefined,
): void {
  getDesktopHostService().setMcpAppSandboxUrlProvider(provider);
}

export async function refreshDesktopRemoteControlConfig(): Promise<void> {
  await getDesktopHostService().refreshRemoteControlConfig();
}

export async function resolveDesktopExtensionViewFile(
  extensionId: string,
  viewId: string,
): Promise<{ filePath: string; extensionRoot: string } | null> {
  return getDesktopHostService().resolveExtensionViewFile(extensionId, viewId);
}

export async function resolveDesktopExtensionTabFile(
  extensionId: string,
  contributionId: string,
): Promise<{ filePath: string; extensionRoot: string } | null> {
  return getDesktopHostService().resolveExtensionTabFile(extensionId, contributionId);
}

export async function resolveDesktopExtensionIconFile(
  extensionId: string,
  iconPath: string,
): Promise<{ filePath: string; extensionRoot: string } | null> {
  return getDesktopHostService().resolveExtensionIconFile(extensionId, iconPath);
}

export function openDesktopHostExtensionUiSession(
  request: McpUiOpenRequest,
): DesktopExtensionViewSession {
  return getDesktopHostService().openLocalExtensionUiSession(request);
}

export function installDesktopWebExtensionHostAdapter(): void {
  getDesktopHostService().installWebExtensionHostAdapter();
}

export async function updateDesktopAutomationTriggerContribution(request: {
  extensionId: string;
  contributionId: string;
  patch: {
    name?: string;
    icon?: import("@spiritagent/api/types").DesktopExtensionDesktopTabRuntimeIcon;
  };
}): Promise<void> {
  return getDesktopHostService().updateAutomationTriggerContribution(request);
}

export function subscribeDesktopDreamUpdates(
  listener: (snapshot: DesktopSnapshot) => void,
): () => void {
  return getDesktopHostService().subscribeDreamUpdates(listener);
}

export function subscribeDesktopAutomationsUpdates(
  listener: (snapshot: DesktopSnapshot) => void,
): () => void {
  return getDesktopHostService().subscribeAutomationsUpdates(listener);
}

export function subscribeDesktopSessionListUpdates(listener: () => void): () => void {
  return getDesktopHostService().subscribeSessionListUpdates(listener);
}

export async function listDesktopExtensionTabs(
  extensionId: string,
  windowIds: Iterable<string>,
): Promise<
  Array<
    import("@spiritagent/api/types").DesktopWorkspaceExtensionToolTab & {
      windowId: string;
      active: boolean;
    }
  >
> {
  return getDesktopHostService().listExtensionTabs(extensionId, windowIds);
}

export async function openDesktopExtensionTab(
  request: import("@spiritagent/api/types").DesktopExtensionTabOpenRequest & {
    extensionId: string;
    windowId: string;
  },
): Promise<import("@spiritagent/api/types").DesktopWorkspaceExtensionToolTab> {
  return getDesktopHostService().openExtensionTab(request);
}

export async function focusDesktopExtensionTab(request: {
  extensionId: string;
  windowId: string;
  instanceId: string;
}): Promise<void> {
  return getDesktopHostService().focusExtensionTab(request);
}

export async function closeDesktopExtensionTab(request: {
  extensionId: string;
  windowId: string;
  instanceId: string;
}): Promise<void> {
  return getDesktopHostService().closeExtensionTab(request);
}

export async function updateDesktopExtensionTab(request: {
  extensionId: string;
  windowId: string;
  instanceId: string;
  patch: import("@spiritagent/api/types").DesktopExtensionTabChromePatch;
}): Promise<void> {
  return getDesktopHostService().updateExtensionTab(request);
}

export function emitDesktopExtensionTabEvent(request: {
  windowId: string;
  extensionId: string;
  instanceId: string;
  event: string;
  params?: unknown;
}): void {
  return getDesktopHostService().emitExtensionTabEvent(request);
}

export function subscribeDesktopExtensionTabEvents(
  listener: (event: import("@spiritagent/api/types").DesktopExtensionTabEvent) => void,
): () => void {
  return getDesktopHostService().subscribeExtensionTabEvents(listener);
}

export async function resolveDesktopExtensionWebViewOwner(request: {
  extensionId: string;
  instanceId: string;
  windowId: string;
}): Promise<
  | import("@spiritagent/sessions/host/extension-web-view-contracts").DesktopExtensionWebViewOwner
  | null
> {
  return getDesktopHostService().resolveExtensionWebViewOwner(request);
}

export function publishDesktopExtensionWebViewEvent(
  event: import("@spiritagent/api/types").DesktopExtensionWebViewEvent,
): void {
  return getDesktopHostService().publishExtensionWebViewEvent(event);
}

export function subscribeDesktopExtensionWebViewEvents(
  listener: (event: import("@spiritagent/api/types").DesktopExtensionWebViewEvent) => void,
): () => void {
  return getDesktopHostService().subscribeExtensionWebViewEvents(listener);
}

export function subscribeDesktopWorkspaceToolTabsUpdates(
  listener: (
    windowId: string,
    snapshot: import("@spiritagent/api/types").DesktopWorkspaceToolsSnapshot,
  ) => void,
): () => void {
  return getDesktopHostService().subscribeWorkspaceToolTabsUpdates(listener);
}

export function subscribeDesktopTasksUpdates(
  listener: (items: DesktopTaskMenuItem[]) => void,
): () => void {
  return getDesktopHostService().subscribeTasksUpdates(listener);
}

export async function shutdownDesktopHostService(): Promise<void> {
  if (!desktopHostService) {
    return;
  }
  await desktopHostService.shutdown();
}

function normalizeApprovalDecision(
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

export { setDesktopNotificationAdapter } from "./desktop-notifications.js";
