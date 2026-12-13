/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { applyWebHostPairingToken } from "@/adapters/web";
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
  test("renders device auth prompt with only Connect action (no redundant Retry button)", () => {
    render(<WebHostAuthGate busy={false} onSubmitToken={() => true} />);

    expect(screen.getByText(i18n.t("app.deviceAuthRequiredTitle"))).toBeTruthy();
    expect(screen.getByText(i18n.t("app.deviceAuthRequiredDescription"))).toBeTruthy();

    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.textContent).toBe(i18n.t("app.connectWithToken"));
  });

  test("disables input and connect button while busy", () => {
    const onSubmitToken = vi.fn(() => true);
    render(<WebHostAuthGate busy={true} onSubmitToken={onSubmitToken} />);

    const input = screen.getByLabelText(i18n.t("app.deviceAuthTokenLabel")) as HTMLInputElement;
    const connectButton = screen.getByRole("button", {
      name: i18n.t("app.connectWithToken"),
    }) as HTMLButtonElement;
    expect(input.disabled).toBe(true);
    expect(connectButton.disabled).toBe(true);

    fireEvent.click(connectButton);
    expect(onSubmitToken).not.toHaveBeenCalled();
  });

  test("extracts and stores device token from a pasted pairing URL or raw token on connect", () => {
    window.localStorage.clear();
    const onBootstrap = vi.fn();
    render(
      <WebHostAuthGate
        busy={false}
        onSubmitToken={(rawInput) => {
          if (!applyWebHostPairingToken(rawInput)) {
            return false;
          }
          onBootstrap();
          return true;
        }}
      />,
    );

    const input = screen.getByLabelText(i18n.t("app.deviceAuthTokenLabel"));
    const connectButton = screen.getByRole("button", { name: i18n.t("app.connectWithToken") });
    expect((connectButton as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(input, {
      target: { value: "http://127.0.0.1:4121/?token=test-pairing-token-1" },
    });
    expect((connectButton as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(connectButton);
    expect(window.localStorage.getItem("spirit-web-host-token")).toBe("test-pairing-token-1");
    expect(onBootstrap).toHaveBeenCalledTimes(1);

    fireEvent.change(input, { target: { value: "raw-token-2" } });
    fireEvent.click(connectButton);
    expect(window.localStorage.getItem("spirit-web-host-token")).toBe("raw-token-2");
    expect(onBootstrap).toHaveBeenCalledTimes(2);
  });

  test("shows an accessible alert error when submitting a URL without a token parameter", () => {
    window.localStorage.clear();
    const onBootstrap = vi.fn();
    render(
      <WebHostAuthGate
        busy={false}
        onSubmitToken={(rawInput) => {
          if (!applyWebHostPairingToken(rawInput)) {
            return false;
          }
          onBootstrap();
          return true;
        }}
      />,
    );

    const input = screen.getByLabelText(i18n.t("app.deviceAuthTokenLabel"));
    const connectButton = screen.getByRole("button", { name: i18n.t("app.connectWithToken") });

    fireEvent.change(input, { target: { value: "http://127.0.0.1:4121/" } });
    fireEvent.click(connectButton);

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(i18n.t("app.deviceAuthTokenInvalid"));
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.getAttribute("aria-describedby")).toBe(alert.id);
    expect(window.localStorage.getItem("spirit-web-host-token")).toBeNull();
    expect(onBootstrap).not.toHaveBeenCalled();
  });
});
