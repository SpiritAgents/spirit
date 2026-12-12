import type { DesktopShellBridge, SpiritDesktopApi } from "@spiritagent/api/desktop-bridge";
import type { RemoteControlEnrollment, RemoteControlState } from "@spiritagent/remote-control";

import type { HostApi } from "../host-api";

type SharedBridgeMethodKey = {
  [K in keyof HostApi & keyof SpiritDesktopApi]: NonNullable<HostApi[K]> extends (
    ...args: never[]
  ) => unknown
    ? SpiritDesktopApi[K] extends NonNullable<HostApi[K]>
      ? K
      : never
    : never;
}[keyof HostApi & keyof SpiritDesktopApi];

const ELECTRON_PASSTHROUGH_METHODS = [
  "bootstrap",
  "syncLocale",
  "rememberWorkspaceRoot",
  "forgetWorkspace",
  "commitChanges",
  "updateConfig",
  "providerListCatalog",
  "providerListInstances",
  "providerConnect",
  "providerDisconnect",
  "providerModelsRefresh",
  "providerManualModelsAdd",
  "providerManualModelsRemove",
  "providerModelsUpdatePreferences",
  "providerAuthBegin",
  "providerAuthPoll",
  "providerAuthCancel",
  "openExternalUrl",
  "fetchLinkPreview",
  "addMcpServer",
  "deleteMcpServer",
  "saveHookEntry",
  "deleteHookEntry",
  "inspectMcpServer",
  "mcpAppReadResource",
  "mcpAppCallTool",
  "mcpAppUpdateModelContext",
  "importExtension",
  "installBuiltInExtension",
  "addMarketplaceSource",
  "removeMarketplaceSource",
  "installMarketplaceExtension",
  "updateExtension",
  "deleteExtension",
  "setExtensionEnabled",
  "invokeExtensionAction",
  "updateExtensionSettings",
  "createRule",
  "createSkill",
  "deleteRule",
  "deleteSkill",
  "submitGitChip",
  "submitStartImplementing",
  "exportSession",
  "compactHistory",
  "submitUserTurn",
  "setLoopEnabled",
  "setApprovalLevel",
  "setPendingGitBranch",
  "setWorkLocation",
  "checkoutGitBranch",
  "mergeWorktreeToMain",
  "pushGitBranch",
  "refreshGitSnapshot",
  "abortConversation",
  "abortShell",
  "moveToBackground",
  "continueAssistantCompletion",
  "rewindAndSubmitMessage",
  "forkSession",
  "reorderQueuedUserTurn",
  "sendQueuedUserTurnNow",
  "removeQueuedUserTurn",
  "poll",
  "setSubagentViewerTarget",
  "listDreamsOverview",
  "resolveAutomationTriggerMenu",
  "cancelAutomationTriggerMenu",
  "validateAutomationTrigger",
  "listAutomations",
  "getAutomation",
  "createAutomation",
  "updateAutomation",
  "deleteAutomation",
  "setAutomationEnabled",
  "listTaskMenuItems",
  "resolveTaskForRun",
  "resolveTaskByLabel",
  "consumeFolderOpenTaskTriggers",
  "replyPendingApproval",
  "replyPendingQuestions",
  "replyWorkspaceCapabilityTrust",
  "resolveExtensionUi",
  "getWorkspaceToolTabs",
  "syncWorkspaceToolTabs",
  "subscribeWorkspaceToolTabsUpdates",
  "invokeExtensionViewRequest",
  "openExtensionLink",
  "invokeExtensionTabRequest",
  "setExtensionTabChrome",
  "subscribeExtensionTabEvents",
  "invokeExtensionWebView",
  "subscribeExtensionWebViewEvents",
  "openPathInDefaultApp",
  "resetSession",
  "listSessions",
  "openSession",
  "beginSplitPaneSession",
  "beginSideChatPaneSession",
  "forkSessionIntoSideChat",
  "setVisiblePaneSessions",
  "syncSplitPaneSessions",
  "focusPaneSession",
  "closeSplitPaneSession",
  "switchPaneWorkspace",
  "switchPaneModel",
  "setPanePendingGitBranch",
  "setPaneWorkLocation",
  "checkoutPaneGitBranch",
  "deleteSession",
  "renameSession",
  "setSessionPinned",
  "listWorkspaceFileReferenceSuggestions",
  "requestCodeCompletion",
  "abortCodeCompletion",
  "recordCodeCompletionFileState",
  "primeWorkspaceFileReferenceIndex",
  "getWorkspaceFileReferenceIndex",
  "listWorkspaceExplorerChildren",
  "readGitWorkingTree",
  "readGitHistory",
  "readGitCommitMessage",
  "readWorkspaceTextFile",
  "searchWorkspaceContent",
  "writeWorkspaceTextFile",
  "revealWorkspaceEntry",
  "renameWorkspaceEntry",
  "createWorkspaceEntry",
  "moveWorkspaceEntry",
  "trashWorkspaceEntry",
  "forceDeleteWorkspaceEntry",
  "readHostTextFile",
  "writeHostTextFile",
  "statHostTextFile",
  "classifyLocalFileComposerRoute",
  "pickWorkspaceDirectory",
  "pickLocalFile",
  "getPathForDroppedFile",
  "ingestClipboardImage",
  "readLocalImagePreviewDataUrl",
  "readManagedImagePreviewDataUrl",
  "readLocalVideoPreviewUrl",
  "readManagedVideoPreviewUrl",
  "saveLocalImageAs",
] as const satisfies readonly SharedBridgeMethodKey[];

