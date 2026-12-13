/** @vitest-environment jsdom */

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { buildModelPickerLabels, ModelPickerLabelsProvider } from "./labels.js";
import { ModelPickerInspectorPanel } from "./model-picker-inspector-panel.js";
import { ModelPickerRuntimeProvider, type ModelPickerRuntime } from "./runtime.js";
import type { ModelPickerModelProfile } from "./types.js";

const TEST_RUNTIME: ModelPickerRuntime = {
  resolveModelDisplayTitle: ({ modelId, catalogDisplayName }) => catalogDisplayName ?? modelId,
};

const TEST_LABELS = buildModelPickerLabels((key, options) => {
  switch (key) {
    case "app.modelPickerThinking":
      return "Thinking";
    case "app.modelPickerEffort":
      return "Effort";
    case "app.modelPickerMode":
      return "Mode";
    case "app.modelPickerServiceTier":
      return "Service Tier";
    case "app.modelPickerServiceTierInputLimit":
      return `${String(options?.tier)} is available up to ${String(options?.tokens)} input tokens`;
    default:
      return typeof options?.defaultValue === "string" ? options.defaultValue : key;
  }
});

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

function openSelect(trigger: HTMLElement): HTMLElement {
  act(() => {
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  const content = document.body.querySelector<HTMLElement>('[data-slot="select-content"]');
  if (!content) {
    throw new Error("Expected SelectContent to open");
  }
  return content;
}

function closeSelect() {
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
}

describe("ModelPickerInspectorPanel", () => {
  it("associates every select trigger with its label via htmlFor/id", () => {
    const model: ModelPickerModelProfile = {
      name: "alpha-model",
      providerId: "provider-a",
      ref: { providerId: "provider-a", name: "alpha-model" },
      thinkingEnabled: true,
      mode: "standard",
      profile: {
        capabilities: ["languageModel"],
        effort: { values: ["low", "high"] },
        modes: ["standard", "fast"],
        serviceTiers: [{ id: "default" }, { id: "flex" }, { id: "fast" }],
      },
    };

    act(() => {
      root.render(
        <ModelPickerRuntimeProvider value={TEST_RUNTIME}>
          <ModelPickerLabelsProvider value={TEST_LABELS}>
            <ModelPickerInspectorPanel
              model={model}
              providerLabel="Provider A"
              onEffortChange={vi.fn()}
              onModeChange={vi.fn()}
              onThinkingEnabledChange={vi.fn()}
              onServiceTierChange={vi.fn()}
            />
          </ModelPickerLabelsProvider>
        </ModelPickerRuntimeProvider>,
      );
    });

    const labels = Array.from(container.querySelectorAll<HTMLLabelElement>("label"));
    for (const labelText of ["Thinking", "Effort", "Mode", "Service Tier"]) {
      const label = labels.find((entry) => entry.textContent?.trim() === labelText);
      expect(label, `Missing label "${labelText}"`).toBeTruthy();

      const htmlFor = label?.getAttribute("for");
      expect(htmlFor, `Expected htmlFor on "${labelText}" label`).toBeTruthy();

      const trigger = htmlFor ? document.getElementById(htmlFor) : null;
      expect(trigger?.getAttribute("role"), `Expected combobox trigger for "${labelText}"`).toBe(
        "combobox",
      );
    }
  });

  it("renders every inspector select dropdown at z-[210] above the z-[200] tooltip", () => {
    const model: ModelPickerModelProfile = {
      name: "alpha-model",
      providerId: "provider-a",
      ref: { providerId: "provider-a", name: "alpha-model" },
      thinkingEnabled: true,
      mode: "standard",
      profile: {
        capabilities: ["languageModel"],
        effort: { values: ["low", "high"] },
        modes: ["standard", "fast"],
        serviceTiers: [{ id: "default" }, { id: "flex" }, { id: "fast" }],
      },
    };

    act(() => {
      root.render(
        <ModelPickerRuntimeProvider value={TEST_RUNTIME}>
          <ModelPickerLabelsProvider value={TEST_LABELS}>
            <ModelPickerInspectorPanel
              model={model}
              providerLabel="Provider A"
              onEffortChange={vi.fn()}
              onModeChange={vi.fn()}
              onThinkingEnabledChange={vi.fn()}
              onServiceTierChange={vi.fn()}
            />
          </ModelPickerLabelsProvider>
        </ModelPickerRuntimeProvider>,
      );
    });

    const labels = Array.from(container.querySelectorAll<HTMLLabelElement>("label"));
    for (const labelText of ["Thinking", "Effort", "Mode", "Service Tier"]) {
      const label = labels.find((entry) => entry.textContent?.trim() === labelText)!;
      const trigger = document.getElementById(label.getAttribute("for")!)!;

      const content = openSelect(trigger);
      expect(content.className).toContain("z-[210]");
      expect(content.className).not.toContain("z-[110]");
      closeSelect();
      expect(document.body.querySelector('[data-slot="select-content"]')).toBeNull();
    }
  }, 15_000);

  it("formats service tier input token limits with formatCompactTokenCount without double suffixes", () => {
    const cases: ReadonlyArray<{ maxInputTokens: number; expected: string }> = [
      { maxInputTokens: 1_048_576, expected: "1M" },
      { maxInputTokens: 278_528, expected: "278.5K" },
      { maxInputTokens: 512, expected: "512" },
    ];

    for (const { maxInputTokens, expected } of cases) {
      const model: ModelPickerModelProfile = {
        name: "tier-limit-model",
        providerId: "provider-a",
        ref: { providerId: "provider-a", name: "tier-limit-model" },
        profile: {
          capabilities: ["languageModel"],
          serviceTiers: [{ id: "default" }, { id: "fast", maxInputTokens }],
        },
      };

      act(() => {
        root.render(
          <ModelPickerRuntimeProvider value={TEST_RUNTIME}>
            <ModelPickerLabelsProvider value={TEST_LABELS}>
              <ModelPickerInspectorPanel
                model={model}
                providerLabel="Provider A"
                lastInputTokens={maxInputTokens + 1}
                onEffortChange={vi.fn()}
                onServiceTierChange={vi.fn()}
              />
            </ModelPickerLabelsProvider>
          </ModelPickerRuntimeProvider>,
        );
      });

      const text = container.textContent ?? "";
      expect(text).toContain(expected);
      expect(text).not.toContain("1KK");
    }
  });
});
