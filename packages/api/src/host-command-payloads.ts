import type { ApprovalLevel } from "./approval-level.js";
import type { WorkLocationKind } from "./work-location.js";

import type {
  AddMcpServerRequest,
  AddModelRequest,
  AddProviderModelsRequest,
  BootstrapRequest,
  CheckoutGitBranchRequest,
  CommitChangesRequest,
  CreateRuleRequest,
  CreateSkillRequest,
  DeleteExtensionRequest,
  DeleteMcpServerRequest,
  DeleteHookEntryRequest,
  DeleteRuleRequest,
  DeleteSkillRequest,
  DesktopCreateAutomationRequest,
  DesktopUpdateAutomationRequest,
  AddMarketplaceSourceRequest,
  ImportExtensionRequest,
  InstallBuiltInExtensionRequest,
  InstallMarketplaceExtensionRequest,
  RemoveMarketplaceSourceRequest,
  UpdateExtensionRequest,
  PreviewModelsRequest,
  DisconnectProviderRequest,
  QueryWorkspaceFileReferenceSuggestionsRequest,
  RecordCodeCompletionFileStateRequest,
  RequestCodeCompletionRequest,
  ReadGitHistoryRequest,
  ReadGitCommitMessageRequest,
  RememberWorkspaceRequest,
  ForgetWorkspaceRequest,
  RemoveModelRequest,
  QueuedUserTurnRequest,
  RewindAndSubmitMessageRequest,
  ReplyPendingApprovalRequest,
  ReplyPendingQuestionsRequest,
  ReplyWorkspaceCapabilityTrustRequest,
  ForkSessionRequest,
  InvokeExtensionActionRequest,
  SaveHookEntryRequest,
  SetExtensionEnabledRequest,
  SubmitGitChipRequest,
  SubmitSkillSlashRequest,
  SubmitUserTurnRequest,
  BeginSplitPaneSessionRequest,
  ForkSessionIntoSideChatRequest,
  BeginSideChatPaneSessionRequest,
  SetVisiblePaneSessionsRequest,
  SyncSplitPaneSessionsRequest,
  CloseSplitPaneSessionRequest,
  FocusPaneSessionRequest,
  SwitchPaneWorkspaceRequest,
  SwitchPaneModelRequest,
  SetPanePendingGitBranchRequest,
  SetPaneWorkLocationRequest,
  CheckoutPaneGitBranchRequest,
  UpdateConfigRequest,
  UpdateExtensionSettingsRequest,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
} from "./types.js";

