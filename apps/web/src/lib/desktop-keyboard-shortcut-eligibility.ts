import { OPEN_DIALOG_SELECTOR } from "./open-overlay";
import type { DesktopPlatform } from "@spiritagent/api/desktop-bridge";

export type ConversationAbortShortcutContext = {
  activeSurface: "conversation" | "settings" | "marketplace" | "extension-page";
  conversationAbortShortcutEligible: boolean;
};

export type KeyboardEventLike = Pick<
  KeyboardEvent,
  "defaultPrevented" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "code" | "key"
> &
  Partial<Pick<KeyboardEvent, "isComposing" | "keyCode">> & {
    target: EventTarget | null;
  };

export function shouldTriggerConversationAbortShortcut(
  event: KeyboardEventLike,
  context: ConversationAbortShortcutContext,
): boolean {
  if (event.defaultPrevented) {
    return false;
  }
  if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return false;
  }
  if (event.code !== "KeyC") {
    return false;
  }
  if (context.activeSurface !== "conversation") {
    return false;
  }
  if (!context.conversationAbortShortcutEligible) {
    return false;
  }
  const target = event.target as HTMLElement | null;
  if (target?.closest(".workspace-terminal-xterm, .shell-tool-xterm, .xterm, .monaco-editor")) {
    return false;
  }
  if (
    target &&
    (target.tagName === "TEXTAREA" ||
      target.tagName === "INPUT" ||
      target.tagName === "SELECT" ||
      (target.isContentEditable && !target.closest("[data-spirit-surface='composer-surface']")))
  ) {
    return false;
  }
  const selection = typeof window !== "undefined" ? window.getSelection() : null;
  if (selection && !selection.isCollapsed) {
    return false;
  }
  return true;
}

export function resolvePickerShortcutAction(
  event: Pick<KeyboardEventLike, "defaultPrevented" | "key" | "shiftKey" | "altKey"> & {
    modPressed: boolean;
  },
): "quick-picker" | "action-picker" | "file-picker" | null {
  if (event.defaultPrevented || !event.modPressed) {
    return null;
  }
  switch (event.key.toLowerCase()) {
    case "k":
      return event.shiftKey || event.altKey ? null : "quick-picker";
    case "p":
      return event.shiftKey ? "action-picker" : "file-picker";
    default:
      return null;
  }
}

export type SettingsShortcutSurfaceContext = {
  activeSurface: ConversationAbortShortcutContext["activeSurface"];
};

/**
 * The composer and the settings search take focus by themselves when their page opens, so they
 * must not turn off the page's shortcuts.
 */
export function isEditableShortcutTarget(target: HTMLElement | null): boolean {
  if (!target) {
    return false;
  }
  return (
    target.tagName === "TEXTAREA" ||
    (target.tagName === "INPUT" && !target.closest("[data-spirit-surface='settings-search']")) ||
    target.tagName === "SELECT" ||
    (target.isContentEditable && !target.closest("[data-spirit-surface='composer-surface']"))
  );
}

export function hasOpenDialogInDocument(): boolean {
  if (typeof document === "undefined") {
    return false;
  }
  return document.querySelector(OPEN_DIALOG_SELECTOR) !== null;
}

/**
 * Whether the native OS application menu owns the keyboard accelerators for New Thread,
 * Settings, and UI layout zoom (`darwin` only; Windows removes the native menu and Linux sets
 * `registerAccelerator: false` on those menu items so renderer shortcut guards apply consistently).
 */
export function isNativeMenuShortcutOwnerPlatform(platform: DesktopPlatform | undefined): boolean {
  return platform === "darwin";
}

export function resolveModNNewSessionShortcutAction(
  event: Pick<KeyboardEventLike, "defaultPrevented" | "key" | "shiftKey" | "altKey" | "target"> & {
    modPressed: boolean;
  },
): "new-session" | null {
  if (event.defaultPrevented || !event.modPressed || event.shiftKey || event.altKey) {
    return null;
  }
  if (event.key.toLowerCase() !== "n") {
    return null;
  }
  if (isEditableShortcutTarget(event.target as HTMLElement | null)) {
    return null;
  }
  return "new-session";
}

export function resolveModCommaSettingsShortcutAction(
  event: Pick<KeyboardEventLike, "defaultPrevented" | "key" | "shiftKey" | "altKey" | "target"> & {
    modPressed: boolean;
  },
  context: SettingsShortcutSurfaceContext,
): "open-settings" | null {
  if (event.defaultPrevented || !event.modPressed || event.shiftKey || event.altKey) {
    return null;
  }
  if (event.key !== "," && event.key !== "，") {
    return null;
  }
  if (context.activeSurface === "settings") {
    return null;
  }
  const target = event.target as HTMLElement | null;
  if (isEditableShortcutTarget(target)) {
    return null;
  }
  return "open-settings";
}

