/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { GeneralSettingsPanel } from "@/components/settings/panels/general-settings-panel";
import type { SettingsViewProps } from "@/components/settings/types";
import i18n from "@/lib/i18n";

const BASE_SETTINGS: SettingsViewProps["settings"] = {
  activeModel: { providerId: "demo", name: "model-1" },
  uiLocale: "en-US",
  translucency: "all",
  systemNotifications: true,
  trayIcon: true,
  onboardingCompleted: true,
  agentMode: "agent",
  webHostEnabled: false,
  webHostHost: "127.0.0.1",
  webHostPort: 4121,
  dreamEnabled: false,
  dreamDebugMode: false,
  lspEnabled: false,
  codeCompletionEnabled: false,
  commitAttributionEnabled: false,
  prAttributionEnabled: false,
  webFetchEnabled: false,
};

function setMockDesktopPlatform(platform: "darwin" | "win32" | "linux" | undefined) {
  const win = window as unknown as { spiritDesktop?: { platform: string } };
  if (platform === undefined) {
    delete win.spiritDesktop;
  } else {
    win.spiritDesktop = { platform };
  }
}

afterEach(() => {
  cleanup();
  setMockDesktopPlatform(undefined);
});

describe("GeneralSettingsPanel platform gating", () => {
  test("hides Electron-only system notifications and tray switches on Web Host", () => {
    setMockDesktopPlatform(undefined);
    render(<GeneralSettingsPanel settings={BASE_SETTINGS} onSavePatch={vi.fn()} />);

    expect(document.getElementById("settings-locale")).not.toBeNull();
    expect(document.getElementById("settings-system-notifications")).toBeNull();
    expect(document.getElementById("settings-tray-icon")).toBeNull();
  });

  test("hides the unsupported tray switch on Linux Desktop while keeping system notifications", () => {
    setMockDesktopPlatform("linux");
    render(<GeneralSettingsPanel settings={BASE_SETTINGS} onSavePatch={vi.fn()} />);

    expect(document.getElementById("settings-locale")).not.toBeNull();
    expect(document.getElementById("settings-system-notifications")).not.toBeNull();
    expect(document.getElementById("settings-tray-icon")).toBeNull();
  });

  test("shows macOS menu-bar icon switch and saves trayIcon updates on darwin Desktop", () => {
    setMockDesktopPlatform("darwin");
    const onSavePatch = vi.fn();
    render(<GeneralSettingsPanel settings={BASE_SETTINGS} onSavePatch={onSavePatch} />);

    expect(document.getElementById("settings-system-notifications")).not.toBeNull();
    const traySwitch = document.getElementById("settings-tray-icon");
    expect(traySwitch).not.toBeNull();
    expect(screen.getByText(i18n.t("settings.trayIcon.darwin"))).toBeTruthy();

    fireEvent.click(traySwitch!);
    expect(onSavePatch).toHaveBeenCalledWith({ trayIcon: false });
  });

  test("shows Windows system tray icon switch on win32 Desktop", () => {
    setMockDesktopPlatform("win32");
    render(<GeneralSettingsPanel settings={BASE_SETTINGS} onSavePatch={vi.fn()} />);

    expect(document.getElementById("settings-system-notifications")).not.toBeNull();
    expect(document.getElementById("settings-tray-icon")).not.toBeNull();
    expect(screen.getByText(i18n.t("settings.trayIcon.win32"))).toBeTruthy();
  });
});
