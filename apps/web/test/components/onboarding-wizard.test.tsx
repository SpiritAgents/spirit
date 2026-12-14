/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (typeof window.matchMedia !== "function") {
  window.matchMedia = () =>
    ({
      matches: false,
      media: "",
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

import "./setup";

import { act, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

vi.mock("@spiritagent/brand", () => ({
  SpiritGlassLogo: () => <div data-testid="brand-logo" />,
  spiritGlassLogoMaskStyle: () => ({}),
}));

vi.mock("@/components/onboarding/onboarding-connect-step", () => ({
  OnboardingConnectControls: () => <div data-testid="connect-controls" />,
}));

import { useShellOverlayState } from "@/components/app-shell/use-shell-overlay-state";
import { OnboardingWizard } from "@/components/onboarding/onboarding-wizard";
import type { SettingsFormState } from "@/components/settings/types";
import { AppearanceProvider } from "@/hooks/useAppearance";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

const baseSettings: SettingsFormState = {
  activeModel: { providerId: "test-provider", name: "Model Alpha" },
  uiLocale: "en-US",
  translucency: "off",
  systemNotifications: true,
  trayIcon: true,
  onboardingCompleted: false,
  agentMode: "agent",
  webHostEnabled: false,
  webHostHost: "127.0.0.1",
  webHostPort: 4121,
  dreamEnabled: false,
  dreamDebugMode: false,
  lspEnabled: false,
  codeCompletionEnabled: false,
  commitAttributionEnabled: true,
  prAttributionEnabled: true,
  webFetchEnabled: false,
};

function renderWizard(onDone: () => Promise<boolean | void> | void = vi.fn(async () => true)) {
  const onSavePatch = vi.fn(async () => true);
  return {
    onDone,
    onSavePatch,
    ...render(
      <UiTestProviders>
        <AppearanceProvider>
          <OnboardingWizard
            active
            settings={baseSettings}
            onSavePatch={onSavePatch}
            providerCatalog={[]}
            modelsBusy={false}
            onProviderConnect={vi.fn(async () => {
              throw new Error("not implemented");
            })}
            onProviderModelsRefresh={vi.fn(async () => {
              throw new Error("not implemented");
            })}
            onProviderManualModelsAdd={vi.fn(async () => {
              throw new Error("not implemented");
            })}
            onProviderAuthBegin={vi.fn(async () => {
              throw new Error("not implemented");
            })}
            onProviderAuthPoll={vi.fn(async () => {
              throw new Error("not implemented");
            })}
            onProviderAuthCancel={vi.fn(async () => ({ ok: true as const }))}
            onDone={onDone}
          />
        </AppearanceProvider>
      </UiTestProviders>,
    ),
  };
}

describe("OnboardingWizard accessibility and done guard", () => {
  test("exposes modal dialog semantics, renders Step 1 heading as h1, and moves focus across steps", () => {
    vi.useFakeTimers();
    try {
      renderWizard();

      const dialog = screen.getByRole("dialog");
      expect(dialog.getAttribute("aria-modal")).toBe("true");

      const headingId = dialog.getAttribute("aria-labelledby");
      expect(headingId).toBeTruthy();

      const step1Heading = document.getElementById(headingId!);
      expect(step1Heading?.tagName).toBe("H1");
      expect(document.activeElement).toBe(step1Heading);

      act(() => {
        vi.advanceTimersByTime(1100);
      });

      fireEvent.click(screen.getByRole("button", { name: "Continue" }));

      // Step 2 heading takes focus immediately and keeps unique aria-labelledby target while Step 1 exits
      const matchingHeadings = document.querySelectorAll(`[id="${headingId}"]`);
      expect(matchingHeadings).toHaveLength(1);
      const step2Heading = matchingHeadings[0] as HTMLElement;
      expect(step2Heading.tagName).toBe("H1");
      expect(step2Heading.textContent).toBe("Appearance");
      expect(document.activeElement).toBe(step2Heading);

      // Advance to Step 3 and Step 4
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      const step3Heading = document.getElementById(headingId!) as HTMLElement;
      expect(step3Heading.tagName).toBe("H1");
      expect(step3Heading.textContent).toBe("Connect a Provider");
      expect(document.activeElement).toBe(step3Heading);

      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      const step4Heading = document.getElementById(headingId!) as HTMLElement;
      expect(step4Heading.tagName).toBe("H1");
      expect(step4Heading.textContent).toBe("Attribution");
      expect(document.activeElement).toBe(step4Heading);
    } finally {
      vi.useRealTimers();
    }
  });

  test("guards Done against duplicate submissions and surfaces save errors in role=alert", async () => {
    let resolveFirst!: (value: boolean) => void;
    const onDone = vi
      .fn<() => Promise<boolean>>()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("Disk full"));

    renderWizard(onDone);

    // Navigate to Step 4 using Enter advance (non-interactive h1 is focused)
    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.keyDown(window, { key: "Enter" });

    const doneButton = screen.getByRole("button", { name: "Done" }) as HTMLButtonElement;
    const backButton = screen.getByRole("button", { name: "Back" }) as HTMLButtonElement;

    fireEvent.click(doneButton);
    expect(doneButton.disabled).toBe(true);
    expect(backButton.disabled).toBe(true);
    expect(doneButton.getAttribute("aria-busy")).toBe("true");

    // Duplicate click and Enter while busy are ignored
    fireEvent.click(doneButton);
    fireEvent.keyDown(window, { key: "Enter" });
    expect(onDone).toHaveBeenCalledTimes(1);

    // Returning false shows localized error alert and re-enables button
    await act(async () => {
      resolveFirst(false);
    });
    expect(doneButton.disabled).toBe(false);
    expect(screen.getByRole("alert").textContent).toBe("Failed to finish setup. Please try again.");

    // Rejecting shows the error message in role=alert without unhandled rejection
    await act(async () => {
      fireEvent.click(doneButton);
    });
    expect(doneButton.disabled).toBe(false);
    expect(screen.getByRole("alert").textContent).toBe("Disk full");
  });
});

describe("useShellOverlayState.handleOnboardingDone", () => {
  test("does not dismiss onboarding when save fails and deduplicates concurrent calls", async () => {
    let resolveSave!: (value: boolean) => void;
    const saveSettingsPatch = vi
      .fn<(patch: Partial<SettingsFormState>) => Promise<boolean>>()
      .mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveSave = resolve;
          }),
      )
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(true);

    const snapshot = {} as DesktopSnapshot;
    const { result } = renderHook(() =>
      useShellOverlayState({
        snapshot,
        onboardingCompleted: false,
        hostConnectionError: "",
        runtimeError: "",
        authGateBlocksLaunchSplash: false,
        saveSettingsPatch,
      }),
    );

    expect(result.current.onboardingVisible).toBe(true);

    // Concurrent calls share the single in-flight request
    let firstPromise!: Promise<boolean>;
    let secondPromise!: Promise<boolean>;
    act(() => {
      firstPromise = result.current.handleOnboardingDone();
      secondPromise = result.current.handleOnboardingDone();
    });
    expect(saveSettingsPatch).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveSave(false);
      expect(await firstPromise).toBe(false);
      expect(await secondPromise).toBe(false);
    });
    expect(result.current.onboardingVisible).toBe(true);

    // Rejected save also keeps onboarding visible
    await act(async () => {
      expect(await result.current.handleOnboardingDone()).toBe(false);
    });
    expect(result.current.onboardingVisible).toBe(true);

    // Successful save dismisses onboarding
    await act(async () => {
      expect(await result.current.handleOnboardingDone()).toBe(true);
    });
    expect(result.current.onboardingVisible).toBe(false);
  });
});
