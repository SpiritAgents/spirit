/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  AppHistoryNavigationButtons,
  DarwinPinnedTopChrome,
} from "@/components/layout/app-history-navigation-buttons";
import { DesktopLayoutChromeBar } from "@/components/layout/desktop-layout-chrome-bar";
import { AppNavigationHistoryProvider } from "@/contexts/app-navigation-history-context";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import { WorkspaceToolsChromeProvider } from "@/contexts/workspace-tools-chrome-context";
import i18n from "@/lib/i18n";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

function setDesktopBridge(bridge: Record<string, unknown> | undefined) {
  Object.defineProperty(window, "spiritDesktop", {
    configurable: true,
    writable: true,
    value: bridge,
  });
}

beforeEach(() => {
  document.documentElement.className = "";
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
  document.documentElement.className = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("AppHistoryNavigationButtons", () => {
  test("disables unavailable directions and triggers goBack/goForward when enabled", () => {
    const goBack = vi.fn(() => true);
    const goForward = vi.fn(() => true);

    const { rerender } = render(
      <TooltipProvider>
        <AppNavigationHistoryProvider
          canGoBack={false}
          canGoForward={false}
          goBack={goBack}
          goForward={goForward}
        >
          <AppHistoryNavigationButtons />
        </AppNavigationHistoryProvider>
      </TooltipProvider>,
    );

    const backBtn = screen.getByRole("button", { name: i18n.t("app.goBack") });
    const forwardBtn = screen.getByRole("button", { name: i18n.t("app.goForward") });
    expect(backBtn.hasAttribute("disabled")).toBe(true);
    expect(forwardBtn.hasAttribute("disabled")).toBe(true);

    rerender(
      <TooltipProvider>
        <AppNavigationHistoryProvider
          canGoBack={true}
          canGoForward={true}
          goBack={goBack}
          goForward={goForward}
        >
          <AppHistoryNavigationButtons />
        </AppNavigationHistoryProvider>
      </TooltipProvider>,
    );

    expect(backBtn.hasAttribute("disabled")).toBe(false);
    expect(forwardBtn.hasAttribute("disabled")).toBe(false);

    fireEvent.click(backBtn);
    fireEvent.click(forwardBtn);
    expect(goBack).toHaveBeenCalledTimes(1);
    expect(goForward).toHaveBeenCalledTimes(1);
  });

  test("renders Darwin pinned top chrome in visual Tab order (Sidebar Toggle -> Go Back -> Go Forward -> Sidebar) and tracks collapse/expand", () => {
    setDesktopBridge({ platform: "darwin" });

    render(
      <TooltipProvider>
        <WorkspaceToolsChromeProvider>
          <AppNavigationHistoryProvider
            canGoBack={true}
            canGoForward={true}
            goBack={() => true}
            goForward={() => true}
          >
            <ThreadSidebarChromeProvider>
              <DarwinPinnedTopChrome />
              <aside id="thread-sidebar-panel">
                <button type="button">Sidebar Item</button>
              </aside>
              <DesktopLayoutChromeBar useTranslucency={false} showWorkspaceToggle={false} />
            </ThreadSidebarChromeProvider>
          </AppNavigationHistoryProvider>
        </WorkspaceToolsChromeProvider>
      </TooltipProvider>,
    );

    // Exactly one sidebar toggle, one Go Back, and one Go Forward (not duplicated in chrome bar)
    expect(screen.getAllByRole("button", { name: i18n.t("app.hideSidebar") })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: i18n.t("app.goBack") })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: i18n.t("app.goForward") })).toHaveLength(1);

    const toggleBtn = screen.getByRole("button", { name: i18n.t("app.hideSidebar") });
    const backBtn = screen.getByRole("button", { name: i18n.t("app.goBack") });
    const forwardBtn = screen.getByRole("button", { name: i18n.t("app.goForward") });
    const sidebarItemBtn = screen.getByRole("button", { name: "Sidebar Item" });

    // Tab / DOM order on macOS windowed: Sidebar Toggle -> Go Back -> Go Forward -> Sidebar items
    expect(
      toggleBtn.compareDocumentPosition(backBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      backBtn.compareDocumentPosition(forwardBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      forwardBtn.compareDocumentPosition(sidebarItemBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    const pinned = document.querySelector("[data-darwin-pinned-nav-controls]");
    expect(pinned).not.toBeNull();
    expect(pinned?.getAttribute("data-thread-sidebar-open")).toBe("true");

    // Collapsing sidebar flips data-thread-sidebar-open on the SAME mounted DOM node
    act(() => {
      fireEvent.click(toggleBtn);
    });
    expect(document.querySelector("[data-darwin-pinned-nav-controls]")).toBe(pinned);
    expect(pinned?.getAttribute("data-thread-sidebar-open")).toBe("false");
  });

  test("renders nav controls inline after sidebar items and immediately right of the sidebar toggle on non-macOS layouts", () => {
    setDesktopBridge({ platform: "win32" });

    render(
      <TooltipProvider>
        <WorkspaceToolsChromeProvider>
          <AppNavigationHistoryProvider
            canGoBack={true}
            canGoForward={true}
            goBack={() => true}
            goForward={() => true}
          >
            <ThreadSidebarChromeProvider>
              <DarwinPinnedTopChrome />
              <aside id="thread-sidebar-panel">
                <button type="button">Sidebar Item</button>
              </aside>
              <DesktopLayoutChromeBar useTranslucency={false} showWorkspaceToggle={false} />
            </ThreadSidebarChromeProvider>
          </AppNavigationHistoryProvider>
        </WorkspaceToolsChromeProvider>
      </TooltipProvider>,
    );

    expect(document.querySelector("[data-darwin-pinned-sidebar-toggle]")).toBeNull();
    expect(document.querySelector("[data-darwin-pinned-nav-controls]")).toBeNull();
    const sidebarItemBtn = screen.getByRole("button", { name: "Sidebar Item" });
    const toggleBtn = screen.getByRole("button", { name: i18n.t("app.hideSidebar") });
    const backBtn = screen.getByRole("button", { name: i18n.t("app.goBack") });
    const forwardBtn = screen.getByRole("button", { name: i18n.t("app.goForward") });

    // Tab / DOM order on Win/Linux/Web/macOS fullscreen: Sidebar items -> Sidebar Toggle -> Go Back -> Go Forward
    expect(
      sidebarItemBtn.compareDocumentPosition(toggleBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      toggleBtn.compareDocumentPosition(backBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      backBtn.compareDocumentPosition(forwardBtn) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  test("marks history-nav-controls wrapper with data-no-pane-drag and cursor-default", () => {
    render(
      <TooltipProvider>
        <AppNavigationHistoryProvider
          canGoBack={false}
          canGoForward={false}
          goBack={() => false}
          goForward={() => false}
        >
          <AppHistoryNavigationButtons />
        </AppNavigationHistoryProvider>
      </TooltipProvider>,
    );

    const wrapper = document.querySelector('[data-spirit-surface="history-nav-controls"]');
    expect(wrapper).not.toBeNull();
    expect(wrapper?.hasAttribute("data-no-pane-drag")).toBe(true);
    expect(wrapper?.classList.contains("cursor-default")).toBe(true);
  });
});
