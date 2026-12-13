import type { HostCommandName } from "@spiritagent/api/commands";
import type { CommandPayloads } from "@spiritagent/api/command-payloads";

export interface HostCommandDelegate {
  bootstrap(request?: CommandPayloads["bootstrap"]["request"]): Promise<unknown>;
  syncLocale(request: CommandPayloads["syncLocale"]["request"]): Promise<unknown>;
  rememberWorkspaceRoot(
    request: CommandPayloads["rememberWorkspaceRoot"]["request"],
  ): Promise<unknown>;
  forgetWorkspace(request: CommandPayloads["forgetWorkspace"]["request"]): Promise<unknown>;
  commitChanges(request: CommandPayloads["commitChanges"]["request"]): Promise<unknown>;
  updateConfig(request: CommandPayloads["updateConfig"]["request"]): Promise<unknown>;
  providerListCatalog(
    request?: CommandPayloads["providerListCatalog"]["request"],
  ): Promise<unknown>;
  providerListInstances(
    request?: CommandPayloads["providerListInstances"]["request"],
  ): Promise<unknown>;
  providerConnect(request: CommandPayloads["providerConnect"]["request"]): Promise<unknown>;
  providerDisconnect(request: CommandPayloads["providerDisconnect"]["request"]): Promise<unknown>;
  providerModelsRefresh(
    request: CommandPayloads["providerModelsRefresh"]["request"],
  ): Promise<unknown>;
  providerManualModelsAdd(
    request: CommandPayloads["providerManualModelsAdd"]["request"],
  ): Promise<unknown>;
  providerManualModelsRemove(
    request: CommandPayloads["providerManualModelsRemove"]["request"],
  ): Promise<unknown>;
  providerModelsUpdatePreferences(
    request: CommandPayloads["providerModelsUpdatePreferences"]["request"],
  ): Promise<unknown>;
  providerAuthBegin(request: CommandPayloads["providerAuthBegin"]["request"]): Promise<unknown>;
  providerAuthPoll(request: CommandPayloads["providerAuthPoll"]["request"]): Promise<unknown>;
  providerAuthCancel(request: CommandPayloads["providerAuthCancel"]["request"]): Promise<unknown>;
  openExternalUrl(request: CommandPayloads["openExternalUrl"]["request"]): Promise<unknown>;
  fetchLinkPreview(request: CommandPayloads["fetchLinkPreview"]["request"]): Promise<unknown>;
  addMcpServer(request: CommandPayloads["addMcpServer"]["request"]): Promise<unknown>;
  deleteMcpServer(request: CommandPayloads["deleteMcpServer"]["request"]): Promise<unknown>;
  saveHookEntry(request: CommandPayloads["saveHookEntry"]["request"]): Promise<unknown>;
  deleteHookEntry(request: CommandPayloads["deleteHookEntry"]["request"]): Promise<unknown>;
  inspectMcpServer(name: string): Promise<unknown>;
  mcpAppReadResource(request: CommandPayloads["mcpAppReadResource"]["request"]): Promise<unknown>;
  mcpAppCallTool(request: CommandPayloads["mcpAppCallTool"]["request"]): Promise<unknown>;
  mcpAppUpdateModelContext(
    request: CommandPayloads["mcpAppUpdateModelContext"]["request"],
  ): Promise<unknown>;
  importExtension(request: CommandPayloads["importExtension"]["request"]): Promise<unknown>;
  installBuiltInExtension(
    request: CommandPayloads["installBuiltInExtension"]["request"],
  ): Promise<unknown>;
  addMarketplaceSource(
    request: CommandPayloads["addMarketplaceSource"]["request"],
  ): Promise<unknown>;
  removeMarketplaceSource(
    request: CommandPayloads["removeMarketplaceSource"]["request"],
  ): Promise<unknown>;
  installMarketplaceExtension(
    request: CommandPayloads["installMarketplaceExtension"]["request"],
  ): Promise<unknown>;
  updateExtension(request: CommandPayloads["updateExtension"]["request"]): Promise<unknown>;
  deleteExtension(request: CommandPayloads["deleteExtension"]["request"]): Promise<unknown>;
  setExtensionEnabled(request: CommandPayloads["setExtensionEnabled"]["request"]): Promise<unknown>;
  invokeExtensionAction(
    request: CommandPayloads["invokeExtensionAction"]["request"],
  ): Promise<unknown>;
  updateExtensionSettings(
    request: CommandPayloads["updateExtensionSettings"]["request"],
  ): Promise<unknown>;
  createRule(request: CommandPayloads["createRule"]["request"]): Promise<unknown>;
  createSkill(request: CommandPayloads["createSkill"]["request"]): Promise<unknown>;
  deleteRule(request: CommandPayloads["deleteRule"]["request"]): Promise<unknown>;
  deleteSkill(request: CommandPayloads["deleteSkill"]["request"]): Promise<unknown>;
  submitGitChip(request: CommandPayloads["submitGitChip"]["request"]): Promise<unknown>;
  submitStartImplementing(): Promise<unknown>;
  exportSession(request?: CommandPayloads["exportSession"]): Promise<unknown>;
  compactHistory(request?: CommandPayloads["compactHistory"]): Promise<unknown>;
  submitUserTurn(request: CommandPayloads["submitUserTurn"]): Promise<unknown>;
  setLoopEnabled(enabled: boolean, sessionId?: string): Promise<unknown>;
  setApprovalLevel(
    approvalLevel: CommandPayloads["setApprovalLevel"]["approvalLevel"],
    sessionId?: string,
  ): Promise<unknown>;
  setPendingGitBranch(branch: string): Promise<unknown>;
  setWorkLocation(
    workLocation: CommandPayloads["setWorkLocation"]["workLocation"],
  ): Promise<unknown>;
  checkoutGitBranch(request: CommandPayloads["checkoutGitBranch"]): Promise<unknown>;
  mergeWorktreeToMain(): Promise<unknown>;
  pushGitBranch(): Promise<unknown>;
  refreshGitSnapshot(): Promise<unknown>;
  abortConversation(request?: CommandPayloads["abortConversation"]): Promise<unknown>;
  abortShell(toolCallId: string): Promise<unknown>;
  moveToBackground(toolCallId: string): Promise<unknown>;
  continueAssistantCompletion(messageId: number): Promise<unknown>;
  poll(request?: import("@spiritagent/api/types").PollRequest): Promise<unknown>;
  listDreamsOverview(): Promise<unknown>;
  resolveAutomationTriggerMenu(
    request: CommandPayloads["resolveAutomationTriggerMenu"]["request"],
  ): Promise<unknown>;
  cancelAutomationTriggerMenu(
    request: CommandPayloads["cancelAutomationTriggerMenu"]["request"],
  ): Promise<unknown>;
  validateAutomationTrigger(
    request: CommandPayloads["validateAutomationTrigger"]["request"],
  ): Promise<unknown>;
  listAutomations(): Promise<unknown>;
  getAutomation(automationId: string): Promise<unknown>;
  createAutomation(request: CommandPayloads["createAutomation"]["request"]): Promise<unknown>;
  updateAutomation(
    automationId: string,
    patch: CommandPayloads["updateAutomation"]["patch"],
  ): Promise<unknown>;
  deleteAutomation(automationId: string): Promise<unknown>;
  setAutomationEnabled(automationId: string, enabled: boolean): Promise<unknown>;
  listTaskMenuItems(): Promise<unknown>;
  resolveTaskForRun(key: string): Promise<unknown>;
  resolveTaskByLabel(label: string): Promise<unknown>;
  consumeFolderOpenTaskTriggers(): Promise<unknown>;
  replyPendingApproval(
    request: CommandPayloads["replyPendingApproval"]["request"],
  ): Promise<unknown>;
  replyPendingQuestions(
    request: CommandPayloads["replyPendingQuestions"]["request"],
  ): Promise<unknown>;
  replyWorkspaceCapabilityTrust(
    request: CommandPayloads["replyWorkspaceCapabilityTrust"]["request"],
  ): Promise<unknown>;
  resolveExtensionUi(request: CommandPayloads["resolveExtensionUi"]["request"]): Promise<unknown>;
  resolveExtensionUiAsset(
    request: CommandPayloads["resolveExtensionUiAsset"]["request"],
  ): Promise<unknown>;
  replyExtensionHostRequest(
    request: CommandPayloads["replyExtensionHostRequest"]["request"],
  ): Promise<unknown>;
  getWorkspaceToolTabs(windowId: string): Promise<unknown>;
  syncWorkspaceToolTabs(request: CommandPayloads["syncWorkspaceToolTabs"]): Promise<unknown>;
  invokeExtensionViewRequest(
    request: CommandPayloads["invokeExtensionViewRequest"],
  ): Promise<unknown>;
  openExtensionLink(request: CommandPayloads["openExtensionLink"]): Promise<boolean>;
  invokeExtensionTabRequest(
    request: CommandPayloads["invokeExtensionTabRequest"],
  ): Promise<unknown>;
  updateExtensionTab(request: CommandPayloads["setExtensionTabChrome"]): Promise<unknown>;
  resetSession(payload?: CommandPayloads["resetSession"]): Promise<unknown>;
  listSessions(): Promise<unknown>;
  openSession(
    path: string,
    options?: {
      activate?: boolean;
      clientHost?: import("@spiritagent/api/types").DesktopClientHost;
    },
  ): Promise<unknown>;
  beginSplitPaneSession(
    request: CommandPayloads["beginSplitPaneSession"]["request"],
  ): Promise<unknown>;
  beginSideChatPaneSession(
    request: CommandPayloads["beginSideChatPaneSession"]["request"],
  ): Promise<unknown>;
  forkSessionIntoSideChat(
    request: CommandPayloads["forkSessionIntoSideChat"]["request"],
  ): Promise<unknown>;
  setVisiblePaneSessions(
    request: CommandPayloads["setVisiblePaneSessions"]["request"],
  ): Promise<unknown>;
  syncSplitPaneSessions(
    request: CommandPayloads["syncSplitPaneSessions"]["request"],
  ): Promise<unknown>;
  focusPaneSession(request: CommandPayloads["focusPaneSession"]["request"]): Promise<unknown>;
  closeSplitPaneSession(
    request: CommandPayloads["closeSplitPaneSession"]["request"],
  ): Promise<unknown>;
  switchPaneWorkspace(request: CommandPayloads["switchPaneWorkspace"]["request"]): Promise<unknown>;
  switchPaneModel(request: CommandPayloads["switchPaneModel"]["request"]): Promise<unknown>;
  setPanePendingGitBranch(
    request: CommandPayloads["setPanePendingGitBranch"]["request"],
  ): Promise<unknown>;
  setPaneWorkLocation(request: CommandPayloads["setPaneWorkLocation"]["request"]): Promise<unknown>;
  checkoutPaneGitBranch(
    request: CommandPayloads["checkoutPaneGitBranch"]["request"],
  ): Promise<unknown>;
  deleteSession(sessionId: string): Promise<unknown>;
  renameSession(sessionId: string, displayName: string): Promise<unknown>;
  setSessionPinned(sessionId: string, pinned: boolean): Promise<unknown>;
  listWorkspaceFileReferenceSuggestions(
    request: CommandPayloads["listWorkspaceFileReferenceSuggestions"]["request"],
  ): Promise<unknown>;
  requestCodeCompletion(
    request: CommandPayloads["requestCodeCompletion"]["request"],
  ): Promise<unknown>;
  abortCodeCompletion(): Promise<unknown>;
  recordCodeCompletionFileState(
    request: CommandPayloads["recordCodeCompletionFileState"]["request"],
  ): Promise<unknown>;
  primeWorkspaceFileReferenceIndex(): Promise<unknown>;
  getWorkspaceFileReferenceIndex(): Promise<unknown>;
  listWorkspaceExplorerChildren(relativePath: string): Promise<unknown>;
  readGitWorkingTree(): Promise<unknown>;
  readGitHistory(
    request: NonNullable<CommandPayloads["readGitHistory"]["request"]>,
  ): Promise<unknown>;
  readGitCommitMessage(
    request: CommandPayloads["readGitCommitMessage"]["request"],
  ): Promise<unknown>;

