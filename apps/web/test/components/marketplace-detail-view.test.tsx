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
    description:
      "A long extension description that explains multiple capabilities across several sentences so it should wrap cleanly on the detail page instead of truncating.",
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
  it("avoids nested buttons on unsupported install tooltip while keeping single-line header truncation", async () => {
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

    const heading = screen.getByRole("heading", { level: 2, name: "Example Extension" });
    expect(heading.tagName).toBe("H2");

    const description = screen.getByText(item.description!);
    expect(description.className.split(/\s+/)).toContain("truncate");

    // No nested <button><button> anywhere in the view.
    expect(container.querySelector("button button")).toBeNull();

    const installButton = screen.getByRole("button", { name: "Install" });
    expect(installButton.hasAttribute("disabled")).toBe(false);
    expect(installButton.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(installButton);
    expect(onInstall).not.toHaveBeenCalled();

    // Pointer hover reveals the explanatory tooltip on the aria-disabled button.
    document.elementFromPoint = () => installButton;
    fireEvent.pointerMove(installButton, { pointerType: "mouse", clientX: 10, clientY: 10 });
    fireEvent.pointerEnter(installButton, { pointerType: "mouse", clientX: 10, clientY: 10 });
    await act(async () => {
      vi.advanceTimersByTime(350);
    });
    expect(screen.getByRole("tooltip").textContent?.trim().length).toBeGreaterThan(0);
  });
});
