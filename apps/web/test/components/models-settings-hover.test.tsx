/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { ModelsSettingsPanel } from "@/components/settings/models/models-settings-panel";
import type { SettingsFormState } from "@/components/settings/types";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type {
  DesktopSnapshot,
  ProviderContributionSummaryDto,
  ProviderInspectedInstanceDto,
} from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

test("reconnecting a 0-model provider pre-fills existingConfig and manual providers can add models to the existing instance", async () => {
  const manualContribution: ProviderContributionSummaryDto = {
    extensionId: "built-in/custom",
    providerId: "custom",
    displayName: "Custom",
    defaultDisplayName: "Custom",
    iconMonochrome: false,
    featured: false,
    capabilities: ["chat", "catalog"],
    models: { catalog: true, manual: true },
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

  const onProviderManualModelsReplace = vi.fn().mockResolvedValue({ activeModelCleared: false });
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
          onProviderConnect={vi.fn()}
          onProviderDisconnect={vi.fn()}
          onProviderModelsRefresh={vi.fn()}
          onProviderManualModelsAdd={vi.fn()}
          onProviderManualModelsReplace={onProviderManualModelsReplace}
          onProviderAuthBegin={vi.fn()}
          onProviderAuthPoll={vi.fn()}
          onProviderAuthCancel={vi.fn()}
          onOpenExternalUrl={vi.fn()}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
  const urlInput = screen.getByLabelText("Endpoint URL") as HTMLInputElement;
  expect(urlInput.value).toBe("https://existing.example/v1");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

  fireEvent.pointerDown(screen.getByRole("button", { name: "More Actions" }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Configure Models" }));
  await screen.findByRole("dialog", { name: "Configure Models" });
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: "second-model" } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await vi.waitFor(() => expect(onProviderManualModelsReplace).toHaveBeenCalledTimes(1));
  await vi.waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onProviderManualModelsReplace).toHaveBeenCalledWith({
    instanceId: "custom",
    models: [
      {
        name: "second-model",
        profile: {
          displayName: "Second Model",
          effort: { values: [] },
          capabilities: ["languageModel"],
        },
      },
    ],
    expectedModels: [],
  });

  fireEvent.click(screen.getByRole("button", { name: "Connect Provider" }));
  fireEvent.click(screen.getByRole("button", { name: "Custom" }));
  const repickedUrlInput = screen.getByLabelText("Endpoint URL") as HTMLInputElement;
  expect(repickedUrlInput.value).toBe("https://existing.example/v1");
});

test("updates the capabilities tooltip when hovering a different model", async () => {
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
        inCatalog: false,
        isManual: true,
        profileSource: "unknown",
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
        name: "catalog-beta",
        inCatalog: true,
        isManual: false,
        profile: {
          name: "catalog-beta",
          displayName: "Catalog Beta",
          capabilities: ["languageModel"],
          source: "catalog",
        },
        profileSource: "catalog",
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
      activeModel: { providerId: "catalog-provider", name: "catalog-beta" },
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
          onProviderConnect={vi.fn()}
          onProviderDisconnect={vi.fn()}
          onProviderModelsRefresh={vi.fn()}
          onProviderManualModelsAdd={vi.fn()}
          onProviderManualModelsReplace={vi.fn()}
          onProviderAuthBegin={vi.fn()}
          onProviderAuthPoll={vi.fn()}
          onProviderAuthCancel={vi.fn()}
          onOpenExternalUrl={vi.fn()}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );

  expect(screen.queryByText("Unknown Capabilities")).toBeNull();

  const unknownRow = screen.getByRole("group", { name: /custom-alpha/i });
  const knownRow = screen.getByRole("group", { name: /Catalog Beta/i });

  const originalElementFromPoint = document.elementFromPoint;
  try {
    document.elementFromPoint = () => unknownRow;
    fireEvent.pointerEnter(unknownRow, { clientX: 10, clientY: 10 });
    await screen.findByText("Unknown Capabilities");

    document.elementFromPoint = () => knownRow;
    fireEvent.pointerEnter(knownRow, { clientX: 10, clientY: 20 });
    await screen.findByText("Language Model");
    expect(screen.queryByText("Unknown Capabilities")).toBeNull();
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
          onProviderConnect={vi.fn()}
          onProviderDisconnect={vi.fn()}
          onProviderModelsRefresh={vi.fn()}
          onProviderManualModelsAdd={vi.fn()}
          onProviderManualModelsReplace={vi.fn()}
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
