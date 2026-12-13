import type { Dispatch, MutableRefObject, SetStateAction } from "react";
import type {
  ModelEffortSelection,
  ModelPickerModelProfile,
  ModelServiceTier,
  ProviderEntryMeta,
  ProviderPickerCatalogRow,
} from "@spiritagent/ui/model-picker";
import type {
  ComposerLocalFileAttachmentView,
  DesktopAgentMode,
  RichSegment,
} from "@spiritagent/ui/composer";
import type { RemoteControlEnrollment, RemoteControlState } from "@spiritagent/remote-control";
import type { SettingsFormState } from "@/components/settings/types";
import type { ComposerDraftStore } from "@/hooks/composer-draft-store";
import type { HostApi } from "@/host-api";
import type { DoodleVariantId } from "@/lib/doodle";
import type { DesktopAutomationTrigger } from "@spiritagent/api/lib/automation-trigger";
import type {
  AbortConversationRequest,
  AddMarketplaceSourceRequest,
  AddMcpServerRequest,
  ApprovalLevel,
  BeginSideChatPaneSessionResponse,
  BeginSplitPaneSessionResponse,
  BootstrapRequest,
  CancelAutomationTriggerMenuRequest,
  CommitChangesRequest,
  CreateRuleRequest,
  CreateSkillRequest,
  DeleteExtensionRequest,
  DeleteHookEntryRequest,
  DeleteMcpServerRequest,
  DeleteRuleRequest,
  DeleteSkillRequest,
  DesktopApprovalDecision,
  DesktopAutomationDetail,
  DesktopAutomationListItem,
  DesktopAutomationTriggerMenuPage,
  DesktopCreateAutomationRequest,
  DesktopDreamOverviewItem,
  DesktopExtensionOpenLinkRequest,
  DesktopExtensionTabChromePatch,
  DesktopExtensionTabEvent,
  DesktopExtensionViewRequest,
  DesktopExtensionWebViewEvent,
  DesktopExtensionWebViewRequest,
  DesktopMarketplaceInstallResult,
  DesktopMarketplaceUpdateResult,
  DesktopMcpServerInspection,
  DesktopResolveTaskForRunResult,
  DesktopSnapshot,
  DesktopTaskMenuItem,
  DesktopUpdateAutomationRequest,
  DesktopWorkspaceToolsSnapshot,
  DesktopWorkspaceToolTab,
  ForkSessionIntoSideChatRequest,
  ForkSessionRequest,
  GitCommitMessageSnapshot,
  GitHistorySnapshot,
  GitWorkingTreeSnapshot,
  HostTextFileStatResult,
  ImportExtensionRequest,
  InstallBuiltInExtensionRequest,
  InstallMarketplaceExtensionRequest,
  InvokeExtensionActionRequest,
  LinkPreviewDocument,
  LinkPreviewRequest,
  LocalFileComposerRoute,
  McpAppCallToolRequest,
  McpAppCallToolResponse,
  McpAppReadResourceRequest,
  McpAppReadResourceResponse,
  McpAppUpdateModelContextRequest,
  ModelRef,
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthCancelRequest,
  ProviderAuthCancelResponse,
  ProviderAuthPollRequest,
  ProviderAuthPollResponse,
  ProviderConnectRequest,
  ProviderConnectResponse,
  ProviderContributionSummaryDto,
  ProviderDisconnectRequest,
  ProviderDisconnectResponse,
  ProviderInspectedInstanceDto,
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
  ProviderManualModelsRemoveRequest,
  ProviderManualModelsRemoveResponse,
  ProviderModelsRefreshRequest,
  ProviderModelsRefreshResponse,
  QueryWorkspaceFileReferenceSuggestionsRequest,
  ReadGitCommitMessageRequest,
  ReadGitHistoryRequest,
  ReadWorkspaceTextFileOptions,
  RemoveMarketplaceSourceRequest,
  ReplyExtensionHostRequest,
  RequestExtensionUiGrantRequest,
  RequestExtensionUiGrantResponse,
  ResolveAutomationTriggerMenuRequest,
  RewindAndSubmitMessageRequest,
  SaveHookEntryRequest,
  SessionListItem,
  SetExtensionEnabledRequest,
  SubmitGitChipRequest,
  SubmitUserTurnRequest,
  UpdateExtensionRequest,
  UpdateExtensionSettingsRequest,
  ValidateAutomationTriggerRequest,
  WorkLocationKind,
  WorkspaceCapabilityTrustDecision,
  WorkspaceContentSearchRequest,
  WorkspaceContentSearchResult,
  WorkspaceExplorerListResult,
  WorkspaceFileReferenceIndexSnapshot,
  WorkspaceFileReferenceSuggestionsResponse,
  WorkspaceReadTextFileResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
} from "@spiritagent/api/types";
import type {
  ApplySnapshotOptions,
  BusyAction,
  CheckoutGitBranchResult,
  PendingSessionNavigation,
  QuestionDraft,
} from "./helpers";

