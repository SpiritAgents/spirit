/** @vitest-environment jsdom */

import { act } from "react";
import { describe, expect, it, vi } from "vitest";

import { render } from "../test/render.js";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "../tooltip.js";

describe("useGlobalTooltipSwitch hit-test gating", () => {
  it("avoids elementFromPoint on pointermove/pointerover and unrelated scrolls, while hit-testing scrolls inside active zones", () => {
    vi.useFakeTimers();
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const flushRaf = () => {
      act(() => {
        while (rafCallbacks.length > 0) {
          rafCallbacks.shift()!(16);
        }
      });
    };

    let hitElement: Element | null = null;
    const origEfp = document.elementFromPoint;
    const efpSpy = vi.fn(() => hitElement);
    document.elementFromPoint = efpSpy;

    try {
      const container = render(
        <TooltipProvider delayDuration={200}>
          <div data-testid="sidebar-scroll">
            <Tooltip delayDuration={200}>
              <Tooltip.Zone data-testid="zone">
                <TooltipTrigger asChild>
                  <button type="button" data-testid="btn-a">
                    Alpha
                  </button>
                </TooltipTrigger>
              </Tooltip.Zone>
              <TooltipContent>Alpha tip</TooltipContent>
            </Tooltip>
          </div>
          <div data-testid="conversation-scroll">
            <p data-testid="msg">Plain chat paragraph</p>
          </div>
        </TooltipProvider>,
      );

      const sidebarScroll = container.querySelector<HTMLElement>('[data-testid="sidebar-scroll"]')!;
      const convScroll = container.querySelector<HTMLElement>(
        '[data-testid="conversation-scroll"]',
      )!;
      const msg = container.querySelector<HTMLElement>('[data-testid="msg"]')!;
      const btnA = container.querySelector<HTMLButtonElement>('[data-testid="btn-a"]')!;

      flushRaf();
      efpSpy.mockClear();
      rafSpy.mockClear();

      // Moving over non-tooltip text and scrolling unrelated container must not call elementFromPoint or rAF.
      act(() => {
        for (let i = 0; i < 20; i += 1) {
          msg.dispatchEvent(
            new PointerEvent("pointermove", {
              bubbles: true,
              clientX: 200 + i,
              clientY: 200,
              pointerType: "mouse",
            }),
          );
        }
        convScroll.dispatchEvent(
          new WheelEvent("wheel", { bubbles: true, clientX: 210, clientY: 200, deltaY: 30 }),
        );
        convScroll.dispatchEvent(new Event("scroll", { bubbles: false }));
      });
      flushRaf();
      expect(efpSpy).toHaveBeenCalledTimes(0);
      expect(rafSpy).toHaveBeenCalledTimes(0);

      // Moving onto a trigger uses event.target ancestor lookup without calling elementFromPoint.
      hitElement = btnA;
      act(() => {
        btnA.dispatchEvent(
          new PointerEvent("pointerover", {
            bubbles: true,
            clientX: 20,
            clientY: 20,
            pointerType: "mouse",
          }),
        );
        btnA.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: 21,
            clientY: 20,
            pointerType: "mouse",
          }),
        );
      });
      flushRaf();
      expect(efpSpy).toHaveBeenCalledTimes(0);

      // Open-delay timer fires -> single elementFromPoint confirmation opens tooltip.
      act(() => {
        vi.advanceTimersByTime(220);
      });
      flushRaf();
      expect(efpSpy).toHaveBeenCalledTimes(1);
      expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe("Alpha tip");

      // Background scroll in unrelated conversation pane does not trigger hit-testing.
      efpSpy.mockClear();
      act(() => {
        convScroll.dispatchEvent(new Event("scroll", { bubbles: false }));
      });
      flushRaf();
      expect(efpSpy).toHaveBeenCalledTimes(0);

      // Scrolling the sidebar container that holds the hovered trigger DOES hit-test.
      act(() => {
        sidebarScroll.dispatchEvent(new Event("scroll", { bubbles: false }));
      });
      flushRaf();
      expect(efpSpy).toHaveBeenCalledTimes(1);

      // Moving pointer off the trigger closes after close delay without elementFromPoint.
      efpSpy.mockClear();
      hitElement = msg;
      act(() => {
        msg.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: 300,
            clientY: 300,
            pointerType: "mouse",
          }),
        );
      });
      flushRaf();
      expect(efpSpy).toHaveBeenCalledTimes(0);
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
    } finally {
      document.elementFromPoint = origEfp;
    }
  });

  it("keeps hoverable tooltip open over pointer-events-auto layers via bounding rects without calling elementFromPoint, and reconciles when a zone mounts around the pointer", () => {
    vi.useFakeTimers();
    const rafCallbacks: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

    const flushRaf = () => {
      act(() => {
        while (rafCallbacks.length > 0) {
          rafCallbacks.shift()!(16);
        }
      });
    };

    let hitElement: Element | null = null;
    const origEfp = document.elementFromPoint;
    const efpSpy = vi.fn(() => hitElement);
    document.elementFromPoint = efpSpy;

    try {
      const view = (showDynamicTooltip: boolean) => (
        <TooltipProvider delayDuration={0}>
          <div data-testid="underneath-auto-layer">Underneath pointer-events-auto layer</div>
          <Tooltip delayDuration={0}>
            <TooltipTrigger asChild>
              <button type="button" data-testid="btn-open">
                Open Tip
              </button>
            </TooltipTrigger>
            <TooltipContent>Hoverable detail</TooltipContent>
          </Tooltip>
          <div data-testid="dynamic-host">
            {showDynamicTooltip ? (
              <Tooltip delayDuration={0}>
                <Tooltip.Zone data-testid="dynamic-zone">
                  <TooltipTrigger asChild>
                    <button type="button" data-testid="dynamic-btn">
                      Dynamic
                    </button>
                  </TooltipTrigger>
                </Tooltip.Zone>
                <TooltipContent>Dynamic tip</TooltipContent>
              </Tooltip>
            ) : (
              <span data-testid="placeholder">Placeholder</span>
            )}
          </div>
        </TooltipProvider>
      );

      const container = render(view(false));
      const underneath = container.querySelector<HTMLElement>(
        '[data-testid="underneath-auto-layer"]',
      )!;
      const btnOpen = container.querySelector<HTMLButtonElement>('[data-testid="btn-open"]')!;

      flushRaf();
      hitElement = btnOpen;
      act(() => {
        btnOpen.dispatchEvent(
          new PointerEvent("pointerover", {
            bubbles: true,
            clientX: 20,
            clientY: 20,
            pointerType: "mouse",
          }),
        );
      });
      flushRaf();

      const tooltip = document.body.querySelector<HTMLElement>('[role="tooltip"]')!;
      expect(tooltip).not.toBeNull();
      // Mock tooltip bounding box covering (100..220, 50..150).
      vi.spyOn(tooltip, "getBoundingClientRect").mockReturnValue({
        left: 100,
        right: 220,
        top: 50,
        bottom: 150,
        width: 120,
        height: 100,
        x: 100,
        y: 50,
        toJSON: () => ({}),
      });

      // Simulate a nested popup making the tooltip pointer-events:none while an underlying
      // pointer-events:auto element receives pointermove at coordinates inside tooltip rect.
      efpSpy.mockClear();
      act(() => {
        underneath.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: 150,
            clientY: 100,
            pointerType: "mouse",
          }),
        );
      });
      flushRaf();
      expect(efpSpy).toHaveBeenCalledTimes(0);

      act(() => {
        vi.advanceTimersByTime(300);
      });
      expect(document.body.querySelector('[role="tooltip"]')).not.toBeNull();

      // Now move outside tooltip rect so it closes.
      act(() => {
        underneath.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: 400,
            clientY: 400,
            pointerType: "mouse",
          }),
        );
      });
      flushRaf();
      act(() => {
        vi.advanceTimersByTime(200);
      });
      expect(document.body.querySelector('[role="tooltip"]')).toBeNull();

      // Mount a new tooltip zone containing the current pointer target -> registerTriggerZone
      // refreshes pointerZoneRef and schedules hit-test reconciliation despite bottom-up ref order.
      const host = container.querySelector<HTMLElement>('[data-testid="dynamic-host"]')!;
      act(() => {
        host.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: 50,
            clientY: 50,
            pointerType: "mouse",
          }),
        );
      });
      flushRaf();
      efpSpy.mockClear();
      // Move pointer onto a child inside dynamic-zone after mount via wrapper target:
      render(view(true));
      const dynamicBtn = container.querySelector<HTMLButtonElement>('[data-testid="dynamic-btn"]')!;
      const dynamicZone = container.querySelector<HTMLElement>('[data-testid="dynamic-zone"]')!;
      hitElement = dynamicBtn;
      act(() => {
        dynamicZone.dispatchEvent(
          new PointerEvent("pointermove", {
            bubbles: true,
            clientX: 55,
            clientY: 55,
            pointerType: "mouse",
          }),
        );
      });
      flushRaf();
      // Scroll inside dynamicZone triggers hit-test and opens dynamicBtn tooltip.
      act(() => {
        dynamicZone.dispatchEvent(new Event("scroll", { bubbles: false }));
      });
      flushRaf();
      expect(efpSpy).toHaveBeenCalledTimes(1);
      expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe("Dynamic tip");
    } finally {
      document.elementFromPoint = origEfp;
    }
  });
});