export function resolveModTNewToolTabShortcutAction(
  event: Pick<KeyboardEventLike, "defaultPrevented" | "key" | "shiftKey" | "altKey"> & {
    modPressed: boolean;
  },
  context: SettingsShortcutSurfaceContext,
): "open-new-tool-tab" | null {
  if (event.defaultPrevented || !event.modPressed || event.shiftKey || event.altKey) {
    return null;
  }
  if (event.key.toLowerCase() !== "t") {
    return null;
  }
  if (context.activeSurface !== "conversation") {
    return null;
  }
  return "open-new-tool-tab";
}

export function resolveModBackslashSplitShortcutAction(
  event: Pick<KeyboardEventLike, "defaultPrevented" | "shiftKey" | "altKey" | "code" | "target"> & {
    modPressed: boolean;
  },
  context: SettingsShortcutSurfaceContext,
): "split-right" | "split-down" | null {
  if (event.defaultPrevented || !event.modPressed || event.altKey) {
    return null;
  }
  if (event.code !== "Backslash") {
    return null;
  }
  if (context.activeSurface !== "conversation") {
    return null;
  }
  const target = event.target as HTMLElement | null;
  if (isEditableShortcutTarget(target)) {
    return null;
  }
  if (target?.closest(".workspace-terminal-xterm, .shell-tool-xterm, .xterm, .monaco-editor")) {
    return null;
  }
  return event.shiftKey ? "split-down" : "split-right";
}

const WORKSPACE_PANEL_SURFACE_SELECTOR = '[data-spirit-surface="workspace-panel"]';

export function isWorkspacePanelTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(WORKSPACE_PANEL_SURFACE_SELECTOR));
}

export type ModDigitIndex = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export type ModDigitShortcutEvent = Pick<
  KeyboardEventLike,
  "defaultPrevented" | "shiftKey" | "altKey" | "code"
> & {
  modPressed: boolean;
};

/** Physical number-row Mod+1..9. Digit 9 is the 9th item, never "last". */
export function parseModDigitIndex(event: ModDigitShortcutEvent): ModDigitIndex | null {
  if (event.defaultPrevented || !event.modPressed || event.shiftKey || event.altKey) {
    return null;
  }
  const match = /^Digit([1-9])$/.exec(event.code);
  if (!match) {
    return null;
  }
  return Number(match[1]) as ModDigitIndex;
}

export type ModDigitShortcutAction = "session" | "tab";

export type ModDigitShortcutContext = {
  workspaceToolsOpen: boolean;
  workspacePanelRegionActive: boolean;
};

/** Route Mod+1..9: open workspace panel focus → tab strip; otherwise sidebar sessions. */
export function resolveModDigitShortcutAction(
  event: ModDigitShortcutEvent & Pick<KeyboardEventLike, "target">,
  context: ModDigitShortcutContext,
): ModDigitShortcutAction | null {
  if (parseModDigitIndex(event) == null) {
    return null;
  }
  if (!context.workspaceToolsOpen) return "session";
  // File tree clicks can leave focus on body. Only use the last interaction
  // when there is no focused control to identify the shortcut's owner.
  const target = event.target;
  const inPanel =
    target instanceof Element && target !== document.body && target !== document.documentElement
      ? isWorkspacePanelTarget(target)
      : context.workspacePanelRegionActive;
  return inPanel ? "tab" : "session";
}

export function shouldTriggerEscapeShortcut(event: KeyboardEventLike): boolean {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229) {
    return false;
  }
  if (event.key !== "Escape") {
    return false;
  }
  if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return false;
  }
  if (hasOpenDialogInDocument()) {
    return false;
  }
  const target = event.target as HTMLElement | null;
  if (isEditableShortcutTarget(target)) {
    return false;
  }
  return true;
}

export function shouldTriggerSettingsEscapeShortcut(
  event: KeyboardEventLike,
  context: SettingsShortcutSurfaceContext,
): boolean {
  return context.activeSurface === "settings" && shouldTriggerEscapeShortcut(event);
}

export type HistoryNavigationShortcutAction = "back" | "forward";

export function resolveModBracketHistoryShortcutAction(
  event: Pick<KeyboardEventLike, "defaultPrevented" | "shiftKey" | "altKey" | "code" | "target"> & {
    modPressed: boolean;
    isComposing?: boolean;
  },
): HistoryNavigationShortcutAction | null {
  if (
    event.defaultPrevented ||
    event.isComposing ||
    !event.modPressed ||
    event.shiftKey ||
    event.altKey
  ) {
    return null;
  }
  if (event.code !== "BracketLeft" && event.code !== "BracketRight") {
    return null;
  }
  if (hasOpenDialogInDocument()) {
    return null;
  }
  const target = event.target as HTMLElement | null;
  if (target?.closest(".workspace-terminal-xterm, .shell-tool-xterm, .xterm, .monaco-editor")) {
    return null;
  }
  return event.code === "BracketLeft" ? "back" : "forward";
}
