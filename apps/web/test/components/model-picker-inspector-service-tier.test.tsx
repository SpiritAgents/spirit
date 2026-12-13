/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ModelPickerInspectorPanel,
  ModelPickerMenu,
  type ModelCatalogEntry,
  type ModelPickerModelProfile,
  type ModelRef,
  type ModelServiceTier,
  type ModelServiceTierProfile,
} from "@spiritagent/ui/model-picker";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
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

function stubPointerHitTest(getHit: () => Element | null) {
  const original = document.elementFromPoint;
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: vi.fn(() => getHit()),
  });
  return () => {
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: original,
    });
  };
}

function flushTooltipHover(target: HTMLElement, delayMs = 350) {
  act(() => {
    fireEvent.pointerMove(target, { clientX: 20, clientY: 20, pointerType: "mouse" });
    fireEvent.pointerEnter(target, { clientX: 20, clientY: 20, pointerType: "mouse" });
    vi.advanceTimersByTime(32);
    vi.advanceTimersByTime(delayMs);
    vi.advanceTimersByTime(32);
  });
}

test("single service tier renders a Switch with displayName, toggles tier id vs undefined, and shows description tooltip on hover", () => {
  vi.useFakeTimers();
  let currentHit: Element | null = null;
  const restoreHitTest = stubPointerHitTest(() => currentHit);
  try {
    const onServiceTierChange = vi.fn<ServiceTierChange>();
    renderInspector(
      tierModel({
        serviceTiers: [
          {
            id: "priority",
            displayName: "Fast",
            description: "2x speed, increased usage",
          },
        ],
      }),
      { onServiceTierChange },
    );

    expect(screen.queryByText("Service Tier")).toBeNull();
    const toggle = screen.getByRole("switch", { name: "Fast" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");

    const row = toggle.parentElement!;
    currentHit = row;
    flushTooltipHover(row);
    expect(screen.getByRole("tooltip").textContent).toBe("2x speed, increased usage");

    // Moving away dismisses the tooltip.
    currentHit = document.body;
    act(() => {
      fireEvent.pointerMove(document.body, { clientX: 0, clientY: 0, pointerType: "mouse" });
      vi.advanceTimersByTime(400);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();

    // Toggling on selects the tier id; toggling off clears to undefined.
    fireEvent.click(toggle);
    expect(onServiceTierChange).toHaveBeenLastCalledWith(
      { providerId: "provider-a", name: "model-5" },
      "priority",
    );
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(toggle);
    expect(onServiceTierChange).toHaveBeenLastCalledWith(
      { providerId: "provider-a", name: "model-5" },
      undefined,
    );
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  } finally {
    restoreHitTest();
    vi.useRealTimers();
  }
});

test("single service tier without description renders a Switch and never opens a tooltip on hover", () => {
  vi.useFakeTimers();
  let currentHit: Element | null = null;
  const restoreHitTest = stubPointerHitTest(() => currentHit);
  try {
    renderInspector(
      tierModel({
        serviceTiers: [{ id: "ultrafast", displayName: "Ultrafast" }],
      }),
      { onServiceTierChange: vi.fn() },
    );

    const toggle = screen.getByRole("switch", { name: "Ultrafast" });
    const row = toggle.parentElement!;
    currentHit = row;
    flushTooltipHover(row);
    expect(screen.queryByRole("tooltip")).toBeNull();
  } finally {
    restoreHitTest();
    vi.useRealTimers();
  }
});

test("multiple dynamic service tiers show a dropdown with Default, displayName options, and per-option description tooltips", async () => {
  vi.useFakeTimers();
  let currentHit: Element | null = null;
  const restoreHitTest = stubPointerHitTest(() => currentHit);
  try {
    const onServiceTierChange = vi.fn<ServiceTierChange>();
    renderInspector(
      tierModel({
        serviceTiers: [
          { id: "priority", displayName: "Fast", description: "2x speed, increased usage" },
          { id: "ultrafast", displayName: "Ultrafast" },
        ],
      }),
      { onServiceTierChange },
    );

    const trigger = serviceTierTrigger();
    expect(trigger.textContent).toBe("Default");

    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const defaultOption = screen.getByRole("option", { name: "Default" });
    const fastOption = screen.getByRole("option", { name: "Fast" });
    const ultrafastOption = screen.getByRole("option", { name: "Ultrafast" });

    // Hovering a described dynamic option shows its tooltip.
    currentHit = fastOption;
    flushTooltipHover(fastOption);
    expect(screen.getByRole("tooltip").textContent).toBe("2x speed, increased usage");

    // Hovering an undescribed dynamic option or Default closes the tooltip.
    currentHit = ultrafastOption;
    act(() => {
      fireEvent.pointerMove(ultrafastOption, { clientX: 20, clientY: 40, pointerType: "mouse" });
      vi.advanceTimersByTime(400);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();

    currentHit = defaultOption;
    act(() => {
      fireEvent.pointerMove(defaultOption, { clientX: 20, clientY: 10, pointerType: "mouse" });
      vi.advanceTimersByTime(400);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();

    // Selecting a dynamic option transmits its wire id.
    act(() => fastOption.focus());
    fireEvent.keyDown(fastOption, { key: "Enter" });
    expect(onServiceTierChange).toHaveBeenLastCalledWith(
      { providerId: "provider-a", name: "model-5" },
      "priority",
    );
    expect(trigger.textContent).toBe("Fast");

    // Selecting Default clears the tier back to undefined.
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const resetOption = screen.getByRole("option", { name: "Default" });
    act(() => resetOption.focus());
    fireEvent.keyDown(resetOption, { key: "Enter" });
    expect(onServiceTierChange).toHaveBeenLastCalledWith(
      { providerId: "provider-a", name: "model-5" },
      undefined,
    );
    expect(trigger.textContent).toBe("Default");
  } finally {
    restoreHitTest();
    vi.useRealTimers();
  }
});

test("nested description tooltip inside ModelPickerMenu inspector does not dismiss the outer inspector and trigger uses displayName", () => {
  vi.useFakeTimers();
  let currentHit: Element | null = null;
  const restoreHitTest = stubPointerHitTest(() => currentHit);
  try {
    const model = tierModel({
      name: "model-sol",
      displayName: "Model Sol",
      serviceTier: "priority",
      serviceTiers: [
        { id: "priority", displayName: "Fast", description: "2x speed, increased usage" },
      ],
    });
    render(
      <UiTestProviders>
        <TooltipProvider delayDuration={0}>
          <ModelPickerMenu
            models={[model]}
            activeModelRef={model.ref}
            open
            onModelSelect={vi.fn()}
            onModelServiceTierSelect={vi.fn()}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );

    // Picker trigger button uses displayName ("Fast") rather than wire id ("Priority").
    const pickerTrigger = screen.getByRole("button", { name: "Select Model", hidden: true });
    expect(pickerTrigger.textContent).toContain("Fast");
    expect(pickerTrigger.textContent).not.toContain("Priority");

    // Hover the model row to open the outer inspector tooltip.
    const menuItem = screen.getByRole("menuitem", { name: "Model Sol" });
    currentHit = menuItem;
    flushTooltipHover(menuItem, 50);

    const toggle = screen.getByRole("switch", { name: "Fast" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");

    // Hover the Switch row inside the outer inspector tooltip: inner description tooltip opens
    // while the outer inspector Switch remains mounted.
    const switchRow = toggle.parentElement!;
    currentHit = switchRow;
    flushTooltipHover(switchRow, 350);

    expect(screen.getByRole("switch", { name: "Fast" })).toBe(toggle);
    const tooltips = screen.getAllByRole("tooltip");
    expect(tooltips.some((node) => node.textContent === "2x speed, increased usage")).toBe(true);
  } finally {
    restoreHitTest();
    vi.useRealTimers();
  }
});

test("multi-tier dropdown inside ModelPickerMenu inspector shows per-option tooltips without dismissing the outer inspector", () => {
  vi.useFakeTimers();
  let currentHit: Element | null = null;
  const restoreHitTest = stubPointerHitTest(() => currentHit);
  try {
    const onServiceTierSelect = vi.fn<ServiceTierChange>();
    const model = tierModel({
      name: "model-pro",
      displayName: "Model Pro",
      serviceTiers: [
        { id: "priority", displayName: "Fast", description: "2x speed, increased usage" },
        { id: "ultrafast", displayName: "Ultrafast", description: "4x speed, Pro tier" },
      ],
    });
    render(
      <UiTestProviders>
        <TooltipProvider delayDuration={0}>
          <ModelPickerMenu
            models={[model]}
            activeModelRef={model.ref}
            open
            onModelSelect={vi.fn()}
            onModelServiceTierSelect={onServiceTierSelect}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );

    const menuItem = screen.getByRole("menuitem", { name: "Model Pro" });
    currentHit = menuItem;
    flushTooltipHover(menuItem, 50);

    const trigger = serviceTierTrigger();
    expect(trigger.textContent).toBe("Default");

    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const fastOption = screen.getByRole("option", { name: "Fast" });
    const ultrafastOption = screen.getByRole("option", { name: "Ultrafast" });
    const defaultOption = screen.getByRole("option", { name: "Default" });

    currentHit = fastOption;
    flushTooltipHover(fastOption, 350);
    expect(screen.getByText("Service Tier")).toBeTruthy();
    expect(
      screen.getAllByRole("tooltip").some((n) => n.textContent === "2x speed, increased usage"),
    ).toBe(true);

    // Switching hover directly to another described option updates the tooltip.
    currentHit = ultrafastOption;
    flushTooltipHover(ultrafastOption, 50);
    expect(screen.getAllByRole("tooltip").some((n) => n.textContent === "4x speed, Pro tier")).toBe(
      true,
    );

    // Hovering Default hides the option description tooltip while keeping the inspector mounted.
    currentHit = defaultOption;
    act(() => {
      fireEvent.pointerMove(defaultOption, { clientX: 20, clientY: 10, pointerType: "mouse" });
      vi.advanceTimersByTime(400);
    });
    expect(
      screen
        .queryAllByRole("tooltip", { hidden: true })
        .some(
          (n) =>
            n.textContent === "2x speed, increased usage" || n.textContent === "4x speed, Pro tier",
        ),
    ).toBe(false);
    expect(screen.getByText("Service Tier")).toBeTruthy();
  } finally {
    restoreHitTest();
    vi.useRealTimers();
  }
});

test("keyboard focus blur closes non-hoverable service tier description tooltips", () => {
  vi.useFakeTimers();
  try {
    renderInspector(
      tierModel({
        serviceTiers: [
          { id: "priority", displayName: "Fast", description: "2x speed, increased usage" },
          { id: "ultrafast", displayName: "Ultrafast" },
        ],
      }),
      { onServiceTierChange: vi.fn() },
    );

    const trigger = serviceTierTrigger();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const fastOption = screen.getByRole("option", { name: "Fast" });
    const ultrafastOption = screen.getByRole("option", { name: "Ultrafast" });

    // Focus the described option in keyboard mode to open its tooltip.
    act(() => {
      fastOption.focus();
      vi.advanceTimersByTime(350);
    });
    expect(screen.getByRole("tooltip").textContent).toBe("2x speed, increased usage");

    // Moving keyboard focus to an undescribed sibling option inside SelectContent closes the tooltip.
    act(() => {
      ultrafastOption.focus();
      vi.advanceTimersByTime(400);
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("keyboard focus blur closes nested switch description tooltip without closing the outer inspector", () => {
  vi.useFakeTimers();
  let currentHit: Element | null = null;
  const restoreHitTest = stubPointerHitTest(() => currentHit);
  try {
    const model = tierModel({
      name: "model-sol",
      displayName: "Model Sol",
      profile: {
        capabilities: ["languageModel"],
        effort: { values: ["low", "high"] },
        serviceTiers: [
          { id: "priority", displayName: "Fast", description: "2x speed, increased usage" },
        ],
      },
    });
    render(
      <UiTestProviders>
        <TooltipProvider delayDuration={0}>
          <ModelPickerMenu
            models={[model]}
            activeModelRef={model.ref}
            open
            onModelSelect={vi.fn()}
            onModelServiceTierSelect={vi.fn()}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );

    const menuItem = screen.getByRole("menuitem", { name: "Model Sol" });
    currentHit = menuItem;
    flushTooltipHover(menuItem, 50);

    const toggle = screen.getByRole("switch", { name: "Fast" });
    const effortTrigger = screen.getByRole("combobox");

    // Enter keyboard mode and focus the switch to open its description tooltip.
    act(() => {
      fireEvent.keyDown(document, { key: "Tab" });
      toggle.focus();
      vi.advanceTimersByTime(350);
    });
    expect(
      screen.getAllByRole("tooltip").some((n) => n.textContent === "2x speed, increased usage"),
    ).toBe(true);

    // Tabbing to another control inside the same outer inspector closes the switch tooltip
    // while keeping the outer inspector mounted.
    act(() => {
      effortTrigger.focus();
      vi.advanceTimersByTime(400);
    });
    expect(
      screen
        .queryAllByRole("tooltip", { hidden: true })
        .some((n) => n.textContent === "2x speed, increased usage"),
    ).toBe(false);
    expect(screen.getByRole("switch", { name: "Fast" })).toBe(toggle);
  } finally {
    restoreHitTest();
    vi.useRealTimers();
  }
});

test("undescribed service tier select avoids mounting an active tooltip hit-test loop", () => {
  vi.useFakeTimers();
  const elementFromPoint = vi.fn(() => document.body);
  const original = document.elementFromPoint;
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: elementFromPoint,
  });
  try {
    renderInspector(
      tierModel({
        serviceTiers: [
          { id: "default" },
          { id: "flex", displayName: "Flex" },
          { id: "fast", displayName: "Fast" },
        ],
      }),
      { onServiceTierChange: vi.fn() },
    );

    act(() => {
      fireEvent.pointerMove(document.body, { clientX: 12, clientY: 12, pointerType: "mouse" });
      vi.advanceTimersByTime(64);
    });
    expect(elementFromPoint).not.toHaveBeenCalled();
  } finally {
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: original,
    });
    vi.useRealTimers();
  }
});

test("option description tooltip sets inline pointerEvents none and Escape closes Select while open or lingering", () => {
  vi.useFakeTimers();
  let currentHit: Element | null = null;
  const restoreHitTest = stubPointerHitTest(() => currentHit);
  try {
    renderInspector(
      tierModel({
        serviceTiers: [
          { id: "priority", displayName: "Fast", description: "2x speed, increased usage" },
          { id: "ultrafast", displayName: "Ultrafast" },
        ],
      }),
      { onServiceTierChange: vi.fn() },
    );

    const trigger = serviceTierTrigger();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const fastOption = screen.getByRole("option", { name: "Fast" });

    currentHit = fastOption;
    flushTooltipHover(fastOption);
    const openTooltip = screen.getByRole("tooltip");
    expect(openTooltip.textContent).toBe("2x speed, increased usage");
    expect(openTooltip.style.pointerEvents).toBe("none");

    // Pressing Escape while the tooltip is open closes SelectContent.
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("listbox")).toBeNull();

    // Flush tooltip linger before reopening.
    act(() => {
      vi.advanceTimersByTime(400);
    });

    // Reopen Select, open the tooltip, then move pointer off so the tooltip enters exit linger.
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const reopenedFastOption = screen.getByRole("option", { name: "Fast" });
    currentHit = reopenedFastOption;
    flushTooltipHover(reopenedFastOption);
    const reopenedTooltip = screen.getByRole("tooltip");
    expect(reopenedTooltip.getAttribute("data-state")).toBe("delayed-open");
    // jsdom does not run CSS animations. Control the exit independently of the hover timer.
    const exit = Object.assign(new EventTarget(), { animationName: "exit" });
    Object.defineProperty(reopenedTooltip, "getAnimations", { value: () => [exit] });

    currentHit = document.body;
    act(() => {
      fireEvent.pointerMove(document.body, { clientX: 0, clientY: 0, pointerType: "mouse" });
      vi.advanceTimersByTime(160);
    });
    const lingeringTooltip = screen.getByRole("tooltip");
    expect(lingeringTooltip.getAttribute("data-state")).toBe("closed");
    expect(lingeringTooltip.style.pointerEvents).toBe("none");
    act(() => {
      vi.advanceTimersByTime(120);
    });
    expect(screen.getByRole("tooltip")).toBe(lingeringTooltip);

    // Pressing Escape during exit linger still closes SelectContent.
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("listbox")).toBeNull();
    act(() => {
      exit.dispatchEvent(new Event("finish"));
    });
    expect(screen.queryByRole("tooltip")).toBeNull();
  } finally {
    restoreHitTest();
    vi.useRealTimers();
  }
});

test("non-default before default renders a Switch and a sole default tier renders no control", () => {
  const { unmount } = renderInspector(
    tierModel({
      serviceTiers: [{ id: "priority", displayName: "Fast" }, { id: "default" }],
    }),
    { onServiceTierChange: vi.fn() },
  );

  expect(screen.queryByText("Service Tier")).toBeNull();
  expect(screen.getByRole("switch", { name: "Fast" })).toBeTruthy();
  unmount();

  const { unmount: unmountSoleDefault } = renderInspector(
    tierModel({
      serviceTiers: [{ id: "default" }],
    }),
    { onServiceTierChange: vi.fn() },
  );
  expect(screen.queryByText("Service Tier")).toBeNull();
  expect(screen.queryByRole("switch")).toBeNull();
  unmountSoleDefault();

  renderInspector(
    tierModel({
      serviceTiers: [{ id: "default" }],
      serviceTier: "ultrafast",
    }),
    { onServiceTierChange: vi.fn() },
  );
  expect(serviceTierTrigger().getAttribute("data-out-of-range")).toBe("true");
});

test("clearing an out-of-range tier on a tierless model keeps Select mounted during async save and rolls back on failure", async () => {
  let resolveSave: (ok: boolean) => void = () => {};
  const onServiceTierChange = vi.fn<ServiceTierChange>(
    () =>
      new Promise<boolean>((resolve) => {
        resolveSave = resolve;
      }),
  );
  renderInspector(
    tierModel({
      serviceTiers: undefined,
      serviceTier: "ultrafast",
    }),
    { onServiceTierChange },
  );

  const trigger = serviceTierTrigger();
  expect(trigger.getAttribute("data-out-of-range")).toBe("true");

  await pickServiceTierOption(trigger, "Default");
  expect(onServiceTierChange).toHaveBeenLastCalledWith(
    { providerId: "provider-a", name: "model-5" },
    undefined,
  );
  expect(serviceTierTrigger().textContent).toBe("Default");

  await act(async () => {
    resolveSave(false);
  });
  expect(serviceTierTrigger().textContent).toBe("Ultrafast");
});
