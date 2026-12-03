/// <reference types="vite/client" />

import type {
  AddModelRequest,
  AddMcpServerRequest,
  AddProviderModelsRequest,
  AskQuestionsResult,
  BootstrapRequest,
  CommitChangesRequest,
  CreateSkillRequest,
  DeleteExtensionRequest,
  DeleteMcpServerRequest,
  DeleteHookEntryRequest,
  DesktopApprovalDecision,
  DesktopDreamOverviewItem,
  DeleteSkillRequest,
  DesktopMcpServerInspection,
  McpAppCallToolRequest,
  McpAppCallToolResponse,
  McpAppReadResourceRequest,
  McpAppReadResourceResponse,
  McpAppUpdateModelContextRequest,
  DesktopLiveUpdate,
  DesktopSnapshot,
  ImportExtensionRequest,
  AddMarketplaceSourceRequest,
  InstallBuiltInExtensionRequest,
  InstallMarketplaceExtensionRequest,
  RemoveMarketplaceSourceRequest,
  UpdateExtensionRequest,
  InvokeExtensionActionRequest,
  SaveHookEntryRequest,
  SetExtensionEnabledRequest,
  UpdateExtensionSettingsRequest,
  PreviewModelsRequest,
  PreviewModelsResponse,
  QueryWorkspaceFileReferenceSuggestionsRequest,
  RememberWorkspaceRequest,
  ForgetWorkspaceRequest,
  RewindAndSubmitMessageRequest,
  ForkSessionRequest,
  SubmitUserTurnRequest,
  SessionListItem,
  SubmitGitChipRequest,
  SubmitSkillSlashRequest,
  UpdateConfigRequest,
  WorkspaceExplorerListResult,
  WorkspaceFileReferenceSuggestionsResponse,
  WorkspaceReadTextFileResult,
  HostTextFileStatResult,
  WriteHostTextFileRequest,
  WriteWorkspaceTextFileRequest,
  ApprovalLevel,
  LocalFileComposerRoute,
  WorkLocationKind,
} from "./types";

