/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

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

afterEach(() => {
  setDesktopBridge(undefined);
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

  test.each(["darwin", "win32"])(
    "history buttons follow the %s Tab order and survive sidebar collapse",
    (platform) => {
      setDesktopBridge({ platform });
      render(
        <TooltipProvider>
          <WorkspaceToolsChromeProvider>
            <AppNavigationHistoryProvider
              canGoBack
              canGoForward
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
      const toggle = screen.getByRole("button", { name: i18n.t("app.hideSidebar") });
      const back = screen.getByRole("button", { name: i18n.t("app.goBack") });
      const forward = screen.getByRole("button", { name: i18n.t("app.goForward") });
      const item = screen.getByRole("button", { name: "Sidebar Item" });
      const expected =
        platform === "darwin" ? [toggle, back, forward, item] : [item, toggle, back, forward];
      expect(screen.getAllByRole("button").filter((button) => expected.includes(button))).toEqual(
        expected,
      );

      fireEvent.click(toggle);
      screen.getByRole("button", { name: i18n.t("app.showSidebar") });
      screen.getByRole("button", { name: i18n.t("app.goBack") });
      screen.getByRole("button", { name: i18n.t("app.goForward") });
    },
  );
});
