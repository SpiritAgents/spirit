import { clipboard, contextBridge, ipcRenderer, webFrame, webUtils } from "electron";

import type { CommandPayloads } from "@spiritagent/api/command-payloads";
import type { HostCommandName } from "@spiritagent/api/commands";
import type {
  DesktopNotificationTarget,
  DesktopPlatform,
  EditCommand,
  EditCommandState,
  SpiritDesktopApi,
} from "@spiritagent/api/desktop-bridge";
import type { TranslucencyPreference } from "@spiritagent/api/lib/translucency";

type UiLayoutZoomAction = "in" | "out" | "reset";

type DesktopCommandKey = keyof SpiritDesktopApi & HostCommandName;

type RequestWrappedCommand = {
  [K in DesktopCommandKey]: CommandPayloads[K] extends { request?: unknown } ? K : never;
}[DesktopCommandKey];

type VoidDesktopCommand = {
  [K in DesktopCommandKey]: undefined extends CommandPayloads[K]
    ? Parameters<SpiritDesktopApi[K]> extends []
      ? K
      : never
    : never;
}[DesktopCommandKey];

type DirectPayloadCommand = {
  [K in DesktopCommandKey]: K extends RequestWrappedCommand | VoidDesktopCommand
    ? never
    : Parameters<SpiritDesktopApi[K]> extends [unknown?]
      ? K
      : never;
}[DesktopCommandKey];

function invokeDesktopCommand<K extends DesktopCommandKey>(
  command: K,
  ...payload: undefined extends CommandPayloads[K]
    ? [payload?: CommandPayloads[K]]
    : [payload: CommandPayloads[K]]
): ReturnType<SpiritDesktopApi[K]> {
  return (
    payload.length === 0
      ? ipcRenderer.invoke("desktop:invoke", command)
      : ipcRenderer.invoke("desktop:invoke", command, payload[0])
  ) as ReturnType<SpiritDesktopApi[K]>;
}

function forwardRequestCommands<const K extends readonly RequestWrappedCommand[]>(
  commands: K,
): Pick<SpiritDesktopApi, K[number]> {
  const entries = commands.map((command) => [
    command,
    (request?: unknown) => ipcRenderer.invoke("desktop:invoke", command, { request }),
  ]);
  return Object.fromEntries(entries) as Pick<SpiritDesktopApi, K[number]>;
}

function forwardVoidCommands<const K extends readonly VoidDesktopCommand[]>(
  commands: K,
): Pick<SpiritDesktopApi, K[number]> {
  const entries = commands.map((command) => [
    command,
    () => ipcRenderer.invoke("desktop:invoke", command),
  ]);
  return Object.fromEntries(entries) as Pick<SpiritDesktopApi, K[number]>;
}

function forwardDirectCommands<const K extends readonly DirectPayloadCommand[]>(
  commands: K,
): Pick<SpiritDesktopApi, K[number]> {
  const entries = commands.map((command) => [
    command,
    (payload?: unknown) => ipcRenderer.invoke("desktop:invoke", command, payload),
  ]);
  return Object.fromEntries(entries) as Pick<SpiritDesktopApi, K[number]>;
}

