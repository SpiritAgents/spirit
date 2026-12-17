import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";

const nativeThemeMock = vi.hoisted(() => ({ shouldUseDarkColors: true }));

vi.mock("electron", () => ({
  app: { getPath: () => "/tmp", getVersion: () => "1.0.0", isPackaged: false },
  BrowserWindow: { getAllWindows: () => [] },
  nativeTheme: nativeThemeMock,
  shell: { openExternal: vi.fn() },
}));

vi.mock("../../electron/win-dwm.js", () => ({
  syncWindowsImmersiveDarkMode: vi.fn(),
}));

import {
  applyNativeWindowBackdrop,
  computeWin32TitleBarOverlayHeight,
  syncWin32TitleBarOverlayScale,
} from "../../electron/main-window.ts";

const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(process, "platform");

afterEach(() => {
  if (originalPlatformDescriptor) {
    Object.defineProperty(process, "platform", originalPlatformDescriptor);
  }
});

function setPlatform(value) {
  Object.defineProperty(process, "platform", { value, configurable: true });
}

test("computeWin32TitleBarOverlayHeight clamps zoom and defaults non-finite values", () => {
  assert.equal(computeWin32TitleBarOverlayHeight(0.5), 26);
  assert.equal(computeWin32TitleBarOverlayHeight(2), 40);
  assert.equal(computeWin32TitleBarOverlayHeight(Number.NaN), 32);
});

test("syncWin32TitleBarOverlayScale updates overlay height while preserving dark/light symbolColor", () => {
  setPlatform("win32");
  const overlayCalls = [];
  const win = {
    isDestroyed: () => false,
    setBackgroundMaterial: vi.fn(),
    setBackgroundColor: vi.fn(),
    setTitleBarOverlay: (opts) => overlayCalls.push(opts),
    webContents: { getZoomFactor: () => 1 },
  };
  const configFlags = {
    readTranslucency: () => "off",
    readOnboardingCompleted: () => true,
    readFlags: () => ({ translucency: "off", onboardingCompleted: true }),
    invalidateCache: () => {},
  };

  applyNativeWindowBackdrop(win, false, configFlags);
  const light = overlayCalls.at(-1);
  syncWin32TitleBarOverlayScale(win, 0.8);
  const scaled = overlayCalls.at(-1);
  assert.ok(scaled.height < light.height);
  assert.equal(scaled.symbolColor, light.symbolColor);

  applyNativeWindowBackdrop(win, true, configFlags);
  const dark = overlayCalls.at(-1);
  assert.equal(dark.height, scaled.height);
  assert.notEqual(dark.symbolColor, light.symbolColor);
});

test("syncWin32TitleBarOverlayScale is a no-op on non-win32 platforms", () => {
  setPlatform("darwin");
  const setTitleBarOverlay = vi.fn();
  const win = { isDestroyed: () => false, setTitleBarOverlay };
  syncWin32TitleBarOverlayScale(win, 1.25);
  assert.equal(setTitleBarOverlay.mock.calls.length, 0);
});