  readWorkspaceTextFile(
    relativePath: string,
    options?: import("@spiritagent/api/types").ReadWorkspaceTextFileOptions,
  ): Promise<unknown>;
  searchWorkspaceContent(
    request: import("@spiritagent/api/types").WorkspaceContentSearchRequest,
  ): Promise<unknown>;
  writeWorkspaceTextFile(
    request: CommandPayloads["writeWorkspaceTextFile"]["request"],
  ): Promise<unknown>;
  revealWorkspaceEntry(relativePath: string, workspaceRoot?: string): Promise<unknown>;
  openPathInDefaultApp(absolutePath: string): Promise<unknown>;
  renameWorkspaceEntry(relativePath: string, newName: string): Promise<unknown>;
  createWorkspaceEntry(
    parentDirectoryRel: string,
    name: string,
    kind: "file" | "dir",
  ): Promise<unknown>;
  moveWorkspaceEntry(relativePath: string, targetDirectoryRel: string): Promise<unknown>;
  trashWorkspaceEntry(relativePath: string): Promise<unknown>;
  forceDeleteWorkspaceEntry(relativePath: string): Promise<unknown>;
  readHostTextFile(absolutePath: string): Promise<unknown>;
  writeHostTextFile(request: CommandPayloads["writeHostTextFile"]["request"]): Promise<unknown>;
  statHostTextFile(absolutePath: string): Promise<unknown>;
  classifyLocalFileComposerRoute(absolutePath: string): Promise<unknown>;
  rewindAndSubmitMessage(
    request: CommandPayloads["rewindAndSubmitMessage"]["request"],
  ): Promise<unknown>;
  forkSession(request: CommandPayloads["forkSession"]["request"]): Promise<unknown>;
  reorderQueuedUserTurn(
    request: CommandPayloads["reorderQueuedUserTurn"]["request"],
  ): Promise<unknown>;
  sendQueuedUserTurnNow(
    request: CommandPayloads["sendQueuedUserTurnNow"]["request"],
  ): Promise<unknown>;
  removeQueuedUserTurn(
    request: CommandPayloads["removeQueuedUserTurn"]["request"],
  ): Promise<unknown>;
  setSubagentViewerTarget(parentToolCallId: string | null): Promise<unknown>;
}