function subscribeIpcChannel<T>(channel: string, callback: (payload: T) => void): () => void {
  const listener = (_event: Electron.IpcRendererEvent, payload: T) => {
    callback(payload);
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

function createBufferedSignalChannel(channel: string): (callback: () => void) => () => void {
  const subscribers = new Set<() => void>();
  let pending = false;

  ipcRenderer.on(channel, () => {
    if (subscribers.size > 0) {
      for (const callback of subscribers) {
        callback();
      }
      return;
    }
    pending = true;
  });

  return (callback: () => void) => {
    subscribers.add(callback);
    if (pending) {
      pending = false;
      callback();
    }
    return () => {
      subscribers.delete(callback);
    };
  };
}

function createBufferedParsedChannel<T>(
  channel: string,
  parse: (value: unknown) => T | null,
): (callback: (value: T) => void) => () => void {
  const subscribers = new Set<(value: T) => void>();
  let pending: T | null = null;

  ipcRenderer.on(channel, (_event, raw: unknown) => {
    const value = parse(raw);
    if (value === null) {
      return;
    }
    if (subscribers.size > 0) {
      for (const callback of subscribers) {
        callback(value);
      }
      return;
    }
    pending = value;
  });

  return (callback: (value: T) => void) => {
    subscribers.add(callback);
    if (pending !== null) {
      const value = pending;
      pending = null;
      callback(value);
    }
    return () => {
      subscribers.delete(callback);
    };
  };
}

function createBufferedValueChannel<T>(
  channel: string,
  guard: (value: unknown) => value is T,
): (callback: (value: T) => void) => () => void {
  return createBufferedParsedChannel(channel, (value) => (guard(value) ? value : null));
}

function parseOpenUrlPayload(value: unknown): string | null {
  if (!value || typeof value !== "object") {
    return null;
  }
  const url = (value as { url?: unknown }).url;
  if (typeof url !== "string") {
    return null;
  }
  const trimmed = url.trim();
  return trimmed ? trimmed : null;
}

function parseNotificationTarget(value: unknown): DesktopNotificationTarget | null {
  if (!value || typeof value !== "object") return null;
  const { kind, sessionId, extensionId, contributionId, route } = value as Record<string, unknown>;
  if (kind === "session") {
    return typeof sessionId === "string" && sessionId.trim()
      ? { kind, sessionId: sessionId.trim() }
      : null;
  }
  if (
    kind !== "page" ||
    typeof extensionId !== "string" ||
    !extensionId.trim() ||
    typeof contributionId !== "string" ||
    !contributionId.trim() ||
    (route !== undefined && typeof route !== "string")
  )
    return null;
  return { kind, extensionId, contributionId, ...(route !== undefined ? { route } : {}) };
}

function isUiLayoutZoomAction(value: unknown): value is UiLayoutZoomAction {
  return value === "in" || value === "out" || value === "reset";
}

const EDIT_COMMANDS = new Set<EditCommand>(["undo", "redo", "cut", "copy", "paste", "selectAll"]);

function isEditCommand(value: unknown): value is EditCommand {
  return typeof value === "string" && EDIT_COMMANDS.has(value as EditCommand);
}

/**
 * Keep prefix and query-pair format in sync with `DESKTOP_BOOTSTRAP_FLAGS_ARG_PREFIX` and
 * `formatDesktopBootstrapFlagsArg` in `apps/desktop/electron/desktop-config-flags.ts`.
 * Preload is compiled standalone for Electron's sandbox and cannot import local runtime modules.
 */
const DESKTOP_BOOTSTRAP_FLAGS_ARG_PREFIX = "--spirit-bootstrap-flags=";
const BOOTSTRAP_FLAGS_SESSION_KEY = "__spirit_bootstrap_flags_v1__";

type CachedBootstrapFlags = {
  translucency?: TranslucencyPreference;
  onboardingCompleted?: boolean;
  osPrefersDark?: boolean;
};

function isTranslucencyPreference(value: unknown): value is TranslucencyPreference {
  return value === "off" || value === "sidebar" || value === "all";
}

function parseBootstrapFlagsFromArgv(argv: readonly string[]): CachedBootstrapFlags {
  const result: CachedBootstrapFlags = {};
  for (let i = argv.length - 1; i >= 0; i -= 1) {
    const entry = argv[i];
    if (typeof entry !== "string" || !entry.startsWith(DESKTOP_BOOTSTRAP_FLAGS_ARG_PREFIX)) {
      continue;
    }
    const payload = entry.slice(DESKTOP_BOOTSTRAP_FLAGS_ARG_PREFIX.length);
    for (const pair of payload.split("&")) {
      const eq = pair.indexOf("=");
      if (eq <= 0) {
        continue;
      }
      const key = pair.slice(0, eq);
      const val = pair.slice(eq + 1);
      if (key === "translucency" && isTranslucencyPreference(val)) {
        result.translucency = val;
      } else if (key === "onboardingCompleted" && (val === "0" || val === "1")) {
        result.onboardingCompleted = val === "1";
      } else if (key === "osPrefersDark" && (val === "0" || val === "1")) {
        result.osPrefersDark = val === "1";
      }
    }
    break;
  }
  return result;
}

type PreloadStorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

type PreloadGlobalLike = {
  sessionStorage?: PreloadStorageLike;
  location?: { protocol?: string };
};

function getPreloadSessionStorage(): PreloadStorageLike | null {
  try {
    const g = globalThis as unknown as PreloadGlobalLike;
    if (!g.sessionStorage || g.location?.protocol === "data:") {
      return null;
    }
    return g.sessionStorage;
  } catch {
    return null;
  }
}

function readBootstrapFlagsFromSessionStorage(): CachedBootstrapFlags {
  try {
    const storage = getPreloadSessionStorage();
    if (!storage) {
      return {};
    }
    const raw = storage.getItem(BOOTSTRAP_FLAGS_SESSION_KEY);
    if (!raw) {
      return {};
    }
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") {
      return {};
    }
    const result: CachedBootstrapFlags = {};
    if (isTranslucencyPreference(parsed.translucency)) {
      result.translucency = parsed.translucency;
    }
    if (typeof parsed.onboardingCompleted === "boolean") {
      result.onboardingCompleted = parsed.onboardingCompleted;
    }
    if (typeof parsed.osPrefersDark === "boolean") {
      result.osPrefersDark = parsed.osPrefersDark;
    }
    return result;
  } catch {
    return {};
  }
}

function writeBootstrapFlagsToSessionStorage(flags: CachedBootstrapFlags): void {
  try {
    const storage = getPreloadSessionStorage();
    if (!storage) {
      return;
    }
    storage.setItem(BOOTSTRAP_FLAGS_SESSION_KEY, JSON.stringify(flags));
  } catch {
    // Ignore storage quota or opaque-origin errors.
  }
}

const cachedBootstrapFlags: CachedBootstrapFlags = {
  ...parseBootstrapFlagsFromArgv(Array.isArray(process.argv) ? process.argv : []),
  ...readBootstrapFlagsFromSessionStorage(),
};

ipcRenderer.on("desktop:bootstrap-flags-updated", (_event, raw: unknown) => {
  if (!raw || typeof raw !== "object") {
    return;
  }
  const patch = raw as Record<string, unknown>;
  let changed = false;
  if (isTranslucencyPreference(patch.translucency)) {
    cachedBootstrapFlags.translucency = patch.translucency;
    changed = true;
  }
  if (typeof patch.onboardingCompleted === "boolean") {
    cachedBootstrapFlags.onboardingCompleted = patch.onboardingCompleted;
    changed = true;
  }
  if (typeof patch.osPrefersDark === "boolean") {
    cachedBootstrapFlags.osPrefersDark = patch.osPrefersDark;
    changed = true;
  }
  if (changed) {
    writeBootstrapFlagsToSessionStorage(cachedBootstrapFlags);
  }
});

const subscribeNewSession = createBufferedSignalChannel("desktop:new-session");
const subscribeOpenSettings = createBufferedSignalChannel("desktop:open-settings");
const subscribeNotifyRefresh = createBufferedSignalChannel("desktop:notify-refresh");
const subscribeOpenUrl = createBufferedParsedChannel("desktop:open-url", parseOpenUrlPayload);
const subscribeNotificationOpen = createBufferedParsedChannel(
  "desktop:notification-open",
  parseNotificationTarget,
);
const subscribeUiLayoutZoom = createBufferedValueChannel(
  "desktop:ui-layout-zoom",
  isUiLayoutZoomAction,
);
const subscribeEditCommand = createBufferedValueChannel("desktop:edit-command", isEditCommand);
const subscribeEditCommandStateRequest = createBufferedSignalChannel(
  "desktop:request-edit-command-state",
);

const REQUEST_WRAPPED_COMMANDS = [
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
  "rewindAndSubmitMessage",
  "forkSession",
  "reorderQueuedUserTurn",
  "sendQueuedUserTurnNow",
  "removeQueuedUserTurn",
  "replyPendingApproval",
  "replyPendingQuestions",
  "replyWorkspaceCapabilityTrust",
  "resolveExtensionUi",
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
  "listWorkspaceFileReferenceSuggestions",
  "readGitHistory",
  "readGitCommitMessage",
  "searchWorkspaceContent",
  "writeWorkspaceTextFile",
  "writeHostTextFile",
] as const satisfies readonly RequestWrappedCommand[];

const VOID_COMMANDS = [
  "mergeWorktreeToMain",
  "pushGitBranch",
  "refreshGitSnapshot",
  "listDreamsOverview",
  "listTaskMenuItems",
  "consumeFolderOpenTaskTriggers",
  "resetSession",
  "listSessions",
  "primeWorkspaceFileReferenceIndex",
  "getWorkspaceFileReferenceIndex",
  "readGitWorkingTree",
] as const satisfies readonly VoidDesktopCommand[];

const DIRECT_PAYLOAD_COMMANDS = [
  "submitUserTurn",
  "checkoutGitBranch",
  "poll",
  "syncWorkspaceToolTabs",
  "invokeExtensionPageRequest",
  "openExtensionLink",
  "queryExtensionSearch",
  "runExtensionSearchItem",
  "setExtensionTabChrome",
] as const satisfies readonly DirectPayloadCommand[];

const spiritDesktopApi = {
  platform: process.platform as DesktopPlatform,
  /** Fire-and-forget uncaught error report (installed by the renderer itself, main world). */
  reportRendererError(report) {
    ipcRenderer.send("desktop:renderer-error", report);
  },
  readTranslucency() {
    if (cachedBootstrapFlags.translucency !== undefined) {
      return cachedBootstrapFlags.translucency;
    }
    const value = ipcRenderer.sendSync("desktop:read-translucency") as TranslucencyPreference;
    if (isTranslucencyPreference(value)) {
      cachedBootstrapFlags.translucency = value;
    }
    return value;
  },
  readOnboardingCompleted() {
    if (cachedBootstrapFlags.onboardingCompleted !== undefined) {
      return cachedBootstrapFlags.onboardingCompleted;
    }
    const value = ipcRenderer.sendSync("desktop:read-onboarding-completed") as boolean;
    if (typeof value === "boolean") {
      cachedBootstrapFlags.onboardingCompleted = value;
    }
    return value;
  },
  readOsPrefersDark() {
    if (cachedBootstrapFlags.osPrefersDark !== undefined) {
      return cachedBootstrapFlags.osPrefersDark;
    }
    const value = ipcRenderer.sendSync("desktop:read-os-prefers-dark") as boolean;
    if (typeof value === "boolean") {
      cachedBootstrapFlags.osPrefersDark = value;
    }
    return value;
  },
  flushRendererStorage() {
    ipcRenderer.sendSync("desktop:flush-renderer-storage");
  },

  ...forwardRequestCommands(REQUEST_WRAPPED_COMMANDS),
  ...forwardVoidCommands(VOID_COMMANDS),
  ...forwardDirectCommands(DIRECT_PAYLOAD_COMMANDS),

  remoteControlInvoke<T = unknown>(method: string, params: unknown): Promise<T> {
    return ipcRenderer.invoke("desktop:remote-control", method, params) as Promise<T>;
  },
  inspectMcpServer(name) {
    return invokeDesktopCommand("inspectMcpServer", { name });
  },
  exportSession(request) {
    return ipcRenderer.invoke("desktop:export-session", request);
  },
  compactHistory(request) {
    return invokeDesktopCommand("compactHistory", request);
  },
  setApprovalLevel(approvalLevel, sessionId) {
    return invokeDesktopCommand("setApprovalLevel", {
      approvalLevel,
      ...(sessionId ? { sessionId } : {}),
    });
  },
  setPendingGitBranch(branch) {
    return invokeDesktopCommand("setPendingGitBranch", { branch });
  },
  setWorkLocation(workLocation) {
    return invokeDesktopCommand("setWorkLocation", { workLocation });
  },
  abortConversation(request) {
    return invokeDesktopCommand("abortConversation", request ?? {});
  },
  abortShell(toolCallId) {
    return invokeDesktopCommand("abortShell", { toolCallId });
  },
  moveToBackground(toolCallId) {
    return invokeDesktopCommand("moveToBackground", { toolCallId });
  },
  continueAssistantCompletion(messageId) {
    return invokeDesktopCommand("continueAssistantCompletion", { messageId });
  },
  setSubagentViewerTarget(parentToolCallId) {
    return invokeDesktopCommand("setSubagentViewerTarget", { parentToolCallId });
  },
  resolveTaskForRun(key) {
    return invokeDesktopCommand("resolveTaskForRun", { key });
  },
  resolveTaskByLabel(label) {
    return invokeDesktopCommand("resolveTaskByLabel", { label });
  },
  getWorkspaceToolTabs() {
    return ipcRenderer.invoke("desktop:invoke", "getWorkspaceToolTabs", {});
  },
  invokeExtensionWebView(request) {
    return ipcRenderer.invoke("desktop:extension-web-view", request);
  },
  openPathInDefaultApp(absolutePath) {
    return invokeDesktopCommand("openPathInDefaultApp", { absolutePath });
  },
  openSession(sessionId) {
    return invokeDesktopCommand("openSession", { sessionId });
  },
  deleteSession(sessionId) {
    return invokeDesktopCommand("deleteSession", { sessionId });
  },
  renameSession(sessionId, displayName) {
    return invokeDesktopCommand("renameSession", { sessionId, displayName });
  },
  setSessionPinned(sessionId, pinned) {
    return invokeDesktopCommand("setSessionPinned", { sessionId, pinned });
  },
  listWorkspaceExplorerChildren(relativePath) {
    return invokeDesktopCommand("listWorkspaceExplorerChildren", { relativePath });
  },
  readWorkspaceTextFile(relativePath) {
    return invokeDesktopCommand("readWorkspaceTextFile", {
      relativePath,
    });
  },
  revealWorkspaceEntry(relativePath, workspaceRoot) {
    return invokeDesktopCommand("revealWorkspaceEntry", { relativePath, workspaceRoot });
  },
  renameWorkspaceEntry(relativePath, newName) {
    return invokeDesktopCommand("renameWorkspaceEntry", { relativePath, newName });
  },
  createWorkspaceEntry(parentDirectoryRel, name, kind) {
    return invokeDesktopCommand("createWorkspaceEntry", { parentDirectoryRel, name, kind });
  },
  moveWorkspaceEntry(relativePath, targetDirectoryRel) {
    return invokeDesktopCommand("moveWorkspaceEntry", { relativePath, targetDirectoryRel });
  },
  trashWorkspaceEntry(relativePath) {
    return invokeDesktopCommand("trashWorkspaceEntry", { relativePath });
  },
  forceDeleteWorkspaceEntry(relativePath) {
    return invokeDesktopCommand("forceDeleteWorkspaceEntry", { relativePath });
  },
  readHostTextFile(absolutePath) {
    return invokeDesktopCommand("readHostTextFile", { absolutePath });
  },
  statHostTextFile(absolutePath) {
    return invokeDesktopCommand("statHostTextFile", { absolutePath });
  },
  classifyLocalFileComposerRoute(absolutePath) {
    return invokeDesktopCommand("classifyLocalFileComposerRoute", { absolutePath });
  },

  tasksSubscribe(callback) {
    return subscribeIpcChannel("desktop:tasks-updated", callback);
  },
  dreamSubscribe(callback) {
    return subscribeIpcChannel("desktop:dream-updated", callback);
  },
  subscribeExtensionWebViewEvents(callback) {
    return subscribeIpcChannel("desktop:extension-web-view-event", callback);
  },
  subscribeExtensionPageEvents(callback) {
    return subscribeIpcChannel("desktop:extension-page-event", callback);
  },
  subscribeWorkspaceToolTabsUpdates(callback) {
    return subscribeIpcChannel("desktop:workspace-tool-tabs-updated", callback);
  },

  pickWorkspaceDirectory() {
    return ipcRenderer.invoke("desktop:pick-workspace-directory");
  },
  pickLocalFile() {
    return ipcRenderer.invoke("desktop:pick-local-file");
  },
  getPathForDroppedFile(file) {
    return webUtils.getPathForFile(file);
  },
  ingestClipboardImage() {
    return ipcRenderer.invoke("desktop:ingest-clipboard-image");
  },
  listSystemFonts() {
    return ipcRenderer.invoke("desktop:list-system-fonts");
  },
  readLocalImagePreviewDataUrl(filePath) {
    return ipcRenderer.invoke("desktop:read-local-image-preview", { filePath });
  },
  readManagedImagePreviewDataUrl(reference) {
    return ipcRenderer.invoke("desktop:read-managed-image-preview", { reference });
  },
  readLocalVideoPreviewUrl(filePath) {
    return ipcRenderer.invoke("desktop:read-local-video-preview", { filePath });
  },
  readManagedVideoPreviewUrl(reference) {
    return ipcRenderer.invoke("desktop:read-managed-video-preview", { reference });
  },
  saveLocalImageAs(filePath) {
    return ipcRenderer.invoke("desktop:save-local-image-as", { filePath });
  },
  syncWindowFrame(request) {
    return ipcRenderer.invoke("desktop:sync-window-frame", request) as Promise<boolean>;
  },
  notifyLaunchSplashReady() {
    ipcRenderer.send("desktop:launch-splash-ready");
  },
  syncTrafficLightPosition(position) {
    return ipcRenderer.invoke("desktop:sync-traffic-light-position", position);
  },
  setUiLayoutScale(scale) {
    // Apply synchronously via webFrame so the zoom lands in the same task as the keypress
    // while persistence to the launch-time cache remains fire-and-forget.
    webFrame.setZoomFactor(scale);
    ipcRenderer.send("desktop:persist-ui-layout-scale", scale);
  },
  executeWindowAction(action) {
    return ipcRenderer.invoke("desktop:execute-window-action", action);
  },
  ptyCreate(request) {
    return ipcRenderer.invoke("desktop:pty-create", request);
  },
  ptyWrite(id, data) {
    ipcRenderer.send("desktop:pty-write", { id, data });
  },
  ptyResize(id, cols, rows) {
    ipcRenderer.send("desktop:pty-resize", { id, cols, rows });
  },
  ptyKill(id) {
    return ipcRenderer.invoke("desktop:pty-kill", id);
  },
  openSystemTerminal(cwd) {
    return ipcRenderer.invoke("desktop:open-system-terminal", cwd);
  },
  openUrl(url) {
    return ipcRenderer.invoke("desktop:open-url", { url });
  },
  openEmailComposer(email) {
    return ipcRenderer.invoke("desktop:open-email-composer", { email });
  },
  subscribeOpenUrl,
  ingestBrowserElementScreenshot(base64) {
    return ipcRenderer.invoke("desktop:ingest-browser-element-screenshot", { base64 });
  },
  readClipboardText() {
    return clipboard.readText();
  },
  writeClipboardText(text) {
    clipboard.writeText(text);
  },
  readClipboardContentKinds() {
    const formats = clipboard.availableFormats();
    const hasTextFormat = formats.some((format) => format.startsWith("text/"));
    return {
      hasText: hasTextFormat && clipboard.readText().length > 0,
      hasImage: formats.some((format) => format.startsWith("image/")),
      // Chromium normalizes OS file-copy flavors (NSFilenamesPboardType, CF_HDROP, …) to text/uri-list.
      hasFile: formats.includes("text/uri-list"),
    };
  },
  readClipboardFilePaths() {
    const result = ipcRenderer.sendSync("desktop:read-clipboard-file-paths");
    return Array.isArray(result)
      ? result.filter((entry): entry is string => typeof entry === "string" && entry.length > 0)
      : [];
  },
  pasteIntoFocusedContent() {
    ipcRenderer.send("desktop:paste-into-focused-content");
  },
  ptySubscribe(callbacks) {
    const unsubData = subscribeIpcChannel("desktop:pty-data", callbacks.onData);
    const unsubExit = subscribeIpcChannel("desktop:pty-exit", callbacks.onExit);
    const unsubTitle = subscribeIpcChannel<{ id: string; title: string }>(
      "desktop:pty-process-title",
      (payload) => {
        callbacks.onProcessTitle?.(payload);
      },
    );
    return () => {
      unsubData();
      unsubExit();
      unsubTitle();
    };
  },
  getWindowFullScreen() {
    return ipcRenderer.invoke("desktop:get-window-fullscreen") as Promise<boolean>;
  },
  subscribeWindowFullScreen(callback) {
    return subscribeIpcChannel<boolean>("desktop:window-fullscreen-changed", (fullScreen) => {
      callback(fullScreen === true);
    });
  },
  subscribeNotifyRefresh,
  subscribeNotificationOpen,
  subscribeNewSession,
  subscribeOpenSettings,
  subscribeUiLayoutZoom,
  syncEditCommandState(state: EditCommandState) {
    ipcRenderer.send("desktop:sync-edit-command-state", state);
  },
  subscribeEditCommand,
  subscribeEditCommandStateRequest,
} satisfies SpiritDesktopApi;

contextBridge.exposeInMainWorld("spiritDesktop", spiritDesktopApi);