export type CommandPayloads = {
  bootstrap: { request?: BootstrapRequest };
  rememberWorkspaceRoot: { request: RememberWorkspaceRequest };
  forgetWorkspace: { request: ForgetWorkspaceRequest };
  commitChanges: { request: CommitChangesRequest };
  updateConfig: { request: UpdateConfigRequest };
  setLoopEnabled: { enabled: boolean };
  setApprovalLevel: { approvalLevel: ApprovalLevel };
  setPendingGitBranch: { branch: string };
  setWorkLocation: { workLocation: WorkLocationKind };
  checkoutGitBranch: CheckoutGitBranchRequest;
  mergeWorktreeToMain: undefined;
  pushGitBranch: undefined;
  refreshGitSnapshot: undefined;
  readGitWorkingTree: undefined;
  readGitHistory: { request?: ReadGitHistoryRequest };
  readGitCommitMessage: { request: ReadGitCommitMessageRequest };

  addModel: { request: AddModelRequest };
  addProviderModels: { request: AddProviderModelsRequest };
  previewModels: { request: PreviewModelsRequest };
  removeModel: { request: RemoveModelRequest };
  disconnectProvider: { request: DisconnectProviderRequest };
  beginChatGptOAuth: { request?: import("./types.js").BeginChatGptOAuthRequest };
  completeChatGptOAuth: { request: import("./types.js").CompleteChatGptOAuthRequest };
  cancelChatGptOAuth: { request: import("./types.js").CancelChatGptOAuthRequest };
  providerListCatalog: { request?: import("./provider-types.js").ProviderListCatalogRequest };
  providerListInstances: { request?: import("./provider-types.js").ProviderListInstancesRequest };
  providerConnect: { request: import("./provider-types.js").ProviderConnectRequest };
  providerUpdateInstance: { request: import("./provider-types.js").ProviderUpdateInstanceRequest };
  providerDisconnect: { request: import("./provider-types.js").ProviderDisconnectRequest };
  providerTestConnection: { request: import("./provider-types.js").ProviderTestConnectionRequest };
  providerModelsList: { request: import("./provider-types.js").ProviderModelsListRequest };
  providerModelsRefresh: { request: import("./provider-types.js").ProviderModelsRefreshRequest };
  providerModelsAdd: { request: import("./provider-types.js").ProviderModelsAddRequest };
  providerModelsRemove: { request: import("./provider-types.js").ProviderModelsRemoveRequest };
  providerModelsUpdate: { request: import("./provider-types.js").ProviderModelsUpdateRequest };
  providerAuthBegin: { request: import("./provider-types.js").ProviderAuthBeginRequest };
  providerAuthPoll: { request: import("./provider-types.js").ProviderAuthPollRequest };
  providerAuthCancel: { request: import("./provider-types.js").ProviderAuthCancelRequest };
  providerMediaGenerateImage: {
    request: import("./provider-types.js").ProviderMediaGenerateImageRequest;
  };
  providerMediaGenerateVideo: {
    request: import("./provider-types.js").ProviderMediaGenerateVideoRequest;
  };
  providerCodeCompletionRequest: {
    request: import("./provider-types.js").ProviderCodeCompletionRpcRequest;
  };
  providerWorktreeGenerateNames: {
    request: import("./provider-types.js").ProviderWorktreeGenerateNamesRequest;
  };
  providerMigrate: { request?: import("./provider-types.js").ProviderMigrateRequest };
  openExternalUrl: { request: import("./types.js").OpenExternalUrlRequest };
  fetchLinkPreview: { request: import("./types.js").LinkPreviewRequest };
  addMcpServer: { request: AddMcpServerRequest };
  deleteMcpServer: { request: DeleteMcpServerRequest };
  saveHookEntry: { request: SaveHookEntryRequest };
  deleteHookEntry: { request: DeleteHookEntryRequest };
  inspectMcpServer: { name: string };
  mcpAppReadResource: { request: import("./types.js").McpAppReadResourceRequest };
  mcpAppCallTool: { request: import("./types.js").McpAppCallToolRequest };
  mcpAppUpdateModelContext: { request: import("./types.js").McpAppUpdateModelContextRequest };
  importExtension: { request: ImportExtensionRequest };
  installBuiltInExtension: { request: InstallBuiltInExtensionRequest };
  addMarketplaceSource: { request: AddMarketplaceSourceRequest };
  removeMarketplaceSource: { request: RemoveMarketplaceSourceRequest };
  installMarketplaceExtension: { request: InstallMarketplaceExtensionRequest };
  updateExtension: { request: UpdateExtensionRequest };
  deleteExtension: { request: DeleteExtensionRequest };
  setExtensionEnabled: { request: SetExtensionEnabledRequest };
  invokeExtensionAction: { request: InvokeExtensionActionRequest };
  updateExtensionSettings: { request: UpdateExtensionSettingsRequest };
  createRule: { request: CreateRuleRequest };
  createSkill: { request: CreateSkillRequest };
  deleteRule: { request: DeleteRuleRequest };
  deleteSkill: { request: DeleteSkillRequest };
  submitSkillSlash: { request: SubmitSkillSlashRequest };
  submitGitChip: { request: SubmitGitChipRequest };
  submitStartImplementing: undefined;
  exportSession: undefined;
  compactHistory: undefined;
  submitUserTurn: SubmitUserTurnRequest;
  abortConversation: import("./types.js").AbortConversationRequest | undefined;
  abortShell: { toolCallId: string };
  moveToBackground: { toolCallId: string };
  continueAssistantCompletion: { messageId: number };
  poll: { sessionId?: string } | undefined;
  listDreamsOverview: undefined;
  resolveAutomationTriggerMenu: {
    request: import("./types.js").ResolveAutomationTriggerMenuRequest;
  };
  cancelAutomationTriggerMenu: { request: import("./types.js").CancelAutomationTriggerMenuRequest };
  validateAutomationTrigger: { request: import("./types.js").ValidateAutomationTriggerRequest };
  listAutomations: undefined;
  getAutomation: { automationId: string };
  createAutomation: { request: DesktopCreateAutomationRequest };
  updateAutomation: { automationId: string; patch: DesktopUpdateAutomationRequest };
  deleteAutomation: { automationId: string };
  setAutomationEnabled: { automationId: string; enabled: boolean };
  listTaskMenuItems: undefined;
  resolveTaskForRun: { key: string };
  resolveTaskByLabel: { label: string };
  consumeFolderOpenTaskTriggers: undefined;
  replyPendingApproval: { request: ReplyPendingApprovalRequest };
  replyPendingQuestions: { request: ReplyPendingQuestionsRequest };
  replyWorkspaceCapabilityTrust: { request: ReplyWorkspaceCapabilityTrustRequest };
  resolveExtensionUi: { request: import("./types.js").ResolveExtensionUiRequest };
  resolveExtensionUiAsset: { request: import("./types.js").ResolveExtensionUiAssetRequest };
  replyExtensionHostRequest: { request: import("./types.js").ReplyExtensionHostRequest };
  getWorkspaceToolTabs: { windowId: string };
  syncWorkspaceToolTabs: {
    windowId: string;
    expectedRevision: number;
    tabs: import("./types.js").DesktopWorkspaceToolTab[];
    activeTabId: string;
  };
  invokeExtensionViewRequest: import("./types.js").DesktopExtensionViewRequest & {
    windowId: string;
  };
  openExtensionLink: import("./types.js").DesktopExtensionOpenLinkRequest & { windowId: string };
  invokeExtensionTabRequest: {
    windowId: string;
    extensionId: string;
    contributionId: string;
    instanceId: string;
    method: string;
    params?: unknown;
  };
  setExtensionTabChrome: {
    windowId: string;
    extensionId: string;
    instanceId: string;
    patch: import("./types.js").DesktopExtensionTabChromePatch;
  };
  resetSession:
    | { activate?: boolean; clientHost?: import("./types.js").DesktopClientHost }
    | undefined;
  listSessions: undefined;
  openSession: {
    sessionId: string;
    activate?: boolean;
    clientHost?: import("./types.js").DesktopClientHost;
  };
  beginSplitPaneSession: { request: BeginSplitPaneSessionRequest };
  beginSideChatPaneSession: { request: BeginSideChatPaneSessionRequest };
  forkSessionIntoSideChat: { request: ForkSessionIntoSideChatRequest };
  setVisiblePaneSessions: { request: SetVisiblePaneSessionsRequest };
  syncSplitPaneSessions: { request: SyncSplitPaneSessionsRequest };
  focusPaneSession: { request: FocusPaneSessionRequest };
  closeSplitPaneSession: { request: CloseSplitPaneSessionRequest };
  switchPaneWorkspace: { request: SwitchPaneWorkspaceRequest };
  switchPaneModel: { request: SwitchPaneModelRequest };
  setPanePendingGitBranch: { request: SetPanePendingGitBranchRequest };
  setPaneWorkLocation: { request: SetPaneWorkLocationRequest };
  checkoutPaneGitBranch: { request: CheckoutPaneGitBranchRequest };
  deleteSession: { sessionId: string };
  renameSession: { sessionId: string; displayName: string };
  setSessionPinned: { sessionId: string; pinned: boolean };
  listWorkspaceFileReferenceSuggestions: { request: QueryWorkspaceFileReferenceSuggestionsRequest };
  requestCodeCompletion: { request: RequestCodeCompletionRequest };
  abortCodeCompletion: undefined;
  recordCodeCompletionFileState: { request: RecordCodeCompletionFileStateRequest };
  resetCodeCompletionJournal: undefined;
  primeWorkspaceFileReferenceIndex: undefined;
  getWorkspaceFileReferenceIndex: undefined;
  listWorkspaceExplorerChildren: { relativePath: string };
  readWorkspaceTextFile: { relativePath: string; optional?: boolean };
  searchWorkspaceContent: { request: import("./types.js").WorkspaceContentSearchRequest };
  writeWorkspaceTextFile: { request: WriteWorkspaceTextFileRequest };
  revealWorkspaceEntry: { relativePath: string; workspaceRoot?: string };
  openPathInDefaultApp: { absolutePath: string };
  renameWorkspaceEntry: { relativePath: string; newName: string };
  createWorkspaceEntry: {
    parentDirectoryRel: string;
    name: string;
    kind: "file" | "dir";
  };
  moveWorkspaceEntry: { relativePath: string; targetDirectoryRel: string };
  trashWorkspaceEntry: { relativePath: string };
  forceDeleteWorkspaceEntry: { relativePath: string };
  readHostTextFile: { absolutePath: string };
  writeHostTextFile: { request: WriteHostTextFileRequest };
  statHostTextFile: { absolutePath: string };
  classifyLocalFileComposerRoute: { absolutePath: string };
  rewindAndSubmitMessage: { request: RewindAndSubmitMessageRequest };
  forkSession: { request: ForkSessionRequest };
  reorderQueuedUserTurn: { request: QueuedUserTurnRequest };
  sendQueuedUserTurnNow: { request: QueuedUserTurnRequest };
  removeQueuedUserTurn: { request: QueuedUserTurnRequest };
  setSubagentViewerTarget: { parentToolCallId: string | null };
};
