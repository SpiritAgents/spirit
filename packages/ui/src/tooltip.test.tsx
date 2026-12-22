/** @vitest-environment jsdom */

import { act, memo, StrictMode } from "react";
import { flushSync } from "react-dom";
import { describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "./dialog.js";
import { render } from "./test/render.js";
import { createTooltipInteractionStore } from "./hooks/tooltip-item-interaction-store.js";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
  useHasTooltipRegistration,
} from "./tooltip.js";

describe("Tooltip dismissal", () => {
  it("keeps the focused trigger's pending hint when a keyboard-highlighted option unmounts", () => {
    vi.useFakeTimers();
    const view = (highlighted: boolean) => (
      <TooltipProvider>
        <Tooltip delayDuration={300}>
          <TooltipTrigger asChild>
            <button type="button">Model</button>
          </TooltipTrigger>
          <TooltipContent>Select a model</TooltipContent>
        </Tooltip>
        {highlighted && (
          <Tooltip delayDuration={0} getItemId={(item: string) => item}>
            <Tooltip.Item asChild item="primary" keyboardHighlighted>
              <div role="option">Primary</div>
            </Tooltip.Item>
            <TooltipContent>Model details</TooltipContent>
          </Tooltip>
        )}
      </TooltipProvider>
    );
    const trigger = render(view(false)).querySelector("button")!;
    const press = (key: string) =>
      act(() => {
        document.body.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
        );
      });
    press("ArrowDown");
    render(view(true));
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe("Model details");
    press("Escape");
    act(() => {
      vi.advanceTimersByTime(500);
    });
    press("Escape");
    act(() => trigger.focus());
    // Focus returns before the select's exit animation unmounts the option.
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    render(view(false));
    act(() => {
      vi.advanceTimersByTime(200);
    });
    const hint = document.querySelector('[role="tooltip"]');
    expect(hint?.textContent).toBe("Select a model");
    expect(trigger.getAttribute("aria-describedby")).toBe(hint?.id);
  });

  it("dismisses a tooltip before its dialog when focus stays in a different field", async () => {
    vi.useFakeTimers();
    const onOpenChange = vi.fn();
    render(
      <TooltipProvider delayDuration={0}>
        <Dialog open onOpenChange={onOpenChange}>
          <DialogContent>
            <DialogTitle>Schedule</DialogTitle>
            <input aria-label="Title" />
            <Tooltip delayDuration={0}>
              <TooltipTrigger asChild>
                <button type="button">Workspace</button>
              </TooltipTrigger>
              <TooltipContent>Choose a workspace</TooltipContent>
            </Tooltip>
          </DialogContent>
        </Dialog>
      </TooltipProvider>,
    );

    await act(async () => {
      await vi.runOnlyPendingTimersAsync();
    });
    const input = document.querySelector("input")!;
    const button = document.querySelector<HTMLButtonElement>('[role="dialog"] button')!;
    const escape = () =>
      act(async () => {
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
    await act(async () => {
      input.focus();
      button.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "mouse",
          clientX: 5,
          clientY: 10,
        }),
      );
      await vi.runOnlyPendingTimersAsync();
    });
    expect(document.querySelector('[role="tooltip"]')).not.toBeNull();
    // Browsers can flush React updates between capture and bubble for a trusted key.
    document.addEventListener("keydown", () => flushSync(() => {}), { capture: true, once: true });
    await escape();
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    expect(document.activeElement).toBe(input);
    await escape();
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(
      false,
      expect.objectContaining({ reason: "escape-key" }),
    );
  });
});

