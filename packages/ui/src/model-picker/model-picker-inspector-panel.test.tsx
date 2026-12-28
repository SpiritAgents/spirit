/** @vitest-environment jsdom */

import { describe, expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { buildModelPickerLabels, ModelPickerLabelsProvider } from "./labels.js";
import { ModelPickerInspectorPanel } from "./model-picker-inspector-panel.js";
import { ModelPickerRuntimeProvider, type ModelPickerRuntime } from "./runtime.js";
import type { ModelPickerModelProfile } from "./types.js";

const TEST_RUNTIME: ModelPickerRuntime = {
  resolveModelDisplayTitle: ({ modelId, catalogDisplayName }) => catalogDisplayName ?? modelId,
};

const TEST_LABELS = buildModelPickerLabels((key, options) =>
  key === "app.modelPickerServiceTierInputLimit" ? `${options?.tokens} input tokens` : key,
);

describe("ModelPickerInspectorPanel", () => {
  it("hides effort when a manual model overrides the catalog with no levels", () => {
    const container = render(
      <ModelPickerRuntimeProvider value={TEST_RUNTIME}>
        <ModelPickerLabelsProvider value={TEST_LABELS}>
          <ModelPickerInspectorPanel
            model={{
              name: "local",
              providerId: "endpoint",
              ref: { providerId: "endpoint", name: "local" },
              profile: { capabilities: ["languageModel"], effort: { values: [] } },
            }}
            catalogEntry={{ id: "local", effort: { values: ["low", "high"] } }}
            providerLabel="Endpoint"
            onEffortChange={vi.fn()}
          />
        </ModelPickerLabelsProvider>
      </ModelPickerRuntimeProvider>,
    );
    expect(container.querySelector('[role="combobox"]')).toBeNull();
  });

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

    const container = render(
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

    const labels = Array.from(container.querySelectorAll<HTMLLabelElement>("label"));
    for (const labelText of [
      TEST_LABELS.thinking,
      TEST_LABELS.effort,
      TEST_LABELS.mode,
      TEST_LABELS.serviceTier,
    ]) {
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

  it("formats service tier input limits across token ranges", () => {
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

      const container = render(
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

      const text = container.textContent ?? "";
      expect(text).toContain(`${expected} input tokens`);
    }
  });
});
