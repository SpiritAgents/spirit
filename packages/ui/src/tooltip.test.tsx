/** @vitest-environment jsdom */

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createTooltipInteractionStore } from "./hooks/tooltip-item-interaction-store.js";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip.js";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (typeof globalThis.ResizeObserver === "undefined") {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof globalThis.PointerEvent === "undefined") {
    globalThis.PointerEvent = MouseEvent as unknown as typeof PointerEvent;
  }
});

describe("Tooltip aria-describedby composition and host revision gating", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
  });

  function renderTree(element: ReactElement): HTMLDivElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(element);
    });
    return host;
  }

  it("preserves existing aria-describedby tokens on TooltipTrigger when the tooltip opens", async () => {
    const container = renderTree(
      <TooltipProvider delayDuration={0}>
        <Tooltip delayDuration={0}>
          <TooltipTrigger asChild aria-describedby="trigger-hint">
            <button type="button" aria-describedby="field-error">
              Save
            </button>
          </TooltipTrigger>
          <TooltipContent>Save changes</TooltipContent>
        </Tooltip>
      </TooltipProvider>,
    );

    const button = container.querySelector<HTMLButtonElement>("button")!;
    expect(button.getAttribute("aria-describedby")).toBe("field-error trigger-hint");

    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      button.focus();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    const tooltip = document.body.querySelector<HTMLElement>('[role="tooltip"]');
    expect(tooltip).not.toBeNull();
    const tooltipId = tooltip!.id;
    expect(tooltipId).toBeTruthy();
    expect(button.getAttribute("aria-describedby")).toBe(`field-error trigger-hint ${tooltipId}`);
  });

  it("only bumps content host revision when the updated TooltipContent registration is active", () => {
    const store = createTooltipInteractionStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribeContentHostRevision(listener);

    try {
      // Closed: bumping any registrationId is a no-op.
      store.bumpContentHostRevision("reg-a");
      expect(listener).not.toHaveBeenCalled();
      expect(store.getContentHostRevision()).toBe(0);

      // Active reg-a: bumping reg-b is ignored; bumping reg-a notifies.
      store.setAnchorSlot({ registrationId: "reg-a", itemId: "item-1" });
      store.bumpContentHostRevision("reg-b");
      expect(listener).not.toHaveBeenCalled();
      expect(store.getContentHostRevision()).toBe(0);

      store.bumpContentHostRevision("reg-a");
      expect(listener).toHaveBeenCalledTimes(1);
      expect(store.getContentHostRevision()).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it("updates open TooltipContent live when its children change", async () => {
    const renderView = (label: string) => (
      <TooltipProvider delayDuration={0}>
        <Tooltip delayDuration={0}>
          <TooltipTrigger asChild>
            <button type="button">Copy</button>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );

    const container = renderTree(renderView("Copy"));
    const button = container.querySelector<HTMLButtonElement>("button")!;

    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      button.focus();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe("Copy");

    act(() => {
      root?.render(renderView("Copied"));
    });

    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe("Copied");
  });
});
