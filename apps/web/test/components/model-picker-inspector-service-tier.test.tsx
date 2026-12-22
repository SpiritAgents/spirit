/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import {
  ModelPickerInspectorPanel,
  ModelPickerMenu,
  type ModelPickerModelProfile,
  type ModelServiceTierProfile,
} from "@spiritagent/ui/model-picker";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

const ref = { providerId: "provider-a", name: "model-5" };
const fast = { id: "priority", displayName: "Fast", description: "2x speed, increased usage" };
const ultrafast = { id: "ultrafast", displayName: "Ultrafast" };
const originalHitTest = document.elementFromPoint;

afterEach(() => {
  document.elementFromPoint = originalHitTest;
  vi.useRealTimers();
});

function model(
  serviceTiers: readonly ModelServiceTierProfile[] | undefined,
  serviceTier?: string,
): ModelPickerModelProfile {
  return {
    ...ref,
    ref,
    displayName: "Model Alpha",
    serviceTier,
    profile: { capabilities: ["languageModel"], serviceTiers },
  };
}

function renderInspector(
  entry: ModelPickerModelProfile,
  options: Pick<
    Parameters<typeof ModelPickerInspectorPanel>[0],
    "onServiceTierChange" | "lastInputTokens"
  > = {},
) {
  return render(
    <ModelPickerInspectorPanel
      model={entry}
      providerLabel="Provider"
      onEffortChange={vi.fn()}
      onServiceTierChange={vi.fn()}
      {...options}
    />,
    { wrapper: UiTestProviders },
  );
}

function hover(target: HTMLElement, delayMs = 350) {
  document.elementFromPoint = () => target;
  act(() => {
    // A stationary pointer over a keyboard-scrolled row should not steal the highlight.
    fireEvent.pointerEnter(target, { clientX: 19, clientY: 20, pointerType: "mouse" });
    fireEvent.pointerMove(target, { clientX: 20, clientY: 20, pointerType: "mouse" });
    vi.advanceTimersByTime(32);
    vi.advanceTimersByTime(delayMs);
    vi.advanceTimersByTime(32);
  });
}

function openMenuInspector(entry: ModelPickerModelProfile) {
  vi.useFakeTimers();
  render(
    <UiTestProviders>
      <TooltipProvider delayDuration={0}>
        <ModelPickerMenu
          models={[entry]}
          activeModelRef={entry.ref}
          open
          onModelSelect={vi.fn()}
          onModelServiceTierSelect={vi.fn()}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );
  hover(screen.getByRole("option", { name: "Model Alpha" }), 50);
}

function openOptions() {
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Service Tier" }), { key: "ArrowDown" });
}

function selectOption(name: string) {
  openOptions();
  const option = screen.getByRole("option", { name });
  fireEvent.click(option);
}

