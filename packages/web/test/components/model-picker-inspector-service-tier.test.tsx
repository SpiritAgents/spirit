/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ModelPickerInspectorPanel,
  modelPickerInspectorNeedsWideLayout,
  type ModelCatalogEntry,
  type ModelPickerModelProfile,
  type ModelRef,
  type ModelServiceTier,
  type ModelServiceTierProfile,
} from "@spiritagent/ui/model-picker";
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
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

type ServiceTierChange = (
  ref: ModelRef,
  tier: ModelServiceTier | undefined,
) => void | Promise<boolean>;

const STANDARD_TIERS: readonly ModelServiceTierProfile[] = [
  { id: "auto" },
  { id: "default" },
  { id: "flex" },
  { id: "fast" },
];
const LIMITED_FAST_TIERS: readonly ModelServiceTierProfile[] = [
  { id: "auto" },
  { id: "default" },
  { id: "flex" },
  { id: "fast", maxInputTokens: 278528 },
];

function tierModel(
  overrides: Partial<ModelPickerModelProfile> & {
    serviceTiers?: readonly ModelServiceTierProfile[] | undefined;
  } = {},
): ModelPickerModelProfile {
  const { serviceTiers, ...rest } = overrides;
  const name = rest.name ?? "model-5";
  const providerId = rest.providerId ?? "provider-a";
  const tiers = "serviceTiers" in overrides ? serviceTiers : STANDARD_TIERS;
  return {
    name,
    apiBase: "https://provider.example/v1",
    providerId,
    ref: rest.ref ?? { providerId, name },
    profile: {
      capabilities: ["languageModel"],
      ...(tiers ? { serviceTiers: tiers } : {}),
    },
    ...rest,
  };
}

function renderInspector(
  model: ModelPickerModelProfile,
  options: {
    catalogEntry?: ModelCatalogEntry;
    lastInputTokens?: number;
    onServiceTierChange?: ServiceTierChange;
  } = {},
) {
  const { catalogEntry, lastInputTokens, onServiceTierChange } = options;
  return render(
    <UiTestProviders>
      <ModelPickerInspectorPanel
        model={model}
        {...(catalogEntry ? { catalogEntry } : {})}
        {...(lastInputTokens !== undefined ? { lastInputTokens } : {})}
        providerLabel="Provider"
        onEffortChange={() => {}}
        {...(onServiceTierChange ? { onServiceTierChange } : {})}
      />
    </UiTestProviders>,
  );
}

function serviceTierTrigger(): HTMLElement {
  const label = screen.getByText("Service Tier");
  const row = label.parentElement;
  const trigger = row?.querySelector("[role='combobox']");
  if (!(trigger instanceof HTMLElement)) {
    throw new Error("Service Tier select trigger not found");
  }
  return trigger;
}

async function pickServiceTierOption(trigger: HTMLElement, optionName: string) {
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const option = await screen.findByRole("option", { name: optionName });
  act(() => option.focus());
  fireEvent.keyDown(option, { key: "Enter" });
}

test("a model with declared tiers shows the select and resolves Default when unset", async () => {
  renderInspector(tierModel(), { onServiceTierChange: vi.fn() });

  const trigger = serviceTierTrigger();
  expect(trigger.textContent).toBe("Default");

  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const options = await screen.findAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual(["Auto", "Default", "Flex", "Fast"]);
});

test("an Ultrafast declaration adds the option to the select", async () => {
  renderInspector(tierModel({ serviceTiers: [...STANDARD_TIERS, { id: "ultrafast" }] }), {
    onServiceTierChange: vi.fn(),
  });

  fireEvent.keyDown(serviceTierTrigger(), { key: "ArrowDown" });
  const options = await screen.findAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual([
    "Auto",
    "Default",
    "Flex",
    "Fast",
    "Ultrafast",
  ]);
});

