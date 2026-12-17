/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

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
  setMockDesktopPlatform(undefined);
});

test("Web Host hides desktop-only settings", () => {
  render(<GeneralSettingsPanel settings={BASE_SETTINGS} onSavePatch={vi.fn()} />);
  expect(screen.queryByRole("switch")).toBeNull();
});

test("Linux exposes notifications without a tray switch", () => {
  setMockDesktopPlatform("linux");
  const onSavePatch = vi.fn();
  render(<GeneralSettingsPanel settings={BASE_SETTINGS} onSavePatch={onSavePatch} />);
  const onlySwitch = screen.getByRole("switch");
  expect(onlySwitch).toBe(
    screen.getByRole("switch", { name: i18n.t("settings.systemNotifications") }),
  );
  fireEvent.click(onlySwitch);
  expect(onSavePatch).toHaveBeenCalledWith({ systemNotifications: false });
});

test.each(["darwin", "win32"] as const)(
  "%s exposes a platform-specific tray toggle",
  (platform) => {
    setMockDesktopPlatform(platform);
    const onSavePatch = vi.fn();
    render(<GeneralSettingsPanel settings={BASE_SETTINGS} onSavePatch={onSavePatch} />);
    screen.getByRole("switch", { name: i18n.t("settings.systemNotifications") });
    const tray = screen.getByRole("switch", { name: i18n.t(`settings.trayIcon.${platform}`) });
    fireEvent.click(tray);
    expect(onSavePatch).toHaveBeenCalledWith({ trayIcon: false });
  },
);
