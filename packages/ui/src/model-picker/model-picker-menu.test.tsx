/** @vitest-environment jsdom */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { TooltipProvider } from "../tooltip.js";
import { ModelPickerLabelsProvider, buildModelPickerLabels } from "./labels.js";
import { ModelPickerMenu } from "./model-picker-menu.js";
import { ModelPickerRuntimeProvider, type ModelPickerRuntime } from "./runtime.js";
import type { ModelCatalogHint, ModelPickerModelProfile } from "./types.js";

const TEST_LABELS = buildModelPickerLabels((key) => key);

function createCatalog(count: number): {
  models: ModelPickerModelProfile[];
  catalogHints: ModelCatalogHint[];
} {
  const providers = ["provider-a", "provider-b", "provider-c", "provider-d"];
  const models: ModelPickerModelProfile[] = [];
  const entriesByProvider = new Map<string, Array<{ id: string; displayName: string }>>();
  for (let i = 0; i < count; i += 1) {
    const providerId = providers[i % providers.length]!;
    const name = `model-${String(i).padStart(3, "0")}`;
    const displayName = `Model ${String(i).padStart(3, "0")}`;
    models.push({
      name,
      providerId,
      ref: { providerId, name },
      profile: {
        displayName,
        capabilities: ["languageModel"],
      },
    });
    const list = entriesByProvider.get(providerId) ?? [];
    list.push({ id: name, displayName });
    entriesByProvider.set(providerId, list);
  }
  const catalogHints: ModelCatalogHint[] = [...entriesByProvider.entries()].map(
    ([providerId, modelCatalog]) => ({
      providerId,
      modelIds: modelCatalog.map((entry) => entry.id),
      modelCatalog,
    }),
  );
  return { models, catalogHints };
}

describe("ModelPickerMenu deferred indexing and filtering", () => {
  it("defers full catalog title resolution while closed and renders/filters all grouped items when open", async () => {
    const { models, catalogHints } = createCatalog(60);
    const resolveModelDisplayTitle = vi.fn(
      ({ modelId, catalogDisplayName }: { modelId: string; catalogDisplayName?: string }) =>
        catalogDisplayName ?? modelId,
    );
    const runtime: ModelPickerRuntime = { resolveModelDisplayTitle };

    render(
      <TooltipProvider>
        <ModelPickerRuntimeProvider value={runtime}>
          <ModelPickerLabelsProvider value={TEST_LABELS}>
            <ModelPickerMenu
              open={false}
              models={models}
              catalogHints={catalogHints}
              activeModelRef={models[0]!.ref}
              onModelSelect={() => {}}
            />
          </ModelPickerLabelsProvider>
        </ModelPickerRuntimeProvider>
      </TooltipProvider>,
    );

    // Closed picker only resolves the single active trigger title, not all 60 catalog models.
    expect(resolveModelDisplayTitle).toHaveBeenCalledTimes(1);

    const onModelSelect = vi.fn();
    render(
      <TooltipProvider>
        <ModelPickerRuntimeProvider value={runtime}>
          <ModelPickerLabelsProvider value={TEST_LABELS}>
            <ModelPickerMenu
              open
              models={models}
              catalogHints={catalogHints}
              activeModelRef={models[0]!.ref}
              onModelSelect={onModelSelect}
            />
          </ModelPickerLabelsProvider>
        </ModelPickerRuntimeProvider>
      </TooltipProvider>,
    );

    const initialMenuItems = document.querySelectorAll('[role="menuitem"]');
    expect(initialMenuItems).toHaveLength(60);

    // ArrowDown from the filter input moves focus into the Radix menu items.
    const filterInput = document.querySelector<HTMLInputElement>("input")!;
    act(() => {
      filterInput.focus();
      filterInput.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(document.activeElement?.getAttribute("role")).toBe("menuitem");
    expect(document.activeElement?.textContent).toBe("Model 000");

    // Filtering narrows the list via precomputed haystacks and selects the matched model.
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(filterInput, "059");
      filterInput.dispatchEvent(new Event("input", { bubbles: true }));
      filterInput.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const filteredItems = document.querySelectorAll<HTMLElement>('[role="menuitem"]');
    expect(filteredItems).toHaveLength(1);
    expect(filteredItems[0]!.textContent).toBe("Model 059");
    act(() => {
      filteredItems[0]!.click();
    });
    expect(onModelSelect).toHaveBeenCalledWith(models[59]!.ref);
  });
});
