/** Browser-safe Electron preload bridge contract shared across Desktop and Web renderers. */

import type { DesktopAutomationTrigger } from "./lib/automation-trigger.js";
import type { TranslucencyPreference } from "./lib/translucency.js";
import type {
  AbortConversationRequest,
  AddMarketplaceSourceRequest,
  AddMcpServerRequest,
  ApprovalLevel,
  BeginSideChatPaneSessionRequest,
  BeginSideChatPaneSessionResponse,
  BeginSplitPaneSessionRequest,
  BeginSplitPaneSessionResponse,
  BootstrapRequest,
  CancelAutomationTriggerMenuRequest,
  CheckoutGitBranchRequest,
  CheckoutPaneGitBranchRequest,
  CloseSplitPaneSessionRequest,
  CodeCompletionResponse,
  CommitChangesRequest,
  CreateRuleRequest,
  CreateSkillRequest,
  DeleteExtensionRequest,
  DeleteHookEntryRequest,
  DeleteMcpServerRequest,
  DeleteRuleRequest,
  DeleteSkillRequest,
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
  DesktopLiveUpdate,
  DesktopMcpServerInspection,
  DesktopResolveTaskForRunResult,
  DesktopSnapshot,
  DesktopTaskMenuItem,
  DesktopUpdateAutomationRequest,
  DesktopWorkspaceToolsSnapshot,
  DesktopWorkspaceToolTab,
  FocusPaneSessionRequest,
  ForgetWorkspaceRequest,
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
  MarketplaceInstallCommandResult,
  MarketplaceSourceCommandResult,
  MarketplaceUpdateCommandResult,
  McpAppCallToolRequest,
  McpAppCallToolResponse,
  McpAppReadResourceRequest,
  McpAppReadResourceResponse,
  McpAppUpdateModelContextRequest,
  OpenExternalUrlRequest,
  PollRequest,
  ProviderAuthBeginRequest,
  ProviderAuthBeginResponse,
  ProviderAuthCancelRequest,
  ProviderAuthCancelResponse,
  ProviderAuthPollRequest,
  ProviderAuthPollResponse,
  ProviderConnectRequest,
  ProviderConnectResponse,
  ProviderDisconnectRequest,
  ProviderDisconnectResponse,
  ProviderListCatalogRequest,
  ProviderListCatalogResponse,
  ProviderListInstancesRequest,
  ProviderListInstancesResponse,
  ProviderManualModelsAddRequest,
  ProviderManualModelsAddResponse,
  ProviderManualModelsRemoveRequest,
  ProviderManualModelsRemoveResponse,
  ProviderModelsRefreshRequest,
  ProviderModelsRefreshResponse,
  ProviderModelsUpdatePreferencesRequest,
  ProviderModelsUpdatePreferencesResponse,
  QueryWorkspaceFileReferenceSuggestionsRequest,
  QueuedUserTurnRequest,
  ReadGitCommitMessageRequest,
  ReadGitHistoryRequest,
  ReadWorkspaceTextFileOptions,
  RecordCodeCompletionFileStateRequest,
  RememberWorkspaceRequest,
  RemoveMarketplaceSourceRequest,
  ReplyPendingApprovalRequest,
  ReplyPendingQuestionsRequest,
  ReplyWorkspaceCapabilityTrustRequest,
  RequestCodeCompletionRequest,
  ResolveAutomationTriggerMenuRequest,
  ResolveExtensionUiRequest,
  RewindAndSubmitMessageRequest,
  SaveHookEntryRequest,
  SessionListItem,
  SetExtensionEnabledRequest,
  SetPanePendingGitBranchRequest,
  SetPaneWorkLocationRequest,
  SetVisiblePaneSessionsRequest,
  SubmitGitChipRequest,
  SubmitUserTurnRequest,
  SwitchPaneModelRequest,
  SwitchPaneWorkspaceRequest,
  SyncLocaleRequest,
  SyncSplitPaneSessionsRequest,
  UpdateConfigRequest,
  UpdateExtensionRequest,
  UpdateExtensionSettingsRequest,
  ValidateAutomationTriggerRequest,
  WorkLocationKind,
  WorkspaceContentSearchRequest,
  WorkspaceContentSearchResult,
  WorkspaceExplorerListResult,
  WorkspaceFileReferenceIndexSnapshot,
  WorkspaceFileReferenceSuggestionsResponse,
  WorkspaceReadTextFileResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
} from "./types.js";

