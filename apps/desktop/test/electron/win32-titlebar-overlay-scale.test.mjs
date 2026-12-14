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

test("computeWin32TitleBarOverlayHeight scales and clamps 32px base height across zoom stops", () => {
  assert.equal(computeWin32TitleBarOverlayHeight(0.8), 26);
  assert.equal(computeWin32TitleBarOverlayHeight(0.9), 29);
  assert.equal(computeWin32TitleBarOverlayHeight(1), 32);
  assert.equal(computeWin32TitleBarOverlayHeight(1.1), 35);
  assert.equal(computeWin32TitleBarOverlayHeight(1.2), 38);
  assert.equal(computeWin32TitleBarOverlayHeight(1.25), 40);
  // Out-of-range and non-finite inputs clamp safely.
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
  assert.deepEqual(overlayCalls.at(-1), {
    height: 32,
    color: "#00000000",
    symbolColor: "#1f1f1f",
  });

  syncWin32TitleBarOverlayScale(win, 0.8);
  assert.deepEqual(overlayCalls.at(-1), {
    height: 26,
    color: "#00000000",
    symbolColor: "#1f1f1f",
  });

  // Subsequent backdrop theme switch preserves the scaled height.
  applyNativeWindowBackdrop(win, true, configFlags);
  assert.deepEqual(overlayCalls.at(-1), {
    height: 26,
    color: "#00000000",
    symbolColor: "#f5f5f5",
  });

  syncWin32TitleBarOverlayScale(win, 1.25);
  assert.deepEqual(overlayCalls.at(-1), {
    height: 40,
    color: "#00000000",
    symbolColor: "#f5f5f5",
  });
});

test("syncWin32TitleBarOverlayScale is a no-op on non-win32 platforms", () => {
  setPlatform("darwin");
  const setTitleBarOverlay = vi.fn();
  const win = { isDestroyed: () => false, setTitleBarOverlay };
  syncWin32TitleBarOverlayScale(win, 1.25);
  assert.equal(setTitleBarOverlay.mock.calls.length, 0);
});
