/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { applyHostFontSmoothingToDocument, FONT_SMOOTHING_CLASS } from "@/lib/desktop-shell";

const originalPlatform = Object.getOwnPropertyDescriptor(Navigator.prototype, "platform");
const originalUserAgent = Object.getOwnPropertyDescriptor(Navigator.prototype, "userAgent");
const originalMaxTouchPoints = Object.getOwnPropertyDescriptor(
  Navigator.prototype,
  "maxTouchPoints",
);

function setDesktopBridge(platform: "darwin" | "win32" | "linux" | undefined) {
  Object.defineProperty(window, "spiritDesktop", {
    configurable: true,
    writable: true,
    value: platform ? { platform } : undefined,
  });
}

function setNavigatorProfile(profile: {
  platform: string;
  userAgent: string;
  maxTouchPoints: number;
}) {
  Object.defineProperty(window.navigator, "platform", {
    configurable: true,
    value: profile.platform,
  });
  Object.defineProperty(window.navigator, "userAgent", {
    configurable: true,
    value: profile.userAgent,
  });
  Object.defineProperty(window.navigator, "maxTouchPoints", {
    configurable: true,
    value: profile.maxTouchPoints,
  });
}

function restoreNavigatorProperty(
  key: "platform" | "userAgent" | "maxTouchPoints",
  descriptor: PropertyDescriptor | undefined,
) {
  Reflect.deleteProperty(window.navigator, key);
  if (descriptor) {
    Object.defineProperty(Navigator.prototype, key, descriptor);
  }
}

beforeEach(() => {
  document.documentElement.className = "";
  setDesktopBridge(undefined);
});

afterEach(() => {
  document.documentElement.className = "";
  setDesktopBridge(undefined);
  restoreNavigatorProperty("platform", originalPlatform);
  restoreNavigatorProperty("userAgent", originalUserAgent);
  restoreNavigatorProperty("maxTouchPoints", originalMaxTouchPoints);
  vi.restoreAllMocks();
});

describe("applyHostFontSmoothingToDocument", () => {
  it("enables font smoothing on macOS Electron and removes it on Windows and Linux Electron", () => {
    setDesktopBridge("darwin");
    applyHostFontSmoothingToDocument();
    expect(document.documentElement.classList.contains(FONT_SMOOTHING_CLASS)).toBe(true);

    setDesktopBridge("win32");
    applyHostFontSmoothingToDocument();
    expect(document.documentElement.classList.contains(FONT_SMOOTHING_CLASS)).toBe(false);

    setDesktopBridge("darwin");
    applyHostFontSmoothingToDocument();
    expect(document.documentElement.classList.contains(FONT_SMOOTHING_CLASS)).toBe(true);

    setDesktopBridge("linux");
    applyHostFontSmoothingToDocument();
    expect(document.documentElement.classList.contains(FONT_SMOOTHING_CLASS)).toBe(false);
  });

  it("enables font smoothing on macOS desktop web browsers without touching storage", () => {
    const getItemSpy = vi.spyOn(Storage.prototype, "getItem");
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    setNavigatorProfile({
      platform: "MacIntel",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      maxTouchPoints: 0,
    });

    applyHostFontSmoothingToDocument();
    expect(document.documentElement.classList.contains(FONT_SMOOTHING_CLASS)).toBe(true);
    expect(getItemSpy).not.toHaveBeenCalled();
    expect(setItemSpy).not.toHaveBeenCalled();
  });

  it("keeps font smoothing disabled on Windows web and iOS / iPadOS browsers", () => {
    setNavigatorProfile({
      platform: "Win32",
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      maxTouchPoints: 0,
    });
    applyHostFontSmoothingToDocument();
    expect(document.documentElement.classList.contains(FONT_SMOOTHING_CLASS)).toBe(false);

    // iPadOS 13+ desktop mode spoofs a Macintosh UA and MacIntel platform with multi-touch.
    setNavigatorProfile({
      platform: "MacIntel",
      userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
      maxTouchPoints: 5,
    });
    applyHostFontSmoothingToDocument();
    expect(document.documentElement.classList.contains(FONT_SMOOTHING_CLASS)).toBe(false);

    setNavigatorProfile({
      platform: "iPhone",
      userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
      maxTouchPoints: 5,
    });
    applyHostFontSmoothingToDocument();
    expect(document.documentElement.classList.contains(FONT_SMOOTHING_CLASS)).toBe(false);
  });
});