/** Browser-safe operating system platform identifiers matching Node's `process.platform`. */
export type DesktopPlatform =
  | "aix"
  | "android"
  | "darwin"
  | "freebsd"
  | "haiku"
  | "linux"
  | "openbsd"
  | "sunos"
  | "win32"
  | "cygwin"
  | "netbsd";

export type EditCommand = "undo" | "redo" | "cut" | "copy" | "paste" | "selectAll";

export type EditPasteTarget = "none" | "text" | "rich";

export type ClipboardContentKinds = {
  hasText: boolean;
  hasImage: boolean;
  hasFile: boolean;
};

export type EditCommandState = {
  canUndo: boolean;
  canRedo: boolean;
  canCut: boolean;
  canCopy: boolean;
  canPaste: boolean;
  canSelectAll: boolean;
  canDictate: boolean;
  pasteTarget: EditPasteTarget;
};

export const DISABLED_EDIT_COMMAND_STATE: EditCommandState = {
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canSelectAll: false,
  canDictate: false,
  pasteTarget: "none",
};

export const EDIT_MENU_ITEM_IDS = {
  undo: "edit-undo",
  redo: "edit-redo",
  cut: "edit-cut",
  copy: "edit-copy",
  paste: "edit-paste",
  selectAll: "edit-select-all",
} as const;

export function canPasteForTarget(
  pasteTarget: EditPasteTarget,
  clipboard: ClipboardContentKinds,
): boolean {
  if (pasteTarget === "none") {
    return false;
  }
  if (pasteTarget === "rich") {
    return clipboard.hasText || clipboard.hasImage || clipboard.hasFile;
  }
  return clipboard.hasText;
}

function isBooleanFlag(value: unknown): value is boolean {
  return value === true || value === false;
}

function isEditPasteTarget(value: unknown): value is EditPasteTarget {
  return value === "none" || value === "text" || value === "rich";
}

export function parseEditCommandState(value: unknown): EditCommandState | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const record = value as Record<string, unknown>;
  if (
    !isBooleanFlag(record.canUndo) ||
    !isBooleanFlag(record.canRedo) ||
    !isBooleanFlag(record.canCut) ||
    !isBooleanFlag(record.canCopy) ||
    !isBooleanFlag(record.canPaste) ||
    !isBooleanFlag(record.canSelectAll) ||
    !isBooleanFlag(record.canDictate) ||
    !isEditPasteTarget(record.pasteTarget)
  ) {
    return null;
  }
  return {
    canUndo: record.canUndo,
    canRedo: record.canRedo,
    canCut: record.canCut,
    canCopy: record.canCopy,
    canPaste: record.canPaste,
    canSelectAll: record.canSelectAll,
    canDictate: record.canDictate,
    pasteTarget: record.pasteTarget,
  };
}

/**
 * Native Electron window, clipboard, PTY, edit-menu, and shell lifecycle capabilities.
 * Exposed through `HostApi.shell` (and `getElectronShellBridge()` for pre-mount boot reads)
 * so renderer code never reaches for `window.spiritDesktop` directly.
 */
