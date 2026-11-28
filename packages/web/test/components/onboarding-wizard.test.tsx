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

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { OnboardingWizard } from "@/components/onboarding/onboarding-wizard";
import type { SettingsFormState } from "@/components/settings/types";
import { ThemeProvider } from "@/hooks/useTheme";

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
  providerToolsEnabled: true,
  webFetchEnabled: true,
};

function renderWizard(overrides?: { active?: boolean; onDone?: () => void }) {
  const onDone = overrides?.onDone ?? vi.fn();
  const result = render(
    <ThemeProvider>
      <OnboardingWizard
        active={overrides?.active ?? true}
        settings={BASE_SETTINGS}
        onSavePatch={vi.fn().mockResolvedValue(undefined)}
        providerPickerPresets={[]}
        modelsBusy={false}
        modelsPreviewBusy={false}
        onAddModel={vi.fn().mockResolvedValue(undefined)}
        onAddProviderModels={vi.fn().mockResolvedValue(undefined)}
        onPreviewModels={vi.fn().mockResolvedValue({ models: [] })}
        onDone={onDone}
      />
    </ThemeProvider>,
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

  // Focus a theme radio button — Enter must not advance to Step 3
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
