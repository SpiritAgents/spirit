import type { CommandPayloads } from "@spiritagent/api/command-payloads";
import type { HostCommandName } from "@spiritagent/api/commands";

/** Host commands whose payload must be tagged with the invoking BrowserWindow's `windowId`. */
export type WindowScopedDesktopCommand = {
  [K in HostCommandName]: CommandPayloads[K] extends { windowId: string } ? K : never;
}[HostCommandName];

const WINDOW_SCOPED_COMMAND_LIST = [
  "getWorkspaceToolTabs",
  "syncWorkspaceToolTabs",
  "invokeExtensionViewRequest",
  "openExtensionLink",
  "invokeExtensionTabRequest",
  "setExtensionTabChrome",
] as const satisfies readonly WindowScopedDesktopCommand[];

/**
 * Exhaustive compile-time-checked allowlist of host commands accepted on `desktop:invoke`.
 * Adding a new `HostCommandName` in `@spiritagent/api/commands` requires updating this map,
 * preventing drift between the shared contract and the main-process IPC boundary.
 */
const DESKTOP_INVOKE_COMMAND_MODES: Record<HostCommandName, "standard" | "window-scoped"> = {
  bootstrap: "standard",
  syncLocale: "standard",
  rememberWorkspaceRoot: "standard",
  forgetWorkspace: "standard",
  commitChanges: "standard",
  updateConfig: "standard",
  providerListCatalog: "standard",
  providerListInstances: "standard",
  providerConnect: "standard",
  providerDisconnect: "standard",
  providerModelsRefresh: "standard",
  providerManualModelsAdd: "standard",
  providerManualModelsRemove: "standard",
  providerModelsUpdatePreferences: "standard",
  providerAuthBegin: "standard",
  providerAuthPoll: "standard",
  providerAuthCancel: "standard",
  openExternalUrl: "standard",
  fetchLinkPreview: "standard",
  addMcpServer: "standard",
  deleteMcpServer: "standard",
  saveHookEntry: "standard",
  deleteHookEntry: "standard",
  inspectMcpServer: "standard",
  mcpAppReadResource: "standard",
  mcpAppCallTool: "standard",
  mcpAppUpdateModelContext: "standard",
  importExtension: "standard",
  installBuiltInExtension: "standard",
  addMarketplaceSource: "standard",
  removeMarketplaceSource: "standard",
  installMarketplaceExtension: "standard",
  updateExtension: "standard",
  deleteExtension: "standard",
  setExtensionEnabled: "standard",
  invokeExtensionAction: "standard",
  updateExtensionSettings: "standard",
  createRule: "standard",
  createSkill: "standard",
  deleteRule: "standard",
  deleteSkill: "standard",
  submitGitChip: "standard",
  submitStartImplementing: "standard",
  exportSession: "standard",
  compactHistory: "standard",
  submitUserTurn: "standard",
  setLoopEnabled: "standard",
  setApprovalLevel: "standard",
  setPendingGitBranch: "standard",
  setWorkLocation: "standard",
  checkoutGitBranch: "standard",
  mergeWorktreeToMain: "standard",
  pushGitBranch: "standard",
  refreshGitSnapshot: "standard",
  readGitWorkingTree: "standard",
  readGitHistory: "standard",
  readGitCommitMessage: "standard",
  abortConversation: "standard",
  abortShell: "standard",
  moveToBackground: "standard",
  continueAssistantCompletion: "standard",
  poll: "standard",
  listDreamsOverview: "standard",
  resolveAutomationTriggerMenu: "standard",
  cancelAutomationTriggerMenu: "standard",
  validateAutomationTrigger: "standard",
  listAutomations: "standard",
  getAutomation: "standard",
  createAutomation: "standard",
  updateAutomation: "standard",
  deleteAutomation: "standard",
  setAutomationEnabled: "standard",
  listTaskMenuItems: "standard",
  resolveTaskForRun: "standard",
  resolveTaskByLabel: "standard",
  consumeFolderOpenTaskTriggers: "standard",
  replyPendingApproval: "standard",
  replyPendingQuestions: "standard",
  replyWorkspaceCapabilityTrust: "standard",
  resolveExtensionUi: "standard",
  resolveExtensionUiAsset: "standard",
  replyExtensionHostRequest: "standard",
  getWorkspaceToolTabs: "window-scoped",
  syncWorkspaceToolTabs: "window-scoped",
  invokeExtensionViewRequest: "window-scoped",
  openExtensionLink: "window-scoped",
  invokeExtensionTabRequest: "window-scoped",
  setExtensionTabChrome: "window-scoped",
  resetSession: "standard",
  listSessions: "standard",
  openSession: "standard",
  beginSplitPaneSession: "standard",
  beginSideChatPaneSession: "standard",
  forkSessionIntoSideChat: "standard",
  setVisiblePaneSessions: "standard",
  syncSplitPaneSessions: "standard",
  focusPaneSession: "standard",
  closeSplitPaneSession: "standard",
  switchPaneWorkspace: "standard",
  switchPaneModel: "standard",
  setPanePendingGitBranch: "standard",
  setPaneWorkLocation: "standard",
  checkoutPaneGitBranch: "standard",
  deleteSession: "standard",
  renameSession: "standard",
  setSessionPinned: "standard",
  listWorkspaceFileReferenceSuggestions: "standard",
  requestCodeCompletion: "standard",
  abortCodeCompletion: "standard",
  recordCodeCompletionFileState: "standard",
  primeWorkspaceFileReferenceIndex: "standard",
  getWorkspaceFileReferenceIndex: "standard",
  listWorkspaceExplorerChildren: "standard",
  readWorkspaceTextFile: "standard",
  searchWorkspaceContent: "standard",
  writeWorkspaceTextFile: "standard",
  revealWorkspaceEntry: "standard",
  openPathInDefaultApp: "standard",
  renameWorkspaceEntry: "standard",
  createWorkspaceEntry: "standard",
  moveWorkspaceEntry: "standard",
  trashWorkspaceEntry: "standard",
  forceDeleteWorkspaceEntry: "standard",
  readHostTextFile: "standard",
  writeHostTextFile: "standard",
  statHostTextFile: "standard",
  classifyLocalFileComposerRoute: "standard",
  rewindAndSubmitMessage: "standard",
  forkSession: "standard",
  reorderQueuedUserTurn: "standard",
  sendQueuedUserTurnNow: "standard",
  removeQueuedUserTurn: "standard",
  setSubagentViewerTarget: "standard",
};

