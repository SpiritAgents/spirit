/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ModelPickerMenu, type ModelPickerModelProfile } from "@spiritagent/ui/model-picker";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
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
  return render(
    <UiTestProviders>
      <TooltipProvider>
        <ModelPickerMenu
          open
          models={MODELS}
          activeModelRef={MODELS[0]!.ref}
          onModelSelect={vi.fn()}
          onModelEffortSelect={vi.fn()}
          onModelServiceTierSelect={vi.fn()}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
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
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  document.elementFromPoint = originalElementFromPoint;
});

async function flushUi(ms = 20) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

test("keyboard navigation opens and switches model details, and mouse hover still takes over", async () => {
  renderModelPickerMenu();
  await flushUi();

  const filterInput = screen.getByPlaceholderText("Search models");
  const viewport = document.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]');
  expect(viewport?.getAttribute("tabindex")).toBe("-1");

  act(() => filterInput.focus());
  fireEvent.keyDown(filterInput, { key: "ArrowDown" });
  await flushUi();

  const alphaItem = screen.getByRole("menuitem", { name: "Model Alpha" });
  const betaItem = screen.getByRole("menuitem", { name: "Model Beta" });
  const gammaItem = screen.getByRole("menuitem", { name: "Model Gamma" });
  expect(document.activeElement).toBe(alphaItem);
  expect(screen.getByRole("tooltip").textContent).toContain("Description for Model Alpha");

  fireEvent.keyDown(alphaItem, { key: "ArrowDown" });
  await flushUi();
  expect(document.activeElement).toBe(betaItem);
  expect(screen.getByRole("tooltip").textContent).toContain("Description for Model Beta");

  document.elementFromPoint = () => gammaItem;
  fireEvent.pointerMove(gammaItem, { pointerType: "mouse", clientX: 40, clientY: 90 });
  fireEvent.pointerEnter(gammaItem.parentElement!, {
    pointerType: "mouse",
    clientX: 40,
    clientY: 90,
  });
  await flushUi();
  expect(screen.getByRole("tooltip").textContent).toContain("Description for Model Gamma");

  // Returning via ArrowUp back to the filter input closes the detail panel.
  fireEvent.keyDown(alphaItem, { key: "ArrowUp" });
  await flushUi(300);
  expect(document.activeElement).toBe(filterInput);
  expect(screen.queryByRole("tooltip")).toBeNull();
});

test("Tab enters model detail controls from either a menu item or the filter input and cycles back", async () => {
  renderModelPickerMenu();
  await flushUi();

  const filterInput = screen.getByPlaceholderText("Search models");
  act(() => filterInput.focus());
  fireEvent.keyDown(filterInput, { key: "ArrowDown" });
  await flushUi();

  const alphaItem = screen.getByRole("menuitem", { name: "Model Alpha" });
  expect(document.activeElement).toBe(alphaItem);
  expect(screen.getByRole("tooltip").textContent).toContain("Description for Model Alpha");

  // Tab directly from menu item without hovering the detail panel.
  fireEvent.keyDown(alphaItem, { key: "Tab" });
  await flushUi();

  const detail = screen.getByRole("tooltip");
  const effortTrigger = detail.querySelector<HTMLElement>('[role="combobox"]');
  const fastSwitch = detail.querySelector<HTMLElement>('[role="switch"]');
  expect(effortTrigger).toBeTruthy();
  expect(fastSwitch).toBeTruthy();
  expect(document.activeElement).toBe(effortTrigger);

  // Tab moves through detail controls and returns to the anchor menu item.
  fireEvent.keyDown(effortTrigger!, { key: "Tab" });
  await flushUi();
  expect(document.activeElement).toBe(fastSwitch);

  fireEvent.keyDown(fastSwitch!, { key: "Tab" });
  await flushUi();
  expect(document.activeElement).toBe(alphaItem);
  expect(screen.getByRole("tooltip").textContent).toContain("Description for Model Alpha");

  // Shift+Tab from the first detail control returns to the anchor menu item.
  fireEvent.keyDown(alphaItem, { key: "Tab" });
  await flushUi();
  expect(document.activeElement).toBe(effortTrigger);
  fireEvent.keyDown(effortTrigger!, { key: "Tab", shiftKey: true });
  await flushUi();
  expect(document.activeElement).toBe(alphaItem);

  // When pointer movement into the detail panel leaves focus on the filter input,
  // Tab still jumps directly into the detail controls instead of stalling on the scroll viewport.
  act(() => filterInput.focus());
  await flushUi(20);
  fireEvent.keyDown(filterInput, { key: "Tab" });
  await flushUi();
  expect(document.activeElement).toBe(effortTrigger);
});

test("unavailable active model shows amber warning trigger without injecting it into the dropdown list", async () => {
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

  const trigger = screen.getByRole("button", { name: "Select Model", hidden: true });
  expect(trigger.getAttribute("data-model-unavailable")).toBe("true");
  expect(trigger.getAttribute("title")).toBe(
    "This model is no longer available. Select another model to continue.",
  );
  expect(trigger.textContent).toContain("retired-model");

  const menuItems = screen.getAllByRole("menuitem");
  expect(menuItems.map((item) => item.textContent)).toEqual([
    "Model Alpha",
    "Model Beta",
    "Model Gamma",
  ]);
});