export type { BusyAction, CheckoutGitBranchResult, QuestionDraft };

export interface DesktopRuntimeSummary {
  canSend: boolean;
  canEnqueueWhileBusy: boolean;
  canInterrupt: boolean;
  hostStatus: string;
}

export interface DesktopRuntimeCore {
  api: HostApi | null;
  snapshot: DesktopSnapshot | null;
  snapshotRef: MutableRefObject<DesktopSnapshot | null>;
  sessionsRef: MutableRefObject<SessionListItem[]>;
  settingsRef: MutableRefObject<SettingsFormState>;
  busyActionRef: MutableRefObject<BusyAction>;
  paneWorkspaceBusySessionIdRef: MutableRefObject<string | null>;
  agentModeChipDismissedRef: MutableRefObject<boolean>;
  webViewingSessionId: string;
  webViewingSessionIdRef: MutableRefObject<string>;
  sessionNavigationGenerationRef: MutableRefObject<number>;
  pendingSessionNavigationRef: MutableRefObject<PendingSessionNavigation | null>;
  localeSwitchInFlightRef: MutableRefObject<number>;
  pendingUiLocaleRef: MutableRefObject<string | null>;
  setBusyAction: Dispatch<SetStateAction<BusyAction>>;
  setPaneWorkspaceBusySessionId: Dispatch<SetStateAction<string | null>>;
  setPaneSendBusySessionId: Dispatch<SetStateAction<string | null>>;
  setRuntimeError: Dispatch<SetStateAction<string>>;
  setWebHostAuthRequired: Dispatch<SetStateAction<boolean>>;
  setQuestionError: Dispatch<SetStateAction<string>>;
  setSettings: Dispatch<SetStateAction<SettingsFormState>>;
  advanceSessionNavigationGeneration: () => number;
  applySnapshot: (next: DesktopSnapshot, options?: ApplySnapshotOptions) => void;
  applySessionList: (list: SessionListItem[]) => void;
  refreshSessions: () => Promise<void>;
  acknowledgeSessionAttention: (sessionId: string) => void;
  syncWebViewingSessionId: (
    sessionId: string | undefined,
    options?: { allowClear?: boolean },
  ) => void;
  stashSessionUi: (
    targetSnapshot: Pick<DesktopSnapshot, "activeSession"> | null | undefined,
  ) => void;
  restoreSessionUi: (
    targetSnapshot: Pick<DesktopSnapshot, "activeSession"> | null | undefined,
  ) => void;
  resetComposerAfterSend: (
    agentMode: DesktopAgentMode,
    options?: { loopEnabled?: boolean },
  ) => void;
  applyComposerSeed: (seed: string, targetSnapshot: Pick<DesktopSnapshot, "activeSession">) => void;
}