export interface DesktopShellBridge {
  platform: DesktopPlatform;
  /** Reports an uncaught renderer error/rejection for the crash page log (fire-and-forget). */
  reportRendererError(report: {
    kind: "error" | "unhandledrejection";
    message: string;
    stack?: string;
    fatal?: boolean;
  }): void;
  /** Synchronously reads on-disk `translucency` (`off` / `sidebar` / `all`); aligns with the Electron window material before the first snapshot is ready. */
  readTranslucency(): TranslucencyPreference;
  /** Synchronously reads on-disk `onboardingCompleted`; used to skip LaunchSplash on first-run OOBE before the snapshot is ready. */
  readOnboardingCompleted(): boolean;
  /** Synchronously reads the OS dark preference tracked by the main process; matchMedia misreports while themeSource is overridden, so this is authoritative. */
  readOsPrefersDark(): boolean;
  /** Synchronously flushes Chromium DOM storage (localStorage) to disk after persist-intent writes. */
  flushRendererStorage(): void;
  listSystemFonts(): Promise<string[]>;
  /** Resolves to the true dark value from the main process perspective after themeSource takes effect (may differ from the requested value for system). */
  syncWindowFrame(request: {
    dark: boolean;
    nativeTheme: "system" | "light" | "dark";
    translucency?: boolean;
  }): Promise<boolean>;
  /** First-launch LaunchSplash has painted and is ready; tells the main process to reveal the window. */
  notifyLaunchSplashReady(): void;
  /** macOS: syncs the native traffic-light position after UI scaling so it stays aligned with the toggle button. */
  syncTrafficLightPosition(position: { x: number; y: number }): Promise<void>;
  /** Applies the UI layout zoom synchronously (webFrame) and persists it for the next launch. */
  setUiLayoutScale(scale: number): void;
  executeWindowAction(action: string): Promise<void>;
  ptyCreate(request: {
    cwd: string;
    cols: number;
    rows: number;
    file?: string;
    args?: string[];
    env?: Record<string, string>;
  }): Promise<{ ok: true; id: string; shellDisplayName: string } | { ok: false; error: string }>;
  ptyWrite(id: string, data: string): void;
  ptyResize(id: string, cols: number, rows: number): void;
  ptyKill(id: string): Promise<void>;
  openSystemTerminal(cwd: string): Promise<void>;
  openUrl(url: string): Promise<void>;
  openEmailComposer(email: string): Promise<void>;
  subscribeOpenUrl(callback: (url: string) => void): () => void;
  ptySubscribe(callbacks: {
    onData: (payload: { id: string; data: string }) => void;
    onExit: (payload: { id: string; exitCode: number; signal?: number }) => void;
    onProcessTitle?: (payload: { id: string; title: string }) => void;
  }): () => void;
  ingestBrowserElementScreenshot(base64: string): Promise<string | null>;
  readClipboardText(): string;
  writeClipboardText(text: string): void;
  readClipboardContentKinds(): { hasText: boolean; hasImage: boolean; hasFile: boolean };
  readClipboardFilePaths(): string[];
  pasteIntoFocusedContent(): void;
  getWindowFullScreen(): Promise<boolean>;
  subscribeWindowFullScreen(callback: (fullScreen: boolean) => void): () => void;
  subscribeNotifyRefresh(callback: () => void): () => void;
  subscribeAutomationNotification(
    callback: (payload: { automationId: string }) => void,
  ): () => void;
  subscribeNewSession(callback: () => void): () => void;
  subscribeOpenSettings(callback: () => void): () => void;
  subscribeUiLayoutZoom(callback: (action: "in" | "out" | "reset") => void): () => void;
  syncEditCommandState(state: EditCommandState): void;
  subscribeEditCommand(callback: (command: EditCommand) => void): () => void;
  subscribeEditCommandStateRequest(callback: () => void): () => void;
}

