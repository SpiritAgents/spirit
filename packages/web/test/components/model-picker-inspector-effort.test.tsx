/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ModelPickerInspectorPanel,
  type ModelPickerModelProfile,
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

function neutralModel(overrides: Partial<ModelPickerModelProfile>): ModelPickerModelProfile {
  const name = overrides.name ?? "test-model";
  return {
    name,
    apiBase: "https://provider.example/v1",
    providerId: "provider",
    ref: { providerId: "provider", name },
    ...overrides,
  };
}

function renderInspector(
  model: ModelPickerModelProfile,
  options: {
    withThinkingSwitch?: boolean;
    onModeChange?: (ref: ModelPickerModelProfile["ref"], mode: string | undefined) => void;
  } = {},
) {
  return render(
    <UiTestProviders>
      <ModelPickerInspectorPanel
        model={model}
        providerLabel="Provider"
        onEffortChange={() => {}}
        {...(options.onModeChange ? { onModeChange: options.onModeChange } : {})}
        {...(options.withThinkingSwitch ? { onThinkingEnabledChange: () => {} } : {})}
      />
    </UiTestProviders>,
  );
}

test("unified effort knob renders Effort label and Default when unset", () => {
  renderInspector(
    neutralModel({
      name: "alpha-pro",
      profile: {
        capabilities: ["languageModel"],
        effort: {
          values: ["low", "medium", "high", "xhigh", "max"],
          default: "high",
        },
      },
    }),
  );

  expect(screen.getByText("Effort", { selector: "label" })).toBeTruthy();
  expect(screen.getByRole("combobox").textContent).toBe("Default");
});

test("selected unified effort displays the chosen token label", () => {
  renderInspector(
    neutralModel({
      name: "beta-reasoner",
      effort: "high",
      profile: {
        capabilities: ["languageModel"],
        effort: { values: ["low", "medium", "high"] },
      },
    }),
  );

  expect(screen.getByText("Effort", { selector: "label" })).toBeTruthy();
  expect(screen.getByRole("combobox").textContent).toBe("High");
});

test("switch-only model hides effort while dual-control model shows both effort and thinking", () => {
  const { unmount } = renderInspector(
    neutralModel({
      name: "switch-only-model",
      profile: {
        capabilities: ["languageModel"],
        effort: { values: [] },
        thinking: { switchable: true, defaultState: "off" },
      },
    }),
    { withThinkingSwitch: true },
  );
  expect(screen.queryByText("Effort", { selector: "label" })).toBeNull();
  expect(screen.getByRole("switch", { name: "Thinking" })).toBeTruthy();
  unmount();

  renderInspector(
    neutralModel({
      name: "dual-control-model",
      profile: {
        capabilities: ["languageModel"],
        effort: { values: ["low", "medium", "high"], default: "high" },
        thinking: { switchable: true, defaultState: "off" },
      },
    }),
    { withThinkingSwitch: true },
  );
  expect(screen.getByText("Effort", { selector: "label" })).toBeTruthy();
  expect(screen.getByRole("switch", { name: "Thinking" })).toBeTruthy();
});

test("generic mode knob renders declared profile modes and invokes onModeChange", async () => {
  const onModeChange = vi.fn();
  const model = neutralModel({
    name: "multi-mode-model",
    mode: "instant",
    profile: {
      capabilities: ["languageModel"],
      modes: ["instant", "thinking"],
    },
  });
  renderInspector(model, { onModeChange });

  expect(screen.getByText("Mode", { selector: "label" })).toBeTruthy();
  const trigger = screen.getByRole("combobox");
  expect(trigger.textContent).toBe("Instant");

  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const thinkingOption = await screen.findByRole("option", { name: "Thinking" });
  act(() => thinkingOption.focus());
  fireEvent.keyDown(thinkingOption, { key: "Enter" });
  expect(onModeChange).toHaveBeenCalledWith(model.ref, "thinking");
});

test("unknown capability profile hides all knob controls and shows Unknown Capabilities badge", () => {
  renderInspector(
    neutralModel({
      name: "unknown-model",
      profileSource: "unknown",
      effort: "high",
      mode: "thinking",
      thinkingEnabled: true,
    }),
    { withThinkingSwitch: true, onModeChange: vi.fn() },
  );

  expect(screen.queryByText("Effort", { selector: "label" })).toBeNull();
  expect(screen.queryByText("Mode", { selector: "label" })).toBeNull();
  expect(screen.queryByRole("switch", { name: "Thinking" })).toBeNull();
  expect(screen.getByText("Unknown Capabilities")).toBeTruthy();
});

test("out-of-range stored effort highlights the control with a warning", () => {
  renderInspector(
    neutralModel({
      name: "narrowed-model",
      effort: "max",
      profile: {
        capabilities: ["languageModel"],
        effort: { values: ["low", "medium", "high"] },
      },
    }),
  );

  expect(screen.getByRole("alert").textContent).toContain("not supported");
  const trigger = screen.getByRole("combobox");
  expect(trigger.getAttribute("data-out-of-range")).toBe("true");
});

test("out-of-range mode with empty declared modes offers a Default clear option", async () => {
  const onModeChange = vi.fn();
  const model = neutralModel({
    name: "retired-mode-model",
    mode: "pro",
    profile: {
      capabilities: ["languageModel"],
      modes: [],
    },
  });
  renderInspector(model, { onModeChange });

  const trigger = screen.getByRole("combobox");
  expect(trigger.getAttribute("data-out-of-range")).toBe("true");
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const defaultOption = await screen.findByRole("option", { name: "Default" });
  act(() => defaultOption.focus());
  fireEvent.keyDown(defaultOption, { key: "Enter" });

  expect(onModeChange).toHaveBeenCalledWith(model.ref, undefined);
});