test("a Default/Priority declaration renders the Priority switch instead of the dropdown", () => {
  const onServiceTierChange = vi.fn<ServiceTierChange>().mockResolvedValue(true);
  const model = tierModel({
    name: "priority-model",
    providerId: "provider-b",
    serviceTiers: [{ id: "default" }, { id: "priority" }],
  });
  renderInspector(model, { onServiceTierChange });

  expect(screen.queryByText("Service Tier")).toBeNull();
  const toggle = screen.getByRole("switch", { name: "Priority" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  fireEvent.click(toggle);
  expect(onServiceTierChange).toHaveBeenCalledWith(
    { providerId: "provider-b", name: "priority-model" },
    "priority",
  );
});

test("the Priority switch toggles off by clearing the stored preference", () => {
  const onServiceTierChange = vi.fn<ServiceTierChange>().mockResolvedValue(true);
  const model = tierModel({
    name: "gateway/priority-model",
    providerId: "gateway",
    serviceTiers: [{ id: "default" }, { id: "priority" }],
    serviceTier: "priority",
  });
  renderInspector(model, { onServiceTierChange });

  const toggle = screen.getByRole("switch", { name: "Priority" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(onServiceTierChange).toHaveBeenCalledWith(
    { providerId: "gateway", name: "gateway/priority-model" },
    undefined,
  );
});

test("a single fast tier declaration renders the Fast switch", () => {
  const onServiceTierChange = vi.fn<ServiceTierChange>().mockResolvedValue(true);
  renderInspector(
    tierModel({
      name: "fast-switch-model",
      providerId: "provider-c",
      serviceTiers: [{ id: "fast" }],
    }),
    { onServiceTierChange },
  );

  expect(screen.queryByText("Service Tier")).toBeNull();
  expect(screen.getByText("Fast")).toBeTruthy();
  const toggle = screen.getByRole("switch", { name: "Fast" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  fireEvent.click(toggle);
  expect(onServiceTierChange).toHaveBeenCalledWith(
    { providerId: "provider-c", name: "fast-switch-model" },
    "fast",
  );
});

test("the Fast switch toggling off clears the preference with undefined", () => {
  const onServiceTierChange = vi.fn<ServiceTierChange>().mockResolvedValue(true);
  renderInspector(
    tierModel({
      name: "fast-switch-model",
      providerId: "provider-c",
      serviceTiers: [{ id: "fast" }],
      serviceTier: "fast",
    }),
    { onServiceTierChange },
  );

  const toggle = screen.getByRole("switch", { name: "Fast" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  fireEvent.click(toggle);
  expect(onServiceTierChange).toHaveBeenCalledWith(
    { providerId: "provider-c", name: "fast-switch-model" },
    undefined,
  );
});

test("a model without declared tiers renders no Service Tier control", () => {
  renderInspector(
    tierModel({ name: "plain-model", providerId: "provider-d", serviceTiers: undefined }),
    { onServiceTierChange: vi.fn() },
  );
  expect(screen.queryByText("Service Tier")).toBeNull();
  expect(screen.queryByText("Fast")).toBeNull();
});

test("the catalog entry's tiers enable the control when the model declares none", async () => {
  const gatewayModel = tierModel({
    name: "my-gateway-model",
    apiBase: "https://gateway.example/v1",
    providerId: "gateway",
    serviceTiers: undefined,
  });

  const { unmount } = renderInspector(gatewayModel, { onServiceTierChange: vi.fn() });
  expect(screen.queryByText("Service Tier")).toBeNull();
  unmount();

  renderInspector(gatewayModel, {
    catalogEntry: {
      id: "my-gateway-model",
      serviceTiers: [{ id: "default" }, { id: "flex" }, { id: "fast" }],
    },
    onServiceTierChange: vi.fn(),
  });
  const trigger = serviceTierTrigger();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const options = await screen.findAllByRole("option");
  expect(options.map((option) => option.textContent)).toEqual(["Default", "Flex", "Fast"]);
});

test("selecting a tier fires the callback with the picked value", async () => {
  const onServiceTierChange = vi.fn<ServiceTierChange>().mockResolvedValue(true);
  const model = tierModel();
  renderInspector(model, { onServiceTierChange });

  await pickServiceTierOption(serviceTierTrigger(), "Fast");
  expect(onServiceTierChange).toHaveBeenCalledWith(model.ref, "fast");
});

test("a failed save rolls the displayed tier back to the stored value", async () => {
  let resolveSave: (ok: boolean) => void = () => {};
  const onServiceTierChange = vi.fn<ServiceTierChange>(
    () =>
      new Promise<boolean>((resolve) => {
        resolveSave = resolve;
      }),
  );
  renderInspector(tierModel(), { onServiceTierChange });

  const trigger = serviceTierTrigger();
  await pickServiceTierOption(trigger, "Fast");
  expect(trigger.textContent).toBe("Fast");

  await act(async () => {
    resolveSave(false);
  });
  expect(trigger.textContent).toBe("Default");
});

test("the displayed tier follows the stored preference", () => {
  renderInspector(tierModel({ serviceTier: "flex" }), { onServiceTierChange: vi.fn() });
  expect(serviceTierTrigger().textContent).toBe("Flex");
});

test("input-limited fast displays Default and is disabled above the limit", async () => {
  renderInspector(tierModel({ serviceTiers: LIMITED_FAST_TIERS, serviceTier: "fast" }), {
    onServiceTierChange: vi.fn(),
    lastInputTokens: 278529,
  });

  expect(serviceTierTrigger().textContent).toBe("Default");
  expect(screen.getByText("Fast is unavailable above 272K input tokens.")).toBeTruthy();
  fireEvent.keyDown(serviceTierTrigger(), { key: "ArrowDown" });
  const fastOption = await screen.findByRole("option", { name: "Fast" });
  expect(fastOption.getAttribute("aria-disabled")).toBe("true");
});

test("input-limited fast stays available with unknown usage and at the exact boundary", async () => {
  for (const lastInputTokens of [undefined, 278528]) {
    const { unmount } = renderInspector(
      tierModel({ serviceTiers: LIMITED_FAST_TIERS, serviceTier: "fast" }),
      {
        onServiceTierChange: vi.fn(),
        ...(lastInputTokens !== undefined ? { lastInputTokens } : {}),
      },
    );

    expect(serviceTierTrigger().textContent).toBe("Fast");
    expect(screen.queryByText("Fast is unavailable above 272K input tokens.")).toBeNull();
    fireEvent.keyDown(serviceTierTrigger(), { key: "ArrowDown" });
    const fastOption = await screen.findByRole("option", { name: "Fast" });
    expect(fastOption.getAttribute("aria-disabled")).not.toBe("true");
    unmount();
  }
});

test("out-of-range stored service tier highlights the select control", () => {
  renderInspector(
    tierModel({
      serviceTiers: [{ id: "default" }, { id: "flex" }],
      serviceTier: "ultrafast",
    }),
    { onServiceTierChange: vi.fn() },
  );

  expect(serviceTierTrigger().getAttribute("data-out-of-range")).toBe("true");
  expect(screen.getByRole("alert").textContent).toContain("not supported");
});

test("without the callback the tier controls do not render", () => {
  renderInspector(tierModel());
  expect(screen.queryByText("Service Tier")).toBeNull();

  renderInspector(
    tierModel({
      name: "fast-switch-model",
      providerId: "provider-c",
      serviceTiers: [{ id: "fast" }],
    }),
  );
  expect(screen.queryByText("Fast")).toBeNull();
});

test("modelPickerInspectorNeedsWideLayout includes models with a tier control", () => {
  const gatewayModel = tierModel({
    name: "my-gateway-model",
    apiBase: "https://gateway.example/v1",
    providerId: "gateway",
    serviceTiers: undefined,
  });
  expect(modelPickerInspectorNeedsWideLayout(gatewayModel)).toBe(false);
  expect(
    modelPickerInspectorNeedsWideLayout(gatewayModel, {
      id: "my-gateway-model",
      serviceTiers: [{ id: "default" }, { id: "flex" }, { id: "fast" }],
    }),
  ).toBe(true);
  expect(
    modelPickerInspectorNeedsWideLayout(
      tierModel({
        name: "fast-switch-model",
        providerId: "provider-c",
        serviceTiers: [{ id: "fast" }],
      }),
    ),
  ).toBe(true);
  expect(
    modelPickerInspectorNeedsWideLayout(
      tierModel({ name: "my-local-model", providerId: "local", serviceTiers: undefined }),
    ),
  ).toBe(false);
});
