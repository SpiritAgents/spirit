/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ModelPickerInspectorPanel,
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

test("input-limited fast displays Default and is disabled above the limit", async () => {
  renderInspector(tierModel({ serviceTiers: LIMITED_FAST_TIERS, serviceTier: "fast" }), {
    onServiceTierChange: vi.fn(),
    lastInputTokens: 278529,
  });

  expect(serviceTierTrigger().textContent).toBe("Default");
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
