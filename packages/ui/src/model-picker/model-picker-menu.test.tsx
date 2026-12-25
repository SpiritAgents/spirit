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
  it.each(["Escape", "Enter", "a pointer selection"])(
    "restores the trigger hint after closing a filtered list with %s",
    async (action) => {
      vi.useFakeTimers();
      const { models } = createCatalog(12);
      const trigger = render(
        <TooltipProvider>
          <ModelPickerRuntimeProvider
            value={{ resolveModelDisplayTitle: ({ modelId }) => modelId }}
          >
            <ModelPickerLabelsProvider value={TEST_LABELS}>
              <ModelPickerMenu
                models={models}
                activeModelRef={models[0]!.ref}
                onModelSelect={vi.fn()}
              />
            </ModelPickerLabelsProvider>
          </ModelPickerRuntimeProvider>
        </TooltipProvider>,
      ).querySelector("button")!;
      const press = (key: string) =>
        act(async () => {
          document.activeElement!.dispatchEvent(
            new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
          );
        });
      act(() => trigger.focus());
      await press("ArrowDown");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      const input = document.querySelector<HTMLInputElement>("input[role=combobox]")!;
      expect(document.activeElement).toBe(input);
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
          input,
          "011",
        );
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      const results = document.querySelectorAll<HTMLElement>("[role=option]");
      expect(results).toHaveLength(1);
      if (action === "a pointer selection") {
        await act(async () => {
          const option = results[0]!;
          option.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 10 }));
          option.click();
        });
      } else {
        await press(action);
      }
      expect(document.activeElement).toBe(trigger);
      expect(trigger.matches(":focus-visible")).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(500);
      });
      const hint = document.querySelector('[role="tooltip"]');
      expect(hint).not.toBeNull();
      expect(hint?.textContent).toContain(TEST_LABELS.selectModel);
      expect(trigger.getAttribute("aria-describedby")).toBe(hint?.id);
    },
  );

  it.each([
    { action: "scrolling beneath a stationary pointer", deltaY: 600 },
    { action: "wheeling at the top after keyboard navigation", deltaY: -60 },
  ])("selects the inspected model after $action", async ({ deltaY }) => {
    vi.useFakeTimers();
    const { models, catalogHints } = createCatalog(200);
    const runtime: ModelPickerRuntime = {
      resolveModelDisplayTitle: ({ modelId, catalogDisplayName }) => catalogDisplayName ?? modelId,
    };
    const onModelSelect = vi.fn();
    render(
      <TooltipProvider>
        <ModelPickerRuntimeProvider value={runtime}>
          <ModelPickerLabelsProvider value={TEST_LABELS}>
            <ModelPickerMenu
              models={models}
              catalogHints={catalogHints}
              activeModelRef={models[0]!.ref}
              onModelSelect={onModelSelect}
            />
          </ModelPickerLabelsProvider>
        </ModelPickerRuntimeProvider>
      </TooltipProvider>,
    );
    const trigger = document.querySelector("button")!;
    await act(async () => {
      trigger.focus();
      trigger.click();
    });
    const input = document.querySelector<HTMLInputElement>("input[role=combobox]")!;
    const viewport = document.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
    Object.defineProperties(viewport, {
      clientHeight: { value: 240 },
      scrollHeight: { value: 6200 },
    });
    const point = { bubbles: true, clientX: 80, clientY: deltaY < 0 ? 100 : 235 };
    const option = (position: number) =>
      document.querySelector<HTMLElement>(`[role=option][aria-posinset="${position}"]`)!;
    const originalHitTest = document.elementFromPoint;
    let hit = option(3);
    document.elementFromPoint = (x, y) => (x === point.clientX && y === point.clientY ? hit : null);
    try {
      await act(async () => {
        hit.dispatchEvent(new PointerEvent("pointermove", { ...point, pointerType: "mouse" }));
        vi.advanceTimersToNextFrame();
      });
      expect(input.getAttribute("aria-activedescendant")).toBe(hit.id);
      if (deltaY < 0) {
        await act(async () => {
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
        });
        expect(input.getAttribute("aria-activedescendant")).toBe(option(4).id);
      }
      await act(async () => {
        hit.dispatchEvent(new WheelEvent("wheel", { ...point, deltaY }));
        if (deltaY > 0) {
          viewport.scrollTop = deltaY;
          viewport.dispatchEvent(new Event("scroll"));
        }
      });
      if (deltaY > 0) {
        hit = option(23);
        // Hovering a partly visible row should not move it under the pointer.
        viewport.style.overflowY = "auto";
        viewport.getBoundingClientRect = () => new DOMRect(0, 0, 200, 240);
        hit.getBoundingClientRect = () => new DOMRect(0, 230, 200, 30);
        Object.defineProperty(hit, "offsetHeight", { value: 30 });
      }
      await act(async () => {
        vi.advanceTimersToNextFrame();
      });
      const inspected = models.find((model) => model.profile?.displayName === hit.textContent)!;
      expect(document.querySelector("[role=tooltip]")?.textContent).toContain(hit.textContent);
      expect(input.getAttribute("aria-activedescendant")).toBe(hit.id);
      expect(viewport.scrollTop).toBe(Math.max(0, deltaY));
      await act(async () => {
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      expect(onModelSelect).toHaveBeenCalledWith(inspected.ref);
    } finally {
      document.elementFromPoint = originalHitTest;
    }
  });

  it("defers full catalog title resolution while closed and searches beyond the mounted options when open", async () => {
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

    const initialMenuItems = document.querySelectorAll('[role="option"]');
    expect(initialMenuItems.length).toBeGreaterThan(0);
    expect(initialMenuItems.length).toBeLessThan(60);

    const filterInput = document.querySelector<HTMLInputElement>("input[role=combobox]")!;
    // Filtering narrows the list via precomputed haystacks and selects the matched model.
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(filterInput, "059");
      filterInput.dispatchEvent(new Event("input", { bubbles: true }));
      filterInput.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const filteredItems = document.querySelectorAll<HTMLElement>('[role="option"]');
    expect(filteredItems).toHaveLength(1);
    expect(filteredItems[0]!.textContent).toBe("Model 059");
    act(() => {
      filteredItems[0]!.click();
    });
    expect(onModelSelect).toHaveBeenCalledWith(models[59]!.ref);
  });
});
