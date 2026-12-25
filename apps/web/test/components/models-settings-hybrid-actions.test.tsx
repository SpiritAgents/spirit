/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

function renderProviderCards() {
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
      catalog: { state: "ready", refreshing: false },
      models: [
        {
          name: "catalog-model-1",
          inCatalog: true,
          isManual: false,
          profile: {
            name: "catalog-model-1",
            displayName: "Series 4",
            capabilities: ["languageModel"],
            source: "catalog",
          },
          profileSource: "catalog",
        },
        {
          name: "manual-override-1",
          inCatalog: false,
          isManual: true,
          profile: {
            name: "manual-override-1",
            displayName: "Alpha",
            capabilities: ["languageModel"],
            source: "user",
          },
          profileSource: "user",
        },
        {
          name: "z/series",
          inCatalog: true,
          isManual: false,
          profile: {
            name: "z/series",
            displayName: "Series 3.8",
            capabilities: ["languageModel"],
            source: "catalog",
          },
          profileSource: "catalog",
        },
      ],
    },
    {
      id: "catalog-only-loading",
      extensionId: catalogOnlyContribution.extensionId,
      provider: catalogOnlyContribution.providerId,
      label: "Catalog Only Loading",
      enabled: true,
      status: "ready",
      credentialsConfigured: true,
      contribution: catalogOnlyContribution,
      configErrors: [],
      catalog: { state: "loading", refreshing: true },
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
      catalog: { state: "empty", refreshing: false },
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
          inCatalog: false,
          isManual: true,
          profile: { name: "endpoint-model-1", capabilities: ["languageModel"], source: "user" },
          profileSource: "user",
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
      activeModel: { providerId: "hybrid-catalog-mode", name: "missing-active-model" },
    },
  } as unknown as DesktopSnapshot;

  const onProviderModelsRefresh = vi.fn().mockResolvedValue({
    instanceId: "hybrid-catalog-mode",
    models: [],
  });
  const onProviderManualModelsRemove = vi.fn().mockResolvedValue({
    instance: { id: "hybrid-catalog-mode" },
    removed: true,
    activeModelCleared: false,
  });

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
          onProviderConnect={vi.fn()}
          onProviderDisconnect={vi.fn()}
          onProviderModelsRefresh={onProviderModelsRefresh}
          onProviderManualModelsAdd={vi.fn()}
          onProviderManualModelsRemove={onProviderManualModelsRemove}
          onProviderAuthBegin={vi.fn()}
          onProviderAuthPoll={vi.fn()}
          onProviderAuthCancel={vi.fn()}
          onOpenExternalUrl={vi.fn()}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );

  return { onProviderModelsRefresh, onProviderManualModelsRemove };
}

test("arrow keys move within one provider and only the focused model exposes its action to Tab", async () => {
  renderProviderCards();
  const first = screen.getByRole("group", { name: /Alpha/ });
  const next = screen.getByRole("group", { name: /Series 3.8/ });
  const remove = within(first).getByRole("button", { name: "Remove Manual Model" });

  const list = screen.getByRole("group", { name: "Hybrid Catalog Mode" });
  expect(list.tabIndex).toBe(0);
  act(() => list.focus());
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "ArrowDown" });
  await waitFor(() => expect(document.activeElement).toBe(next));
  expect(next.tabIndex).toBe(0);
  expect(first.tabIndex).toBe(-1);
  expect(remove.tabIndex).toBe(-1);

  fireEvent.keyDown(next, { key: "ArrowUp" });
  await waitFor(() => expect(document.activeElement).toBe(first));
  expect(next.tabIndex).toBe(-1);
  expect(remove.tabIndex).toBe(0);
});

test("provider cards expose refresh, manual add/remove, catalog loading/empty states, and unavailable current model", () => {
  const { onProviderModelsRefresh, onProviderManualModelsRemove } = renderProviderCards();
  const cardForLabel = (label: string): HTMLElement => {
    const labelEl = screen.getByText(label);
    const card = labelEl.closest("div.overflow-hidden");
    expect(card).not.toBeNull();
    return card as HTMLElement;
  };

  expect(screen.getByRole("status").textContent).toContain(
    "hybrid-catalog-mode::missing-active-model",
  );

  const hybridCard = cardForLabel("Hybrid Catalog Mode");
  const loadingCard = cardForLabel("Catalog Only Loading");
  const emptyCard = cardForLabel("Catalog Only Empty");
  const manualCard = cardForLabel("Manual Only Populated");

  const modelRows = within(hybridCard).getAllByRole("group", { name: /Alpha|Series/ });
  expect(modelRows.map((row) => row.textContent)).toEqual(["Alpha", "Series 3.8", "Series 4"]);

  expect(within(hybridCard).getByRole("button", { name: "Add Model Manually" })).toBeTruthy();
  expect(within(manualCard).getByRole("button", { name: "Add Model Manually" })).toBeTruthy();
  expect(within(emptyCard).queryByRole("button", { name: "Add Model Manually" })).toBeNull();
  expect(within(loadingCard).queryByRole("button", { name: "Add Model Manually" })).toBeNull();

  const hybridRefreshBtn = within(hybridCard).getByRole("button", { name: "Refresh Models" });
  fireEvent.click(hybridRefreshBtn);
  expect(onProviderModelsRefresh).toHaveBeenCalledWith({
    instanceId: "hybrid-catalog-mode",
    force: true,
  });

  const loadingRefreshBtn = within(loadingCard).getByRole("button", {
    name: "Refresh Models",
  }) as HTMLButtonElement;
  expect(loadingRefreshBtn.disabled).toBe(true);
  expect(within(manualCard).queryByRole("button", { name: "Refresh Models" })).toBeNull();

  expect(loadingCard.textContent).toContain("Loading models…");
  expect(emptyCard.textContent).toContain(
    "No models are currently available. Reconnect to refresh the catalog.",
  );

  const hybridRemoveButtons = within(hybridCard).getAllByRole("button", {
    name: "Remove Manual Model",
  });
  expect(hybridRemoveButtons).toHaveLength(1);
  fireEvent.click(hybridRemoveButtons[0]!);
  expect(onProviderManualModelsRemove).toHaveBeenCalledWith({
    instanceId: "hybrid-catalog-mode",
    modelName: "manual-override-1",
  });
});
