import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { app, BrowserWindow, powerMonitor } from "./fixtures/electron.mjs";

vi.mock("electron", () => import("./fixtures/electron.mjs"));

import {
  refreshDesktopAttention,
  registerDesktopAttention,
  setDesktopAttentionPending,
} from "../../electron/desktop-attention.ts";
import {
  isAppAwayFromUser,
  registerScreenLockPresence,
  registerWindowPresence,
} from "../../electron/window-presence.ts";

test("DevTools and secondary windows count as present unless the screen is locked", () => {
  const main = new BrowserWindow();
  registerWindowPresence(main);
  registerScreenLockPresence();
  assert.equal(isAppAwayFromUser(), false);
  main.focused = false;
  main.webContents.isDevToolsFocused = () => true;
  assert.equal(isAppAwayFromUser(), false);

  main.webContents.isDevToolsFocused = () => false;
  const secondary = new BrowserWindow();
  assert.equal(isAppAwayFromUser(), false);
  powerMonitor.emit("lock-screen");
  assert.equal(isAppAwayFromUser(), true);
  powerMonitor.emit("unlock-screen");
  assert.equal(isAppAwayFromUser(), false);
  secondary.focused = false;
  assert.equal(isAppAwayFromUser(), true);
  secondary.destroy();
  main.destroy();
});

test("Dock attention escalates per new approval and stops once DevTools receives focus", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const events = [];
  let nextId = 1;
  const dock = app.dock;
  try {
    Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
    app.dock = {
      bounce(type) {
        events.push(type);
        return nextId++;
      },
      cancelBounce(id) {
        events.push(`cancel-${id}`);
      },
    };
    const main = new BrowserWindow();
    main.focused = false;
    registerDesktopAttention(main);
    registerWindowPresence(main);
    setDesktopAttentionPending({ needsTaskComplete: true });
    refreshDesktopAttention(true);
    for (const attentionBlockKey of ["approval-1", "approval-1", "approval-2"]) {
      setDesktopAttentionPending({ needsApproval: true, attentionBlockKey });
      refreshDesktopAttention(true);
    }
    main.webContents.isDevToolsFocused = () => true;
    main.webContents.emit("devtools-focused");
    main.webContents.isDevToolsFocused = () => false;
    refreshDesktopAttention(true);
    assert.deepEqual(events, [
      "informational",
      "cancel-1",
      "critical",
      "cancel-2",
      "critical",
      "cancel-3",
    ]);
    main.destroy();
  } finally {
    app.dock = dock;
    Object.defineProperty(process, "platform", platform);
  }
});
