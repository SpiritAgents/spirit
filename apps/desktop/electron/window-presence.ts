import { BrowserWindow, powerMonitor } from "electron";

import { refreshDesktopAttention } from "./desktop-attention.js";

export interface PresenceWindowLike {
  isDestroyed(): boolean;
  isMinimized(): boolean;
  isVisible(): boolean;
  isFocused(): boolean;
  webContents?: {
    isDestroyed(): boolean;
    isDevToolsFocused?: () => boolean;
  };
}

let mainWindowRef: BrowserWindow | undefined;
let screenLocked = false;
let screenLockTrackingRegistered = false;

function recomputeAway(): void {
  refreshDesktopAttention(isAppAwayFromUser());
}

export function registerWindowPresence(mainWindow: BrowserWindow): void {
  mainWindowRef = mainWindow;
  mainWindow.on("blur", recomputeAway);
  mainWindow.on("focus", recomputeAway);
  mainWindow.on("minimize", recomputeAway);
  mainWindow.on("restore", recomputeAway);
  mainWindow.on("hide", recomputeAway);
  mainWindow.on("show", recomputeAway);
  mainWindow.webContents?.on("devtools-focused", recomputeAway);
  mainWindow.webContents?.on("devtools-closed", recomputeAway);
  recomputeAway();
}

/**
 * A locked screen counts as away even while the window keeps focus. Electron emits these events
 * on macOS and Windows only; elsewhere the lock state is never observed and focus decides alone.
 * Call after `app.whenReady()`, which `powerMonitor` requires.
 */
export function registerScreenLockPresence(): void {
  if (screenLockTrackingRegistered) {
    return;
  }
  screenLockTrackingRegistered = true;
  powerMonitor.on("lock-screen", () => {
    screenLocked = true;
    recomputeAway();
  });
  powerMonitor.on("unlock-screen", () => {
    screenLocked = false;
    recomputeAway();
  });
}

export function computeAppAwayFromUser(
  windows: readonly PresenceWindowLike[],
  isScreenLocked: boolean,
): boolean {
  if (isScreenLocked) {
    return true;
  }
  for (const window of windows) {
    if (window.isDestroyed()) {
      continue;
    }
    if (!window.isMinimized() && window.isVisible() && window.isFocused()) {
      return false;
    }
    const wc = window.webContents;
    if (wc && !wc.isDestroyed() && typeof wc.isDevToolsFocused === "function") {
      if (wc.isDevToolsFocused()) {
        return false;
      }
    }
  }
  return true;
}

export function isAppAwayFromUser(): boolean {
  const allWindows = BrowserWindow.getAllWindows();
  const candidates: PresenceWindowLike[] =
    mainWindowRef && !allWindows.includes(mainWindowRef)
      ? [mainWindowRef, ...allWindows]
      : allWindows;
  return computeAppAwayFromUser(candidates, screenLocked);
}

export function getAppAwayFromUser(): boolean {
  return isAppAwayFromUser();
}
