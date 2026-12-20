/** @vitest-environment jsdom */

import { act, useState, type MouseEvent } from "react";
import { expect, it, vi } from "vitest";

import {
  AnimatedCollapse,
  AnimatedCollapseContent,
  AnimatedCollapseTrigger,
} from "./animated-collapse.js";
import { render } from "./test/render.js";

it("lets the caller cancel a collapse trigger click without blocking later toggles", () => {
  const onClick = vi.fn().mockImplementationOnce((event: MouseEvent) => event.preventDefault());
  const onOpenChange = vi.fn();
  const container = render(
    <AnimatedCollapse defaultOpen={false} onOpenChange={onOpenChange}>
      <AnimatedCollapseTrigger onClick={onClick}>Details</AnimatedCollapseTrigger>
      <AnimatedCollapseContent>Body</AnimatedCollapseContent>
    </AnimatedCollapse>,
  );

  const trigger = container.querySelector("button")!;
  act(() => trigger.click());
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");

  act(() => trigger.click());
  expect(onClick).toHaveBeenCalledTimes(2);
  expect(onOpenChange).toHaveBeenCalledWith(true);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
});

it("tracks dynamic expand/collapse height via ResizeObserver without recreating RO or writing height while settled", () => {
  let currentScrollHeight = 80;
  const origScrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollHeight");
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get() {
      return currentScrollHeight;
    },
  });

  const resizeCallbacks: ResizeObserverCallback[] = [];
  let roConstructs = 0;
  let roDisconnects = 0;
  const OrigRO = globalThis.ResizeObserver;
  class StubResizeObserver {
    constructor(cb: ResizeObserverCallback) {
      roConstructs += 1;
      resizeCallbacks.push(cb);
    }
    observe() {}
    unobserve() {}
    disconnect() {
      roDisconnects += 1;
    }
  }
  globalThis.ResizeObserver = StubResizeObserver as unknown as typeof ResizeObserver;

  try {
    let setTick!: (n: number) => void;
    let setOpen!: (open: boolean) => void;
    function Harness() {
      const [open, _setOpen] = useState(false);
      const [tick, _setTick] = useState(0);
      setOpen = _setOpen;
      setTick = _setTick;
      return (
        <AnimatedCollapse open={open}>
          <AnimatedCollapseTrigger>Toggle</AnimatedCollapseTrigger>
          <AnimatedCollapseContent>
            <div>Tick {tick}</div>
          </AnimatedCollapseContent>
        </AnimatedCollapse>
      );
    }

    const container = render(<Harness />);
    expect(roConstructs).toBe(0);

    // Expanding measures height and attaches one ResizeObserver.
    act(() => setOpen(true));
    const content = container.querySelector<HTMLElement>(
      '[data-slot="animated-collapse-content"]',
    )!;
    expect(content.style.getPropertyValue("--spirit-collapsible-content-height")).toBe("80px");
    expect(roConstructs).toBe(1);

    // Parent re-renders during expand do not recreate ResizeObserver.
    act(() => setTick(1));
    act(() => setTick(2));
    expect(roConstructs).toBe(1);
    expect(roDisconnects).toBe(0);

    // Dynamic content growth during expand updates height via ResizeObserver.
    currentScrollHeight = 140;
    act(() => {
      resizeCallbacks.at(-1)?.([], {} as ResizeObserver);
    });
    expect(content.style.getPropertyValue("--spirit-collapsible-content-height")).toBe("140px");

    // Once expand settles, ResizeObserver disconnects and parent renders perform zero RO/var writes.
    act(() => {
      const eventName = "AnimationEvent" in window ? "animationend" : "webkitAnimationEnd";
      content.dispatchEvent(new Event(eventName, { bubbles: true }));
    });
    expect(roDisconnects).toBe(1);

    currentScrollHeight = 200;
    act(() => setTick(3));
    act(() => setTick(4));
    expect(roConstructs).toBe(1);
    expect(content.style.getPropertyValue("--spirit-collapsible-content-height")).toBe("140px");

    // Collapsing from settled open synchronously refreshes height before paint.
    act(() => setOpen(false));
    expect(roConstructs).toBe(2);
    expect(content.style.getPropertyValue("--spirit-collapsible-content-height")).toBe("200px");
  } finally {
    globalThis.ResizeObserver = OrigRO;
    if (origScrollHeight) {
      Object.defineProperty(HTMLElement.prototype, "scrollHeight", origScrollHeight);
    }
  }
});
