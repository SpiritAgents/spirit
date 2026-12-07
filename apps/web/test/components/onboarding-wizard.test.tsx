/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

if (typeof Element !== "undefined" && typeof Element.prototype.getAnimations !== "function") {
  Element.prototype.getAnimations = () => [];
}

if (typeof window !== "undefined" && typeof window.matchMedia !== "function") {
  window.matchMedia = () =>
    ({
      matches: false,
      media: "",
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { OnboardingWizard } from "@/components/onboarding/onboarding-wizard";
import type { SettingsFormState } from "@/components/settings/types";
import { AppearanceProvider } from "@/hooks/useAppearance";

const BASE_SETTINGS: SettingsFormState = {
  activeModel: { providerId: "", name: "" },
  apiBase: "",
  uiLocale: "system",
  apiKey: "",
  translucency: "sidebar",
  systemNotifications: true,
  trayIcon: true,
  onboardingCompleted: false,
  agentMode: "agent",
  webHostEnabled: false,
  webHostHost: "127.0.0.1",
  webHostPort: 7788,
  dreamEnabled: false,
  dreamDebugMode: false,
  lspEnabled: true,
  codeCompletionEnabled: false,
  commitAttributionEnabled: true,
  prAttributionEnabled: true,
  webFetchEnabled: true,
};

function renderWizard(overrides?: { active?: boolean; onDone?: () => void }) {
  const onDone = overrides?.onDone ?? vi.fn();
  const result = render(
    <AppearanceProvider>
      <OnboardingWizard
        active={overrides?.active ?? true}
        settings={BASE_SETTINGS}
        onSavePatch={vi.fn().mockResolvedValue(undefined)}
        providerCatalog={[]}
        modelsBusy={false}
        onProviderConnect={vi.fn().mockResolvedValue({ instance: { id: "inst-1" } })}
        onProviderModelsRefresh={vi.fn().mockResolvedValue({ models: [], refreshedAtUnixMs: 0 })}
        onProviderModelsAdd={vi.fn().mockResolvedValue({ added: [] })}
        onProviderAuthBegin={vi.fn().mockResolvedValue({
          sessionId: "s1",
          instanceId: "inst-1",
          status: "completed",
        })}
        onProviderAuthPoll={vi.fn().mockResolvedValue({
          sessionId: "s1",
          instanceId: "inst-1",
          status: "completed",
        })}
        onProviderAuthCancel={vi.fn().mockResolvedValue({ ok: true })}
        onDone={onDone}
      />
    </AppearanceProvider>,
  );
  return { ...result, onDone };
}

test("pressing Enter with no focused clickable element advances through all steps and completes", () => {
  const { onDone } = renderWizard();

  // Step 1 (Welcome) -> Step 2 (Appearance)
  fireEvent.keyDown(window, { key: "Enter" });
  expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();

  // Step 2 (Appearance) -> Step 3 (Connect)
  fireEvent.keyDown(window, { key: "Enter" });
  expect(screen.getByRole("heading", { name: "Connect a Provider" })).toBeTruthy();

  // Step 3 (Connect) -> Step 4 (Attribution)
  fireEvent.keyDown(window, { key: "Enter" });
  expect(screen.getByRole("heading", { name: "Attribution" })).toBeTruthy();

  // Step 4 (Attribution) -> Done
  expect(onDone).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Enter" });
  expect(onDone).toHaveBeenCalledTimes(1);
});

test("pressing Enter while a clickable or editable element is focused does not advance", () => {
  const { onDone } = renderWizard();

  // Advance to Step 2
  fireEvent.keyDown(window, { key: "Enter" });
  expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();

  // Focus Back button — Enter must not advance to Step 3
  const backButton = screen.getByRole("button", { name: "Back" });
  backButton.focus();
  fireEvent.keyDown(backButton, { key: "Enter" });
  expect(screen.queryByRole("heading", { name: "Connect a Provider" })).toBeNull();

  // Focus an appearance radio button — Enter must not advance to Step 3
  const darkRadio = screen.getByRole("radio", { name: "Dark" });
  darkRadio.focus();
  fireEvent.keyDown(darkRadio, { key: "Enter" });
  expect(screen.queryByRole("heading", { name: "Connect a Provider" })).toBeNull();

  // Blur back to body and advance to Step 3
  darkRadio.blur();
  fireEvent.keyDown(window, { key: "Enter" });
  expect(screen.getByRole("heading", { name: "Connect a Provider" })).toBeTruthy();

  // Focus search input — Enter must not advance to Step 4
  const searchInput = screen.getByRole("searchbox");
  searchInput.focus();
  fireEvent.keyDown(searchInput, { key: "Enter" });
  expect(screen.queryByRole("heading", { name: "Attribution" })).toBeNull();

  // Open overlay (e.g. ProviderConnectDialog) — Enter must not advance even when body is focused
  searchInput.blur();
  const dialog = document.createElement("div");
  dialog.setAttribute("data-slot", "dialog-content");
  dialog.setAttribute("data-state", "open");
  document.body.append(dialog);
  try {
    fireEvent.keyDown(window, { key: "Enter" });
    expect(screen.queryByRole("heading", { name: "Attribution" })).toBeNull();
  } finally {
    dialog.remove();
  }

  expect(onDone).not.toHaveBeenCalled();
});

test("pressing Enter while onboarding is inactive does nothing", () => {
  const { onDone } = renderWizard({ active: false });
  fireEvent.keyDown(window, { key: "Enter" });
  expect(onDone).not.toHaveBeenCalled();
});

function withDesktopPlatform(platform: NodeJS.Platform, run: () => void) {
  const win = window as Window & {
    spiritDesktop?: {
      platform?: NodeJS.Platform;
      readOsPrefersDark?: () => boolean;
      subscribeOsThemeChange?: (cb: (dark: boolean) => void) => () => void;
      syncWindowFrame?: () => Promise<boolean>;
      flushStorage?: () => void;
    };
  };
  const previous = win.spiritDesktop;
  win.spiritDesktop = {
    readOsPrefersDark: () => false,
    subscribeOsThemeChange: () => () => {},
    syncWindowFrame: () => Promise.resolve(false),
    flushStorage: () => {},
    ...previous,
    platform,
  };
  try {
    run();
  } finally {
    if (previous === undefined) {
      delete win.spiritDesktop;
    } else {
      win.spiritDesktop = previous;
    }
  }
}

function dispatchWheel(deltaX: number, deltaY: number, timeStamp: number) {
  const event = new WheelEvent("wheel", {
    deltaX,
    deltaY,
    deltaMode: 0,
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, "timeStamp", { value: timeStamp });
  act(() => {
    window.dispatchEvent(event);
  });
}

test("macOS two-finger horizontal swipe navigates backward/forward without completing on the last step", () => {
  withDesktopPlatform("darwin", () => {
    const { onDone } = renderWizard();

    // Backward swipe on Step 1 is a no-op
    dispatchWheel(-40, 0, 100);
    dispatchWheel(-40, 0, 116);
    expect(screen.queryByRole("heading", { name: "Appearance" })).toBeNull();

    // Forward swipe Step 1 -> Step 2 (momentum tail must not skip to Step 3)
    dispatchWheel(35, 1, 300);
    dispatchWheel(35, 1, 316);
    dispatchWheel(20, 0, 332);
    dispatchWheel(14, 0, 348);
    dispatchWheel(8, 0, 364);
    expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Connect a Provider" })).toBeNull();

    // Backward swipe Step 2 -> Step 1
    dispatchWheel(-35, 0, 600);
    dispatchWheel(-35, 0, 616);
    expect(screen.queryByRole("heading", { name: "Appearance" })).toBeNull();
    expect(screen.getByRole("button", { name: "Continue", hidden: true })).toBeTruthy();

    // Forward swipe through Step 2 -> Step 3 -> Step 4
    dispatchWheel(40, 0, 900);
    dispatchWheel(40, 0, 916);
    expect(screen.getByRole("heading", { name: "Appearance" })).toBeTruthy();

    dispatchWheel(40, 0, 1200);
    dispatchWheel(40, 0, 1216);
    expect(screen.getByRole("heading", { name: "Connect a Provider" })).toBeTruthy();

    // Vertical scroll on Step 3 does not advance
    dispatchWheel(4, 24, 1500);
    dispatchWheel(25, 2, 1516);
    dispatchWheel(25, 2, 1532);
    dispatchWheel(25, 2, 1548);
    expect(screen.queryByRole("heading", { name: "Attribution" })).toBeNull();

    // Forward swipe Step 3 -> Step 4
    dispatchWheel(40, 0, 1800);
    dispatchWheel(40, 0, 1816);
    expect(screen.getByRole("heading", { name: "Attribution" })).toBeTruthy();

    // Forward swipe on Step 4 stays on Step 4 and does not call onDone
    dispatchWheel(40, 0, 2100);
    dispatchWheel(40, 0, 2116);
    expect(screen.getByRole("heading", { name: "Attribution" })).toBeTruthy();
    expect(onDone).not.toHaveBeenCalled();

    // Backward swipe Step 4 -> Step 3
    dispatchWheel(-40, 0, 2400);
    dispatchWheel(-40, 0, 2416);
    expect(screen.getByRole("heading", { name: "Connect a Provider" })).toBeTruthy();
  });
});

test("horizontal wheel swipe is ignored on non-macOS platforms", () => {
  withDesktopPlatform("win32", () => {
    renderWizard();
    dispatchWheel(40, 0, 100);
    dispatchWheel(40, 0, 116);
    expect(screen.queryByRole("heading", { name: "Appearance" })).toBeNull();
  });
});
