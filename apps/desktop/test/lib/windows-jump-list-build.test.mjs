import assert from "node:assert/strict";
import path from "node:path";
import { afterEach, test, vi } from "vitest";

const appMock = vi.hoisted(() => ({
  isPackaged: false,
  setJumpList: vi.fn(() => "ok"),
}));

vi.mock("electron", () => ({
  app: {
    get isPackaged() {
      return appMock.isPackaged;
    },
    getPath: () => "/virtual-user-data",
    getVersion: () => "1.0.0",
    setJumpList: appMock.setJumpList,
  },
  BrowserWindow: { getAllWindows: () => [] },
  nativeTheme: { shouldUseDarkColors: false },
  shell: { openExternal: vi.fn() },
}));

vi.mock("../../electron/win-dwm.js", () => ({
  syncWindowsImmersiveDarkMode: vi.fn(),
}));

import { resolveWindowsJumpListIconPath } from "../../electron/main-window.ts";
import {
  resolveSupportedJumpListIconPath,
  syncWindowsJumpList,
} from "../../electron/sync-windows-jump-list.ts";
import {
  buildWindowsJumpListCategories,
  pickRecentSessions,
  pickRecentSessionsForJumpList,
} from "../../src/lib/windows-jump-list-build.ts";

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

afterEach(() => {
  appMock.isPackaged = false;
  appMock.setJumpList.mockClear();
  if (originalPlatformDescriptor) {
    Object.defineProperty(process, "platform", originalPlatformDescriptor);
  }
});

test("recent menus keep earlier ties and skip invalid launch IDs before filling the Jump List", () => {
  const sessions = Object.freeze(
    [5, 4, 5, 1, 5, 4, 8, 6, 5].map((modifiedAtUnixMs, i) => ({
      sessionId: i === 6 ? "invalid" : `00000000-0000-4000-8000-00000000000${i}`,
      modifiedAtUnixMs,
    })),
  );
  assert.deepEqual(
    pickRecentSessions(sessions, 5),
    [6, 7, 0, 2, 4].map((i) => sessions[i]),
  );
  assert.deepEqual(
    pickRecentSessionsForJumpList(sessions),
    [7, 0, 2, 4, 8].map((i) => sessions[i]),
  );
});

test("buildWindowsJumpListCategories falls back to sessionId when displayName is empty or whitespace", () => {
  const sessionId = "00000000-0000-4000-8000-000000000001";
  const categories = buildWindowsJumpListCategories({
    recentLabel: "Recent",
    newAgentLabel: "New Thread",
    sessions: [
      {
        sessionId,
        displayName: "   ",
        modifiedAtUnixMs: 1_000,
      },
    ],
    execPath: "C:\\Program Files\\Spirit\\Spirit.exe",
    iconPath: "C:\\Program Files\\Spirit\\Spirit.exe",
  });

  assert.equal(categories.length, 2);
  assert.equal(categories[0].type, "custom");
  assert.equal(categories[0].items[0].title, sessionId);
});

test("resolveSupportedJumpListIconPath accepts .ico/.exe/.dll and rejects .png", () => {
  const exe = "C:\\Program Files\\Spirit\\Spirit.exe";
  assert.equal(resolveSupportedJumpListIconPath("C:\\build\\icon.ico", exe), "C:\\build\\icon.ico");
  assert.equal(
    resolveSupportedJumpListIconPath("C:\\build\\Spirit.exe", exe),
    "C:\\build\\Spirit.exe",
  );
  assert.equal(
    resolveSupportedJumpListIconPath("C:\\build\\shell.dll", exe),
    "C:\\build\\shell.dll",
  );
  assert.equal(resolveSupportedJumpListIconPath("C:\\build\\icon.png", exe), exe);
  assert.equal(resolveSupportedJumpListIconPath(undefined, exe), exe);
});

test("resolveWindowsJumpListIconPath uses process.execPath when packaged and build/icon.ico in dev", () => {
  appMock.isPackaged = true;
  assert.equal(resolveWindowsJumpListIconPath("/any/dir"), process.execPath);

  appMock.isPackaged = false;
  const electronDir = path.join("/virtual-desktop", "dist-electron", "electron");
  const expectedIco = path.join("/virtual-desktop", "build", "icon.ico");
  assert.equal(
    resolveWindowsJumpListIconPath(electronDir, (candidate) => candidate === expectedIco),
    expectedIco,
  );
  assert.equal(
    resolveWindowsJumpListIconPath(electronDir, () => false),
    undefined,
  );
});

test("syncWindowsJumpList substitutes process.execPath if given a .png iconPath", async () => {
  Object.defineProperty(process, "platform", { value: "win32", configurable: true });
  await syncWindowsJumpList(async () => [], "C:\\build\\icon.png");
  assert.equal(appMock.setJumpList.mock.calls.length, 1);
  const categories = appMock.setJumpList.mock.calls[0][0];
  assert.equal(categories[0].items[0].iconPath, process.execPath);
});
