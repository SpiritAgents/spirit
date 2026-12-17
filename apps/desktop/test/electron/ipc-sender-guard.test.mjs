import assert from "node:assert/strict";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { test, vi } from "vitest";
import { BrowserWindow, ipcMain } from "./fixtures/electron.mjs";

vi.mock("electron", () => import("./fixtures/electron.mjs"));

import { isTrustedIpcSenderFrame } from "../../electron/ipc-sender-guard.ts";
import { registerDesktopIpcHandlers } from "../../electron/register-ipc-handlers.ts";

const DIST_DIR = path.resolve("/tmp/spirit-renderer-dist");
const PACKAGED_INDEX_URL = pathToFileURL(path.join(DIST_DIR, "index.html")).toString();

function makeEvent({
  url,
  parent = null,
  isMainFrame = true,
  type = "window",
  destroyed = false,
  missingFrame = false,
}) {
  const senderFrame = missingFrame ? null : { url, parent };
  const mainFrame = isMainFrame ? senderFrame : { url: PACKAGED_INDEX_URL, parent: null };
  return {
    sender: {
      mainFrame,
      getType: () => type,
      isDestroyed: () => destroyed,
    },
    senderFrame,
    returnValue: undefined,
  };
}

test("accepts main-frame IPC from packaged renderer index.html and rejects untrusted origins/frames", () => {
  const options = {
    rendererDistDir: DIST_DIR,
    isMainWindowWebContents: () => true,
  };

  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: `${PACKAGED_INDEX_URL}#/session/1` }), options),
    true,
  );

  for (const invalid of [
    makeEvent({ url: PACKAGED_INDEX_URL, parent: {} }),
    makeEvent({ url: PACKAGED_INDEX_URL, isMainFrame: false }),
    makeEvent({ url: PACKAGED_INDEX_URL, type: "webview" }),
    makeEvent({ url: PACKAGED_INDEX_URL, destroyed: true }),
    makeEvent({ url: PACKAGED_INDEX_URL, missingFrame: true }),
    makeEvent({ url: "https://example.test/" }),
    makeEvent({ url: "about:blank" }),
    makeEvent({ url: "data:text/html,<h1>crash</h1>" }),
    makeEvent({ url: pathToFileURL(path.join(DIST_DIR, "other.html")).toString() }),
    makeEvent({ url: pathToFileURL("/etc/passwd").toString() }),
  ]) {
    assert.equal(isTrustedIpcSenderFrame(invalid, options), false);
  }

  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: PACKAGED_INDEX_URL }), {
      ...options,
      isMainWindowWebContents: () => false,
    }),
    false,
  );
});

test("validates exact dev server origin when devServerUrl is configured", () => {
  const options = {
    devServerUrl: "http://127.0.0.1:5173",
    rendererDistDir: DIST_DIR,
    isMainWindowWebContents: () => true,
  };

  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: "http://127.0.0.1:5173/workspace?foo=1" }), options),
    true,
  );
  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: "http://127.0.0.1:5174/" }), options),
    false,
  );
  assert.equal(
    isTrustedIpcSenderFrame(makeEvent({ url: "https://127.0.0.1:5173/" }), options),
    false,
  );
  assert.equal(isTrustedIpcSenderFrame(makeEvent({ url: PACKAGED_INDEX_URL }), options), false);
});

test("registered Desktop IPC channels reject untrusted senders and preserve sync fallbacks", () => {
  const handles = new Map();
  const messages = new Map();
  const win = new BrowserWindow();
  const sender = win.webContents;
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    vi.spyOn(ipcMain, "handle").mockImplementation((name, handler) => handles.set(name, handler));
    vi.spyOn(ipcMain, "on").mockImplementation((name, handler) => messages.set(name, handler));
    registerDesktopIpcHandlers({
      rendererDistDir: () => DIST_DIR,
      runtimeState: {},
      configFlags: { readTranslucency: () => "all" },
    });
    sender.mainFrame = { url: PACKAGED_INDEX_URL, parent: null };
    const trusted = { sender, senderFrame: sender.mainFrame };
    assert.equal(handles.get("desktop:get-window-fullscreen")(trusted), false);
    messages.get("desktop:read-translucency")(trusted);
    assert.equal(trusted.returnValue, "all");

    const senderFrame = { url: "https://example.test/", parent: sender.mainFrame };
    for (const [name, handle] of handles) {
      assert.throws(() => handle({ sender, senderFrame }), /Untrusted IPC sender/, name);
    }
    for (const [name, listener] of messages) {
      const event = { sender, senderFrame };
      warn.mockClear();
      listener(event);
      assert.equal(warn.mock.calls.length, 1, name);
      if (name === "desktop:read-translucency") assert.equal(event.returnValue, "off");
    }
  } finally {
    win.destroy();
    vi.restoreAllMocks();
  }
});
