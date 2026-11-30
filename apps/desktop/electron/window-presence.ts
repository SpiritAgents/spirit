import { BrowserWindow, powerMonitor } from "electron";

import { refreshDesktopAttention } from "./desktop-attention.js";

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

export function isAppAwayFromUser(): boolean {
  if (screenLocked) {
    return true;
  }
  const window = mainWindowRef;
  if (!window || window.isDestroyed()) {
    return true;
  }
  if (window.isMinimized()) {
    return true;
  }
  return !window.isFocused();
}

export function getAppAwayFromUser(): boolean {
  return isAppAwayFromUser();
}
