/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MarketplaceDetailView } from "@/components/marketplace-detail-view";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { DesktopMarketplaceCatalogEntry } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

function createCatalogEntry(
  overrides: Partial<DesktopMarketplaceCatalogEntry> = {},
): DesktopMarketplaceCatalogEntry {
  return {
    id: "example-extension",
    name: "example-extension",
    displayName: "Example Extension",
    version: "1.0.0",
    author: "Spirit",
    sourceId: "source-1",
    sourceName: "Community",
    sourceBuiltIn: false,
    installed: false,
    enabled: false,
    updateAvailable: false,
    capabilities: [],
    contributions: {},
    ...overrides,
  } as DesktopMarketplaceCatalogEntry;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const originalElementFromPoint = document.elementFromPoint;

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.elementFromPoint = originalElementFromPoint;
});

describe("MarketplaceDetailView", () => {
  it("explains why installation is unavailable and blocks activation", async () => {
    const onInstall = vi.fn();
    const item = createCatalogEntry();

    const { container } = render(
      <UiTestProviders>
        <TooltipProvider>
          <MarketplaceDetailView
            item={item}
            installUnsupported
            onBack={vi.fn()}
            onInstall={onInstall}
            onUpdate={vi.fn()}
            onToggleEnabled={vi.fn()}
            onRequestUninstall={vi.fn()}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );

    expect(container.querySelector("button button")).toBeNull();

    const installButton = screen.getByRole("button", { name: "Install" });
    expect(installButton.hasAttribute("disabled")).toBe(false);
    expect(installButton.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(installButton);
    expect(onInstall).not.toHaveBeenCalled();

    document.elementFromPoint = () => installButton;
    fireEvent.pointerMove(installButton, { pointerType: "mouse", clientX: 10, clientY: 10 });
    fireEvent.pointerEnter(installButton, { pointerType: "mouse", clientX: 10, clientY: 10 });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    expect(screen.getByRole("tooltip").textContent?.trim().length).toBeGreaterThan(0);
  });
});
