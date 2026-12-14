/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { MarketplaceView } from "@/components/marketplace-view";
import { ModelsSettingsPanel } from "@/components/settings/models/models-settings-panel";
import type { SettingsFormState } from "@/components/settings/types";
import type {
  DesktopMarketplaceCatalogEntry,
  DesktopMarketplaceSource,
  DesktopSnapshot,
  ProviderContributionSummaryDto,
  ProviderInspectedInstanceDto,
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
  vi.useRealTimers();
  cleanup();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

function makeSettings(): SettingsFormState {
  return {
    activeModel: { providerId: "prov-1", name: "model-alpha" },
    uiLocale: "en-US",
    translucency: "off",
    systemNotifications: true,
    trayIcon: true,
    onboardingCompleted: true,
    agentMode: "agent",
    webHostEnabled: false,
    webHostHost: "127.0.0.1",
    webHostPort: 7788,
    dreamEnabled: false,
    dreamDebugMode: false,
    lspEnabled: true,
    codeCompletionEnabled: true,
    commitAttributionEnabled: true,
    prAttributionEnabled: true,
    webFetchEnabled: true,
  };
}

function makeModelsFixture() {
  const contribution: ProviderContributionSummaryDto = {
    extensionId: "built-in/demo-provider",
    providerId: "demo-provider",
    displayName: "Demo Provider",
    defaultDisplayName: "Demo Provider",
    iconMonochrome: false,
    featured: false,
    capabilities: ["chat", "catalog"],
    models: { catalog: true, manual: false },
    credentialSlots: [],
    catalogTtlMs: 60_000,
    connectForm: { fields: [] },
  };
  const instances: ProviderInspectedInstanceDto[] = [
    {
      id: "prov-1",
      extensionId: contribution.extensionId,
      provider: contribution.providerId,
      label: "Demo Provider",
      enabled: true,
      status: "ready",
      credentialsConfigured: true,
      contribution,
      configErrors: [],
      models: [
        {
          name: "model-alpha",
          inCatalog: true,
          isManual: false,
          profile: {
            name: "model-alpha",
            source: "catalog",
            capabilities: ["languageModel", "imageGeneration"],
          },
          profileSource: "catalog",
        },
        {
          name: "model-beta",
          inCatalog: true,
          isManual: false,
          profile: {
            name: "model-beta",
            source: "catalog",
            capabilities: ["languageModel", "imageGeneration"],
          },
          profileSource: "catalog",
        },
      ],
    },
  ];
  const snapshot = {
    config: {
      providers: [
        {
          id: "prov-1",
          extensionId: contribution.extensionId,
          provider: contribution.providerId,
          label: "Demo Provider",
          config: {},
        },
      ],
      models: [],
      activeModel: { providerId: "prov-1", name: "model-alpha" },
    },
  } as unknown as DesktopSnapshot;
  return { contribution, instances, snapshot };
}

describe("ModelsSettingsPanel state safety", () => {
  test("does not wipe reopened Model Defaults dialog when close animation timer fires", async () => {
    vi.useFakeTimers();
    const { contribution, instances, snapshot } = makeModelsFixture();

    render(
      <TooltipProvider>
        <UiTestProviders>
          <ModelsSettingsPanel
            settings={makeSettings()}
            snapshot={snapshot}
            providerCatalog={[contribution]}
            providerInstances={instances}
            modelsBusy={false}
            modelsPreviewBusy={false}
            onSavePatch={vi.fn(async () => true)}
            onProviderConnect={vi.fn() as never}
            onProviderDisconnect={vi.fn() as never}
            onProviderModelsRefresh={vi.fn() as never}
            onProviderManualModelsAdd={vi.fn() as never}
            onProviderManualModelsRemove={vi.fn() as never}
            onProviderAuthBegin={vi.fn() as never}
            onProviderAuthPoll={vi.fn() as never}
            onProviderAuthCancel={vi.fn() as never}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    const alphaBtn = screen.getByRole("button", { name: /model-alpha/i });
    const betaBtn = screen.getByRole("button", { name: /model-beta/i });

    fireEvent.click(alphaBtn);
    let dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Model Alpha");

    // Dismiss dialog for model-alpha and immediately reopen for model-beta before overlay timer fires.
    fireEvent.click(within(dialog).getByRole("button", { name: /cancel/i }));
    fireEvent.click(betaBtn);

    act(() => {
      vi.advanceTimersByTime(300);
    });

    dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Model Beta");
  });

  test("keeps Model Defaults dialog open when onSavePatch returns false and closes on success", async () => {
    const { contribution, instances, snapshot } = makeModelsFixture();
    const onSavePatch = vi
      .fn<(patch: Partial<SettingsFormState>) => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);

    render(
      <TooltipProvider>
        <UiTestProviders>
          <ModelsSettingsPanel
            settings={makeSettings()}
            snapshot={snapshot}
            providerCatalog={[contribution]}
            providerInstances={instances}
            modelsBusy={false}
            modelsPreviewBusy={false}
            onSavePatch={onSavePatch}
            onProviderConnect={vi.fn() as never}
            onProviderDisconnect={vi.fn() as never}
            onProviderModelsRefresh={vi.fn() as never}
            onProviderManualModelsAdd={vi.fn() as never}
            onProviderManualModelsRemove={vi.fn() as never}
            onProviderAuthBegin={vi.fn() as never}
            onProviderAuthPoll={vi.fn() as never}
            onProviderAuthCancel={vi.fn() as never}
          />
        </UiTestProviders>
      </TooltipProvider>,
    );

    const betaBtn = screen.getByRole("button", { name: /model-beta/i });
    fireEvent.click(betaBtn);

    const dialog = screen.getByRole("dialog");
    const activeCheckbox = within(dialog).getAllByRole("checkbox")[0]!;
    fireEvent.click(activeCheckbox);

    // First Save fails (returns false) -> dialog must remain open.
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: /^save$/i }));
      await Promise.resolve();
    });
    expect(onSavePatch).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeNull();

    // Retry Save succeeds (returns true) -> dialog closes.
    await act(async () => {
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: /^save$/i }));
      await Promise.resolve();
    });
    expect(onSavePatch).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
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
    const toggleDeferred = createDeferred<void>();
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

    // Toggle enabled via More Actions menu must mark the extension busy (disabling Authorize button) until settled.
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

    // Switch to custom-src tab, open context menu -> remove source -> active tab falls back to "all".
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

    // Dismiss Alpha's uninstall dialog and immediately open Beta's before close timer fires.
    fireEvent.click(within(dialog).getByRole("button", { name: /cancel/i }));
    fireEvent.pointerDown(moreButtons[1]!, { button: 0, ctrlKey: false });
    fireEvent.click(screen.getByRole("menuitem", { name: /uninstall/i }));

    act(() => {
      vi.advanceTimersByTime(300);
    });

    dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Beta Extension");
  });

  test("keeps empty-state overlays pointer-events-none so source tabs stay clickable", () => {
    const filledSource: DesktopMarketplaceSource = {
      id: "filled-src",
      name: "filled-src",
      displayName: "Filled Source",
      kind: "local",
      locator: "/filled-src",
      internal: false,
    };
    const emptySource: DesktopMarketplaceSource = {
      id: "empty-src",
      name: "empty-src",
      displayName: "Empty Source",
      kind: "local",
      locator: "/empty-src",
      internal: false,
    };
    const extA = makeCatalogEntry("ext-a", "Alpha Extension", "filled-src");

    render(
      <TooltipProvider>
        <UiTestProviders>
          <MarketplaceView
            snapshot={{
              marketplaceSources: [filledSource, emptySource],
              marketplaceCatalogs: {
                "filled-src": [extA],
                "empty-src": [],
              },
              marketplaceCatalogAll: [extA],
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

    const searchInput = screen.getByPlaceholderText(/search extensions/i);
    fireEvent.change(searchInput, { target: { value: "zzz-no-match-xyz" } });

    const noMatchesHeading = screen.getByText(/zzz-no-match-xyz/);
    const noMatchesOverlay = noMatchesHeading.closest(".absolute.inset-0");
    expect(noMatchesOverlay).not.toBeNull();
    expect(noMatchesOverlay?.classList.contains("pointer-events-none")).toBe(true);

    // Clear search and switch to the empty source tab; empty-catalog overlay must also pass pointer events through.
    fireEvent.change(searchInput, { target: { value: "" } });
    const emptyTab = screen.getByRole("tab", { name: /Empty Source/i });
    fireEvent.click(emptyTab);
    expect(emptyTab.getAttribute("aria-selected")).toBe("true");

    const emptyCatalogHeading = screen.getByText("No Extensions");
    const emptyCatalogOverlay = emptyCatalogHeading.closest(".absolute.inset-0");
    expect(emptyCatalogOverlay).not.toBeNull();
    expect(emptyCatalogOverlay?.classList.contains("pointer-events-none")).toBe(true);

    const allTab = screen.getByRole("tab", { name: /^all$/i });
    fireEvent.click(allTab);
    expect(allTab.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByText("Alpha Extension")).toBeTruthy();
  });
});
