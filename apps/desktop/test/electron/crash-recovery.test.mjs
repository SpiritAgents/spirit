import assert from "node:assert/strict";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, test, vi } from "vitest";
import { BrowserWindow } from "./fixtures/electron.mjs";

vi.mock("electron", () => import("./fixtures/electron.mjs"));

import { attachCrashPageNavigationListener } from "../../electron/crash-recovery.ts";
import { CRASH_PAGE_RELOAD_URL } from "../../electron/crash-report.ts";
import {
  createMainWindow,
  reloadMainWindow,
  showRendererCrashPage,
} from "../../electron/main-window.ts";

const configFlags = { readTranslucency: () => "off" };

function openWindow(devServerUrl) {
  return createMainWindow({
    electronDir: path.resolve(import.meta.dirname, "../../dist-electron/electron"),
    devServerUrl,
    rendererDistDir: () => "/virtual-dist",
    configFlags,
    runtimeState: { lastLivePushByWebContents: new WeakMap() },
    workspacePtyManager: { disposeAllForWebContents() {} },
    extensionWebViewManager: { disposeAllForWebContents() {} },
  });
}

afterEach(() => {
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  BrowserWindow.windows.length = 0;
  vi.restoreAllMocks();
});

test("replacing the crash page retires its previous feedback link", () => {
  const win = new BrowserWindow();
  const onOpenFeedback = vi.fn();
  const previous = "https://example.test/report/1";
  const current = "https://example.test/report/2";
  for (const feedbackUrl of [previous, current]) {
    attachCrashPageNavigationListener(win, { feedbackUrl, onOpenFeedback });
  }
  const preventDefault = vi.fn();
  win.webContents.emit("will-navigate", { preventDefault }, previous);
  win.webContents.emit("will-navigate", { preventDefault }, current);
  assert.deepEqual(onOpenFeedback.mock.calls, [[current]]);
  assert.equal(preventDefault.mock.calls.length, 1);
});

test("untrusted navigation is already blocked when the renderer starts loading", async () => {
  const preventDefault = vi.fn();
  vi.spyOn(BrowserWindow.prototype, "loadURL").mockImplementationOnce(async function () {
    this.webContents.emit("will-navigate", { url: "https://example.test/", preventDefault });
  });
  await openWindow("http://127.0.0.1:5173");
  assert.equal(preventDefault.mock.calls.length, 1);
});

test.each(["load failure", "renderer crash", "window closed"])(
  "a %s during startup shows one recovery page only on a live window",
  async (failure) => {
    const loadPage = vi.fn().mockResolvedValue(undefined);
    vi.spyOn(BrowserWindow.prototype, "loadFile").mockImplementationOnce(async function () {
      this.webContents.loadURL = loadPage;
      if (failure === "renderer crash") {
        this.webContents.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
      }
      if (failure === "window closed") this.destroy();
      throw new Error("ERR_ABORTED");
    });

    const win = await openWindow();
    const live = failure !== "window closed";
    assert.equal(win.isVisible(), live);
    assert.equal(loadPage.mock.calls.length, live ? 1 : 0);
    if (live) assert.match(loadPage.mock.calls[0][0], /^data:text\/html/);
  },
);

test("crash page and menu reloads reopen the app once per crash and release stale navigation handlers", async () => {
  const loadFile = vi.spyOn(BrowserWindow.prototype, "loadFile");
  const win = await openWindow();
  const wc = win.webContents;
  wc.reload = vi.fn();
  wc.reloadIgnoringCache = vi.fn();
  const loadPage = vi.spyOn(wc, "loadURL");
  const initialListeners = wc.listenerCount("will-navigate");

  wc.emit("render-process-gone", {}, { reason: "crashed", exitCode: 1 });
  showRendererCrashPage(
    win,
    { trigger: "renderer-error", reason: "react-render-error" },
    configFlags,
  );
  assert.equal(wc.listenerCount("will-navigate"), initialListeners + 1);
  const preventDefault = vi.fn();
  wc.emit("will-navigate", { preventDefault }, CRASH_PAGE_RELOAD_URL);
  assert.ok(preventDefault.mock.calls.length);
  await setImmediate();
  assert.equal(wc.listenerCount("will-navigate"), initialListeners);

  wc.emit("render-process-gone", {}, { reason: "oom", exitCode: 137 });
  reloadMainWindow(win);
  await setImmediate();
  assert.equal(loadPage.mock.calls.length, 3);
  assert.equal(loadFile.mock.calls.length, 3);
  for (const [file] of loadFile.mock.calls) {
    assert.equal(file, path.join("/virtual-dist", "index.html"));
  }
  assert.equal(wc.listenerCount("will-navigate"), initialListeners);
  reloadMainWindow(win);
  reloadMainWindow(win, { ignoreCache: true });
  assert.equal(wc.reload.mock.calls.length, 1);
  assert.equal(wc.reloadIgnoringCache.mock.calls.length, 1);
});
