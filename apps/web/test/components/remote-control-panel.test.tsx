/** @vitest-environment jsdom */

import "./setup";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { RemoteControlPanel } from "@/components/settings/panels/remote-control-panel";
import type { SettingsFormState } from "@/components/settings/types";
import i18n from "@/lib/i18n";
import { emptyModelRef } from "@spiritagent/ui/model-picker";
import type { DesktopSnapshot } from "@spiritagent/api/types";

function makeSettings(overrides: Partial<SettingsFormState> = {}): SettingsFormState {
  return {
    activeModel: emptyModelRef(),
    uiLocale: "en-US",
    translucency: "off",
    systemNotifications: true,
    trayIcon: true,
    onboardingCompleted: true,
    agentMode: "agent",
    webHostEnabled: true,
    webHostHost: "127.0.0.1",
    webHostPort: 7788,
    dreamEnabled: false,
    dreamDebugMode: false,
    lspEnabled: true,
    codeCompletionEnabled: true,
    commitAttributionEnabled: true,
    prAttributionEnabled: true,
    webFetchEnabled: true,
    ...overrides,
  };
}

function makeSnapshot(devices: DesktopSnapshot["remoteControl"]["devices"] = []): DesktopSnapshot {
  return {
    remoteControl: {
      config: {
        enabled: true,
        host: "127.0.0.1",
        port: 7788,
        hasCompletedPairing: devices.length > 0,
      },
      status: { state: "running", host: "127.0.0.1", port: 7788, url: "http://127.0.0.1:7788" },
      devices,
    },
  } as unknown as DesktopSnapshot;
}

beforeEach(async () => {
  await i18n.changeLanguage("en-US");
});

afterEach(() => {
  cleanup();
});

test("shows inline validation error on invalid port and empty host blur without saving", () => {
  const onSavePatch = vi.fn().mockResolvedValue(true);

  render(
    <RemoteControlPanel
      settings={makeSettings()}
      snapshot={makeSnapshot()}
      onSavePatch={onSavePatch}
    />,
  );

  const hostInput = screen.getByLabelText("Listen Address");
  fireEvent.change(hostInput, { target: { value: "   " } });
  fireEvent.blur(hostInput);

  expect(onSavePatch).not.toHaveBeenCalled();
  expect(hostInput.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole("alert").textContent).toBe("Enter a listen address.");

  // Escape restores saved value and clears error
  fireEvent.keyDown(hostInput, { key: "Escape" });
  expect((hostInput as HTMLInputElement).value).toBe("127.0.0.1");
  expect(hostInput.getAttribute("aria-invalid")).toBeNull();

  const portInput = screen.getByLabelText("Listen Port");
  fireEvent.change(portInput, { target: { value: "99999" } });
  fireEvent.blur(portInput);

  expect(onSavePatch).not.toHaveBeenCalled();
  expect(portInput.getAttribute("aria-invalid")).toBe("true");
  expect(screen.getByRole("alert").textContent).toBe("Enter a port number between 1 and 65535.");
});

test("commits valid host and port changes on Enter key", () => {
  const onSavePatch = vi.fn().mockResolvedValue(true);

  render(
    <RemoteControlPanel
      settings={makeSettings()}
      snapshot={makeSnapshot()}
      onSavePatch={onSavePatch}
    />,
  );

  const hostInput = screen.getByLabelText("Listen Address");
  fireEvent.change(hostInput, { target: { value: " 0.0.0.0 " } });
  fireEvent.keyDown(hostInput, { key: "Enter" });
  expect(onSavePatch).toHaveBeenCalledWith({ webHostHost: "0.0.0.0" });

  const portInput = screen.getByLabelText("Listen Port");
  fireEvent.change(portInput, { target: { value: "8080" } });
  fireEvent.keyDown(portInput, { key: "Enter" });
  expect(onSavePatch).toHaveBeenCalledWith({ webHostPort: 8080 });
});

test("requires confirmation dialog before revoking a paired device", async () => {
  const onSavePatch = vi.fn().mockResolvedValue(true);
  const onRevoke = vi.fn().mockResolvedValue(undefined);

  render(
    <RemoteControlPanel
      settings={makeSettings()}
      snapshot={makeSnapshot([
        {
          id: "dev-1",
          name: "Work Tablet",
          createdAt: "2026-12-13T00:00:00.000Z",
          status: "offline",
        },
      ])}
      onSavePatch={onSavePatch}
      onRevokeRemoteControlDevice={onRevoke}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "Revoke Access" }));

  // Must not revoke before user confirms
  expect(onRevoke).not.toHaveBeenCalled();
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  expect(screen.getByText('Revoke access for "Work Tablet"?')).toBeTruthy();

  // Clicking Cancel dismisses without revoking
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(onRevoke).not.toHaveBeenCalled();

  // Reopen and confirm
  fireEvent.click(screen.getByRole("button", { name: "Revoke Access" }));
  const confirmButtons = screen.getAllByRole("button", { name: "Revoke Access" });
  fireEvent.click(confirmButtons[confirmButtons.length - 1]);

  await waitFor(() => {
    expect(onRevoke).toHaveBeenCalledWith("dev-1");
  });
});
