/** @vitest-environment jsdom */

import "./setup";

import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ModelPickerMenu,
  type ModelCatalogHint,
  type ModelPickerModelProfile,
  type ModelServiceTierProfile,
} from "@spiritagent/ui/model-picker";
import { UiTestProviders } from "./ui-test-providers";
import { TooltipProvider } from "@/components/ui/tooltip";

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
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

const STANDARD_TIERS: readonly ModelServiceTierProfile[] = [
  { id: "auto" },
  { id: "default" },
  { id: "flex" },
  { id: "fast" },
];

function triggerModel(
  overrides: Partial<ModelPickerModelProfile> & {
    serviceTiers?: readonly ModelServiceTierProfile[] | undefined;
  } = {},
): ModelPickerModelProfile {
  const { serviceTiers, profile, ...rest } = overrides;
  const name = rest.name ?? "model-5";
  const providerId = rest.providerId ?? "provider-a";
  const tiers = "serviceTiers" in overrides ? serviceTiers : STANDARD_TIERS;
  return {
    name,
    apiBase: "https://provider.example/v1",
    effort: "medium",
    providerId,
    ref: { providerId, name },
    profile: {
      capabilities: ["languageModel"],
      effort: { values: ["minimal", "low", "medium", "high"] },
      ...(tiers ? { serviceTiers: tiers } : {}),
      ...profile,
    },
    ...rest,
  };
}

function renderPickerTrigger(
  model: ModelPickerModelProfile,
  catalogHints?: ModelCatalogHint[],
): HTMLElement {
  render(
    <UiTestProviders>
      <TooltipProvider>
        <ModelPickerMenu
          models={[model]}
          {...(catalogHints ? { catalogHints } : {})}
          activeModelRef={model.ref}
          onModelSelect={() => {}}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );
  return screen.getByRole("button", { name: "Select Model" });
}

test("unset effort shows Default without sending a selection", () => {
  const trigger = renderPickerTrigger(
    triggerModel({
      name: "alpha-pro",
      providerId: "provider-b",
      effort: undefined,
      profile: {
        capabilities: ["languageModel"],
        effort: { values: ["low", "medium", "high", "xhigh", "max"], default: "high" },
        serviceTiers: STANDARD_TIERS,
      },
    }),
  );
  expect(trigger.textContent).toContain("Default");
  expect(trigger.textContent).not.toContain("Default (");
});

test("a selected effort replaces the default trigger label", () => {
  const trigger = renderPickerTrigger(
    triggerModel({
      name: "alpha-pro",
      providerId: "provider-b",
      effort: "xhigh",
      profile: {
        capabilities: ["languageModel"],
        effort: { values: ["low", "medium", "high", "xhigh", "max"], default: "high" },
        serviceTiers: STANDARD_TIERS,
      },
    }),
  );
  expect(trigger.textContent).toContain("Extra High");
  expect(trigger.textContent).not.toContain("Default");
});

test("a Fast tier appends the Fast suffix to the trigger label", () => {
  const trigger = renderPickerTrigger(triggerModel({ serviceTier: "fast" }));
  expect(trigger.textContent).toContain("Fast");
});

test("a Flex tier appends the Flex suffix to the trigger label", () => {
  const trigger = renderPickerTrigger(triggerModel({ serviceTier: "flex" }));
  expect(trigger.textContent).toContain("Flex");
});

test("an Ultrafast tier appends the Ultrafast suffix after the effort label", () => {
  const trigger = renderPickerTrigger(
    triggerModel({
      name: "model-6",
      serviceTier: "ultrafast",
      serviceTiers: [...STANDARD_TIERS, { id: "ultrafast" }],
    }),
  );
  const text = trigger.textContent ?? "";
  expect(text).toContain("Ultrafast");
  expect(text.indexOf("Ultrafast")).toBeGreaterThan(text.indexOf("Medium"));
});

test("Auto, Default, and unset tiers add no trigger suffix", () => {
  for (const serviceTier of ["auto", "default", undefined] as const) {
    const { unmount } = render(
      <UiTestProviders>
        <TooltipProvider>
          <ModelPickerMenu
            models={[triggerModel(serviceTier === undefined ? {} : { serviceTier })]}
            activeModelRef={{ providerId: "provider-a", name: "model-5" }}
            onModelSelect={() => {}}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );
    const text = screen.getByRole("button", { name: "Select Model" }).textContent ?? "";
    expect(text).not.toContain("Fast");
    expect(text).not.toContain("Flex");
    expect(text).not.toContain("Ultrafast");
    unmount();
  }
});

test("a Priority tier appends the Priority suffix", () => {
  const trigger = renderPickerTrigger(
    triggerModel({
      name: "priority-model",
      providerId: "provider-c",
      serviceTier: "priority",
      serviceTiers: [{ id: "default" }, { id: "priority" }],
    }),
  );
  expect(trigger.textContent).toContain("Priority");
});

test("the suffix resolves declared tiers from the catalog hint when the model lacks them", () => {
  const model = triggerModel({
    name: "my-gateway-model",
    apiBase: "https://gateway.example/v1",
    providerId: "gateway",
    serviceTier: "fast",
    serviceTiers: undefined,
  });
  const catalogHints: ModelCatalogHint[] = [
    {
      providerId: "gateway",
      apiBase: "https://gateway.example/v1",
      modelIds: ["my-gateway-model"],
      modelCatalog: [
        {
          id: "my-gateway-model",
          serviceTiers: [{ id: "default" }, { id: "flex" }, { id: "fast" }],
        },
      ],
      fetchedAtUnixMs: 1,
    },
  ];

  const withCatalog = renderPickerTrigger(model, catalogHints);
  expect(withCatalog.textContent).toContain("Fast");
});

test("a model without declared tiers anywhere hides the suffix", () => {
  const trigger = renderPickerTrigger(
    triggerModel({
      name: "my-gateway-model",
      apiBase: "https://gateway.example/v1",
      providerId: "gateway",
      serviceTier: "fast",
      serviceTiers: undefined,
    }),
  );
  expect(trigger.textContent).not.toContain("Fast");
});

test("a single fast-tier switch model with stored fast tier shows the Fast suffix", () => {
  const trigger = renderPickerTrigger(
    triggerModel({
      name: "fast-switch-model",
      providerId: "provider-b",
      serviceTier: "fast",
      serviceTiers: [{ id: "fast" }],
    }),
  );
  expect(trigger.textContent).toContain("Fast");
});
