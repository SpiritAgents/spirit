import type { HostApi } from "../host-api";
import type { AbortConversationRequest } from "../types";
import type { RemoteControlEnrollment, RemoteControlState } from "@spiritagent/remote-control";
import type {
  MarketplaceInstallCommandResult,
  MarketplaceSourceCommandResult,
  MarketplaceUpdateCommandResult,
} from "../types";

export async function createElectronHostApi(): Promise<HostApi> {
  if (typeof window === "undefined" || !window.spiritDesktop) {
    throw new Error("Electron host bridge is unavailable.");
  }

  const bridge = window.spiritDesktop;

  return {
    kind: "electron",
    bootstrap(request) {
      return bridge.bootstrap(request);
    },
    rememberWorkspaceRoot(request) {
      return bridge.rememberWorkspaceRoot(request);
    },
    forgetWorkspace(request) {
      return bridge.forgetWorkspace(request);
    },
    commitChanges(request) {
      return bridge.commitChanges(request);
    },
    updateConfig(request) {
      return bridge.updateConfig(request);
    },
    pairRemoteControl(request) {
      return bridge.remoteControlInvoke<RemoteControlEnrollment>("remote.pair", {
        ...request,
        output: request.output ?? "svg",
      });
    },
    approveRemoteControlPairing(pairingId) {
      return bridge.remoteControlInvoke<RemoteControlState>("remote.approvePairing", { pairingId });
    },
    rejectRemoteControlPairing(pairingId) {
      return bridge.remoteControlInvoke<RemoteControlEnrollment>("remote.rejectPairing", {
        pairingId,
        output: "svg",
      });
    },
    async cancelRemoteControlPairing(pairingId) {
      await bridge.remoteControlInvoke("remote.cancelPairing", { pairingId });
    },
    revokeRemoteControlDevice(deviceId) {
      return bridge.remoteControlInvoke<RemoteControlState>("remote.revokeDevice", { deviceId });
    },
    addModel(request) {
      return bridge.addModel(request);
    },
    addProviderModels(request) {
      return bridge.addProviderModels(request);
    },
    previewModels(request) {
      return bridge.previewModels(request);
    },
    removeModel(name) {
      return bridge.removeModel(name);
    },
    disconnectProvider(request) {
      return bridge.disconnectProvider(request);
    },
    beginChatGptOAuth(request) {
      return bridge.beginChatGptOAuth(request);
    },
    completeChatGptOAuth(request) {
      return bridge.completeChatGptOAuth(request);
    },
    cancelChatGptOAuth(request) {
      return bridge.cancelChatGptOAuth(request);
    },
    providerListCatalog(request) {
      return bridge.providerListCatalog(request);
    },
    providerListInstances(request) {
      return bridge.providerListInstances(request);
    },
    providerConnect(request) {
      return bridge.providerConnect(request);
    },
    providerUpdateInstance(request) {
      return bridge.providerUpdateInstance(request);
    },
    providerDisconnect(request) {
      return bridge.providerDisconnect(request);
    },
    providerTestConnection(request) {
      return bridge.providerTestConnection(request);
    },
    providerModelsList(request) {
      return bridge.providerModelsList(request);
    },
    providerModelsRefresh(request) {
      return bridge.providerModelsRefresh(request);
    },
    providerModelsAdd(request) {
      return bridge.providerModelsAdd(request);
    },
    providerModelsRemove(request) {
      return bridge.providerModelsRemove(request);
    },
    providerModelsUpdate(request) {
      return bridge.providerModelsUpdate(request);
    },
    providerAuthBegin(request) {
      return bridge.providerAuthBegin(request);
    },
    providerAuthPoll(request) {
      return bridge.providerAuthPoll(request);
    },
    providerAuthCancel(request) {
      return bridge.providerAuthCancel(request);
    },
    providerMediaGenerateImage(request) {
      return bridge.providerMediaGenerateImage(request);
    },
    providerMediaGenerateVideo(request) {
      return bridge.providerMediaGenerateVideo(request);
    },
    providerCodeCompletionRequest(request) {
      return bridge.providerCodeCompletionRequest(request);
    },
    providerWorktreeGenerateNames(request) {
      return bridge.providerWorktreeGenerateNames(request);
    },
    providerMigrate(request) {
      return bridge.providerMigrate(request);
    },
    openExternalUrl(request) {
      return bridge.openExternalUrl(request);
    },
    fetchLinkPreview(request) {
      return bridge.fetchLinkPreview(request);
    },
    addMcpServer(request) {
      return bridge.addMcpServer(request);
    },
    deleteMcpServer(request) {
      return bridge.deleteMcpServer(request);
    },
    saveHookEntry(request) {
      return bridge.saveHookEntry(request);
    },
    deleteHookEntry(request) {
      return bridge.deleteHookEntry(request);
    },
    inspectMcpServer(name) {
      return bridge.inspectMcpServer(name);
    },
    mcpAppReadResource(request) {
      return bridge.mcpAppReadResource(request);
    },
    mcpAppCallTool(request) {
      return bridge.mcpAppCallTool(request);
    },
    mcpAppUpdateModelContext(request) {
      return bridge.mcpAppUpdateModelContext(request);
    },
    importExtension(request) {
      return bridge.importExtension(request);
    },
    installBuiltInExtension(request) {
      return bridge.installBuiltInExtension(request);
    },
    addMarketplaceSource(request) {
      return bridge.addMarketplaceSource(request) as Promise<MarketplaceSourceCommandResult>;
    },
    removeMarketplaceSource(request) {
      return bridge.removeMarketplaceSource(request);
    },
    installMarketplaceExtension(request) {
      return bridge.installMarketplaceExtension(
        request,
      ) as Promise<MarketplaceInstallCommandResult>;
    },
    updateExtension(request) {
      return bridge.updateExtension(request) as Promise<MarketplaceUpdateCommandResult>;
    },
    deleteExtension(request) {
      return bridge.deleteExtension(request);
    },
    setExtensionEnabled(request) {
      return bridge.setExtensionEnabled(request);
    },
    invokeExtensionAction(request) {
      return bridge.invokeExtensionAction(request);
    },
    updateExtensionSettings(request) {
      return bridge.updateExtensionSettings(request);
    },
    createRule(request) {
      return bridge.createRule(request);
    },
    createSkill(request) {
      return bridge.createSkill(request);
    },
    deleteRule(request) {
      return bridge.deleteRule(request);
    },
    deleteSkill(request) {
      return bridge.deleteSkill(request);
    },
    submitSkillSlash(request) {
      return bridge.submitSkillSlash(request);
    },
    submitGitChip(request) {
      return bridge.submitGitChip(request);
    },
    submitStartImplementing() {
      return bridge.submitStartImplementing();
    },
    exportSession() {
      return bridge.exportSession();
    },
    compactHistory() {
      return bridge.compactHistory();
    },
    submitUserTurn(request) {
      return bridge.submitUserTurn(request);
    },
    setLoopEnabled(enabled) {
      return bridge.setLoopEnabled(enabled);
    },
    setApprovalLevel(approvalLevel) {
      return bridge.setApprovalLevel(approvalLevel);
    },
    setPendingGitBranch(branch) {
      return bridge.setPendingGitBranch(branch);
    },
    setWorkLocation(workLocation) {
      return bridge.setWorkLocation(workLocation);
    },
    checkoutGitBranch(request) {
      return bridge.checkoutGitBranch(request);
    },
    mergeWorktreeToMain() {
      return bridge.mergeWorktreeToMain();
    },
    pushGitBranch() {
      return bridge.pushGitBranch();
    },
    refreshGitSnapshot() {
      return bridge.refreshGitSnapshot();
    },
    abortConversation(request?: AbortConversationRequest) {
      return bridge.abortConversation(request);
    },
    abortShell(toolCallId) {
      return bridge.abortShell(toolCallId);
    },
    moveToBackground(toolCallId) {
      return bridge.moveToBackground(toolCallId);
    },
    continueAssistantCompletion(messageId) {
      return bridge.continueAssistantCompletion(messageId);
    },
    rewindAndSubmitMessage(request) {
      return bridge.rewindAndSubmitMessage(request);
    },
    forkSession(request) {
      return bridge.forkSession(request);
    },
    reorderQueuedUserTurn(request) {
      return bridge.reorderQueuedUserTurn(request);
    },
    sendQueuedUserTurnNow(request) {
      return bridge.sendQueuedUserTurnNow(request);
    },
    removeQueuedUserTurn(request) {
      return bridge.removeQueuedUserTurn(request);
    },
    poll(request?: import("../types").PollRequest) {
      return bridge.poll(request);
    },
    setSubagentViewerTarget(parentToolCallId) {
      return bridge.setSubagentViewerTarget(parentToolCallId);
    },
    listDreamsOverview() {
      return bridge.listDreamsOverview();
    },
    resolveAutomationTriggerMenu(request) {
      return bridge.resolveAutomationTriggerMenu(request);
    },
    cancelAutomationTriggerMenu(request) {
      return bridge.cancelAutomationTriggerMenu(request);
    },
    validateAutomationTrigger(request) {
      return bridge.validateAutomationTrigger(request);
    },
    listAutomations() {
      return bridge.listAutomations();
    },
    getAutomation(automationId) {
      return bridge.getAutomation(automationId);
    },
    createAutomation(request) {
      return bridge.createAutomation(request);
    },
    updateAutomation(automationId, patch) {
      return bridge.updateAutomation(automationId, patch);
    },
    deleteAutomation(automationId) {
      return bridge.deleteAutomation(automationId);
    },
    setAutomationEnabled(automationId, enabled) {
      return bridge.setAutomationEnabled(automationId, enabled);
    },
    listTaskMenuItems() {
      return bridge.listTaskMenuItems();
    },
    resolveTaskForRun(key) {
      return bridge.resolveTaskForRun(key);
    },
    resolveTaskByLabel(label) {
      return bridge.resolveTaskByLabel(label);
    },
    consumeFolderOpenTaskTriggers() {
      return bridge.consumeFolderOpenTaskTriggers();
    },
    subscribeTasksUpdates(callback) {
      return bridge.tasksSubscribe(callback);
    },
    subscribeDreamUpdates(callback) {
      return bridge.dreamSubscribe(callback);
    },
    subscribeAutomationsUpdates(callback) {
      return bridge.automationsSubscribe(callback);
    },
    replyPendingApproval(request) {
      return bridge.replyPendingApproval(request);
    },
    replyPendingQuestions(request) {
      return bridge.replyPendingQuestions(request);
    },
    replyWorkspaceCapabilityTrust(request) {
      return bridge.replyWorkspaceCapabilityTrust(request);
    },
    resolveExtensionUi(request) {
      return bridge.resolveExtensionUi(request);
    },
    getWorkspaceToolTabs() {
      return bridge.getWorkspaceToolTabs();
    },
    syncWorkspaceToolTabs(request) {
      return bridge.syncWorkspaceToolTabs(request);
    },
    subscribeWorkspaceToolTabsUpdates(callback) {
      return bridge.subscribeWorkspaceToolTabsUpdates(callback);
    },
    invokeExtensionViewRequest(request) {
      return bridge.invokeExtensionViewRequest(request);
    },
    openExtensionLink(request) {
      return bridge.openExtensionLink(request);
    },
    invokeExtensionTabRequest(request) {
      return bridge.invokeExtensionTabRequest(request);
    },
    setExtensionTabChrome(request) {
      return bridge.setExtensionTabChrome(request);
    },
    subscribeExtensionTabEvents(callback) {
      return bridge.subscribeExtensionTabEvents(callback);
    },
    invokeExtensionWebView(request) {
      return bridge.invokeExtensionWebView(request);
    },
    subscribeExtensionWebViewEvents(callback) {
      return bridge.subscribeExtensionWebViewEvents(callback);
    },
    openPathInDefaultApp(absolutePath) {
      return bridge.openPathInDefaultApp(absolutePath);
    },
    resetSession() {
      return bridge.resetSession();
    },
    listSessions() {
      return bridge.listSessions();
    },
    openSession(sessionId) {
      return bridge.openSession(sessionId);
    },
    beginSplitPaneSession(request) {
      return bridge.beginSplitPaneSession(request);
    },
    beginSideChatPaneSession(request) {
      return bridge.beginSideChatPaneSession(request);
    },
    forkSessionIntoSideChat(request) {
      return bridge.forkSessionIntoSideChat(request);
    },
    setVisiblePaneSessions(request) {
      return bridge.setVisiblePaneSessions(request);
    },
    syncSplitPaneSessions(request) {
      return bridge.syncSplitPaneSessions(request);
    },
    focusPaneSession(request) {
      return bridge.focusPaneSession(request);
    },
    closeSplitPaneSession(request) {
      return bridge.closeSplitPaneSession(request);
    },
    switchPaneWorkspace(request) {
      return bridge.switchPaneWorkspace(request);
    },
    switchPaneModel(request) {
      return bridge.switchPaneModel(request);
    },
    setPanePendingGitBranch(request) {
      return bridge.setPanePendingGitBranch(request);
    },
    setPaneWorkLocation(request) {
      return bridge.setPaneWorkLocation(request);
    },
    checkoutPaneGitBranch(request) {
      return bridge.checkoutPaneGitBranch(request);
    },
    deleteSession(sessionId) {
      return bridge.deleteSession(sessionId);
    },
    renameSession(sessionId, displayName) {
      return bridge.renameSession(sessionId, displayName);
    },
    setSessionPinned(sessionId, pinned) {
      return bridge.setSessionPinned(sessionId, pinned);
    },
    listWorkspaceFileReferenceSuggestions(request) {
      return bridge.listWorkspaceFileReferenceSuggestions(request);
    },
    requestCodeCompletion(request) {
      return bridge.requestCodeCompletion(request);
    },
    abortCodeCompletion() {
      return bridge.abortCodeCompletion();
    },
    recordCodeCompletionFileState(request) {
      return bridge.recordCodeCompletionFileState(request);
    },
    resetCodeCompletionJournal() {
      return bridge.resetCodeCompletionJournal();
    },
    primeWorkspaceFileReferenceIndex() {
      return bridge.primeWorkspaceFileReferenceIndex();
    },
    getWorkspaceFileReferenceIndex() {
      return bridge.getWorkspaceFileReferenceIndex();
    },
    listWorkspaceExplorerChildren(relativePath) {
      return bridge.listWorkspaceExplorerChildren(relativePath);
    },
    readGitWorkingTree() {
      return bridge.readGitWorkingTree();
    },
    readGitHistory(request) {
      return bridge.readGitHistory(request);
    },
    readGitCommitMessage(request) {
      return bridge.readGitCommitMessage(request);
    },

    readWorkspaceTextFile(relativePath, options) {
      return bridge.readWorkspaceTextFile(relativePath, options);
    },
    searchWorkspaceContent(request) {
      return bridge.searchWorkspaceContent(request);
    },
    writeWorkspaceTextFile(request) {
      return bridge.writeWorkspaceTextFile(request);
    },
    revealWorkspaceEntry(relativePath, workspaceRoot) {
      return bridge.revealWorkspaceEntry(relativePath, workspaceRoot);
    },
    renameWorkspaceEntry(relativePath, newName) {
      return bridge.renameWorkspaceEntry(relativePath, newName);
    },
    createWorkspaceEntry(parentDirectoryRel, name, kind) {
      return bridge.createWorkspaceEntry(parentDirectoryRel, name, kind);
    },
    moveWorkspaceEntry(relativePath, targetDirectoryRel) {
      return bridge.moveWorkspaceEntry(relativePath, targetDirectoryRel);
    },
    trashWorkspaceEntry(relativePath) {
      return bridge.trashWorkspaceEntry(relativePath);
    },
    forceDeleteWorkspaceEntry(relativePath) {
      return bridge.forceDeleteWorkspaceEntry(relativePath);
    },
    readHostTextFile(absolutePath) {
      return bridge.readHostTextFile(absolutePath);
    },
    writeHostTextFile(request) {
      return bridge.writeHostTextFile(request);
    },
    statHostTextFile(absolutePath) {
      return bridge.statHostTextFile(absolutePath);
    },
    classifyLocalFileComposerRoute(absolutePath) {
      return bridge.classifyLocalFileComposerRoute(absolutePath);
    },
    pickWorkspaceDirectory() {
      return bridge.pickWorkspaceDirectory();
    },
    pickLocalFile() {
      return bridge.pickLocalFile();
    },
    getPathForDroppedFile(file) {
      return bridge.getPathForDroppedFile(file);
    },
    ingestClipboardImage() {
      return bridge.ingestClipboardImage();
    },
    readLocalImagePreviewDataUrl(filePath) {
      return bridge.readLocalImagePreviewDataUrl(filePath);
    },
    readManagedImagePreviewDataUrl(reference) {
      return bridge.readManagedImagePreviewDataUrl(reference);
    },
    readLocalVideoPreviewUrl(filePath) {
      return bridge.readLocalVideoPreviewUrl(filePath);
    },
    readManagedVideoPreviewUrl(reference) {
      return bridge.readManagedVideoPreviewUrl(reference);
    },
    saveLocalImageAs(filePath) {
      return bridge.saveLocalImageAs(filePath);
    },
  };
}
