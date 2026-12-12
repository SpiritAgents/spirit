/** @vitest-environment jsdom */

import "./setup";

import { cleanup, render, screen } from "@testing-library/react";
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
});

afterEach(() => {
  cleanup();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

test("hybrid provider cards hide Add Model Manually when catalog-populated and show it in manual mode", () => {
  const hybridContribution: ProviderContributionSummaryDto = {
    extensionId: "built-in/hybrid-cloud",
    providerId: "hybrid-cloud",
    displayName: "Hybrid Cloud",
    defaultDisplayName: "Hybrid Cloud",
    iconMonochrome: false,
    featured: false,
    capabilities: ["chat", "catalog"],
    models: { catalog: true, manual: true },
    credentialSlots: [],
    catalogTtlMs: 60_000,
    connectForm: { fields: [] },
  };
  const catalogOnlyContribution: ProviderContributionSummaryDto = {
    extensionId: "built-in/catalog-cloud",
    providerId: "catalog-cloud",
    displayName: "Catalog Cloud",
    defaultDisplayName: "Catalog Cloud",
    iconMonochrome: false,
    featured: false,
    capabilities: ["chat", "catalog"],
    models: { catalog: true, manual: false },
    credentialSlots: [],
    catalogTtlMs: 60_000,
    connectForm: { fields: [] },
  };
  const manualOnlyContribution: ProviderContributionSummaryDto = {
    extensionId: "built-in/manual-endpoint",
    providerId: "manual-endpoint",
    displayName: "Manual Endpoint",
    defaultDisplayName: "Manual Endpoint",
    iconMonochrome: false,
    featured: false,
    capabilities: ["chat"],
    models: { catalog: false, manual: true },
    credentialSlots: [],
    catalogTtlMs: 0,
    connectForm: { fields: [] },
  };

  const instances: ProviderInspectedInstanceDto[] = [
    {
      id: "hybrid-catalog-mode",
      extensionId: hybridContribution.extensionId,
      provider: hybridContribution.providerId,
      label: "Hybrid Catalog Mode",
      enabled: true,
      status: "ready",
      credentialsConfigured: true,
      contribution: hybridContribution,
      configErrors: [],
      models: [
        {
          name: "catalog-model-1",
          selection: { name: "catalog-model-1" },
          profile: { name: "catalog-model-1", capabilities: ["languageModel"], source: "catalog" },
          profileSource: "catalog",
          delisted: false,
        },
      ],
    },
    {
      id: "hybrid-manual-mode",
      extensionId: hybridContribution.extensionId,
      provider: hybridContribution.providerId,
      label: "Hybrid Manual Mode",
      enabled: true,
      status: "ready",
      credentialsConfigured: true,
      contribution: hybridContribution,
      configErrors: [],
      models: [
        {
          name: "manual-model-1",
          selection: { name: "manual-model-1" },
          profile: { name: "manual-model-1", capabilities: ["languageModel"], source: "user" },
          profileSource: "user",
          delisted: false,
        },
      ],
    },
    {
      id: "hybrid-empty-mode",
      extensionId: hybridContribution.extensionId,
      provider: hybridContribution.providerId,
      label: "Hybrid Empty Mode",
      enabled: true,
      status: "ready",
      credentialsConfigured: true,
      contribution: hybridContribution,
      configErrors: [],
      models: [],
    },
    {
      id: "catalog-only-empty",
      extensionId: catalogOnlyContribution.extensionId,
      provider: catalogOnlyContribution.providerId,
      label: "Catalog Only Empty",
      enabled: true,
      status: "ready",
      credentialsConfigured: true,
      contribution: catalogOnlyContribution,
      configErrors: [],
      models: [],
    },
    {
      id: "manual-only-populated",
      extensionId: manualOnlyContribution.extensionId,
      provider: manualOnlyContribution.providerId,
      label: "Manual Only Populated",
      enabled: true,
      status: "ready",
      credentialsConfigured: true,
      contribution: manualOnlyContribution,
      configErrors: [],
      models: [
        {
          name: "endpoint-model-1",
          selection: { name: "endpoint-model-1" },
          profile: { name: "endpoint-model-1", capabilities: ["languageModel"], source: "user" },
          profileSource: "user",
          delisted: false,
        },
      ],
    },
  ];

  const snapshot = {
    config: {
      providers: instances.map((instance) => ({
        id: instance.id,
        extensionId: instance.extensionId,
        provider: instance.provider,
        label: instance.label,
        config: {},
      })),
      models: [],
      activeModel: { providerId: "hybrid-catalog-mode", name: "catalog-model-1" },
    },
  } as unknown as DesktopSnapshot;

  render(
    <UiTestProviders>
      <TooltipProvider>
        <ModelsSettingsPanel
          settings={{} as SettingsFormState}
          snapshot={snapshot}
          providerCatalog={[hybridContribution, catalogOnlyContribution, manualOnlyContribution]}
          providerInstances={instances}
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

  const cardForLabel = (label: string): HTMLElement => {
    const labelEl = screen.getByText(label);
    const cardHeader = labelEl.closest("div.flex.items-center.justify-between");
    expect(cardHeader).not.toBeNull();
    return cardHeader as HTMLElement;
  };

  // Hybrid in catalog mode and catalog-only cards must NOT render Add Model Manually.
  expect(cardForLabel("Hybrid Catalog Mode").textContent).not.toContain("Add Model Manually");
  expect(cardForLabel("Catalog Only Empty").textContent).not.toContain("Add Model Manually");

  // Hybrid in manual mode (with user models or empty) and manual-only cards MUST render Add Model Manually.
  expect(cardForLabel("Hybrid Manual Mode").textContent).toContain("Add Model Manually");
  expect(cardForLabel("Hybrid Empty Mode").textContent).toContain("Add Model Manually");
  expect(cardForLabel("Manual Only Populated").textContent).toContain("Add Model Manually");
});
