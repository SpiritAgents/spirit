/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { MarketplaceAddSourceDialog } from "@/components/marketplace-add-source-dialog";
import { MarketplaceView } from "@/components/marketplace-view";
import type {
  DesktopMarketplaceCatalogEntry,
  DesktopMarketplaceSource,
} from "@spiritagent/api/types";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof globalThis.IntersectionObserver === "undefined") {
    globalThis.IntersectionObserver = class IntersectionObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
      root = null;
      rootMargin = "";
      thresholds = [];
    } as unknown as typeof IntersectionObserver;
  }
});

afterEach(() => {
  cleanup();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

function makeUncategorizedEntry(
  id: string,
  displayName: string,
  sourceId: string,
): DesktopMarketplaceCatalogEntry {
  return {
    id,
    name: id,
    displayName,
    description: `${displayName} description`,
    version: "1.0.0",
    sourceId,
    sourceName: sourceId,
    sourceDisplayName: sourceId,
    sourceKind: "local",
    installed: false,
    enabled: false,
    featured: false,
    authorizations: [],
  } as unknown as DesktopMarketplaceCatalogEntry;
}

describe("MarketplaceView flat list roving focus, tab scroll, and search label", () => {
  test("wraps uncategorized flat list in RovingFocusGrid, scrolls source tabs, and labels search input", () => {
    const sourceA: DesktopMarketplaceSource = {
      id: "src-a",
      name: "src-a",
      displayName: "Source A",
      kind: "local",
      locator: "/src-a",
      internal: false,
    };
    const sourceB: DesktopMarketplaceSource = {
      id: "src-b",
      name: "src-b",
      displayName: "Source B",
      kind: "local",
      locator: "/src-b",
      internal: false,
    };
    const extA = makeUncategorizedEntry("ext-a", "Alpha Tool", "src-a");
    const extB = makeUncategorizedEntry("ext-b", "Beta Tool", "src-b");

    render(
      <TooltipProvider>
        <UiTestProviders>
          <MarketplaceView
            snapshot={{
              marketplaceSources: [sourceA, sourceB],
              marketplaceCatalogs: { "src-a": [extA], "src-b": [extB] },
              marketplaceCatalogAll: [extA, extB],
            }}
            extensionsBusy={false}
            onImportExtension={vi.fn(async () => {})}
            onInstallMarketplaceExtension={vi.fn() as never}
            onUpdateExtension={vi.fn() as never}
            onAddMarketplaceSource={vi.fn() as never}
            onRemoveMarketplaceSource={vi.fn(async () => {})}
            onPickMarketplaceDirectory={vi.fn(async () => null)}
            onDeleteExtension={vi.fn(async () => {})}
            onSetExtensionEnabled={vi.fn(async () => {})}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    const searchInput = screen.getByRole("textbox", { name: "Search extensions" });
    expect(searchInput).toBeTruthy();

    const tablist = screen.getByRole("tablist");
    expect(tablist.classList.contains("overflow-x-auto")).toBe(true);

    // Uncategorized flat list rows participate in RovingFocusGrid (single Tab entry delegating to first row).
    const alphaRow = screen.getByRole("button", { name: /Alpha Tool/i });
    const betaRow = screen.getByRole("button", { name: /Beta Tool/i });
    const grid = alphaRow.closest<HTMLElement>(".grid");
    expect(grid).not.toBeNull();
    expect(alphaRow.hasAttribute("data-roving-focus-item")).toBe(true);
    expect(betaRow.hasAttribute("data-roving-focus-item")).toBe(true);
    expect(grid?.tabIndex).toBe(0);
    act(() => {
      grid!.focus();
    });
    expect(document.activeElement).toBe(alphaRow);
    expect(alphaRow.tabIndex).toBe(0);
    expect(betaRow.tabIndex).toBe(-1);
  });
});

describe("MarketplaceAddSourceDialog busy guard and error alert", () => {
  test("ignores duplicate Enter submits and blocks dismissal while busy, and announces errors with role=alert", async () => {
    const deferred = createDeferred<void>();
    const onSubmit = vi
      .fn<(request: { locator: string; ref?: string }) => Promise<void>>()
      .mockImplementationOnce(() => deferred.promise);
    const onOpenChange = vi.fn();

    render(
      <UiTestProviders>
        <MarketplaceAddSourceDialog
          open
          onOpenChange={onOpenChange}
          busy={false}
          onSubmit={onSubmit}
        />
      </UiTestProviders>,
    );

    // Empty submit shows role="alert" validation error.
    const sourceInput = screen.getByLabelText(/source/i);
    fireEvent.keyDown(sourceInput, { key: "Enter" });
    expect(screen.getByRole("alert")).toBeTruthy();

    fireEvent.change(sourceInput, { target: { value: "https://example.test/marketplace.git" } });
    fireEvent.keyDown(sourceInput, { key: "Enter" });
    fireEvent.keyDown(sourceInput, { key: "Enter" });

    // Second Enter while submitting must not trigger a duplicate submit.
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // Escape / Close button while submitting must not dismiss dialog.
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalled();

    // Rejection surfaces role="alert" without closing.
    await act(async () => {
      deferred.reject(new Error("Invalid repository URL"));
      await Promise.resolve();
    });
    expect(screen.getByRole("alert").textContent).toContain("Invalid repository URL");
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  test("ignores Enter submit when busy prop is true", () => {
    const onSubmit = vi.fn(async () => {});
    const onOpenChange = vi.fn();

    render(
      <UiTestProviders>
        <MarketplaceAddSourceDialog open onOpenChange={onOpenChange} busy onSubmit={onSubmit} />
      </UiTestProviders>,
    );

    const sourceInput = screen.getByLabelText(/source/i);
    fireEvent.change(sourceInput, { target: { value: "https://example.test/index.json" } });
    fireEvent.keyDown(sourceInput, { key: "Enter" });
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