declare global {
  interface SpiritDesktopApi {
    platform: NodeJS.Platform;
    /** Reports an uncaught renderer error/rejection for the crash page log (fire-and-forget). */
    reportRendererError(report: {
      kind: "error" | "unhandledrejection";
      message: string;
      stack?: string;
      fatal?: boolean;
    }): void;
    /** Synchronously reads on-disk `translucency` (`off` / `sidebar` / `all`); aligns with the Electron window material before the first snapshot is ready. */
    readTranslucency(): import("./lib/translucency").TranslucencyPreference;
    /** Synchronously reads on-disk `onboardingCompleted`; used to skip LaunchSplash on first-run OOBE before the snapshot is ready. */
    readOnboardingCompleted(): boolean;
    /** Synchronously reads the OS dark preference tracked by the main process; matchMedia misreports while themeSource is overridden, so this is authoritative. */
    readOsPrefersDark(): boolean;
    /** Synchronously flushes Chromium DOM storage (localStorage) to disk after persist-intent writes. */
    flushRendererStorage(): void;
    bootstrap(request?: BootstrapRequest): Promise<DesktopSnapshot>;
    rememberWorkspaceRoot(request: RememberWorkspaceRequest): Promise<DesktopSnapshot>;
    forgetWorkspace(request: ForgetWorkspaceRequest): Promise<DesktopSnapshot>;
    commitChanges(request: CommitChangesRequest): Promise<DesktopSnapshot>;
    updateConfig(request: UpdateConfigRequest): Promise<DesktopSnapshot>;
    remoteControlInvoke<T = unknown>(method: string, params: unknown): Promise<T>;
    addModel(request: AddModelRequest): Promise<DesktopSnapshot>;
    addProviderModels(request: AddProviderModelsRequest): Promise<DesktopSnapshot>;
    previewModels(request: PreviewModelsRequest): Promise<PreviewModelsResponse>;
    removeModel(name: string): Promise<DesktopSnapshot>;
    disconnectProvider(
      request: import("./types").DisconnectProviderRequest,
    ): Promise<DesktopSnapshot>;
    beginChatGptOAuth(
      request?: import("@spiritagent/api/types").BeginChatGptOAuthRequest,
    ): Promise<import("@spiritagent/api/types").BeginChatGptOAuthResponse>;
    completeChatGptOAuth(
      request: import("@spiritagent/api/types").CompleteChatGptOAuthRequest,
    ): Promise<import("@spiritagent/api/types").CompleteChatGptOAuthResponse>;
    cancelChatGptOAuth(
      request: import("@spiritagent/api/types").CancelChatGptOAuthRequest,
    ): Promise<{ ok: true }>;
    providerListCatalog(
      request?: import("@spiritagent/api/types").ProviderListCatalogRequest,
    ): Promise<import("@spiritagent/api/types").ProviderListCatalogResponse>;
    providerListInstances(
      request?: import("@spiritagent/api/types").ProviderListInstancesRequest,
    ): Promise<import("@spiritagent/api/types").ProviderListInstancesResponse>;
    providerConnect(
      request: import("@spiritagent/api/types").ProviderConnectRequest,
    ): Promise<import("@spiritagent/api/types").ProviderConnectResponse>;
    providerUpdateInstance(
      request: import("@spiritagent/api/types").ProviderUpdateInstanceRequest,
    ): Promise<import("@spiritagent/api/types").ProviderUpdateInstanceResponse>;
    providerDisconnect(
      request: import("@spiritagent/api/types").ProviderDisconnectRequest,
    ): Promise<import("@spiritagent/api/types").ProviderDisconnectResponse>;
    providerTestConnection(
      request: import("@spiritagent/api/types").ProviderTestConnectionRequest,
    ): Promise<import("@spiritagent/api/types").ProviderTestConnectionResponse>;
    providerModelsList(
      request: import("@spiritagent/api/types").ProviderModelsListRequest,
    ): Promise<import("@spiritagent/api/types").ProviderModelsListResponse>;
    providerModelsRefresh(
      request: import("@spiritagent/api/types").ProviderModelsRefreshRequest,
    ): Promise<import("@spiritagent/api/types").ProviderModelsRefreshResponse>;
    providerModelsAdd(
      request: import("@spiritagent/api/types").ProviderModelsAddRequest,
    ): Promise<import("@spiritagent/api/types").ProviderModelsAddResponse>;
    providerModelsRemove(
      request: import("@spiritagent/api/types").ProviderModelsRemoveRequest,
    ): Promise<import("@spiritagent/api/types").ProviderModelsRemoveResponse>;
    providerModelsUpdate(
      request: import("@spiritagent/api/types").ProviderModelsUpdateRequest,
    ): Promise<import("@spiritagent/api/types").ProviderModelsUpdateResponse>;
    providerAuthBegin(
      request: import("@spiritagent/api/types").ProviderAuthBeginRequest,
    ): Promise<import("@spiritagent/api/types").ProviderAuthBeginResponse>;
    providerAuthPoll(
      request: import("@spiritagent/api/types").ProviderAuthPollRequest,
    ): Promise<import("@spiritagent/api/types").ProviderAuthPollResponse>;
    providerAuthCancel(
      request: import("@spiritagent/api/types").ProviderAuthCancelRequest,
    ): Promise<import("@spiritagent/api/types").ProviderAuthCancelResponse>;
    providerMediaGenerateImage(
      request: import("@spiritagent/api/types").ProviderMediaGenerateImageRequest,
    ): Promise<import("@spiritagent/api/types").ProviderMediaGenerateImageResponse>;
    providerMediaGenerateVideo(
      request: import("@spiritagent/api/types").ProviderMediaGenerateVideoRequest,
    ): Promise<import("@spiritagent/api/types").ProviderMediaGenerateVideoResponse>;
    providerCodeCompletionRequest(
      request: import("@spiritagent/api/types").ProviderCodeCompletionRpcRequest,
    ): Promise<import("@spiritagent/api/types").CodeCompletionResponse>;
    providerWorktreeGenerateNames(
      request: import("@spiritagent/api/types").ProviderWorktreeGenerateNamesRequest,
    ): Promise<import("@spiritagent/api/types").ProviderWorktreeGenerateNamesResponse>;
    providerMigrate(
      request?: import("@spiritagent/api/types").ProviderMigrateRequest,
    ): Promise<import("@spiritagent/api/types").ProviderMigrateResponse>;
    openExternalUrl(
      request: import("@spiritagent/api/types").OpenExternalUrlRequest,
    ): Promise<void>;
    fetchLinkPreview(
      request: import("@spiritagent/api/types").LinkPreviewRequest,
    ): Promise<import("@spiritagent/api/types").LinkPreviewDocument>;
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
    addMarketplaceSource(request: AddMarketplaceSourceRequest): Promise<unknown>;
    removeMarketplaceSource(request: RemoveMarketplaceSourceRequest): Promise<DesktopSnapshot>;
    installMarketplaceExtension(request: InstallMarketplaceExtensionRequest): Promise<unknown>;
    updateExtension(request: UpdateExtensionRequest): Promise<unknown>;
    deleteExtension(request: DeleteExtensionRequest): Promise<DesktopSnapshot>;
    setExtensionEnabled(request: SetExtensionEnabledRequest): Promise<DesktopSnapshot>;
    invokeExtensionAction(request: InvokeExtensionActionRequest): Promise<unknown>;
    updateExtensionSettings(request: UpdateExtensionSettingsRequest): Promise<DesktopSnapshot>;
    createRule(request: CreateRuleRequest): Promise<DesktopSnapshot>;
    createSkill(request: CreateSkillRequest): Promise<DesktopSnapshot>;
    deleteRule(request: DeleteRuleRequest): Promise<DesktopSnapshot>;
    deleteSkill(request: DeleteSkillRequest): Promise<DesktopSnapshot>;
    submitSkillSlash(request: SubmitSkillSlashRequest): Promise<DesktopSnapshot>;
    submitGitChip(request: SubmitGitChipRequest): Promise<DesktopSnapshot>;
    submitStartImplementing(): Promise<DesktopSnapshot>;
    exportSession(): Promise<DesktopSnapshot>;
    compactHistory(): Promise<DesktopSnapshot>;
    submitUserTurn(request: SubmitUserTurnRequest): Promise<DesktopSnapshot>;
    setLoopEnabled(enabled: boolean): Promise<DesktopSnapshot>;
    setApprovalLevel(approvalLevel: ApprovalLevel): Promise<DesktopSnapshot>;
    setPendingGitBranch(branch: string): Promise<DesktopSnapshot>;
    setWorkLocation(workLocation: WorkLocationKind): Promise<DesktopSnapshot>;
    checkoutGitBranch(
      request: import("./types.js").CheckoutGitBranchRequest,
    ): Promise<DesktopSnapshot>;
    mergeWorktreeToMain(): Promise<DesktopSnapshot>;
    pushGitBranch(): Promise<DesktopSnapshot>;
    refreshGitSnapshot(): Promise<DesktopSnapshot>;
    abortConversation(
      request?: import("./types.js").AbortConversationRequest,
    ): Promise<DesktopSnapshot>;
    abortShell(toolCallId: string): Promise<DesktopSnapshot>;
    moveToBackground(toolCallId: string): Promise<DesktopSnapshot>;
    continueAssistantCompletion(messageId: number): Promise<DesktopSnapshot>;
    rewindAndSubmitMessage(request: RewindAndSubmitMessageRequest): Promise<DesktopSnapshot>;
    forkSession(request: ForkSessionRequest): Promise<DesktopSnapshot>;
    reorderQueuedUserTurn(
      request: import("./types.js").QueuedUserTurnRequest,
    ): Promise<DesktopSnapshot>;
    sendQueuedUserTurnNow(
      request: import("./types.js").QueuedUserTurnRequest,
    ): Promise<DesktopSnapshot>;
    removeQueuedUserTurn(
      request: import("./types.js").QueuedUserTurnRequest,
    ): Promise<DesktopSnapshot>;
    poll(request?: import("./types").PollRequest): Promise<DesktopSnapshot>;
    setSubagentViewerTarget(parentToolCallId: string | null): Promise<DesktopSnapshot>;
    listDreamsOverview(): Promise<DesktopDreamOverviewItem[]>;
    resolveAutomationTriggerMenu(
      request: import("./types.js").ResolveAutomationTriggerMenuRequest,
    ): Promise<import("./types.js").DesktopAutomationTriggerMenuPage>;
    cancelAutomationTriggerMenu(
      request: import("./types.js").CancelAutomationTriggerMenuRequest,
    ): Promise<void>;
    validateAutomationTrigger(
      request: import("./types.js").ValidateAutomationTriggerRequest,
    ): Promise<import("./types.js").DesktopAutomationTrigger>;
    listAutomations(): Promise<import("./types.js").DesktopAutomationListItem[]>;
    getAutomation(
      automationId: string,
    ): Promise<import("./types.js").DesktopAutomationDetail | undefined>;
    createAutomation(
      request: import("./types.js").DesktopCreateAutomationRequest,
    ): Promise<DesktopSnapshot>;
    updateAutomation(
      automationId: string,
      patch: import("./types.js").DesktopUpdateAutomationRequest,
    ): Promise<DesktopSnapshot>;
    deleteAutomation(automationId: string): Promise<DesktopSnapshot>;
    setAutomationEnabled(automationId: string, enabled: boolean): Promise<DesktopSnapshot>;
    listTaskMenuItems(): Promise<import("./types.js").DesktopTaskMenuItem[]>;
    resolveTaskForRun(key: string): Promise<import("./types.js").DesktopResolveTaskForRunResult>;
    resolveTaskByLabel(label: string): Promise<import("./types.js").DesktopResolveTaskForRunResult>;
    consumeFolderOpenTaskTriggers(): Promise<string[]>;
    tasksSubscribe(
      callback: (items: import("./types.js").DesktopTaskMenuItem[]) => void,
    ): () => void;
    dreamSubscribe(callback: (update: DesktopLiveUpdate) => void): () => void;
    automationsSubscribe(callback: (snapshot: DesktopSnapshot) => void): () => void;
    replyPendingApproval(
      request: import("./types").ReplyPendingApprovalRequest,
    ): Promise<DesktopSnapshot>;
    replyPendingQuestions(
      request: import("./types").ReplyPendingQuestionsRequest,
    ): Promise<DesktopSnapshot>;
    replyWorkspaceCapabilityTrust(
      request: import("./types").ReplyWorkspaceCapabilityTrustRequest,
    ): Promise<DesktopSnapshot>;
    resolveExtensionUi(
      request: import("./types").ResolveExtensionUiRequest,
    ): Promise<DesktopSnapshot>;
    getWorkspaceToolTabs(): Promise<import("./types").DesktopWorkspaceToolsSnapshot>;
    syncWorkspaceToolTabs(request: {
      expectedRevision: number;
      tabs: import("./types").DesktopWorkspaceToolTab[];
      activeTabId: string;
    }): Promise<import("./types").DesktopWorkspaceToolsSnapshot>;
    subscribeWorkspaceToolTabsUpdates(
      callback: (snapshot: import("./types").DesktopWorkspaceToolsSnapshot) => void,
    ): () => void;
    invokeExtensionViewRequest(
      request: import("./types").DesktopExtensionViewRequest,
    ): Promise<unknown>;
    openExtensionLink(request: import("./types").DesktopExtensionOpenLinkRequest): Promise<boolean>;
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
      patch: import("./types").DesktopExtensionTabChromePatch;
    }): Promise<void>;
    subscribeExtensionTabEvents(
      callback: (event: import("./types").DesktopExtensionTabEvent) => void,
    ): () => void;
    invokeExtensionWebView(
      request: import("./types").DesktopExtensionWebViewRequest,
    ): Promise<unknown>;
    subscribeExtensionWebViewEvents(
      callback: (event: import("./types").DesktopExtensionWebViewEvent) => void,
    ): () => void;
    openPathInDefaultApp(absolutePath: string): Promise<void>;
    resetSession(): Promise<DesktopSnapshot>;
    listSessions(): Promise<SessionListItem[]>;
    openSession(sessionId: string): Promise<DesktopSnapshot>;
    beginSplitPaneSession(
      request: import("./types").BeginSplitPaneSessionRequest,
    ): Promise<import("./types").BeginSplitPaneSessionResponse>;
    beginSideChatPaneSession(
      request: import("./types").BeginSideChatPaneSessionRequest,
    ): Promise<import("./types").BeginSideChatPaneSessionResponse>;
    forkSessionIntoSideChat(
      request: import("./types").ForkSessionIntoSideChatRequest,
    ): Promise<DesktopSnapshot>;
    setVisiblePaneSessions(
      request: import("./types").SetVisiblePaneSessionsRequest,
    ): Promise<DesktopSnapshot>;
    syncSplitPaneSessions(
      request: import("./types").SyncSplitPaneSessionsRequest,
    ): Promise<DesktopSnapshot>;
    focusPaneSession(request: import("./types").FocusPaneSessionRequest): Promise<DesktopSnapshot>;
    closeSplitPaneSession(
      request: import("./types").CloseSplitPaneSessionRequest,
    ): Promise<DesktopSnapshot>;
    switchPaneWorkspace(
      request: import("./types").SwitchPaneWorkspaceRequest,
    ): Promise<DesktopSnapshot>;
    switchPaneModel(request: import("./types").SwitchPaneModelRequest): Promise<DesktopSnapshot>;
    setPanePendingGitBranch(
      request: import("./types").SetPanePendingGitBranchRequest,
    ): Promise<DesktopSnapshot>;
    setPaneWorkLocation(
      request: import("./types").SetPaneWorkLocationRequest,
    ): Promise<DesktopSnapshot>;
    checkoutPaneGitBranch(
      request: import("./types").CheckoutPaneGitBranchRequest,
    ): Promise<DesktopSnapshot>;
    deleteSession(sessionId: string): Promise<DesktopSnapshot>;
    renameSession(sessionId: string, displayName: string): Promise<DesktopSnapshot>;
    setSessionPinned(sessionId: string, pinned: boolean): Promise<DesktopSnapshot>;
    listWorkspaceFileReferenceSuggestions(
      request: QueryWorkspaceFileReferenceSuggestionsRequest,
    ): Promise<WorkspaceFileReferenceSuggestionsResponse>;
    requestCodeCompletion(
      request: import("./types").RequestCodeCompletionRequest,
    ): Promise<import("./types").CodeCompletionResponse>;
    abortCodeCompletion(): Promise<void>;
    recordCodeCompletionFileState(
      request: import("./types").RecordCodeCompletionFileStateRequest,
    ): Promise<void>;
    resetCodeCompletionJournal(): Promise<void>;
    primeWorkspaceFileReferenceIndex(): Promise<void>;
    getWorkspaceFileReferenceIndex(): Promise<
      import("./types").WorkspaceFileReferenceIndexSnapshot
    >;
    listWorkspaceExplorerChildren(relativePath: string): Promise<WorkspaceExplorerListResult>;
    readGitWorkingTree(): Promise<import("./types").GitWorkingTreeSnapshot>;
    readGitHistory(
      request?: import("./types").ReadGitHistoryRequest,
    ): Promise<import("./types").GitHistorySnapshot>;
    readGitCommitMessage(
      request: import("./types").ReadGitCommitMessageRequest,
    ): Promise<import("./types").GitCommitMessageSnapshot>;

    readWorkspaceTextFile(
      relativePath: string,
      options?: import("@/types").ReadWorkspaceTextFileOptions,
    ): Promise<WorkspaceReadTextFileResult>;
    searchWorkspaceContent(
      request: import("@/types").WorkspaceContentSearchRequest,
    ): Promise<import("@/types").WorkspaceContentSearchResult>;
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
    listSystemFonts(): Promise<string[]>;
    readLocalImagePreviewDataUrl(filePath: string): Promise<string | null>;
    readManagedImagePreviewDataUrl(reference: string): Promise<string | null>;
    readLocalVideoPreviewUrl(filePath: string): Promise<string | null>;
    readManagedVideoPreviewUrl(reference: string): Promise<string | null>;
    saveLocalImageAs(filePath: string): Promise<boolean>;
    /** Resolves to the true dark value from the main process perspective after themeSource takes effect (may differ from the requested value for system). */
    syncWindowFrame(request: {
      dark: boolean;
      nativeTheme: "system" | "light" | "dark";
      translucency?: boolean;
    }): Promise<boolean>;
    /** First-launch LaunchSplash has painted and is ready; tells the main process to reveal the window. */
    notifyLaunchSplashReady(): void;
    syncLanguage(lang: string): Promise<void>;
    /** macOS: syncs the native traffic-light position after UI scaling so it stays aligned with the toggle button. */
    syncTrafficLightPosition(position: { x: number; y: number }): Promise<void>;
    /** Applies the UI layout zoom synchronously (webFrame) and persists it for the next launch. */
    setUiLayoutScale(scale: number): void;
    popupApplicationMenu(
      section: "file" | "edit" | "view" | "window" | "help",
      clientX: number,
      clientY: number,
    ): Promise<void>;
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
    pasteIntoFocusedContent(): void;
    getWindowFullScreen(): Promise<boolean>;
    subscribeWindowFullScreen(callback: (fullScreen: boolean) => void): () => void;
    subscribeNotifyRefresh(callback: () => void): () => void;
    subscribeAutomationNotification?(
      callback: (payload: { automationId: string }) => void,
    ): () => void;
    subscribeNewSession(callback: () => void): () => void;
    subscribeOpenSettings(callback: () => void): () => void;
    subscribeUiLayoutZoom(callback: (action: "in" | "out" | "reset") => void): () => void;
    syncEditCommandState(state: import("./lib/edit-command-state").EditCommandState): void;
    subscribeEditCommand(
      callback: (command: import("./lib/edit-command-state").EditCommand) => void,
    ): () => void;
    subscribeEditCommandStateRequest(callback: () => void): () => void;
  }

  interface Window {
    spiritDesktop?: SpiritDesktopApi;
  }

  interface SpiritWebviewGuestWebContents {
    setDevToolsWebContents(devToolsWebContents: SpiritWebviewGuestWebContents): void;
    openDevTools(options?: { mode?: string; activate?: boolean }): void;
    closeDevTools(): void;
    isDevToolsOpened(): boolean;
    on(
      event: "before-input-event",
      listener: (
        event: { preventDefault: () => void },
        input: { type: string; key: string },
      ) => void,
    ): void;
    removeListener(
      event: "before-input-event",
      listener: (
        event: { preventDefault: () => void },
        input: { type: string; key: string },
      ) => void,
    ): void;
  }

  interface SpiritWebviewCaptureImage {
    toDataURL(): string;
  }

  interface SpiritWebviewWillNavigateEvent extends Event {
    url: string;
    preventDefault(): void;
  }

  interface SpiritWebviewNewWindowEvent extends Event {
    url: string;
    preventDefault(): void;
  }

  interface SpiritWebviewTag extends HTMLElement {
    src: string;
    partition: string;
    webpreferences: string;
    getURL(): string;
    loadURL(url: string): void;
    goBack(): void;
    goForward(): void;
    reload(): void;
    canGoBack(): boolean;
    canGoForward(): boolean;
    getWebContentsId(): number;
    executeJavaScript(code: string): Promise<unknown>;
    insertCSS(css: string): Promise<string>;
    removeInsertedCSS(key: string): Promise<void>;
    capturePage(rect: {
      x: number;
      y: number;
      width: number;
      height: number;
    }): Promise<SpiritWebviewCaptureImage>;
    addEventListener(type: string, listener: (...args: unknown[]) => void): void;
    removeEventListener(type: string, listener: (...args: unknown[]) => void): void;
  }

  namespace JSX {
    interface IntrinsicElements {
      webview: React.DetailedHTMLProps<React.HTMLAttributes<SpiritWebviewTag>, SpiritWebviewTag> & {
        src?: string;
        partition?: string;
        webpreferences?: string;
        allowpopups?: string;
      };
    }
  }
}
