import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, test, vi } from "vitest";

vi.mock("electron", () => import("./fixtures/electron.mjs"));
vi.mock("../../electron/win-dwm.js", () => ({ syncWindowsImmersiveDarkMode: vi.fn() }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal();
  return {
    ...fs,
    existsSync: (file) => /[\\/]build[\\/]icon(-light)?\.png$/.test(file) || fs.existsSync(file),
  };
});

import { BrowserWindow } from "./fixtures/electron.mjs";
import { applyNativeWindowBackdrop } from "../../electron/main-window.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  for (const win of BrowserWindow.getAllWindows()) win.destroy();
  BrowserWindow.windows.length = 0;
});

test.each(["win32", "linux", "darwin"])(
  "window icons follow appearance changes on %s",
  (platform) => {
    vi.stubGlobal("process", { ...process, platform });
    const window = new BrowserWindow();
    const icons = [];
    window.setIcon = (file) => icons.push(path.basename(file));
    const flags = { readTranslucency: () => "off" };
    for (const dark of [false, true, true, false]) {
      applyNativeWindowBackdrop(window, dark, flags);
    }
    assert.deepEqual(
      icons,
      platform === "darwin" ? [] : ["icon-light.png", "icon.png", "icon-light.png"],
    );
  },
);
