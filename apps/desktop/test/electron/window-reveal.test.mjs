import assert from "node:assert/strict";
import { afterEach, describe, test, vi } from "vitest";
import { BrowserWindow } from "./fixtures/electron.mjs";

import {
  LAUNCH_SPLASH_REVEAL_FAILSAFE_MS,
  revealWindowSafely,
  scheduleLaunchSplashRevealFailsafe,
} from "../../electron/window-reveal.ts";

afterEach(() => {
  vi.useRealTimers();
  BrowserWindow.windows.length = 0;
});

describe("window launch-splash reveal failsafe", () => {
  test("reveals a hidden window when failsafe timer elapses before launch-splash-ready", () => {
    vi.useFakeTimers();
    const win = new BrowserWindow({ show: false });
    const onFailsafeTimeout = vi.fn();
    const focusApp = vi.fn();

    scheduleLaunchSplashRevealFailsafe(win, LAUNCH_SPLASH_REVEAL_FAILSAFE_MS, {
      platform: "darwin",
      focusApp,
      onFailsafeTimeout,
    });

    vi.advanceTimersByTime(LAUNCH_SPLASH_REVEAL_FAILSAFE_MS - 1);
    assert.equal(win.isVisible(), false);
    assert.equal(onFailsafeTimeout.mock.calls.length, 0);

    vi.advanceTimersByTime(1);
    assert.equal(win.isVisible(), true);
    assert.equal(win.isFocused(), true);
    assert.equal(focusApp.mock.calls.length, 1);
    assert.equal(onFailsafeTimeout.mock.calls.length, 1);
  });

  test("cancels failsafe timer when desktop:launch-splash-ready reveals the window first", () => {
    vi.useFakeTimers();
    const win = new BrowserWindow({ show: false });
    const onFailsafeTimeout = vi.fn();

    scheduleLaunchSplashRevealFailsafe(win, LAUNCH_SPLASH_REVEAL_FAILSAFE_MS, {
      onFailsafeTimeout,
    });

    assert.equal(revealWindowSafely(win, { platform: "linux" }), true);

    vi.advanceTimersByTime(LAUNCH_SPLASH_REVEAL_FAILSAFE_MS + 1000);
    assert.equal(onFailsafeTimeout.mock.calls.length, 0);
    assert.equal(win.isVisible(), true);
  });

  test("cancels failsafe timer when window closes while still hidden", () => {
    vi.useFakeTimers();
    const win = new BrowserWindow({ show: false });
    const onFailsafeTimeout = vi.fn();

    scheduleLaunchSplashRevealFailsafe(win, LAUNCH_SPLASH_REVEAL_FAILSAFE_MS, {
      onFailsafeTimeout,
    });

    win.destroy();
    vi.advanceTimersByTime(LAUNCH_SPLASH_REVEAL_FAILSAFE_MS + 1000);
    assert.equal(onFailsafeTimeout.mock.calls.length, 0);
    assert.equal(win.isVisible(), false);
  });
});

test("background launch never activates the app on splash, crash or timeout", () => {
  vi.useFakeTimers();
  for (const timeout of [false, true]) {
    const win = new BrowserWindow({ show: false });
    const options = { inactive: true, platform: "darwin", focusApp: vi.fn() };
    win.showInactive = vi.fn(() => {
      win.visible = true;
    });
    const show = vi.spyOn(win, "show");
    scheduleLaunchSplashRevealFailsafe(win, 50, options);
    if (!timeout) revealWindowSafely(win, options);
    vi.advanceTimersByTime(100);
    assert.equal(win.showInactive.mock.calls.length, 1);
    assert.equal(show.mock.calls.length, 0);
    assert.equal(win.isFocused(), false);
    assert.equal(options.focusApp.mock.calls.length, 0);
  }
});