describe("Tooltip aria-describedby composition and host revision gating", () => {
  it("describes a highlighted option after the delay while focus stays in the search field", () => {
    vi.useFakeTimers();
    const view = (highlighted: boolean) => (
      <TooltipProvider>
        <input
          role="combobox"
          aria-controls="choices"
          aria-expanded="true"
          aria-activedescendant={highlighted ? "choice" : undefined}
        />
        <div id="choices" role="listbox">
          <Tooltip delayDuration={200} getItemId={(item: string) => item}>
            <Tooltip.Item item="primary" asChild keyboardHighlighted={highlighted}>
              <div role="option" id="choice" aria-describedby="hint">
                Primary
              </div>
            </Tooltip.Item>
            <TooltipContent>Primary workspace</TooltipContent>
          </Tooltip>
        </div>
        <span id="hint">Available</span>
      </TooltipProvider>
    );
    const container = render(view(false));
    const input = container.querySelector("input")!;
    act(() => {
      input.focus();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    render(view(true));
    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(220);
    });
    const tooltip = document.querySelector('[role="tooltip"]')!;
    expect(tooltip.textContent).toBe("Primary workspace");
    expect(document.activeElement).toBe(input);
    expect(container.querySelector('[role="option"]')?.getAttribute("aria-describedby")).toBe(
      `hint ${tooltip.id}`,
    );
  });

  it("preserves aria-describedby tokens and updates open tooltip content", async () => {
    const view = (label: string) => (
      <TooltipProvider delayDuration={0}>
        <Tooltip delayDuration={0}>
          <TooltipTrigger asChild aria-describedby="trigger-hint">
            <button type="button" aria-describedby="field-error">
              Save
            </button>
          </TooltipTrigger>
          <TooltipContent>{label}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
    const container = render(view("Save changes"));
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
    expect(tooltip!.textContent).toBe("Save changes");
    const tooltipId = tooltip!.id;
    expect(tooltipId).toBeTruthy();
    expect(button.getAttribute("aria-describedby")).toBe(`field-error trigger-hint ${tooltipId}`);
    render(view("Saved"));
    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe("Saved");
  });

  it("only bumps content host revision when the updated TooltipContent registration is active", () => {
    const store = createTooltipInteractionStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribeContentHostRevision(listener);

    try {
      store.bumpContentHostRevision("reg-a");
      expect(listener).not.toHaveBeenCalled();
      expect(store.getContentHostRevision()).toBe(0);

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

  it("notifies each tooltip when keyboard focus switches or Escape closes it", () => {
    const onOpenChangeA = vi.fn();
    const onOpenChangeB = vi.fn();

    const container = render(
      <StrictMode>
        <TooltipProvider delayDuration={0}>
          <Tooltip delayDuration={0} onOpenChange={onOpenChangeA}>
            <TooltipTrigger asChild>
              <button type="button" data-testid="btn-a">
                First
              </button>
            </TooltipTrigger>
            <TooltipContent>First tip</TooltipContent>
          </Tooltip>
          <Tooltip delayDuration={0} onOpenChange={onOpenChangeB}>
            <TooltipTrigger asChild>
              <button type="button" data-testid="btn-b">
                Second
              </button>
            </TooltipTrigger>
            <TooltipContent>Second tip</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </StrictMode>,
    );

    const btnA = container.querySelector<HTMLButtonElement>('[data-testid="btn-a"]')!;
    const btnB = container.querySelector<HTMLButtonElement>('[data-testid="btn-b"]')!;

    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      btnA.focus();
    });
    expect(onOpenChangeA).toHaveBeenCalledWith(true);
    expect(onOpenChangeB).not.toHaveBeenCalled();

    act(() => {
      btnB.focus();
    });
    expect(onOpenChangeA).toHaveBeenLastCalledWith(false);
    expect(onOpenChangeB).toHaveBeenLastCalledWith(true);

    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(onOpenChangeB).toHaveBeenLastCalledWith(false);
  });

  it("invokes the updated onOpenChange (or none when cleared) if open={false} commits simultaneously", () => {
    const firstOnOpenChange = vi.fn();
    const secondOnOpenChange = vi.fn();

    const renderView = (props: { open?: boolean; onOpenChange?: (open: boolean) => void }) => (
      <TooltipProvider delayDuration={0}>
        <Tooltip delayDuration={0} open={props.open} onOpenChange={props.onOpenChange}>
          <TooltipTrigger asChild>
            <button type="button">Action</button>
          </TooltipTrigger>
          <TooltipContent>Action tip</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );

    const container = render(renderView({ onOpenChange: firstOnOpenChange }));
    const button = container.querySelector<HTMLButtonElement>("button")!;

    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      button.focus();
    });
    expect(firstOnOpenChange).toHaveBeenCalledTimes(1);
    expect(firstOnOpenChange).toHaveBeenLastCalledWith(true);

    render(renderView({ open: false, onOpenChange: secondOnOpenChange }));
    expect(firstOnOpenChange).toHaveBeenCalledTimes(1);
    expect(secondOnOpenChange).toHaveBeenCalledTimes(1);
    expect(secondOnOpenChange).toHaveBeenLastCalledWith(false);

    render(renderView({ onOpenChange: secondOnOpenChange }));
    act(() => {
      button.blur();
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      button.focus();
    });
    expect(secondOnOpenChange).toHaveBeenCalledTimes(2);
    expect(secondOnOpenChange).toHaveBeenLastCalledWith(true);

    render(renderView({ open: false, onOpenChange: undefined }));
    expect(secondOnOpenChange).toHaveBeenCalledTimes(2);
  });

  it("exposes useHasTooltipRegistration without subscribing to TooltipGlobalContext updates", () => {
    let observerRenders = 0;
    const RegistrationObserver = memo(function RegistrationObserver() {
      observerRenders += 1;
      const registered = useHasTooltipRegistration();
      return <span data-testid="reg-status">{String(registered)}</span>;
    });

    const container = render(
      <TooltipProvider delayDuration={0}>
        <Tooltip delayDuration={0}>
          <TooltipTrigger asChild>
            <button type="button" data-testid="other-tip">
              Other
            </button>
          </TooltipTrigger>
          <TooltipContent>Other tooltip</TooltipContent>
        </Tooltip>
        <Tooltip delayDuration={0}>
          <RegistrationObserver />
          <TooltipContent>Row tooltip</TooltipContent>
        </Tooltip>
        <div data-testid="outside-wrap">
          <RegistrationObserver />
        </div>
      </TooltipProvider>,
    );

    const statuses = container.querySelectorAll('[data-testid="reg-status"]');
    expect(statuses[0]?.textContent).toBe("true");
    expect(statuses[1]?.textContent).toBe("false");
    expect(observerRenders).toBe(2);

    const otherBtn = container.querySelector<HTMLButtonElement>('[data-testid="other-tip"]')!;
    act(() => {
      document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
      otherBtn.focus();
    });
    act(() => {
      otherBtn.blur();
    });

    // Opening and closing an unrelated tooltip must not re-render RegistrationObserver.
    expect(observerRenders).toBe(2);
  });
});
