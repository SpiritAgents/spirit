/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { MarketplaceView } from "@/components/marketplace-view";
import type {
  DesktopMarketplaceCatalogEntry,
  DesktopMarketplaceSource,
} from "@spiritagent/api/types";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe("MarketplaceView state safety", () => {
  function makeCatalogEntry(
    id: string,
    displayName: string,
    sourceId: string,
    overrides?: Partial<DesktopMarketplaceCatalogEntry>,
  ): DesktopMarketplaceCatalogEntry {
    return {
      id,
      name: id,
      displayName,
      description: `${displayName} description`,
      sourceId,
      sourceName: sourceId,
      installed: true,
      enabled: true,
      featured: false,
      artifactKind: "archive",
      ...overrides,
    } as DesktopMarketplaceCatalogEntry;
  }

  test("tracks toggle-enabled busy state and falls back to all tab on source removal", async () => {
    const toggleDeferred = Promise.withResolvers<void>();
    const onSetExtensionEnabled = vi.fn(() => toggleDeferred.promise);
    const onRemoveMarketplaceSource = vi.fn(async () => {});

    const builtInSource: DesktopMarketplaceSource = {
      id: "built-in",
      name: "built-in",
      displayName: "Built-in",
      kind: "local",
      locator: "/built-in",
      internal: true,
    };
    const customSource: DesktopMarketplaceSource = {
      id: "custom-src",
      name: "custom-src",
      displayName: "Custom Source",
      kind: "local",
      locator: "/custom-src",
      internal: false,
    };
    const otherSource: DesktopMarketplaceSource = {
      id: "other-src",
      name: "other-src",
      displayName: "Other Source",
      kind: "local",
      locator: "/other-src",
      internal: true,
    };

    const extBuiltIn = makeCatalogEntry("ext-builtin", "Built-in Ext", "built-in");
    const extCustom = makeCatalogEntry("ext-custom", "Custom Ext", "custom-src", {
      authorizations: [
        { id: "auth-1", action: "connect", displayName: "Connect", configured: false },
      ],
    });
    const extOther = makeCatalogEntry("ext-other", "Other Ext", "other-src");

    render(
      <TooltipProvider>
        <UiTestProviders>
          <MarketplaceView
            snapshot={{
              marketplaceSources: [builtInSource, customSource, otherSource],
              marketplaceCatalogs: {
                "built-in": [extBuiltIn],
                "custom-src": [extCustom],
                "other-src": [extOther],
              },
              marketplaceCatalogAll: [extBuiltIn, extCustom, extOther],
            }}
            extensionsBusy={false}
            supportsExtensionActions
            onInvokeExtensionAction={vi.fn(async () => {})}
            onImportExtension={vi.fn(async () => {})}
            onInstallMarketplaceExtension={vi.fn() as never}
            onUpdateExtension={vi.fn() as never}
            onAddMarketplaceSource={vi.fn() as never}
            onRemoveMarketplaceSource={onRemoveMarketplaceSource}
            onPickMarketplaceDirectory={vi.fn(async () => null)}
            onDeleteExtension={vi.fn(async () => {})}
            onSetExtensionEnabled={onSetExtensionEnabled}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    const authorizeBtn = screen.getByRole("button", { name: /authorize/i });
    expect(authorizeBtn.hasAttribute("disabled")).toBe(false);

    const moreButtons = screen.getAllByTitle(/more actions/i);
    fireEvent.pointerDown(moreButtons[1]!, { button: 0, ctrlKey: false });
    const disableItem = await screen.findByRole("menuitem", { name: /disable/i });
    fireEvent.click(disableItem);

    expect(onSetExtensionEnabled).toHaveBeenCalledWith({ id: "ext-custom", enabled: false });
    expect(authorizeBtn.hasAttribute("disabled")).toBe(true);

    await act(async () => {
      toggleDeferred.resolve();
      await Promise.resolve();
    });
    expect(authorizeBtn.hasAttribute("disabled")).toBe(false);

    const customTab = screen.getByRole("tab", { name: /Custom Source/i });
    fireEvent.click(customTab);
    expect(customTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByText("Other Ext")).toBeNull();

    fireEvent.contextMenu(customTab);
    const removeMenuItem = await screen.findByRole("menuitem", { name: /remove/i });
    fireEvent.click(removeMenuItem);

    const confirmDialog = await screen.findByRole("alertdialog");
    await act(async () => {
      fireEvent.click(within(confirmDialog).getByRole("button", { name: /remove/i }));
      await Promise.resolve();
    });

    expect(onRemoveMarketplaceSource).toHaveBeenCalledWith({ name: "custom-src" });
    const allTab = screen.getByRole("tab", { name: /^all$/i });
    expect(allTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Other Ext")).toBeTruthy();
  });

  test("does not wipe reopened Uninstall dialog when prior close animation timer expires", async () => {
    vi.useFakeTimers();
    const source: DesktopMarketplaceSource = {
      id: "other-src",
      name: "other-src",
      displayName: "Other Source",
      kind: "local",
      locator: "/other-src",
      internal: true,
    };
    const extA = makeCatalogEntry("ext-a", "Alpha Extension", "other-src");
    const extB = makeCatalogEntry("ext-b", "Beta Extension", "other-src");

    render(
      <TooltipProvider>
        <UiTestProviders>
          <MarketplaceView
            snapshot={{
              marketplaceSources: [source],
              marketplaceCatalogs: { "other-src": [extA, extB] },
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

    const moreButtons = screen.getAllByTitle(/more actions/i);
    fireEvent.pointerDown(moreButtons[0]!, { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: /uninstall/i }));
    let dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Alpha Extension");

    fireEvent.click(within(dialog).getByRole("button", { name: /cancel/i }));
    fireEvent.pointerDown(moreButtons[1]!, { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: /uninstall/i }));

    act(() => {
      vi.advanceTimersByTime(300);
    });

    dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Beta Extension");
  });
});