function forwardBridgeMethods<const K extends readonly SharedBridgeMethodKey[]>(
  bridge: SpiritDesktopApi,
  keys: K,
): { [P in K[number]]: NonNullable<HostApi[P]> } {
  const entries = keys.map((key) => [
    key,
    (...args: unknown[]) => (bridge[key] as (...callArgs: unknown[]) => unknown)(...args),
  ]);
  return Object.fromEntries(entries) as { [P in K[number]]: NonNullable<HostApi[P]> };
}

/** True only when running inside the Spirit Electron shell with preload injected. */
export function isElectronHostBridgeAvailable(): boolean {
  return typeof window !== "undefined" && Boolean(window.spiritDesktop);
}

/**
 * Returns the native Electron shell bridge (`DesktopShellBridge`) for pre-mount boot reads
 * and shell-level helpers without exposing raw RPC commands or leaking `window.spiritDesktop`
 * outside this adapter.
 */
export function getElectronShellBridge(): DesktopShellBridge | undefined {
  return typeof window !== "undefined" ? window.spiritDesktop : undefined;
}

/**
 * Opens an external URL in the OS default browser via the Electron preload bridge.
 * Returns `false` outside Electron so callers can fall back to `window.open`.
 */
export async function openElectronExternalUrl(url: string): Promise<boolean> {
  if (typeof window === "undefined" || !window.spiritDesktop) {
    return false;
  }
  await window.spiritDesktop.openExternalUrl({ url });
  return true;
}

export async function createElectronHostApi(): Promise<HostApi> {
  if (typeof window === "undefined" || !window.spiritDesktop) {
    throw new Error("Electron host bridge is unavailable.");
  }

  const bridge = window.spiritDesktop;

  return {
    kind: "electron",
    shell: bridge,
    ...forwardBridgeMethods(bridge, ELECTRON_PASSTHROUGH_METHODS),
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
    subscribeTasksUpdates(callback) {
      return bridge.tasksSubscribe(callback);
    },
    subscribeDreamUpdates(callback) {
      return bridge.dreamSubscribe(callback);
    },
    subscribeAutomationsUpdates(callback) {
      return bridge.automationsSubscribe(callback);
    },
  } satisfies HostApi;
}