type HostCommandHandler<Command extends HostCommandName> = (
  host: HostCommandDelegate,
  payload: CommandPayloads[Command],
) => Promise<unknown>;

const hostCommandDispatch = {
  bootstrap: (host, payload) => host.bootstrap(payload?.request),
  syncLocale: (host, payload) => host.syncLocale(payload.request),
  rememberWorkspaceRoot: (host, payload) => host.rememberWorkspaceRoot(payload.request),
  forgetWorkspace: (host, payload) => host.forgetWorkspace(payload.request),
  commitChanges: (host, payload) => host.commitChanges(payload.request),
  updateConfig: (host, payload) => host.updateConfig(payload.request),
  providerListCatalog: (host, payload) => host.providerListCatalog(payload?.request),
  providerListInstances: (host, payload) => host.providerListInstances(payload?.request),
  providerConnect: (host, payload) => host.providerConnect(payload.request),
  providerDisconnect: (host, payload) => host.providerDisconnect(payload.request),
  providerModelsRefresh: (host, payload) => host.providerModelsRefresh(payload.request),
  providerManualModelsAdd: (host, payload) => host.providerManualModelsAdd(payload.request),
  providerManualModelsRemove: (host, payload) => host.providerManualModelsRemove(payload.request),
  providerModelsUpdatePreferences: (host, payload) =>
    host.providerModelsUpdatePreferences(payload.request),
  providerAuthBegin: (host, payload) => host.providerAuthBegin(payload.request),
  providerAuthPoll: (host, payload) => host.providerAuthPoll(payload.request),
  providerAuthCancel: (host, payload) => host.providerAuthCancel(payload.request),
  openExternalUrl: (host, payload) => host.openExternalUrl(payload.request),
  fetchLinkPreview: (host, payload) => host.fetchLinkPreview(payload.request),
  addMcpServer: (host, payload) => host.addMcpServer(payload.request),
  deleteMcpServer: (host, payload) => host.deleteMcpServer(payload.request),
  saveHookEntry: (host, payload) => host.saveHookEntry(payload.request),
  deleteHookEntry: (host, payload) => host.deleteHookEntry(payload.request),
  inspectMcpServer: (host, payload) => host.inspectMcpServer(payload.name),
  mcpAppReadResource: (host, payload) => host.mcpAppReadResource(payload.request),
  mcpAppCallTool: (host, payload) => host.mcpAppCallTool(payload.request),
  mcpAppUpdateModelContext: (host, payload) => host.mcpAppUpdateModelContext(payload.request),
  importExtension: (host, payload) => host.importExtension(payload.request),
  installBuiltInExtension: (host, payload) => host.installBuiltInExtension(payload.request),
  addMarketplaceSource: (host, payload) => host.addMarketplaceSource(payload.request),
  removeMarketplaceSource: (host, payload) => host.removeMarketplaceSource(payload.request),
  installMarketplaceExtension: (host, payload) => host.installMarketplaceExtension(payload.request),
  updateExtension: (host, payload) => host.updateExtension(payload.request),
  deleteExtension: (host, payload) => host.deleteExtension(payload.request),
  setExtensionEnabled: (host, payload) => host.setExtensionEnabled(payload.request),
  invokeExtensionAction: (host, payload) => host.invokeExtensionAction(payload.request),
  updateExtensionSettings: (host, payload) => host.updateExtensionSettings(payload.request),
  createRule: (host, payload) => host.createRule(payload.request),
  createSkill: (host, payload) => host.createSkill(payload.request),
  deleteRule: (host, payload) => host.deleteRule(payload.request),
  deleteSkill: (host, payload) => host.deleteSkill(payload.request),
  submitGitChip: (host, payload) => host.submitGitChip(payload.request),
  submitStartImplementing: (host) => host.submitStartImplementing(),
  exportSession: (host, payload) => host.exportSession(payload),
  compactHistory: (host, payload) => host.compactHistory(payload),
  submitUserTurn: (host, payload) => host.submitUserTurn(payload),
  setLoopEnabled: (host, payload) =>
    host.setLoopEnabled(payload.enabled === true, payload.sessionId),
  setApprovalLevel: (host, payload) =>
    host.setApprovalLevel(payload.approvalLevel, payload.sessionId),
  setPendingGitBranch: (host, payload) => host.setPendingGitBranch(payload.branch),
  setWorkLocation: (host, payload) => host.setWorkLocation(payload.workLocation),
  checkoutGitBranch: (host, payload) => host.checkoutGitBranch(payload),
  mergeWorktreeToMain: (host) => host.mergeWorktreeToMain(),
  pushGitBranch: (host) => host.pushGitBranch(),
  refreshGitSnapshot: (host) => host.refreshGitSnapshot(),
  abortConversation: (host, payload) => host.abortConversation(payload ?? {}),
  abortShell: (host, payload) => host.abortShell(payload.toolCallId),
  moveToBackground: (host, payload) => host.moveToBackground(payload.toolCallId),
  continueAssistantCompletion: (host, payload) =>
    host.continueAssistantCompletion(payload.messageId),
  poll: (host, payload) => host.poll(payload),
  listDreamsOverview: (host) => host.listDreamsOverview(),
  resolveAutomationTriggerMenu: (host, payload) =>
    host.resolveAutomationTriggerMenu(payload.request),
  cancelAutomationTriggerMenu: (host, payload) => host.cancelAutomationTriggerMenu(payload.request),
  validateAutomationTrigger: (host, payload) => host.validateAutomationTrigger(payload.request),
  listAutomations: (host) => host.listAutomations(),
  getAutomation: (host, payload) => host.getAutomation(payload.automationId),
  createAutomation: (host, payload) => host.createAutomation(payload.request),
  updateAutomation: (host, payload) => host.updateAutomation(payload.automationId, payload.patch),
  deleteAutomation: (host, payload) => host.deleteAutomation(payload.automationId),
  setAutomationEnabled: (host, payload) =>
    host.setAutomationEnabled(payload.automationId, payload.enabled),
  listTaskMenuItems: (host) => host.listTaskMenuItems(),
  resolveTaskForRun: (host, payload) => host.resolveTaskForRun(payload.key),
  resolveTaskByLabel: (host, payload) => host.resolveTaskByLabel(payload.label),
  consumeFolderOpenTaskTriggers: (host) => host.consumeFolderOpenTaskTriggers(),
  replyPendingApproval: (host, payload) => host.replyPendingApproval(payload.request),
  replyPendingQuestions: (host, payload) => host.replyPendingQuestions(payload.request),
  replyWorkspaceCapabilityTrust: (host, payload) =>
    host.replyWorkspaceCapabilityTrust(payload.request),
  resolveExtensionUi: (host, payload) => host.resolveExtensionUi(payload.request),
  resolveExtensionUiAsset: (host, payload) => host.resolveExtensionUiAsset(payload.request),
  replyExtensionHostRequest: (host, payload) => host.replyExtensionHostRequest(payload.request),
  getWorkspaceToolTabs: (host, payload) => host.getWorkspaceToolTabs(payload.windowId),
  syncWorkspaceToolTabs: (host, payload) => host.syncWorkspaceToolTabs(payload),
  invokeExtensionViewRequest: (host, payload) => host.invokeExtensionViewRequest(payload),
  openExtensionLink: (host, payload) => host.openExtensionLink(payload),
  invokeExtensionTabRequest: (host, payload) => host.invokeExtensionTabRequest(payload),
  setExtensionTabChrome: (host, payload) => host.updateExtensionTab(payload),
  resetSession: (host, payload) =>
    host.resetSession(
      payload && typeof payload === "object"
        ? {
            ...(payload.activate === false ? { activate: false as const } : {}),
            ...(payload.clientHost ? { clientHost: payload.clientHost } : {}),
          }
        : undefined,
    ),
  listSessions: (host) => host.listSessions(),
  openSession: (host, payload) =>
    host.openSession(payload.sessionId, {
      ...(payload.activate === false || payload.activate === true
        ? { activate: payload.activate }
        : {}),
      ...(payload.clientHost ? { clientHost: payload.clientHost } : {}),
    }),
  beginSplitPaneSession: (host, payload) => host.beginSplitPaneSession(payload.request),
  beginSideChatPaneSession: (host, payload) => host.beginSideChatPaneSession(payload.request),
  forkSessionIntoSideChat: (host, payload) => host.forkSessionIntoSideChat(payload.request),
  setVisiblePaneSessions: (host, payload) => host.setVisiblePaneSessions(payload.request),
  syncSplitPaneSessions: (host, payload) => host.syncSplitPaneSessions(payload.request),
  focusPaneSession: (host, payload) => host.focusPaneSession(payload.request),
  closeSplitPaneSession: (host, payload) => host.closeSplitPaneSession(payload.request),
  switchPaneWorkspace: (host, payload) => host.switchPaneWorkspace(payload.request),
  switchPaneModel: (host, payload) => host.switchPaneModel(payload.request),
  setPanePendingGitBranch: (host, payload) => host.setPanePendingGitBranch(payload.request),
  setPaneWorkLocation: (host, payload) => host.setPaneWorkLocation(payload.request),
  checkoutPaneGitBranch: (host, payload) => host.checkoutPaneGitBranch(payload.request),
  deleteSession: (host, payload) => host.deleteSession(payload.sessionId),
  renameSession: (host, payload) => host.renameSession(payload.sessionId, payload.displayName),
  setSessionPinned: (host, payload) =>
    host.setSessionPinned(payload.sessionId, payload.pinned === true),
  listWorkspaceFileReferenceSuggestions: (host, payload) =>
    host.listWorkspaceFileReferenceSuggestions(payload.request),
  requestCodeCompletion: (host, payload) => host.requestCodeCompletion(payload.request),
  abortCodeCompletion: (host) => host.abortCodeCompletion(),
  recordCodeCompletionFileState: (host, payload) =>
    host.recordCodeCompletionFileState(payload.request),
  primeWorkspaceFileReferenceIndex: (host) => host.primeWorkspaceFileReferenceIndex(),
  getWorkspaceFileReferenceIndex: (host) => host.getWorkspaceFileReferenceIndex(),
  listWorkspaceExplorerChildren: (host, payload) =>
    host.listWorkspaceExplorerChildren(payload.relativePath),
  readGitWorkingTree: (host) => host.readGitWorkingTree(),
  readGitHistory: (host, payload) => host.readGitHistory(payload.request ?? {}),
  readGitCommitMessage: (host, payload) => host.readGitCommitMessage(payload.request),

  readWorkspaceTextFile: (host, payload) =>
    host.readWorkspaceTextFile(
      payload.relativePath,
      payload.optional ? { optional: true } : undefined,
    ),
  searchWorkspaceContent: (host, payload) => host.searchWorkspaceContent(payload.request),
  writeWorkspaceTextFile: (host, payload) => host.writeWorkspaceTextFile(payload.request),
  revealWorkspaceEntry: (host, payload) =>
    host.revealWorkspaceEntry(payload.relativePath, payload.workspaceRoot),
  openPathInDefaultApp: (host, payload) => host.openPathInDefaultApp(payload.absolutePath),
  renameWorkspaceEntry: (host, payload) =>
    host.renameWorkspaceEntry(payload.relativePath, payload.newName),
  createWorkspaceEntry: (host, payload) =>
    host.createWorkspaceEntry(payload.parentDirectoryRel, payload.name, payload.kind),
  moveWorkspaceEntry: (host, payload) =>
    host.moveWorkspaceEntry(payload.relativePath, payload.targetDirectoryRel),
  trashWorkspaceEntry: (host, payload) => host.trashWorkspaceEntry(payload.relativePath),
  forceDeleteWorkspaceEntry: (host, payload) =>
    host.forceDeleteWorkspaceEntry(payload.relativePath),
  readHostTextFile: (host, payload) => host.readHostTextFile(payload.absolutePath),
  writeHostTextFile: (host, payload) => host.writeHostTextFile(payload.request),
  statHostTextFile: (host, payload) => host.statHostTextFile(payload.absolutePath),
  classifyLocalFileComposerRoute: (host, payload) =>
    host.classifyLocalFileComposerRoute(payload.absolutePath),
  rewindAndSubmitMessage: (host, payload) => host.rewindAndSubmitMessage(payload.request),
  forkSession: (host, payload) => host.forkSession(payload.request),
  reorderQueuedUserTurn: (host, payload) => host.reorderQueuedUserTurn(payload.request),
  sendQueuedUserTurnNow: (host, payload) => host.sendQueuedUserTurnNow(payload.request),
  removeQueuedUserTurn: (host, payload) => host.removeQueuedUserTurn(payload.request),
  setSubagentViewerTarget: (host, payload) =>
    host.setSubagentViewerTarget(payload.parentToolCallId),
} satisfies { [Command in HostCommandName]: HostCommandHandler<Command> };

export function createHostInvokeDispatch(host: HostCommandDelegate) {
  return (command: HostCommandName, payload?: unknown): Promise<unknown> => {
    const handler = hostCommandDispatch[command] as HostCommandHandler<typeof command>;
    return handler(host, payload as CommandPayloads[typeof command]);
  };
}
