/** @vitest-environment jsdom */

import "./setup";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ModelsSettingsPanel } from "@/components/settings/models/models-settings-panel";
import type { SettingsFormState } from "@/components/settings/types";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type {
  DesktopSnapshot,
  ProviderContributionSummaryDto,
  ProviderInspectedInstanceDto,
} from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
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
  cleanup();
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

test("reconnecting a 0-model provider pre-fills existingConfig and manual providers can add models to the existing instance", async () => {
  const manualContribution: ProviderContributionSummaryDto = {
    extensionId: "built-in/custom",
    providerId: "custom",
    displayName: "Custom",
    defaultDisplayName: "Custom",
    iconMonochrome: false,
    featured: false,
    capabilities: [],
    models: { catalog: false, manual: true },
    credentialSlots: [],
    catalogTtlMs: 0,
    connectForm: {
      fields: [
        {
          key: "baseUrl",
          kind: "url",
          target: "config",
          label: "Endpoint URL",
          required: true,
        },
      ],
    },
  };
  const instance: ProviderInspectedInstanceDto = {
    id: "custom",
    extensionId: "built-in/custom",
    provider: "custom",
    label: "Custom",
    enabled: true,
    status: "ready",
    credentialsConfigured: true,
    contribution: manualContribution,
    configErrors: [],
    models: [],
  };
  const snapshot = {
    config: {
      providers: [
        {
          id: "custom",
          extensionId: "built-in/custom",
          provider: "custom",
          label: "Custom",
          config: { baseUrl: "https://existing.example/v1" },
        },
      ],
      models: [],
      activeModel: { providerId: "", name: "" },
    },
  } as unknown as DesktopSnapshot;

  const onProviderModelsAdd = vi.fn().mockResolvedValue({ added: [] });
  render(
    <UiTestProviders>
      <TooltipProvider>
        <ModelsSettingsPanel
          settings={{} as SettingsFormState}
          snapshot={snapshot}
          providerCatalog={[manualContribution]}
          providerInstances={[instance]}
          modelsBusy={false}
          modelsPreviewBusy={false}
          onSavePatch={vi.fn()}
          onProviderConnect={vi.fn()}
          onProviderDisconnect={vi.fn()}
          onProviderModelsRefresh={vi.fn()}
          onProviderModelsAdd={onProviderModelsAdd}
          onProviderAuthBegin={vi.fn()}
          onProviderAuthPoll={vi.fn()}
          onProviderAuthCancel={vi.fn()}
          onOpenExternalUrl={vi.fn()}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );

  // Reconnect pre-fills existingConfig from snapshot.config.providers.
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
  const urlInput = screen.getByLabelText("Endpoint URL") as HTMLInputElement;
  expect(urlInput.value).toBe("https://existing.example/v1");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  // Add Model Manually opens directly in models phase for the existing instance.
  fireEvent.click(screen.getByRole("button", { name: "Add Model Manually" }));
  fireEvent.change(screen.getByLabelText("Model Name"), { target: { value: "second-model" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await vi.waitFor(() => expect(onProviderModelsAdd).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onProviderModelsAdd).toHaveBeenCalledWith({
    instanceId: "custom",
    models: [
      {
        name: "second-model",
        profile: {
          capabilities: ["languageModel", "image"],
        },
      },
    ],
    setActiveModel: true,
  });

  // Re-picking the already-connected provider in Connect Provider reuses its existing instanceId and config.
  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));
  fireEvent.click(screen.getByRole("button", { name: "Custom" }));
  const repickedUrlInput = screen.getByLabelText("Endpoint URL") as HTMLInputElement;
  expect(repickedUrlInput.value).toBe("https://existing.example/v1");
});

test("model rows stay free of inline status badges and surface delisted and unknown capabilities on hover", async () => {
  const manualContribution: ProviderContributionSummaryDto = {
    extensionId: "built-in/manual-provider",
    providerId: "manual-provider",
    displayName: "Manual Provider",
    defaultDisplayName: "Manual Provider",
    iconMonochrome: false,
    featured: false,
    capabilities: [],
    models: { catalog: false, manual: true },
    credentialSlots: [],
    catalogTtlMs: 0,
    connectForm: { fields: [] },
  };
  const catalogContribution: ProviderContributionSummaryDto = {
    extensionId: "built-in/catalog-provider",
    providerId: "catalog-provider",
    displayName: "Catalog Provider",
    defaultDisplayName: "Catalog Provider",
    iconMonochrome: false,
    featured: false,
    capabilities: [],
    models: { catalog: true, manual: false },
    credentialSlots: [],
    catalogTtlMs: 0,
    connectForm: { fields: [] },
  };
  const manualInstance: ProviderInspectedInstanceDto = {
    id: "manual-provider",
    extensionId: "built-in/manual-provider",
    provider: "manual-provider",
    label: "Manual Provider",
    enabled: true,
    status: "ready",
    credentialsConfigured: true,
    contribution: manualContribution,
    configErrors: [],
    models: [
      {
        name: "custom-alpha",
        profileSource: "unknown",
        delisted: false,
        selection: { name: "custom-alpha" },
        profile: undefined,
      },
    ],
  };
  const catalogInstance: ProviderInspectedInstanceDto = {
    id: "catalog-provider",
    extensionId: "built-in/catalog-provider",
    provider: "catalog-provider",
    label: "Catalog Provider",
    enabled: true,
    status: "ready",
    credentialsConfigured: true,
    contribution: catalogContribution,
    configErrors: [],
    models: [
      {
        name: "retired-beta",
        profile: {
          name: "retired-beta",
          displayName: "Retired Beta",
          capabilities: ["languageModel"],
          source: "catalog",
        },
        profileSource: "catalog",
        delisted: true,
        selection: { name: "retired-beta" },
      },
      {
        name: "retired-gamma",
        profile: undefined,
        profileSource: "unknown",
        delisted: true,
        selection: { name: "retired-gamma" },
      },
    ],
  };
  const snapshot = {
    config: {
      providers: [
        {
          id: "manual-provider",
          extensionId: "built-in/manual-provider",
          provider: "manual-provider",
          label: "Manual Provider",
        },
        {
          id: "catalog-provider",
          extensionId: "built-in/catalog-provider",
          provider: "catalog-provider",
          label: "Catalog Provider",
        },
      ],
      models: [],
      activeModel: { providerId: "catalog-provider", name: "retired-beta" },
    },
  } as unknown as DesktopSnapshot;

  render(
    <UiTestProviders>
      <TooltipProvider delayDuration={0}>
        <ModelsSettingsPanel
          settings={{} as SettingsFormState}
          snapshot={snapshot}
          providerCatalog={[manualContribution, catalogContribution]}
          providerInstances={[manualInstance, catalogInstance]}
          modelsBusy={false}
          modelsPreviewBusy={false}
          onSavePatch={vi.fn()}
          onProviderConnect={vi.fn()}
          onProviderDisconnect={vi.fn()}
          onProviderModelsRefresh={vi.fn()}
          onProviderModelsAdd={vi.fn()}
          onProviderAuthBegin={vi.fn()}
          onProviderAuthPoll={vi.fn()}
          onProviderAuthCancel={vi.fn()}
          onOpenExternalUrl={vi.fn()}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );

  // Model list rows themselves never render inline Delisted or Unknown Capabilities badges.
  expect(screen.queryByText("Delisted")).toBeNull();
  expect(screen.queryByText("Unknown Capabilities")).toBeNull();

  const unknownRow = screen.getByRole("button", { name: /custom-alpha/i });
  const retiredKnownRow = screen.getByRole("button", { name: /Retired Beta/i });
  const retiredUnknownRow = screen.getByRole("button", { name: /retired-gamma/i });

  expect(unknownRow.textContent).not.toContain("Unknown Capabilities");
  expect(retiredKnownRow.textContent).not.toContain("Delisted");
  expect(retiredUnknownRow.textContent).not.toContain("Delisted");
  expect(retiredUnknownRow.textContent).not.toContain("Unknown Capabilities");

  const originalElementFromPoint = document.elementFromPoint;
  try {
    // Hovering an unknown-capabilities model without profile/catalog still opens its detail tooltip.
    document.elementFromPoint = () => unknownRow;
    fireEvent.pointerEnter(unknownRow, { clientX: 10, clientY: 10 });
    await screen.findByText("Unknown Capabilities");
    expect(screen.queryByText("Delisted")).toBeNull();

    // Hovering a delisted model with known capabilities surfaces Delisted alongside capabilities.
    document.elementFromPoint = () => retiredKnownRow;
    fireEvent.pointerEnter(retiredKnownRow, { clientX: 10, clientY: 20 });
    await screen.findByText("Delisted");
    expect(screen.getByText("Language Model")).toBeTruthy();
    expect(screen.queryByText("Unknown Capabilities")).toBeNull();

    // Hovering a delisted model with unknown capabilities surfaces both badges in the tooltip.
    document.elementFromPoint = () => retiredUnknownRow;
    fireEvent.pointerEnter(retiredUnknownRow, { clientX: 10, clientY: 30 });
    await vi.waitFor(() => {
      expect(screen.getByText("Delisted")).toBeTruthy();
      expect(screen.getByText("Unknown Capabilities")).toBeTruthy();
    });
  } finally {
    document.elementFromPoint = originalElementFromPoint;
  }
});

test("empty providerInstances renders the empty state instead of resurrecting stale snapshot.config.providers", () => {
  const snapshot = {
    config: {
      providers: [
        {
          id: "stale-provider",
          extensionId: "built-in/stale",
          provider: "stale",
          label: "Stale Provider",
          models: [{ name: "stale-model" }],
        },
      ],
      models: [
        {
          providerId: "stale-provider",
          ref: { providerId: "stale-provider", name: "stale-model" },
          name: "stale-model",
        },
      ],
      activeModel: { providerId: "", name: "" },
    },
  } as unknown as DesktopSnapshot;

  render(
    <UiTestProviders>
      <TooltipProvider>
        <ModelsSettingsPanel
          settings={{} as SettingsFormState}
          snapshot={snapshot}
          providerCatalog={[]}
          providerInstances={[]}
          modelsBusy={false}
          modelsPreviewBusy={false}
          onSavePatch={vi.fn()}
          onProviderConnect={vi.fn()}
          onProviderDisconnect={vi.fn()}
          onProviderModelsRefresh={vi.fn()}
          onProviderModelsAdd={vi.fn()}
          onProviderAuthBegin={vi.fn()}
          onProviderAuthPoll={vi.fn()}
          onProviderAuthCancel={vi.fn()}
          onOpenExternalUrl={vi.fn()}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );

  expect(screen.queryByText("Stale Provider")).toBeNull();
  expect(screen.queryByText("stale-model")).toBeNull();
});
