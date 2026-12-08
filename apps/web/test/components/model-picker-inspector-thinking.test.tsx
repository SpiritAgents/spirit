/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ModelPickerInspectorPanel,
  type ModelPickerModelProfile,
  type ModelRef,
  type ModelThinkingProfile,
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

type ThinkingEnabledChange = (
  ref: ModelRef,
  enabled: boolean | undefined,
) => void | Promise<boolean>;

function thinkingModel(
  overrides: Partial<ModelPickerModelProfile> & {
    thinking?: ModelThinkingProfile | undefined;
  } = {},
): ModelPickerModelProfile {
  const { thinking, profile, ...rest } = overrides;
  const name = rest.name ?? "reasoner-2.6";
  const providerId = rest.providerId ?? "provider-a";
  const resolvedThinking =
    "thinking" in overrides ? thinking : { switchable: true as const, defaultState: "on" as const };
  return {
    name,
    apiBase: "https://provider.example/v1",
    providerId,
    ref: rest.ref ?? { providerId, name },
    profile: {
      capabilities: ["languageModel"],
      ...profile,
      ...(resolvedThinking ? { thinking: resolvedThinking } : {}),
    },
    ...rest,
  };
}

function renderInspector(
  model: ModelPickerModelProfile,
  options: { onThinkingEnabledChange?: ThinkingEnabledChange } = {},
) {
  return render(
    <ModelPickerInspectorPanel
      model={model}
      providerLabel="Provider"
      onEffortChange={() => {}}
      {...(options.onThinkingEnabledChange
        ? { onThinkingEnabledChange: options.onThinkingEnabledChange }
        : {})}
    />,
    { wrapper: UiTestProviders },
  );
}

test("a failed save rolls the displayed state back", async () => {
  let resolveSave: (ok: boolean) => void = () => {};
  const onThinkingEnabledChange = vi.fn<ThinkingEnabledChange>(
    () =>
      new Promise<boolean>((resolve) => {
        resolveSave = resolve;
      }),
  );
  renderInspector(thinkingModel(), { onThinkingEnabledChange });

  const toggle = screen.getByRole("switch", { name: "Thinking" });
  fireEvent.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  await act(async () => {
    resolveSave(false);
  });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});

test("blocked effort temporarily forces thinking on and restores the saved off preference", () => {
  const onThinkingEnabledChange = vi.fn<ThinkingEnabledChange>();
  const model = thinkingModel({
    name: "adaptive-model",
    effort: "max",
    thinkingEnabled: false,
    profile: {
      capabilities: ["languageModel"],
      effort: { values: ["low", "high", "max"] },
      thinking: {
        switchable: true,
        defaultState: "on",
        blockedEfforts: ["max"],
      },
    },
    thinking: {
      switchable: true,
      defaultState: "on",
      blockedEfforts: ["max"],
    },
  });
  const view = renderInspector(model, { onThinkingEnabledChange });
  const toggle = screen.getByRole("switch", { name: "Thinking" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(toggle.hasAttribute("disabled")).toBe(true);
  expect(model.thinkingEnabled).toBe(false);

  view.rerender(
    <ModelPickerInspectorPanel
      model={{ ...model, effort: "high" }}
      providerLabel="Provider"
      onEffortChange={() => {}}
      onThinkingEnabledChange={onThinkingEnabledChange}
    />,
  );
  const restored = screen.getByRole("switch", { name: "Thinking" });
  expect(restored.getAttribute("aria-checked")).toBe("false");
  expect(restored.hasAttribute("disabled")).toBe(false);
});

test("out-of-range stored thinkingEnabled renders a reset control to clear to undefined", async () => {
  const onThinkingEnabledChange = vi.fn<ThinkingEnabledChange>().mockResolvedValue(true);
  const model = thinkingModel({
    name: "no-thinking-model",
    thinking: undefined,
    thinkingEnabled: true,
  });
  renderInspector(model, { onThinkingEnabledChange });

  expect(screen.getByRole("alert").textContent).toContain("not supported");
  const trigger = screen.getByRole("combobox");
  expect(trigger.getAttribute("data-out-of-range")).toBe("true");

  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  const defaultOption = await screen.findByRole("option", { name: "Default" });
  act(() => defaultOption.focus());
  fireEvent.keyDown(defaultOption, { key: "Enter" });

  expect(onThinkingEnabledChange).toHaveBeenCalledWith(model.ref, undefined);
});

test("pending thinking toggle state does not bleed across providers sharing the same model name", () => {
  const onThinkingEnabledChange = vi.fn<ThinkingEnabledChange>(
    () => new Promise<boolean>(() => {}),
  );
  const modelA = thinkingModel({
    name: "shared-model",
    providerId: "provider-a",
  });
  const modelB = thinkingModel({
    name: "shared-model",
    providerId: "provider-b",
  });

  const view = renderInspector(modelA, { onThinkingEnabledChange });
  const toggleA = screen.getByRole("switch", { name: "Thinking" });
  expect(toggleA.getAttribute("id")).toContain("provider-a");
  fireEvent.click(toggleA);
  expect(toggleA.getAttribute("aria-checked")).toBe("false");

  view.rerender(
    <ModelPickerInspectorPanel
      model={modelB}
      providerLabel="Provider B"
      onEffortChange={() => {}}
      onThinkingEnabledChange={onThinkingEnabledChange}
    />,
  );
  const toggleB = screen.getByRole("switch", { name: "Thinking" });
  expect(toggleB.getAttribute("id")).toContain("provider-b");
  expect(toggleB.getAttribute("aria-checked")).toBe("true");
});
