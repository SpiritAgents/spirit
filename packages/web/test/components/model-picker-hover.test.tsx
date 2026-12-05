/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ModelPickerLabelsProvider,
  ModelPickerMenu,
  ModelPickerRuntimeProvider,
  type ModelPickerLabels,
  type ModelPickerModelProfile,
  type ModelPickerRuntime,
  type ModelPickerMenuProps,
} from "@spiritagent/ui/model-picker";
import { TooltipProvider } from "@/components/ui/tooltip";
import { clearTooltipItemInteractionSlots } from "@/hooks/tooltip-item-interaction-store";
import { desktopModelPickerRuntime } from "@/lib/model-picker-runtime";
import { desktopModelPickerLabels } from "@/lib/ui-labels";
import i18n from "@/lib/i18n";

const originalHitTest = document.elementFromPoint;
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
let hit: Element | null;

const defaultEffortModel: ModelPickerModelProfile = {
  name: "Reasoner Model",
  providerId: "test-provider",
  ref: { providerId: "test-provider", name: "Reasoner Model" },
  profile: {
    capabilities: ["languageModel"],
    effort: { values: ["low", "high", "max"] },
  },
};
const selectedEffortModel: ModelPickerModelProfile = {
  name: "Selected Effort Model",
  providerId: "test-provider",
  ref: { providerId: "test-provider", name: "Selected Effort Model" },
  effort: "high",
  profile: {
    capabilities: ["languageModel"],
    effort: { values: ["low", "medium", "high"], default: "high" },
  },
};

function Fixture({
  model = defaultEffortModel,
  labels = desktopModelPickerLabels(i18n.getFixedT("en-US")),
  runtime = desktopModelPickerRuntime,
  ...props
}: Partial<ModelPickerMenuProps> & {
  model?: ModelPickerModelProfile;
  labels?: ModelPickerLabels;
  runtime?: ModelPickerRuntime;
}) {
  return (
    <TooltipProvider>
      <ModelPickerRuntimeProvider value={runtime}>
        <ModelPickerLabelsProvider value={labels}>
          <ModelPickerMenu
            models={[model]}
            activeModelRef={model.ref}
            onModelSelect={() => {}}
            open
            {...props}
          />
        </ModelPickerLabelsProvider>
      </ModelPickerRuntimeProvider>
    </TooltipProvider>
  );
}

async function advance() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(32);
  });
}

async function hoverModel(name: string) {
  const row = screen.getByRole("menuitem", { name });
  hit = row;
  fireEvent.pointerMove(row, { pointerType: "mouse", clientX: 20, clientY: 20 });
  fireEvent.pointerOver(row, { pointerType: "mouse", clientX: 20, clientY: 20 });
  await advance();
  return screen.getByRole("tooltip");
}

beforeEach(() => {
  vi.useFakeTimers();
  hit = null;
  document.elementFromPoint = vi.fn(() => hit);
  HTMLElement.prototype.scrollIntoView = vi.fn();
  clearTooltipItemInteractionSlots();
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerType = init.pointerType ?? "mouse";
      }
    },
  );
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
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.elementFromPoint = originalHitTest;
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  clearTooltipItemInteractionSlots();
});

test.each([
  { model: defaultEffortModel, selection: "Default" },
  { model: selectedEffortModel, selection: "High" },
])(
  "hover renders unified Effort under Desktop's outer tooltip provider",
  async ({ model, selection }) => {
    render(<Fixture model={model} />);

    const detail = await hoverModel(model.name);

    expect(within(detail).getByText("Effort", { selector: "label" })).toBeTruthy();
    expect(within(detail).getByRole("combobox").textContent).toBe(selection);
    expect(document.querySelector("[data-model-picker-root]")).toBeTruthy();
  },
);

test("hovering an unknown-profile model hides knob controls and keeps the picker mounted", async () => {
  const model: ModelPickerModelProfile = {
    name: "Unknown Profile Model",
    providerId: "test-provider",
    ref: { providerId: "test-provider", name: "Unknown Profile Model" },
    profileSource: "unknown",
  };
  render(<Fixture model={model} />);

  const detail = await hoverModel(model.name);

  expect(within(detail).getByText(model.name)).toBeTruthy();
  expect(within(detail).queryByRole("combobox")).toBeNull();
  expect(within(detail).getByText("Unknown Capabilities")).toBeTruthy();
  expect(document.querySelector("[data-model-picker-root]")).toBeTruthy();
});

test("hovered effort controls send the selected value and model ref without invoking onModelSelect", async () => {
  const onEffort = vi.fn();
  const onModel = vi.fn();
  render(<Fixture onModelEffortSelect={onEffort} onModelSelect={onModel} />);
  const detail = await hoverModel(defaultEffortModel.name);

  fireEvent.keyDown(within(detail).getByRole("combobox"), { key: "ArrowDown" });
  await advance();
  expect(screen.getAllByRole("option").map((option) => option.textContent)).toEqual([
    "Default",
    "Low",
    "High",
    "Max",
  ]);
  const high = screen.getByRole("option", { name: "High" });
  act(() => high.focus());
  fireEvent.keyDown(high, { key: "Enter" });
  await advance();

  expect(onEffort).toHaveBeenCalledWith(defaultEffortModel.ref, "high");
  expect(onModel).not.toHaveBeenCalled();
});

test("omitting onModelModeSelect hides the Mode dropdown in the hovered inspector", async () => {
  const modeModel: ModelPickerModelProfile = {
    name: "Multi Mode Model",
    providerId: "test-provider",
    ref: { providerId: "test-provider", name: "Multi Mode Model" },
    mode: "instant",
    profile: {
      capabilities: ["languageModel"],
      modes: ["instant", "thinking"],
    },
  };
  render(<Fixture model={modeModel} />);
  const detail = await hoverModel(modeModel.name);

  expect(within(detail).queryByText("Mode", { selector: "label" })).toBeNull();
  expect(within(detail).queryByRole("combobox")).toBeNull();
});

test("an open inspector uses the picker's runtime and follows updated localized labels", async () => {
  const resolveModelDisplayTitle = vi.fn(
    (args: Parameters<ModelPickerRuntime["resolveModelDisplayTitle"]>[0]) =>
      desktopModelPickerRuntime.resolveModelDisplayTitle(args),
  );
  const runtime: ModelPickerRuntime = { resolveModelDisplayTitle };
  const { rerender } = render(<Fixture runtime={runtime} />);
  await hoverModel(defaultEffortModel.name);
  expect(resolveModelDisplayTitle).toHaveBeenCalled();

  rerender(
    <Fixture runtime={runtime} labels={desktopModelPickerLabels(i18n.getFixedT("zh-Hans-CN"))} />,
  );
  await advance();

  const label = desktopModelPickerLabels(i18n.getFixedT("zh-Hans-CN")).effort;
  expect(within(screen.getByRole("tooltip")).getByText(label, { selector: "label" })).toBeTruthy();
  expect(
    document.querySelector("[data-model-picker-root] button")?.getAttribute("aria-label"),
  ).toBe(desktopModelPickerLabels(i18n.getFixedT("zh-Hans-CN")).selectModel);
});
