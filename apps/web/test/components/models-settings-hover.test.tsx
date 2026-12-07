/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ModelsSettingsPanel } from "@/components/settings/models/models-settings-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { clearTooltipItemInteractionSlots } from "@/hooks/tooltip-item-interaction-store";
import type {
  DesktopSnapshot,
  ProviderContributionSummaryDto,
  ProviderInspectedInstanceDto,
} from "@/types";
import { UiTestProviders } from "./ui-test-providers";

const originalHitTest = document.elementFromPoint;
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
let hit: Element | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  hit = null;
  document.elementFromPoint = vi.fn(() => hit);
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  clearTooltipItemInteractionSlots();
  document.elementFromPoint = originalHitTest;
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  vi.useRealTimers();
});

function buildInspectedInstance(): ProviderInspectedInstanceDto {
  return {
    id: "gateway-fixture",
    extensionId: "built-in/gateway-fixture",
    provider: "gateway-fixture",
    label: "Fixture Gateway",
    enabled: true,
    status: "ready",
    configErrors: [],
    models: [
      {
        name: "vendor/fixture-pro",
        selection: { name: "vendor/fixture-pro" },
        profileSource: "catalog",
        delisted: false,
        profile: {
          name: "vendor/fixture-pro",
          displayName: "Fixture Pro",
          description: "General-purpose reasoning and multimodal model.",
          capabilities: ["languageModel", "image"],
          contextLength: 200_000,
          effort: { values: ["low", "medium", "high"], default: "high" },
          pricing: {
            inputPerTokenUsd: "0.000005",
            outputPerTokenUsd: "0.000025",
          },
        },
      },
    ],
  };
}

test("hovering a model row in Settings -> Models opens a read-only detail popover from resolved profile", async () => {
  const instance = buildInspectedInstance();

  render(
    <UiTestProviders>
      <TooltipProvider>
        <ModelsSettingsPanel
          settings={{
            activeModel: { providerId: instance.id, name: "vendor/fixture-pro" },
          }}
          snapshot={null}
          providerCatalog={[]}
          providerInstances={[instance]}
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

  const row = screen.getByRole("button", { name: /Fixture Pro/i });
  hit = row;
  fireEvent.pointerEnter(row, { pointerType: "mouse", clientX: 20, clientY: 20 });
  fireEvent.pointerMove(row, { pointerType: "mouse", clientX: 20, clientY: 20 });
  fireEvent.pointerOver(row, { pointerType: "mouse", clientX: 20, clientY: 20 });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });

  const tooltip = screen.getByRole("tooltip");
  expect(within(tooltip).getByText("Fixture Pro")).toBeTruthy();
  expect(within(tooltip).getByText("Fixture Gateway")).toBeTruthy();
  expect(within(tooltip).getByText("General-purpose reasoning and multimodal model.")).toBeTruthy();
  expect(within(tooltip).getByText("200K tokens")).toBeTruthy();
  expect(within(tooltip).getByText("$5.00 / M tokens")).toBeTruthy();
  expect(within(tooltip).getByText("$25.00 / M tokens")).toBeTruthy();
  // Read-only detail popover must not render effort/mode/tier selector controls.
  expect(within(tooltip).queryByRole("combobox")).toBeNull();
});

test("does not open a hover popover for models without resolved profile or catalog details", async () => {
  const instance: ProviderInspectedInstanceDto = {
    id: "custom-fixture",
    extensionId: "built-in/custom",
    provider: "custom",
    label: "Custom Endpoint",
    enabled: true,
    status: "ready",
    configErrors: [],
    models: [
      {
        name: "unknown-local-model",
        selection: { name: "unknown-local-model" },
        profileSource: "unknown",
        delisted: false,
        profile: undefined,
      },
    ],
  };

  render(
    <UiTestProviders>
      <TooltipProvider>
        <ModelsSettingsPanel
          settings={{}}
          snapshot={null}
          providerCatalog={[]}
          providerInstances={[instance]}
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

  const row = screen.getByRole("button", { name: /unknown-local-model/i });
  hit = row;
  fireEvent.pointerEnter(row, { pointerType: "mouse", clientX: 20, clientY: 20 });
  fireEvent.pointerMove(row, { pointerType: "mouse", clientX: 20, clientY: 20 });
  fireEvent.pointerOver(row, { pointerType: "mouse", clientX: 20, clientY: 20 });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });

  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("reconnecting a 0-model provider pre-fills existingConfig and manual providers can add models to the existing instance", async () => {
  vi.useRealTimers();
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
          settings={{}}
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
