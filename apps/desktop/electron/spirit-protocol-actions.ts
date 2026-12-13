import { BrowserWindow } from "electron";

import {
  parseSpiritProtocolUrl,
  type WindowsLaunchAction,
} from "../src/lib/windows-launch-argv.js";

export type SpiritProtocolActionChannel = "desktop:new-session" | "desktop:open-settings";

export type SpiritProtocolActionDeps = {
  focusWindows: () => void | Promise<void>;
  openSession: (sessionId: string) => Promise<void>;
  sendToReadyWindows?: (channel: SpiritProtocolActionChannel) => boolean;
};

let deps: SpiritProtocolActionDeps | undefined;
let initialWindowFlushed = false;
let pendingAction: WindowsLaunchAction | null = null;

export function bindSpiritProtocolActionHandlers(next: SpiritProtocolActionDeps): void {
  deps = next;
}

function defaultSendToReadyWindows(channel: SpiritProtocolActionChannel): boolean {
  let sent = false;
  for (const window of BrowserWindow.getAllWindows()) {
    if (window.isDestroyed() || window.webContents.isDestroyed()) {
      continue;
    }
    if (window.webContents.isLoading()) {
      continue;
    }
    window.webContents.send(channel);
    sent = true;
  }
  return sent;
}

function sendChannel(channel: SpiritProtocolActionChannel): boolean {
  return (deps?.sendToReadyWindows ?? defaultSendToReadyWindows)(channel);
}

async function dispatchBoundAction(
  action: WindowsLaunchAction,
  options: { focus: boolean },
): Promise<void> {
  if (!deps) {
    pendingAction = action;
    return;
  }
  if (options.focus) {
    try {
      await deps.focusWindows();
    } catch (error) {
      console.error("[spirit-desktop] protocol window focus failed:", error);
      return;
    }
  }
  switch (action.kind) {
    case "focus":
      return;
    case "new-session":
      if (!sendChannel("desktop:new-session")) {
        pendingAction = action;
      }
      return;
    case "open-settings":
      if (!sendChannel("desktop:open-settings")) {
        pendingAction = action;
      }
      return;
    case "open-session":
      try {
        await deps.openSession(action.sessionId);
      } catch (error) {
        console.error("[spirit-desktop] open-session protocol failed:", error);
      }
      return;
  }
}

export function hasPendingSpiritProtocolAction(): boolean {
  return pendingAction !== null;
}

export async function handleSpiritProtocolAction(action: WindowsLaunchAction): Promise<void> {
  if (!deps || !initialWindowFlushed) {
    pendingAction = action;
    return;
  }
  await dispatchBoundAction(action, { focus: true });
}

export function handleSpiritProtocolUrl(rawUrl: string): boolean {
  const action = parseSpiritProtocolUrl(rawUrl);
  if (!action) {
    console.warn("[spirit-desktop] ignoring unrecognized protocol URL");
    return false;
  }
  void handleSpiritProtocolAction(action);
  return true;
}

export function handleSpiritNewSessionRequest(): void {
  void handleSpiritProtocolAction({ kind: "new-session" });
}

export async function handleSpiritOpenSessionRequest(sessionId: string): Promise<void> {
  await handleSpiritProtocolAction({ kind: "open-session", sessionId });
}

/** Call after the main window finishes its initial load. */
export function flushPendingSpiritProtocolActions(): void {
  initialWindowFlushed = true;
  if (!pendingAction || !deps) {
    return;
  }
  const action = pendingAction;
  pendingAction = null;
  void dispatchBoundAction(action, { focus: false });
}

/** Test-only helper to clear module state between cases. */
export function resetSpiritProtocolActionsForTesting(): void {
  deps = undefined;
  initialWindowFlushed = false;
  pendingAction = null;
}