export interface DesktopRuntime {
  apiReady: boolean;
  hostConnectionError: string;
  hostRetrying: boolean;
  busyAction: BusyAction;
  paneWorkspaceBusySessionId: string | null;
  paneSendBusySessionId: string | null;
  layoutNavigationPending: boolean;
  setLayoutNavigationPending: (pending: boolean) => void;
  agentModeChipDismissed: boolean;
  composerDraftStore: ComposerDraftStore;
  getComposerSegments: () => RichSegment[];
  readonly composer: string;
  readonly composerSegments: RichSegment[];
  composerLocalFileAttachments: ComposerLocalFileAttachmentView[];
  setComposerSegments: (next: SetStateAction<RichSegment[]>) => void;
  setComposerFromPlain: (text: string) => void;
  resetComposerAfterSend: (
    agentMode: DesktopAgentMode,
    options?: { loopEnabled?: boolean },
  ) => void;
  hostKind: "electron" | "web" | null;
  viewingSessionId: string | null;
  pendingQuestions: DesktopSnapshot["conversation"]["pendingQuestions"] | null;
  questionDrafts: Record<string, QuestionDraft>;
  questionError: string;
  refreshSessions: () => Promise<void>;
  listDreamsOverview: () => Promise<DesktopDreamOverviewItem[]>;
  resolveAutomationTriggerMenu: (
    request: ResolveAutomationTriggerMenuRequest,
  ) => Promise<DesktopAutomationTriggerMenuPage>;
  cancelAutomationTriggerMenu: (request: CancelAutomationTriggerMenuRequest) => Promise<void>;
  validateAutomationTrigger: (
    request: ValidateAutomationTriggerRequest,
  ) => Promise<DesktopAutomationTrigger>;
  listAutomations: () => Promise<DesktopAutomationListItem[]>;
  resolveTaskForRun: (key: string) => Promise<DesktopResolveTaskForRunResult>;
  resolveTaskByLabel: (label: string) => Promise<DesktopResolveTaskForRunResult>;
  getAutomation: (automationId: string) => Promise<DesktopAutomationDetail | undefined>;
  createAutomation: (request: DesktopCreateAutomationRequest) => Promise<void>;
  updateAutomation: (automationId: string, patch: DesktopUpdateAutomationRequest) => Promise<void>;
  deleteAutomation: (automationId: string) => Promise<void>;
  setAutomationEnabled: (automationId: string, enabled: boolean) => Promise<void>;
  runtimeError: string;
  sessions: SessionListItem[];
  sessionsLoadError: boolean;
  taskMenuItems: DesktopTaskMenuItem[];
  unseenCompletedSessionIds: ReadonlySet<string>;
  settings: SettingsFormState;
  snapshot: DesktopSnapshot | null;
  providerCatalog: ProviderContributionSummaryDto[];
  providerInstances: ProviderInspectedInstanceDto[];
  providerInstancesLoaded: boolean;
  pickerModels: ModelPickerModelProfile[];
  pickerProviders: ProviderEntryMeta[];
  pickerProviderCatalog: ProviderPickerCatalogRow[];
  summary: DesktopRuntimeSummary;
  webHostAuthRequired: boolean;
  webEventStreamHealthy: boolean;
  webHostReconnecting: boolean;
  approvalGuidance: string;
  setActiveModel: (modelRef: ModelRef) => void;
  setModelEffort: (modelRef: ModelRef, effort: ModelEffortSelection) => Promise<boolean>;
  setModelMode: (modelRef: ModelRef, mode: string | undefined) => Promise<boolean>;
  setModelThinkingEnabled: (modelRef: ModelRef, enabled: boolean | undefined) => Promise<boolean>;
  setModelServiceTier: (
    modelRef: ModelRef,
    serviceTier: ModelServiceTier | undefined,
  ) => Promise<boolean>;
  setApprovalGuidance: Dispatch<SetStateAction<string>>;
  setAgentModeChipDismissed: Dispatch<SetStateAction<boolean>>;
  setComposerLocalFileAttachments: Dispatch<SetStateAction<ComposerLocalFileAttachmentView[]>>;
  setQuestionDrafts: Dispatch<SetStateAction<Record<string, QuestionDraft>>>;
  setSettings: Dispatch<SetStateAction<SettingsFormState>>;
  updateQuestionDraft: (
    questionId: string,
    updater: (draft: QuestionDraft) => QuestionDraft,
  ) => void;
  bootstrap: (request?: BootstrapRequest) => Promise<void>;
  switchWorkspaceRoot: (workspaceRoot: string) => Promise<boolean>;
  switchToNoWorkspaceBinding: () => Promise<boolean>;
  switchPaneWorkspace: (sessionId: string, workspaceRoot: string) => Promise<boolean>;
  switchPaneModel: (sessionId: string, modelRef: ModelRef) => Promise<boolean>;
  setPanePendingGitBranch: (sessionId: string, branch: string) => Promise<boolean>;
  setPaneWorkLocation: (sessionId: string, workLocation: WorkLocationKind) => Promise<boolean>;
  switchPaneToNoWorkspaceBinding: (sessionId: string) => Promise<boolean>;
  rememberWorkspaceRoot: (workspaceRoot: string) => Promise<boolean>;
  pickWorkspaceDirectory: () => Promise<string | null>;
  pickLocalFile: () => Promise<string[] | null>;
  getPathForDroppedFile: (file: File) => string | null;
  classifyLocalFileComposerRoute: (absolutePath: string) => Promise<LocalFileComposerRoute>;
  ingestClipboardImage: () => Promise<string | null>;
  readLocalImagePreviewDataUrl: (filePath: string) => Promise<string | null>;
  readManagedImagePreviewDataUrl: (reference: string) => Promise<string | null>;
  readLocalVideoPreviewUrl: (filePath: string) => Promise<string | null>;
  readManagedVideoPreviewUrl: (reference: string) => Promise<string | null>;
  saveLocalImageAs: (filePath: string) => Promise<boolean>;
  commitChanges: (request: CommitChangesRequest) => Promise<boolean>;
  submitGitChip: (request: SubmitGitChipRequest) => Promise<boolean>;
  refreshProviders: (localeOverride?: string) => Promise<void>;
  providerConnect: (request: ProviderConnectRequest) => Promise<ProviderConnectResponse>;
  providerDisconnect: (request: ProviderDisconnectRequest) => Promise<ProviderDisconnectResponse>;
  providerModelsRefresh: (
    request: ProviderModelsRefreshRequest,
    options?: { reportError?: boolean },
  ) => Promise<ProviderModelsRefreshResponse>;
  providerManualModelsAdd: (
    request: ProviderManualModelsAddRequest,
  ) => Promise<ProviderManualModelsAddResponse>;
  providerManualModelsRemove: (
    request: ProviderManualModelsRemoveRequest,
  ) => Promise<ProviderManualModelsRemoveResponse>;
  providerAuthBegin: (request: ProviderAuthBeginRequest) => Promise<ProviderAuthBeginResponse>;
  providerAuthPoll: (request: ProviderAuthPollRequest) => Promise<ProviderAuthPollResponse>;
  providerAuthCancel: (request: ProviderAuthCancelRequest) => Promise<ProviderAuthCancelResponse>;
  openExternalUrl: (url: string) => Promise<void>;
  fetchLinkPreview: (request: LinkPreviewRequest) => Promise<LinkPreviewDocument>;
  addMcpServer: (request: AddMcpServerRequest) => Promise<void>;
  importExtension: (request: ImportExtensionRequest) => Promise<void>;
  installBuiltInExtension: (request: InstallBuiltInExtensionRequest) => Promise<void>;
  addMarketplaceSource: (request: AddMarketplaceSourceRequest) => Promise<{ sourceId: string }>;
  removeMarketplaceSource: (request: RemoveMarketplaceSourceRequest) => Promise<void>;
  installMarketplaceExtension: (
    request: InstallMarketplaceExtensionRequest,
  ) => Promise<DesktopMarketplaceInstallResult>;
  updateExtension: (request: UpdateExtensionRequest) => Promise<DesktopMarketplaceUpdateResult>;
  createSkill: (request: CreateSkillRequest) => Promise<void>;
  createRule: (request: CreateRuleRequest) => Promise<void>;
  deleteExtension: (request: DeleteExtensionRequest) => Promise<void>;
  setExtensionEnabled: (request: SetExtensionEnabledRequest) => Promise<void>;
  invokeExtensionAction: (request: InvokeExtensionActionRequest) => Promise<unknown>;
  updateExtensionSettings: (request: UpdateExtensionSettingsRequest) => Promise<void>;
  deleteMcpServer: (request: DeleteMcpServerRequest) => Promise<void>;
  saveHookEntry: (request: SaveHookEntryRequest) => Promise<void>;
  deleteHookEntry: (request: DeleteHookEntryRequest) => Promise<void>;
  deleteSkill: (request: DeleteSkillRequest) => Promise<void>;
  deleteRule: (request: DeleteRuleRequest) => Promise<void>;
  inspectMcpServer: (name: string) => Promise<DesktopMcpServerInspection>;
  mcpAppReadResource: (request: McpAppReadResourceRequest) => Promise<McpAppReadResourceResponse>;
  mcpAppCallTool: (request: McpAppCallToolRequest) => Promise<McpAppCallToolResponse>;
  mcpAppUpdateModelContext: (request: McpAppUpdateModelContextRequest) => Promise<{ ok: true }>;
  abortConversation: (request?: AbortConversationRequest) => Promise<boolean>;
  abortShell: (toolCallId: string) => Promise<boolean>;
  moveToBackground: (toolCallId: string) => Promise<boolean>;
  setLoopEnabled: (enabled: boolean) => Promise<boolean>;
  setSubagentViewerTarget: (parentToolCallId: string | null) => Promise<boolean>;
  setApprovalLevel: (approvalLevel: ApprovalLevel) => Promise<boolean>;
  setPendingGitBranch: (branch: string) => Promise<boolean>;
  setWorkLocation: (workLocation: WorkLocationKind) => Promise<boolean>;
  checkoutGitBranch: (
    branch: string,
    options?: { discardLocalChanges?: boolean },
  ) => Promise<CheckoutGitBranchResult>;
  checkoutPaneGitBranch: (
    sessionId: string,
    branch: string,
    options?: { discardLocalChanges?: boolean },
  ) => Promise<CheckoutGitBranchResult>;
  mergeWorktreeToMain: () => Promise<boolean>;
  pushGitBranch: () => Promise<boolean>;
  continueAssistantCompletion: (messageId: number) => Promise<boolean>;
  openSession: (sessionId: string) => Promise<boolean>;
  navigationDoodleVariant: DoodleVariantId | null;
  beginSplitPaneSession: (
    paneId: string,
    options?: { deferSnapshot?: boolean },
  ) => Promise<BeginSplitPaneSessionResponse>;
  beginSideChatPaneSession: (paneId: string) => Promise<BeginSideChatPaneSessionResponse>;
  forkSessionIntoSideChat: (request: ForkSessionIntoSideChatRequest) => Promise<boolean>;
  setVisiblePaneSessions: (sessionIds: string[]) => Promise<void>;
  syncSplitPaneSessions: (sessionIds: string[], focusSessionId?: string) => Promise<void>;
  focusPaneSession: (sessionId: string) => Promise<void>;
  closeSplitPaneSession: (sessionId: string) => Promise<void>;
  deleteSession: (sessionId: string) => Promise<void>;
  renameSession: (sessionId: string, displayName: string) => Promise<void>;
  setSessionPinned: (sessionId: string, pinned: boolean) => Promise<void>;
  removeWorkspace: (workspacePath: string) => Promise<void>;
  listWorkspaceFileReferenceSuggestions: (
    request: QueryWorkspaceFileReferenceSuggestionsRequest,
  ) => Promise<WorkspaceFileReferenceSuggestionsResponse>;
  primeWorkspaceFileReferenceIndex: () => Promise<void>;
  getWorkspaceFileReferenceIndex: () => Promise<WorkspaceFileReferenceIndexSnapshot>;
  listWorkspaceExplorerChildren: (relativePath: string) => Promise<WorkspaceExplorerListResult>;
  readGitWorkingTree: () => Promise<GitWorkingTreeSnapshot>;
  readGitHistory: (request?: ReadGitHistoryRequest) => Promise<GitHistorySnapshot>;
  readGitCommitMessage: (request: ReadGitCommitMessageRequest) => Promise<GitCommitMessageSnapshot>;
  readWorkspaceTextFile: (
    relativePath: string,
    options?: ReadWorkspaceTextFileOptions,
  ) => Promise<WorkspaceReadTextFileResult>;
  searchWorkspaceContent: (
    request: WorkspaceContentSearchRequest,
  ) => Promise<WorkspaceContentSearchResult>;
  writeWorkspaceTextFile: (request: WriteWorkspaceTextFileRequest) => Promise<void>;
  readHostTextFile: (absolutePath: string) => Promise<WorkspaceReadTextFileResult>;
  writeHostTextFile: (request: WriteHostTextFileRequest) => Promise<void>;
  statHostTextFile: (absolutePath: string) => Promise<HostTextFileStatResult>;
  resetSession: (options?: { composerSeed?: string }) => Promise<boolean>;
  rewindAndSubmitMessage: (request: RewindAndSubmitMessageRequest) => Promise<boolean>;
  forkSession: (request: ForkSessionRequest) => Promise<boolean>;
  reorderQueuedUserTurn: (queueId: string) => Promise<boolean>;
  sendQueuedUserTurnNow: (queueId: string) => Promise<boolean>;
  removeQueuedUserTurn: (queueId: string) => Promise<boolean>;
  saveSettingsPatch: (patch: Partial<SettingsFormState>) => Promise<boolean>;
  revokeRemoteControlDevice: (deviceId: string) => Promise<void>;
  pairRemoteControl: (request: {
    name?: string;
    origin: string;
    output?: "svg" | "terminal";
  }) => Promise<RemoteControlEnrollment>;
  approveRemoteControlPairing: (pairingId: string) => Promise<RemoteControlState>;
  rejectRemoteControlPairing: (pairingId: string) => Promise<RemoteControlEnrollment>;
  cancelRemoteControlPairing: (pairingId: string) => Promise<void>;
  sendMessage: (request?: SubmitUserTurnRequest) => Promise<boolean>;
  submitStartImplementing: () => Promise<boolean>;
  skipQuestions: (
    sessionId?: string,
    questionsSource?: DesktopSnapshot["conversation"]["pendingQuestions"] | null,
  ) => Promise<void>;
  submitApproval: (
    decision: DesktopApprovalDecision,
    sessionId?: string,
    requestId?: string,
  ) => Promise<void>;
  replyWorkspaceCapabilityTrust: (decision: WorkspaceCapabilityTrustDecision) => Promise<void>;
  resolveExtensionUi: (requestId: string, result: unknown) => Promise<void>;
  requestExtensionUiGrant:
    | ((request: RequestExtensionUiGrantRequest) => Promise<RequestExtensionUiGrantResponse>)
    | undefined;
  replyExtensionHostRequest: (request: ReplyExtensionHostRequest) => Promise<void>;
  getWorkspaceToolTabs: () => Promise<DesktopWorkspaceToolsSnapshot>;
  syncWorkspaceToolTabs: (request: {
    expectedRevision: number;
    tabs: DesktopWorkspaceToolTab[];
    activeTabId: string;
  }) => Promise<DesktopWorkspaceToolsSnapshot>;
  subscribeWorkspaceToolTabsUpdates: (
    callback: (snapshot: DesktopWorkspaceToolsSnapshot) => void,
  ) => () => void;
  invokeExtensionTabRequest: (request: {
    extensionId: string;
    contributionId: string;
    instanceId: string;
    method: string;
    params?: unknown;
  }) => Promise<unknown>;
  invokeExtensionViewRequest: (request: DesktopExtensionViewRequest) => Promise<unknown>;
  openExtensionLink: (request: DesktopExtensionOpenLinkRequest) => Promise<boolean>;
  setExtensionTabChrome: (request: {
    extensionId: string;
    instanceId: string;
    patch: DesktopExtensionTabChromePatch;
  }) => Promise<void>;
  subscribeExtensionTabEvents: (callback: (event: DesktopExtensionTabEvent) => void) => () => void;
  invokeExtensionWebView: (request: DesktopExtensionWebViewRequest) => Promise<unknown>;
  subscribeExtensionWebViewEvents: (
    callback: (event: DesktopExtensionWebViewEvent) => void,
  ) => () => void;
  submitQuestions: (
    sessionId?: string,
    questionsSource?: DesktopSnapshot["conversation"]["pendingQuestions"] | null,
    draftsSource?: Record<string, QuestionDraft>,
  ) => Promise<void>;
}
