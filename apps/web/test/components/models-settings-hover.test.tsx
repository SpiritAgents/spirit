/** @vitest-environment jsdom */

import "./setup";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ModelsSettingsPanel } from "@/components/settings/models/models-settings-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  DesktopSnapshot,
  ProviderContributionSummaryDto,
  ProviderInspectedInstanceDto,
} from "@/types";
import { UiTestProviders } from "./ui-test-providers";

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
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