export const WINDOW_SCOPED_DESKTOP_COMMANDS: ReadonlySet<WindowScopedDesktopCommand> = new Set(
  WINDOW_SCOPED_COMMAND_LIST,
);

export function isPlainObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isAllowedDesktopInvokeCommand(command: unknown): command is HostCommandName {
  return typeof command === "string" && Object.hasOwn(DESKTOP_INVOKE_COMMAND_MODES, command);
}

export function isWindowScopedDesktopCommand(
  command: HostCommandName,
): command is WindowScopedDesktopCommand {
  return DESKTOP_INVOKE_COMMAND_MODES[command] === "window-scoped";
}

export function buildRemoteControlParams(
  params: unknown,
  ownerClientId: string,
): Record<string, unknown> {
  return {
    ...(isPlainObjectRecord(params) ? params : {}),
    ownerClientId,
  };
}

export interface DesktopInvokeDispatcherDeps {
  invokeHostCommand: (command: HostCommandName, payload?: unknown) => Promise<unknown>;
}

/**
 * Creates the `desktop:invoke` command dispatcher. Enforces the strict host-command allowlist
 * and binds the authoritative `windowId` onto window-scoped commands after payload spread so
 * a renderer payload cannot spoof another window's identity.
 */
export function createDesktopInvokeDispatcher(deps: DesktopInvokeDispatcherDeps) {
  return function dispatchDesktopInvoke(
    command: unknown,
    payload: unknown,
    resolveWindowId: () => string,
  ): Promise<unknown> {
    if (!isAllowedDesktopInvokeCommand(command)) {
      return Promise.reject(new Error(`Unsupported desktop host command: ${String(command)}`));
    }
    if (isWindowScopedDesktopCommand(command)) {
      const normalizedPayload = isPlainObjectRecord(payload) ? payload : {};
      return deps.invokeHostCommand(command, {
        ...normalizedPayload,
        windowId: resolveWindowId(),
      });
    }
    return deps.invokeHostCommand(command, payload);
  };
}
