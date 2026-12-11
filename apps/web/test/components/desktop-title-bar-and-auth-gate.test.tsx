/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { DesktopTitleBar } from "@/components/desktop-title-bar";
import { WebHostAuthGate } from "@/components/web-host-auth-gate";
import { EditCommandStateProvider } from "@/contexts/edit-command-state-context";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import { AppearanceProvider } from "@/hooks/useAppearance";
import i18n from "@/lib/i18n";

function setDesktopBridge(bridge: Record<string, unknown> | undefined) {
  Object.defineProperty(window, "spiritDesktop", {
    configurable: true,
    writable: true,
    value: bridge,
  });
}

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  setDesktopBridge(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function renderTitleBar(onNewThread: () => void) {
  return render(
    <AppearanceProvider>
      <EditCommandStateProvider>
        <ThreadSidebarChromeProvider>
          <DesktopTitleBar
            useTranslucency={false}
            onNewThread={onNewThread}
            onZoomIn={vi.fn()}
            onZoomOut={vi.fn()}
            onZoomReset={vi.fn()}
            onOpenSettings={vi.fn()}
          />
        </ThreadSidebarChromeProvider>
      </EditCommandStateProvider>
    </AppearanceProvider>,
  );
}

describe("DesktopTitleBar", () => {
  test("File -> New Thread invokes onNewThread instead of raw desktop resetSession", () => {
    const resetSession = vi.fn().mockResolvedValue(undefined);
    const executeWindowAction = vi.fn().mockResolvedValue(undefined);
    setDesktopBridge({
      platform: "win32",
      resetSession,
      executeWindowAction,
      openUrl: vi.fn().mockResolvedValue(undefined),
      syncWindowFrame: vi.fn().mockResolvedValue(false),
      readOsPrefersDark: () => false,
      syncEditCommandState: vi.fn(),
      subscribeEditCommand: () => () => {},
      subscribeEditCommandStateRequest: () => () => {},
    });

    const onNewThread = vi.fn();
    renderTitleBar(onNewThread);

    const fileTrigger = screen.getByRole("menuitem", { name: i18n.t("titleBar.file") });
    fireEvent.pointerDown(fileTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(fileTrigger);

    const newThreadItem = screen.getByRole("menuitem", { name: /New Thread/i });
    fireEvent.click(newThreadItem);

    expect(onNewThread).toHaveBeenCalledTimes(1);
    expect(resetSession).not.toHaveBeenCalled();
  });

  test("Help -> Documentation routes through shell bridge when available and falls back to window.open on web", () => {
    const openUrl = vi.fn().mockResolvedValue(undefined);
    setDesktopBridge({
      platform: "win32",
      openUrl,
      executeWindowAction: vi.fn().mockResolvedValue(undefined),
      syncWindowFrame: vi.fn().mockResolvedValue(false),
      readOsPrefersDark: () => false,
      syncEditCommandState: vi.fn(),
      subscribeEditCommand: () => () => {},
      subscribeEditCommandStateRequest: () => () => {},
    });

    const { unmount } = renderTitleBar(vi.fn());

    const helpTrigger = screen.getByRole("menuitem", { name: i18n.t("titleBar.help") });
    fireEvent.pointerDown(helpTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(helpTrigger);
    fireEvent.click(screen.getByRole("menuitem", { name: i18n.t("titleBar.documentation") }));

    expect(openUrl).toHaveBeenCalledTimes(1);
    unmount();

    // Without Electron bridge (web host), fall back to window.open.
    setDesktopBridge(undefined);
    const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
    renderTitleBar(vi.fn());

    const webHelpTrigger = screen.getByRole("menuitem", { name: i18n.t("titleBar.help") });
    fireEvent.pointerDown(webHelpTrigger, { button: 0, ctrlKey: false });
    fireEvent.click(webHelpTrigger);
    fireEvent.click(screen.getByRole("menuitem", { name: i18n.t("titleBar.documentation") }));

    expect(openSpy).toHaveBeenCalledTimes(1);
  });
});

describe("WebHostAuthGate", () => {
  test("renders device auth prompt and triggers onRetry when clicked", () => {
    const onRetry = vi.fn();
    render(<WebHostAuthGate busy={false} onRetry={onRetry} />);

    expect(screen.getByText(i18n.t("app.deviceAuthRequiredTitle"))).toBeTruthy();
    expect(screen.getByText(i18n.t("app.deviceAuthRequiredDescription"))).toBeTruthy();

    const retryButton = screen.getByRole("button", { name: i18n.t("app.retryConnection") });
    expect((retryButton as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(retryButton);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test("disables retry button while busy", () => {
    const onRetry = vi.fn();
    render(<WebHostAuthGate busy={true} onRetry={onRetry} />);

    const retryButton = screen.getByRole("button", { name: i18n.t("app.retryConnection") });
    expect((retryButton as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(retryButton);
    expect(onRetry).not.toHaveBeenCalled();
  });
});
