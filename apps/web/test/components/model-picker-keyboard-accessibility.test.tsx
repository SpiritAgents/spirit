/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ModelPickerMenu, type ModelPickerModelProfile } from "@spiritagent/ui/model-picker";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

const originalElementFromPoint = document.elementFromPoint;

function createModel(name: string, displayName: string): ModelPickerModelProfile {
  return {
    name,
    providerId: "provider-a",
    ref: { providerId: "provider-a", name },
    effort: "default",
    profile: {
      displayName,
      description: `Description for ${displayName}`,
      capabilities: ["languageModel"],
      effort: { values: ["default", "low", "high"], default: "default" },
      serviceTiers: [{ id: "fast", displayName: "Fast" }],
    },
  };
}

const MODELS: readonly ModelPickerModelProfile[] = [
  createModel("model-alpha", "Model Alpha"),
  createModel("model-beta", "Model Beta"),
  createModel("model-gamma", "Model Gamma"),
];

function renderModelPickerMenu() {
  const onModelSelect = vi.fn();
  const onOpenChange = vi.fn();
  const onModelServiceTierSelect = vi.fn();
  render(
    <UiTestProviders>
      <TooltipProvider>
        <ModelPickerMenu
          open
          models={MODELS}
          activeModelRef={MODELS[0]!.ref}
          onOpenChange={onOpenChange}
          onModelSelect={onModelSelect}
          onModelEffortSelect={vi.fn()}
          onModelServiceTierSelect={onModelServiceTierSelect}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );
  return { onModelSelect, onOpenChange, onModelServiceTierSelect };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.elementFromPoint = originalElementFromPoint;
});

async function flushUi(ms = 20) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

test("model rows follow visible titles and select the original model reference", async () => {
  const providerId = "provider-a";
  const ref = { providerId, name: "z/first" };
  const models = [
    createModel("a/second", "Series 4"),
    createModel("a/third", "Series 3.8"),
    { ...ref, ref },
  ];
  const onModelSelect = vi.fn();
  render(
    <UiTestProviders>
      <TooltipProvider>
        <ModelPickerMenu
          open
          models={models}
          catalogHints={[
            {
              providerId,
              modelIds: models.map((model) => model.name),
              modelCatalog: [{ id: ref.name, displayName: "Alpha" }],
            },
          ]}
          activeModelRef={models[0]!.ref}
          onModelSelect={onModelSelect}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );
  await flushUi();

  const rows = screen.getAllByRole("option");
  expect(rows.map((row) => row.textContent)).toEqual(["Alpha", "Series 3.8", "Series 4"]);
  fireEvent.click(rows[0]!);
  expect(onModelSelect).toHaveBeenCalledWith(ref);
});

test("keyboard navigation opens and switches model details, and mouse hover still takes over", async () => {
  renderModelPickerMenu();
  await flushUi();

  const filterInput = screen.getByPlaceholderText("Search models");

  act(() => filterInput.focus());
  fireEvent.keyDown(filterInput, { key: "ArrowDown" });
  await flushUi();

  const betaItem = screen.getByRole("option", { name: "Model Beta" });
  const gammaItem = screen.getByRole("option", { name: "Model Gamma" });
  expect(document.activeElement).toBe(filterInput);
  expect(screen.getByRole("tooltip").textContent).toContain("Description for Model Alpha");

  fireEvent.keyDown(filterInput, { key: "ArrowDown" });
  await flushUi();
  expect(filterInput.getAttribute("aria-activedescendant")).toBe(betaItem.id);
  expect(screen.getByRole("tooltip").textContent).toContain("Description for Model Beta");

  document.elementFromPoint = () => gammaItem;
  fireEvent.pointerMove(gammaItem, { pointerType: "mouse", clientX: 40, clientY: 90 });
  fireEvent.pointerEnter(gammaItem, {
    pointerType: "mouse",
    clientX: 40,
    clientY: 90,
  });
  await flushUi();
  expect(screen.getByRole("tooltip").textContent).toContain("Description for Model Gamma");

  fireEvent.input(filterInput, { target: { value: "other" } });
  await flushUi(300);
  expect(document.activeElement).toBe(filterInput);
  expect(screen.queryByRole("tooltip")).toBeNull();
});