export interface SpiritDesktopApi extends DesktopShellBridge {
  bootstrap(request?: BootstrapRequest): Promise<DesktopSnapshot>;
  rememberWorkspaceRoot(request: RememberWorkspaceRequest): Promise<DesktopSnapshot>;
  forgetWorkspace(request: ForgetWorkspaceRequest): Promise<DesktopSnapshot>;
  commitChanges(request: CommitChangesRequest): Promise<DesktopSnapshot>;
  updateConfig(request: UpdateConfigRequest): Promise<DesktopSnapshot>;
  remoteControlInvoke<T = unknown>(method: string, params: unknown): Promise<T>;
  providerListCatalog(request?: ProviderListCatalogRequest): Promise<ProviderListCatalogResponse>;
  providerListInstances(
    request?: ProviderListInstancesRequest,
  ): Promise<ProviderListInstancesResponse>;
  providerConnect(request: ProviderConnectRequest): Promise<ProviderConnectResponse>;
  providerDisconnect(request: ProviderDisconnectRequest): Promise<ProviderDisconnectResponse>;
  providerModelsRefresh(
    request: ProviderModelsRefreshRequest,
  ): Promise<ProviderModelsRefreshResponse>;
  providerManualModelsAdd(
    request: ProviderManualModelsAddRequest,
  ): Promise<ProviderManualModelsAddResponse>;
  providerManualModelsRemove(
    request: ProviderManualModelsRemoveRequest,
  ): Promise<ProviderManualModelsRemoveResponse>;
  providerModelsUpdatePreferences(
    request: ProviderModelsUpdatePreferencesRequest,
  ): Promise<ProviderModelsUpdatePreferencesResponse>;
  providerAuthBegin(request: ProviderAuthBeginRequest): Promise<ProviderAuthBeginResponse>;
  providerAuthPoll(request: ProviderAuthPollRequest): Promise<ProviderAuthPollResponse>;
  providerAuthCancel(request: ProviderAuthCancelRequest): Promise<ProviderAuthCancelResponse>;
  openExternalUrl(request: OpenExternalUrlRequest): Promise<void>;
  fetchLinkPreview(request: LinkPreviewRequest): Promise<LinkPreviewDocument>;
  addMcpServer(request: AddMcpServerRequest): Promise<DesktopSnapshot>;
  deleteMcpServer(request: DeleteMcpServerRequest): Promise<DesktopSnapshot>;
  saveHookEntry(request: SaveHookEntryRequest): Promise<DesktopSnapshot>;
  deleteHookEntry(request: DeleteHookEntryRequest): Promise<DesktopSnapshot>;
  inspectMcpServer(name: string): Promise<DesktopMcpServerInspection>;
  mcpAppReadResource(request: McpAppReadResourceRequest): Promise<McpAppReadResourceResponse>;
  mcpAppCallTool(request: McpAppCallToolRequest): Promise<McpAppCallToolResponse>;
  mcpAppUpdateModelContext(request: McpAppUpdateModelContextRequest): Promise<{ ok: true }>;
  importExtension(request: ImportExtensionRequest): Promise<DesktopSnapshot>;
  installBuiltInExtension(request: InstallBuiltInExtensionRequest): Promise<DesktopSnapshot>;
  addMarketplaceSource(
    request: AddMarketplaceSourceRequest,
  ): Promise<MarketplaceSourceCommandResult>;
  removeMarketplaceSource(request: RemoveMarketplaceSourceRequest): Promise<DesktopSnapshot>;
  installMarketplaceExtension(
    request: InstallMarketplaceExtensionRequest,
  ): Promise<MarketplaceInstallCommandResult>;
  updateExtension(request: UpdateExtensionRequest): Promise<MarketplaceUpdateCommandResult>;
  deleteExtension(request: DeleteExtensionRequest): Promise<DesktopSnapshot>;
  setExtensionEnabled(request: SetExtensionEnabledRequest): Promise<DesktopSnapshot>;
  invokeExtensionAction(request: InvokeExtensionActionRequest): Promise<unknown>;
  updateExtensionSettings(request: UpdateExtensionSettingsRequest): Promise<DesktopSnapshot>;
  createRule(request: CreateRuleRequest): Promise<DesktopSnapshot>;
  createSkill(request: CreateSkillRequest): Promise<DesktopSnapshot>;
  deleteRule(request: DeleteRuleRequest): Promise<DesktopSnapshot>;
  deleteSkill(request: DeleteSkillRequest): Promise<DesktopSnapshot>;
  submitGitChip(request: SubmitGitChipRequest): Promise<DesktopSnapshot>;
  submitStartImplementing(): Promise<DesktopSnapshot>;
  exportSession(request?: { sessionId?: string }): Promise<DesktopSnapshot>;
  compactHistory(request?: { sessionId?: string }): Promise<DesktopSnapshot>;
  submitUserTurn(request: SubmitUserTurnRequest): Promise<DesktopSnapshot>;
  setLoopEnabled(enabled: boolean, sessionId?: string): Promise<DesktopSnapshot>;
  setApprovalLevel(approvalLevel: ApprovalLevel, sessionId?: string): Promise<DesktopSnapshot>;
  setPendingGitBranch(branch: string): Promise<DesktopSnapshot>;
  setWorkLocation(workLocation: WorkLocationKind): Promise<DesktopSnapshot>;
  checkoutGitBranch(request: CheckoutGitBranchRequest): Promise<DesktopSnapshot>;
  mergeWorktreeToMain(): Promise<DesktopSnapshot>;
  pushGitBranch(): Promise<DesktopSnapshot>;
  refreshGitSnapshot(): Promise<DesktopSnapshot | null>;
  abortConversation(request?: AbortConversationRequest): Promise<DesktopSnapshot>;
  abortShell(toolCallId: string): Promise<DesktopSnapshot>;
  moveToBackground(toolCallId: string): Promise<DesktopSnapshot>;
  continueAssistantCompletion(messageId: number): Promise<DesktopSnapshot>;
  rewindAndSubmitMessage(request: RewindAndSubmitMessageRequest): Promise<DesktopSnapshot>;
  forkSession(request: ForkSessionRequest): Promise<DesktopSnapshot>;
  reorderQueuedUserTurn(request: QueuedUserTurnRequest): Promise<DesktopSnapshot>;
  sendQueuedUserTurnNow(request: QueuedUserTurnRequest): Promise<DesktopSnapshot>;
  removeQueuedUserTurn(request: QueuedUserTurnRequest): Promise<DesktopSnapshot>;
  poll(request?: PollRequest): Promise<DesktopSnapshot>;
  setSubagentViewerTarget(parentToolCallId: string | null): Promise<DesktopSnapshot>;
  listDreamsOverview(): Promise<DesktopDreamOverviewItem[]>;
  resolveAutomationTriggerMenu(
    request: ResolveAutomationTriggerMenuRequest,
  ): Promise<DesktopAutomationTriggerMenuPage>;
  cancelAutomationTriggerMenu(request: CancelAutomationTriggerMenuRequest): Promise<void>;
  validateAutomationTrigger(
    request: ValidateAutomationTriggerRequest,
  ): Promise<DesktopAutomationTrigger>;
  listAutomations(): Promise<DesktopAutomationListItem[]>;
  getAutomation(automationId: string): Promise<DesktopAutomationDetail | undefined>;
  createAutomation(request: DesktopCreateAutomationRequest): Promise<DesktopSnapshot>;
  updateAutomation(
    automationId: string,
    patch: DesktopUpdateAutomationRequest,
  ): Promise<DesktopSnapshot>;
  deleteAutomation(automationId: string): Promise<DesktopSnapshot>;
  setAutomationEnabled(automationId: string, enabled: boolean): Promise<DesktopSnapshot>;
  listTaskMenuItems(): Promise<DesktopTaskMenuItem[]>;
  resolveTaskForRun(key: string): Promise<DesktopResolveTaskForRunResult>;
  resolveTaskByLabel(label: string): Promise<DesktopResolveTaskForRunResult>;
  consumeFolderOpenTaskTriggers(): Promise<string[]>;
  tasksSubscribe(callback: (items: DesktopTaskMenuItem[]) => void): () => void;
  dreamSubscribe(callback: (update: DesktopLiveUpdate) => void): () => void;
  automationsSubscribe(callback: (snapshot: DesktopSnapshot) => void): () => void;
  replyPendingApproval(request: ReplyPendingApprovalRequest): Promise<DesktopSnapshot>;
  replyPendingQuestions(request: ReplyPendingQuestionsRequest): Promise<DesktopSnapshot>;
  replyWorkspaceCapabilityTrust(
    request: ReplyWorkspaceCapabilityTrustRequest,
  ): Promise<DesktopSnapshot>;
  resolveExtensionUi(request: ResolveExtensionUiRequest): Promise<DesktopSnapshot>;
  getWorkspaceToolTabs(): Promise<DesktopWorkspaceToolsSnapshot>;
  syncWorkspaceToolTabs(request: {
    expectedRevision: number;
    tabs: DesktopWorkspaceToolTab[];
    activeTabId: string;
  }): Promise<DesktopWorkspaceToolsSnapshot>;
  subscribeWorkspaceToolTabsUpdates(
    callback: (snapshot: DesktopWorkspaceToolsSnapshot) => void,
  ): () => void;
  invokeExtensionViewRequest(request: DesktopExtensionViewRequest): Promise<unknown>;
  openExtensionLink(request: DesktopExtensionOpenLinkRequest): Promise<boolean>;
  invokeExtensionTabRequest(request: {
    extensionId: string;
    contributionId: string;
    instanceId: string;
    method: string;
    params?: unknown;
  }): Promise<unknown>;
  setExtensionTabChrome(request: {
    extensionId: string;
    instanceId: string;
    patch: DesktopExtensionTabChromePatch;
  }): Promise<void>;
  subscribeExtensionTabEvents(callback: (event: DesktopExtensionTabEvent) => void): () => void;
  invokeExtensionWebView(request: DesktopExtensionWebViewRequest): Promise<unknown>;
  subscribeExtensionWebViewEvents(
    callback: (event: DesktopExtensionWebViewEvent) => void,
  ): () => void;
  openPathInDefaultApp(absolutePath: string): Promise<void>;
  resetSession(): Promise<DesktopSnapshot>;
  listSessions(): Promise<SessionListItem[]>;
  openSession(sessionId: string): Promise<DesktopSnapshot>;
  beginSplitPaneSession(
    request: BeginSplitPaneSessionRequest,
  ): Promise<BeginSplitPaneSessionResponse>;
  beginSideChatPaneSession(
    request: BeginSideChatPaneSessionRequest,
  ): Promise<BeginSideChatPaneSessionResponse>;
  forkSessionIntoSideChat(request: ForkSessionIntoSideChatRequest): Promise<DesktopSnapshot>;
  setVisiblePaneSessions(request: SetVisiblePaneSessionsRequest): Promise<DesktopSnapshot>;
  syncSplitPaneSessions(request: SyncSplitPaneSessionsRequest): Promise<DesktopSnapshot>;
  focusPaneSession(request: FocusPaneSessionRequest): Promise<DesktopSnapshot>;
  closeSplitPaneSession(request: CloseSplitPaneSessionRequest): Promise<DesktopSnapshot>;
  switchPaneWorkspace(request: SwitchPaneWorkspaceRequest): Promise<DesktopSnapshot>;
  switchPaneModel(request: SwitchPaneModelRequest): Promise<DesktopSnapshot>;
  setPanePendingGitBranch(request: SetPanePendingGitBranchRequest): Promise<DesktopSnapshot>;
  setPaneWorkLocation(request: SetPaneWorkLocationRequest): Promise<DesktopSnapshot>;
  checkoutPaneGitBranch(request: CheckoutPaneGitBranchRequest): Promise<DesktopSnapshot>;
  deleteSession(sessionId: string): Promise<DesktopSnapshot>;
  renameSession(sessionId: string, displayName: string): Promise<DesktopSnapshot>;
  setSessionPinned(sessionId: string, pinned: boolean): Promise<DesktopSnapshot>;
  listWorkspaceFileReferenceSuggestions(
    request: QueryWorkspaceFileReferenceSuggestionsRequest,
  ): Promise<WorkspaceFileReferenceSuggestionsResponse>;
  requestCodeCompletion(request: RequestCodeCompletionRequest): Promise<CodeCompletionResponse>;
  abortCodeCompletion(): Promise<void>;
  recordCodeCompletionFileState(request: RecordCodeCompletionFileStateRequest): Promise<void>;
  primeWorkspaceFileReferenceIndex(): Promise<void>;
  getWorkspaceFileReferenceIndex(): Promise<WorkspaceFileReferenceIndexSnapshot>;
  listWorkspaceExplorerChildren(relativePath: string): Promise<WorkspaceExplorerListResult>;
  readGitWorkingTree(): Promise<GitWorkingTreeSnapshot>;
  readGitHistory(request?: ReadGitHistoryRequest): Promise<GitHistorySnapshot>;
  readGitCommitMessage(request: ReadGitCommitMessageRequest): Promise<GitCommitMessageSnapshot>;
  readWorkspaceTextFile(
    relativePath: string,
    options?: ReadWorkspaceTextFileOptions,
  ): Promise<WorkspaceReadTextFileResult>;
  searchWorkspaceContent(
    request: WorkspaceContentSearchRequest,
  ): Promise<WorkspaceContentSearchResult>;
  writeWorkspaceTextFile(request: WriteWorkspaceTextFileRequest): Promise<void>;
  revealWorkspaceEntry(relativePath: string, workspaceRoot?: string): Promise<void>;
  renameWorkspaceEntry(relativePath: string, newName: string): Promise<{ relativePath: string }>;
  createWorkspaceEntry(
    parentDirectoryRel: string,
    name: string,
    kind: "file" | "dir",
  ): Promise<{ relativePath: string }>;
  moveWorkspaceEntry(
    relativePath: string,
    targetDirectoryRel: string,
  ): Promise<{ relativePath: string }>;
  trashWorkspaceEntry(relativePath: string): Promise<void>;
  forceDeleteWorkspaceEntry(relativePath: string): Promise<void>;
  readHostTextFile(absolutePath: string): Promise<WorkspaceReadTextFileResult>;
  writeHostTextFile(request: WriteHostTextFileRequest): Promise<void>;
  statHostTextFile(absolutePath: string): Promise<HostTextFileStatResult>;
  classifyLocalFileComposerRoute(absolutePath: string): Promise<LocalFileComposerRoute>;
  pickWorkspaceDirectory(): Promise<string | null>;
  pickLocalFile(): Promise<string[] | null>;
  getPathForDroppedFile(file: File): string;
  ingestClipboardImage(): Promise<string | null>;
  readLocalImagePreviewDataUrl(filePath: string): Promise<string | null>;
  readManagedImagePreviewDataUrl(reference: string): Promise<string | null>;
  readLocalVideoPreviewUrl(filePath: string): Promise<string | null>;
  readManagedVideoPreviewUrl(reference: string): Promise<string | null>;
  saveLocalImageAs(filePath: string): Promise<boolean>;
  syncLocale(request: SyncLocaleRequest): Promise<DesktopSnapshot>;
}
