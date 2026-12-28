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

const configuredModels = [
  {
    name: "manual-override-1",
    protocol: "second",
    metadata: { object: "model", ownedBy: "local" },
    profile: {
      displayName: "Alpha",
      capabilities: ["languageModel", "image"],
      effort: { values: ["low", "high"], default: "high" },
      thinking: { switchable: true, defaultState: "off" },
      contextLength: 8192,
      outputLimit: 2048,
    },
  },
  { name: "manual-override-2", protocol: "first", profile: { displayName: "Beta" } },
];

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
    connectForm: {
      modelProtocolField: "transport",
      fields: [
        {
          key: "transport",
          kind: "select",
          target: "config",
          label: "Protocol",
          default: "first",
          options: [
            { value: "first", label: "First", modelControls: { thinking: "effort" } },
            {
              value: "second",
              label: "Second",
              modelControls: { thinking: "switch", efforts: ["low", "high"] },
            },
          ],
        },
      ],
    },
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
        ...(instance.id === "hybrid-catalog-mode" ? { manualModels: configuredModels } : {}),
      })),
      models: [],
      activeModel: { providerId: "hybrid-catalog-mode", name: "missing-active-model" },
    },
  } as unknown as DesktopSnapshot;

  const onProviderManualModelsReplace = vi.fn().mockResolvedValue({ activeModelCleared: false });
  const onProviderDisconnect = vi.fn().mockResolvedValue({});
  const onProviderModelsRefresh = vi.fn().mockResolvedValue({
    instanceId: "hybrid-catalog-mode",
    models: [],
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
          onProviderDisconnect={onProviderDisconnect}
          onProviderModelsRefresh={onProviderModelsRefresh}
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

  return {
    onProviderModelsRefresh,
    onProviderDisconnect,
    onProviderManualModelsReplace,
  };
}

function openActions(label: string) {
  const header = screen.getByText(label).closest<HTMLElement>("[data-settings-item]")!;
  fireEvent.pointerDown(within(header).getByRole("button", { name: "More Actions" }), {
    button: 0,
  });
}

test("configure loads only manual declarations and saves edits, removals and additions together", async () => {
  const { onProviderManualModelsReplace } = renderProviderCards();
  openActions("Hybrid Catalog Mode");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Configure Models" }));
  const dialog = within(await screen.findByRole("dialog", { name: "Configure Models" }));
  expect(dialog.getAllByLabelText<HTMLInputElement>("Name").map((el) => el.value)).toEqual([
    "manual-override-1",
    "manual-override-2",
  ]);
  expect(dialog.getAllByLabelText<HTMLInputElement>("Display Name").map((el) => el.value)).toEqual([
    "Alpha",
    "Beta",
  ]);
  expect(dialog.getByRole("button", { name: "Remove Image" })).toBeTruthy();
  expect(dialog.getByRole("button", { name: "Remove High" })).toBeTruthy();
  expect(
    dialog.getAllByRole("checkbox", { name: "Thinking" })[0]!.getAttribute("aria-checked"),
  ).toBe("true");
  expect(dialog.getAllByRole("combobox", { name: "Protocol" })[0]!.textContent).toContain("Second");
  const length = dialog.getAllByLabelText<HTMLInputElement>("Context Length")[0]!;
  expect(length.value).toBe("8192");
  fireEvent.change(length, { target: { value: "16384" } });
  fireEvent.click(dialog.getAllByRole("button", { name: "Remove Manual Model" })[1]!);
  fireEvent.click(dialog.getByRole("button", { name: "Add" }));
  fireEvent.change(dialog.getAllByLabelText("Name")[1]!, { target: { value: "new-model" } });
  fireEvent.click(dialog.getByRole("button", { name: "Save" }));
  await waitFor(() =>
    expect(onProviderManualModelsReplace).toHaveBeenCalledExactlyOnceWith({
      instanceId: "hybrid-catalog-mode",
      expectedModels: configuredModels,
      models: [
        {
          ...configuredModels[0],
          profile: { ...configuredModels[0]!.profile, contextLength: 16384 },
        },
        {
          name: "new-model",
          protocol: "first",
          profile: {
            displayName: "New Model",
            capabilities: ["languageModel"],
            effort: { values: [] },
          },
        },
      ],
    }),
  );
});

test("refresh targets the chosen catalog and cannot run twice while loading", async () => {
  const { onProviderModelsRefresh } = renderProviderCards();
  openActions("Hybrid Catalog Mode");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Refresh" }));
  expect(onProviderModelsRefresh).toHaveBeenCalledExactlyOnceWith({
    instanceId: "hybrid-catalog-mode",
    force: true,
  });
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  openActions("Catalog Only Loading");
  const refresh = await screen.findByRole("menuitem", { name: "Refresh" });
  expect(refresh.getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByRole("menuitem", { name: "Configure Models" })).toBeNull();
  fireEvent.click(refresh);
  expect(onProviderModelsRefresh).toHaveBeenCalledOnce();
});

test("a manual provider offers configuration and waits for disconnect confirmation", async () => {
  const { onProviderDisconnect } = renderProviderCards();
  openActions("Manual Only Populated");
  const disconnect = await screen.findByRole("menuitem", { name: "Disconnect" });
  expect(screen.getByRole("menuitem", { name: "Configure Models" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Refresh" })).toBeNull();
  fireEvent.click(disconnect);
  const dialog = await screen.findByRole("alertdialog", { name: /Manual Only Populated/ });
  expect(onProviderDisconnect).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));
  await waitFor(() =>
    expect(onProviderDisconnect).toHaveBeenCalledExactlyOnceWith({
      instanceId: "manual-only-populated",
    }),
  );
});

test("arrow keys move the tab stop between models within one provider", async () => {
  renderProviderCards();
  const first = screen.getByRole("group", { name: /Alpha/ });
  const next = screen.getByRole("group", { name: /Series 3.8/ });

  const list = screen.getByRole("group", { name: "Hybrid Catalog Mode" });
  expect(list.tabIndex).toBe(0);
  act(() => list.focus());
  expect(document.activeElement).toBe(first);
  fireEvent.keyDown(first, { key: "ArrowDown" });
  await waitFor(() => expect(document.activeElement).toBe(next));
  expect(next.tabIndex).toBe(0);
  expect(first.tabIndex).toBe(-1);

  fireEvent.keyDown(next, { key: "ArrowUp" });
  await waitFor(() => expect(document.activeElement).toBe(first));
  expect(next.tabIndex).toBe(-1);
  expect(first.tabIndex).toBe(0);
});

test("provider cards order models and report catalog states and an unavailable active model", () => {
  renderProviderCards();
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

  const modelRows = within(hybridCard).getAllByRole("group", { name: /Alpha|Series/ });
  expect(modelRows.map((row) => row.textContent)).toEqual(["Alpha", "Series 3.8", "Series 4"]);

  expect(loadingCard.textContent).toContain("Loading models…");
  expect(emptyCard.textContent).toContain(
    "No models are currently available. Reconnect to refresh the catalog.",
  );
});