async function focusInspectedModelControls() {
  const callbacks = renderModelPickerMenu();
  await flushUi();
  const input = screen.getByPlaceholderText("Search models");
  act(() => input.focus());
  fireEvent.keyDown(input, { key: "ArrowDown" });
  await flushUi();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  await flushUi();
  expect(screen.getByRole("tooltip").textContent).toContain("Description for Model Beta");
  fireEvent.keyDown(input, { key: "Tab" });
  await flushUi();
  const effort = screen.getByRole("combobox", { name: "Effort" });
  expect(document.activeElement).toBe(effort);
  return { ...callbacks, effort };
}

test.each(["Enter", " "])(
  "the effort trigger owns %j without selecting the inspected model",
  async (key) => {
    const { effort, onModelSelect, onOpenChange } = await focusInspectedModelControls();
    // jsdom does not synthesize the native button click for an uncanceled key.
    if (fireEvent.keyDown(effort, { key })) fireEvent.click(effort);
    await flushUi();
    expect(onModelSelect).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(effort.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("tooltip").contains(effort)).toBe(true);
  },
);

test("Enter toggles the focused service tier once per press and keeps the model picker open", async () => {
  const { effort, onModelServiceTierSelect, onModelSelect, onOpenChange } =
    await focusInspectedModelControls();
  fireEvent.keyDown(effort, { key: "Tab" });
  const toggle = screen.getByRole("switch", { name: "Fast" });
  expect(document.activeElement).toBe(toggle);
  fireEvent.keyDown(toggle, { key: "Enter" });
  fireEvent.keyDown(toggle, { key: "Enter", repeat: true });
  await flushUi();
  expect(onModelServiceTierSelect).toHaveBeenCalledExactlyOnceWith(MODELS[1]!.ref, "fast");
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  fireEvent.keyUp(toggle, { key: "Enter" });
  fireEvent.keyDown(toggle, { key: "Enter" });
  await flushUi();
  expect(onModelServiceTierSelect).toHaveBeenCalledTimes(2);
  expect(onModelServiceTierSelect).toHaveBeenLastCalledWith(MODELS[1]!.ref, undefined);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(document.activeElement).toBe(toggle);
  expect(onModelSelect).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalledWith(false);
});

test("Tab enters the highlighted model’s controls and cycles back to the search field", async () => {
  renderModelPickerMenu();
  await flushUi();

  const filterInput = screen.getByPlaceholderText("Search models");
  act(() => filterInput.focus());
  fireEvent.keyDown(filterInput, { key: "ArrowDown" });
  await flushUi();

  expect(document.activeElement).toBe(filterInput);
  expect(screen.getByRole("tooltip").textContent).toContain("Description for Model Alpha");

  fireEvent.keyDown(filterInput, { key: "Tab" });
  await flushUi();

  const detail = screen.getByRole("tooltip");
  const effortTrigger = detail.querySelector<HTMLElement>('[role="combobox"]');
  const fastSwitch = detail.querySelector<HTMLElement>('[role="switch"]');
  expect(effortTrigger).toBeTruthy();
  expect(fastSwitch).toBeTruthy();
  expect(document.activeElement).toBe(effortTrigger);

  fireEvent.keyDown(effortTrigger!, { key: "Tab" });
  await flushUi();
  expect(document.activeElement).toBe(fastSwitch);

  fireEvent.keyDown(fastSwitch!, { key: "Tab" });
  await flushUi();
  expect(document.activeElement).toBe(filterInput);
  expect(screen.getByRole("tooltip").textContent).toContain("Description for Model Alpha");

  fireEvent.keyDown(filterInput, { key: "Tab" });
  await flushUi();
  expect(document.activeElement).toBe(effortTrigger);
  fireEvent.keyDown(effortTrigger!, { key: "Tab", shiftKey: true });
  await flushUi();
  expect(document.activeElement).toBe(filterInput);

  act(() => filterInput.focus());
  await flushUi(20);
  fireEvent.keyDown(filterInput, { key: "Tab" });
  await flushUi();
  expect(document.activeElement).toBe(effortTrigger);
});

test("an unavailable active model remains identifiable while only available alternatives can be selected", async () => {
  render(
    <UiTestProviders>
      <TooltipProvider>
        <ModelPickerMenu
          open
          models={MODELS}
          activeModelRef={{ providerId: "provider-a", name: "retired-model" }}
          onModelSelect={vi.fn()}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );
  await flushUi();

  const trigger = screen.getByRole("combobox", { name: "Select Model", hidden: true });
  expect(trigger.title).toBeTruthy();
  expect(trigger.textContent).toContain("retired-model");

  expect(screen.queryByRole("option", { name: "retired-model" })).toBeNull();
  screen.getByRole("option", { name: "Model Alpha" });
});