test("a single non-default tier toggles between its declared id and the default", () => {
  const onServiceTierChange = vi.fn();
  renderInspector(model([fast, { id: "default" }]), { onServiceTierChange });
  const toggle = screen.getByRole("switch", { name: fast.displayName });
  fireEvent.click(toggle);
  expect(onServiceTierChange).toHaveBeenLastCalledWith(ref, fast.id);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle);
  expect(onServiceTierChange).toHaveBeenLastCalledWith(ref, undefined);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

test("a sole default tier offers no redundant choice", () => {
  renderInspector(model([{ id: "default" }]));
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
});

test("selecting a declared tier and resetting to the implicit default sends the corresponding values", () => {
  const onServiceTierChange = vi.fn();
  renderInspector(model([fast, ultrafast]), { onServiceTierChange });
  const trigger = screen.getByRole("combobox");
  selectOption("Fast");
  expect(onServiceTierChange).toHaveBeenLastCalledWith(ref, fast.id);
  expect(trigger.textContent).toBe("Fast");
  selectOption("Default");
  expect(onServiceTierChange).toHaveBeenLastCalledWith(ref, undefined);
  expect(trigger.textContent).toBe("Default");
});

test("a failed save rolls the displayed tier back to the stored value", async () => {
  const save = Promise.withResolvers<boolean>();
  renderInspector(model([fast, ultrafast]), { onServiceTierChange: () => save.promise });
  const trigger = screen.getByRole("combobox");
  selectOption("Fast");
  expect(trigger.textContent).toBe("Fast");
  await act(async () => save.resolve(false));
  expect(trigger.textContent).toBe("Default");
});

test.each([
  { lastInputTokens: undefined, disabled: false },
  { lastInputTokens: 4096, disabled: false },
  { lastInputTokens: 4097, disabled: true },
])(
  "tier availability respects the input limit for lastInputTokens=$lastInputTokens",
  ({ lastInputTokens, disabled }) => {
    renderInspector(
      model([{ id: "default" }, { id: "flex" }, { id: "fast", maxInputTokens: 4096 }], "fast"),
      { lastInputTokens },
    );
    expect(screen.getByRole("combobox").textContent).toBe(disabled ? "Default" : "Fast");
    openOptions();
    const option = screen.getByRole("option", { name: "Fast" });
    expect(option.getAttribute("aria-disabled") === "true").toBe(disabled);
  },
);

test("a stored tier on a tierless model remains resettable after an unsuccessful save", async () => {
  const save = Promise.withResolvers<boolean>();
  const onServiceTierChange = vi.fn(() => save.promise);
  renderInspector(model(undefined, "ultrafast"), { onServiceTierChange });
  screen.getByRole("alert");
  expect(screen.getByRole("combobox").getAttribute("aria-invalid")).toBe("true");
  selectOption("Default");
  expect(onServiceTierChange).toHaveBeenCalledWith(ref, undefined);
  expect(screen.getByRole("combobox").textContent).toBe("Default");
  await act(async () => save.resolve(false));
  expect(screen.getByRole("combobox").textContent).toBe("Ultrafast");
});

test("a nested switch tooltip keeps the model inspector open", () => {
  openMenuInspector(model([fast], fast.id));
  const picker = screen.getByRole("combobox", { name: "Select Model", hidden: true });
  expect(picker.textContent).toContain(fast.displayName);
  const toggle = screen.getByRole("switch", { name: fast.displayName, checked: true });
  hover(toggle);
  screen.getByRole("tooltip", { name: fast.description });
  expect(screen.getByRole("switch", { name: fast.displayName })).toBe(toggle);
});

test("hovering between tiers changes the description without dismissing the inspector", () => {
  const second = { ...ultrafast, description: "4x speed, Pro tier" };
  openMenuInspector(model([fast, second]));
  const trigger = screen.getByRole("combobox", { name: "Service Tier" });
  openOptions();
  for (const tier of [fast, second]) {
    hover(screen.getByRole("option", { name: tier.displayName }));
    screen.getByRole("tooltip", { name: tier.description });
  }

  hover(screen.getByRole("option", { name: "Default" }));
  expect(screen.queryByRole("tooltip", { name: second.description })).toBeNull();
  expect(trigger.isConnected).toBe(true);
});

test("keyboard navigation to an undescribed tier dismisses the previous tooltip", () => {
  vi.useFakeTimers();
  renderInspector(model([fast, ultrafast]));
  openOptions();
  act(() => {
    screen.getByRole("option", { name: "Fast" }).focus();
    vi.advanceTimersByTime(350);
  });
  screen.getByRole("tooltip", { name: fast.description });
  act(() => {
    screen.getByRole("option", { name: "Ultrafast" }).focus();
    vi.advanceTimersByTime(400);
  });
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("Escape returns focus to the tier control without closing the model inspector", async () => {
  openMenuInspector(model([fast, ultrafast]));
  const trigger = screen.getByRole("combobox", { name: "Service Tier" });
  act(() => trigger.focus());
  openOptions();
  const option = screen.getByRole("option", { name: "Fast" });
  act(() => {
    option.focus();
    vi.advanceTimersByTime(350);
  });
  screen.getByRole("tooltip", { name: fast.description });
  fireEvent.keyDown(option, { key: "Escape" });
  await act(() => vi.advanceTimersByTimeAsync(400));
  expect(screen.queryByRole("option", { name: "Fast" })).toBeNull();
  expect(screen.getByRole("combobox", { name: "Service Tier" })).toBe(trigger);
  expect(document.activeElement).toBe(trigger);
});

test("moving keyboard focus out of a nested switch closes only its tooltip", () => {
  const entry = model([fast]);
  openMenuInspector({
    ...entry,
    profile: {
      ...entry.profile,
      capabilities: ["languageModel"],
      effort: { values: ["low", "high"] },
    },
  });
  const toggle = screen.getByRole("switch", { name: "Fast" });
  const effort = screen.getByRole("combobox", { name: "Effort" });
  act(() => {
    fireEvent.keyDown(document, { key: "Tab" });
    toggle.focus();
    vi.advanceTimersByTime(350);
  });
  screen.getByRole("tooltip", { name: fast.description });
  act(() => {
    effort.focus();
    vi.advanceTimersByTime(400);
  });
  expect(screen.queryByRole("tooltip", { name: fast.description })).toBeNull();
  expect(screen.getByRole("switch", { name: "Fast" })).toBe(toggle);
});

test("Escape closes the dropdown while a tooltip is open or fading out", () => {
  vi.useFakeTimers();
  renderInspector(model([fast, ultrafast]));
  openOptions();
  hover(screen.getByRole("option", { name: "Fast" }));
  screen.getByRole("tooltip", { name: fast.description });
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();

  act(() => {
    vi.advanceTimersByTime(400);
  });
  openOptions();
  hover(screen.getByRole("option", { name: "Fast" }));
  const tooltip = screen.getByRole("tooltip");
  // Hold the exit animation open since jsdom cannot run CSS animations.
  const exit = Object.assign(new EventTarget(), { animationName: "exit" });
  Object.defineProperty(tooltip, "getAnimations", { value: () => [exit] });
  document.elementFromPoint = () => document.body;
  act(() => {
    fireEvent.pointerMove(document.body, { clientX: 0, clientY: 0, pointerType: "mouse" });
    vi.advanceTimersByTime(160);
  });
  expect(tooltip.getAttribute("data-state")).toBe("closed");
  expect(tooltip.isConnected).toBe(true);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("listbox")).toBeNull();
  act(() => {
    exit.dispatchEvent(new Event("finish"));
  });
  expect(screen.queryByRole("tooltip")).toBeNull();
});
