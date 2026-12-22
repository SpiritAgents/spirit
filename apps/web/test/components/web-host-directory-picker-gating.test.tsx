/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { MarketplaceView } from "@/components/marketplace-view";
import { WorkspaceSelectorMenu } from "@/components/workspace-selector-menu";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import i18n from "@/lib/i18n";

beforeEach(async () => {
  await i18n.changeLanguage("en-US");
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

  const trigger = screen.getByRole("combobox", { name: "Select Workspace" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });

  const input = await screen.findByRole("combobox", { name: i18n.t("app.searchWorkspace") });
  expect(screen.queryByRole("option", { name: "Add Workspace" })).toBeNull();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  const none = screen.getByRole("option", { name: "No Workspace" });
  expect(input.getAttribute("aria-activedescendant")).toBe(none.id);
});

test("WorkspaceSelectorMenu keeps footer actions reachable when no workspace matches", async () => {
  const onSelectWorkspace = vi.fn();
  const onAddWorkspace = vi.fn();
  const onSelectNoWorkspace = vi.fn();
  render(
    <TooltipProvider>
      <WorkspaceSelectorMenu
        currentWorkspaceRoot="/repo"
        workspaceBinding="project"
        availableWorkspaces={[{ path: "/repo", label: "repo" }]}
        onSelectWorkspace={onSelectWorkspace}
        onSelectNoWorkspace={onSelectNoWorkspace}
        onAddWorkspace={onAddWorkspace}
      />
    </TooltipProvider>,
  );
  const trigger = screen.getByRole("combobox", { name: "Select Workspace" });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const input = await screen.findByRole("combobox", { name: i18n.t("app.searchWorkspace") });
  const active = () => document.getElementById(input.getAttribute("aria-activedescendant")!);
  fireEvent.input(input, { target: { value: "elsewhere" } });
  expect(screen.getAllByRole("option")).toHaveLength(2);
  const add = screen.getByRole("option", { name: "Add Workspace" });
  const none = screen.getByRole("option", { name: "No Workspace" });
  fireEvent.pointerMove(none, { pointerType: "mouse", clientY: 50 });
  expect(active()).toBe(none);
  fireEvent.pointerMove(add, { pointerType: "mouse", clientY: 20 });
  expect(active()).toBe(add);
  fireEvent.click(add);
  expect(onAddWorkspace).toHaveBeenCalledOnce();
  expect(onSelectWorkspace).not.toHaveBeenCalled();
  expect(onSelectNoWorkspace).not.toHaveBeenCalled();
  await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("false"));
});
