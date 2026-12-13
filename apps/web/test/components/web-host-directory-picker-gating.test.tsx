/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (typeof globalThis.IntersectionObserver === "undefined") {
  globalThis.IntersectionObserver = class {
    readonly root = null;
    readonly rootMargin = "";
    readonly scrollMargin = "";
    readonly thresholds = [];
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  };
}

import "./setup";

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { MarketplaceView } from "@/components/marketplace-view";
import { WorkspaceSelectorMenu } from "@/components/workspace-selector-menu";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import i18n from "@/lib/i18n";

beforeEach(async () => {
  await i18n.changeLanguage("en-US");
});

afterEach(() => {
  cleanup();
});

test("MarketplaceView opens Add Marketplace URL dialog directly when native directory picker is unavailable", async () => {
  render(
    <MarketplaceView
      snapshot={{
        marketplaceSources: [],
        marketplaceCatalogs: {},
        marketplaceCatalogAll: [],
      }}
      extensionsBusy={false}
      onImportExtension={vi.fn(async () => {})}
      onInstallMarketplaceExtension={vi.fn(async () => ({ status: "installed" as const }))}
      onUpdateExtension={vi.fn(async () => ({ status: "updated" as const }))}
      onAddMarketplaceSource={vi.fn(async () => ({ sourceId: "src-1" }))}
      onRemoveMarketplaceSource={vi.fn(async () => {})}
      onDeleteExtension={vi.fn(async () => {})}
      onSetExtensionEnabled={vi.fn(async () => {})}
    />,
  );

  const addTrigger = screen.getByRole("button", { name: "Add" });
  fireEvent.pointerDown(addTrigger, { button: 0, ctrlKey: false });
  fireEvent.click(addTrigger);

  const addMarketplaceItem = await screen.findByRole("menuitem", { name: "Add Marketplace" });
  expect(screen.queryByRole("menuitem", { name: "Add from Disk" })).toBeNull();
  expect(addMarketplaceItem.getAttribute("aria-haspopup")).toBeNull();

  fireEvent.click(addMarketplaceItem);
  await waitFor(() => {
    expect(screen.getByRole("dialog")).toBeTruthy();
  });
});

test("MarketplaceView keeps Add Marketplace submenu when native directory picker is provided", async () => {
  render(
    <MarketplaceView
      snapshot={{
        marketplaceSources: [],
        marketplaceCatalogs: {},
        marketplaceCatalogAll: [],
      }}
      extensionsBusy={false}
      onImportExtension={vi.fn(async () => {})}
      onInstallMarketplaceExtension={vi.fn(async () => ({ status: "installed" as const }))}
      onUpdateExtension={vi.fn(async () => ({ status: "updated" as const }))}
      onAddMarketplaceSource={vi.fn(async () => ({ sourceId: "src-1" }))}
      onRemoveMarketplaceSource={vi.fn(async () => {})}
      onPickMarketplaceDirectory={vi.fn(async () => null)}
      onDeleteExtension={vi.fn(async () => {})}
      onSetExtensionEnabled={vi.fn(async () => {})}
    />,
  );

  const addTrigger = screen.getByRole("button", { name: "Add" });
  fireEvent.pointerDown(addTrigger, { button: 0, ctrlKey: false });
  fireEvent.click(addTrigger);

  const subTrigger = await screen.findByRole("menuitem", { name: "Add Marketplace" });
  expect(subTrigger.getAttribute("aria-haspopup")).toBe("menu");
});

test("WorkspaceSelectorMenu hides Add Workspace when onAddWorkspace is undefined", async () => {
  render(
    <TooltipProvider>
      <WorkspaceSelectorMenu
        currentWorkspaceRoot="/repo"
        workspaceBinding="project"
        availableWorkspaces={[{ path: "/repo", label: "repo" }]}
        onSelectWorkspace={vi.fn()}
        onSelectNoWorkspace={vi.fn()}
      />
    </TooltipProvider>,
  );

  const trigger = screen.getByRole("button", { name: "Select Workspace" });
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  fireEvent.click(trigger);

  await screen.findByRole("menuitem", { name: "No Workspace" });
  expect(screen.queryByRole("menuitem", { name: "Add Workspace" })).toBeNull();
});
