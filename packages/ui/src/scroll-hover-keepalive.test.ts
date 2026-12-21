/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { observeScrollHoverKeepalive } from "./scroll-hover-keepalive.js";

describe("observeScrollHoverKeepalive", () => {
  let rafCallbacks: FrameRequestCallback[];
  let rafSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    rafCallbacks = [];
    rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    if (!globalThis.PointerEvent) {
      vi.stubGlobal("PointerEvent", MouseEvent);
    }
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query.includes("hover: hover") && query.includes("pointer: fine"),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("skips programmatic scrolls and off-container scrolls without forcing body.offsetHeight reflows", () => {
    let offsetHeightReads = 0;
    const origDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
    Object.defineProperty(document.body, "offsetHeight", {
      configurable: true,
      get() {
        offsetHeightReads += 1;
        return 800;
      },
    });

    const stop = observeScrollHoverKeepalive(document);
    try {
      const listA = document.createElement("div");
      const itemA = document.createElement("div");
      listA.appendChild(itemA);
      const listB = document.createElement("div");
      const itemB = document.createElement("div");
      listB.appendChild(itemB);
      document.body.append(listA, listB);

      // Programmatic scroll before any user gesture -> zero rAFs, zero reflows.
      listA.dispatchEvent(new Event("scroll", { bubbles: false }));
      expect(rafSpy).toHaveBeenCalledTimes(0);
      expect(offsetHeightReads).toBe(0);

      // Pointer moves over listB, then programmatic scroll fires on listA -> skipped.
      itemB.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
      listA.dispatchEvent(new Event("scroll", { bubbles: false }));
      expect(rafSpy).toHaveBeenCalledTimes(0);

      // User wheel over listB, then scroll fires on listA (different pane) -> skipped.
      itemB.dispatchEvent(new WheelEvent("wheel", { bubbles: true, deltaY: 24 }));
      listA.dispatchEvent(new Event("scroll", { bubbles: false }));
      expect(rafSpy).toHaveBeenCalledTimes(0);

      // User wheel + scroll on listB (pointer's container) -> schedules rAF and toggles width
      // without touching document.body.offsetHeight.
      listB.dispatchEvent(new Event("scroll", { bubbles: false }));
      expect(rafSpy).toHaveBeenCalledTimes(1);
      rafCallbacks.shift()!(16);

      const keepaliveNode = document.body.querySelector<HTMLElement>(
        "[data-scroll-hover-keepalive]",
      )!;
      expect(keepaliveNode).not.toBeNull();
      expect(keepaliveNode.style.width).toBe("0.5px");
      expect(offsetHeightReads).toBe(0);

      // Even if the initially hovered virtualized row unmounts mid-scroll, listB keeps tracking.
      itemB.remove();
      listB.dispatchEvent(new Event("scroll", { bubbles: false }));
      expect(rafSpy).toHaveBeenCalledTimes(2);
      rafCallbacks.shift()!(32);
      expect(keepaliveNode.style.width).toBe("1px");
      expect(offsetHeightReads).toBe(0);
    } finally {
      stop();
      if (origDesc) {
        Object.defineProperty(document.body, "offsetHeight", origDesc);
      } else {
        delete (document.body as { offsetHeight?: number }).offsetHeight;
      }
    }
  });

  it("does nothing on touch-primary devices and removes the keepalive node on dispose", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));

    const stopTouch = observeScrollHoverKeepalive(document);
    expect(document.body.querySelector("[data-scroll-hover-keepalive]")).toBeNull();
    stopTouch();
  });

  it("continues keepalive past 350ms for smooth scrolls / momentum flings and scrollbar track clicks, and stops after scrollend", () => {
    vi.useFakeTimers();
    const stop = observeScrollHoverKeepalive(document);
    try {
      const scroller = document.createElement("div");
      const row = document.createElement("div");
      scroller.appendChild(row);
      const sendButton = document.createElement("button");
      document.body.append(scroller, sendButton);

      // Keyboard smooth scroll (PageDown) lasting 600ms with frames every 80ms stays active past 350ms.
      row.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", bubbles: true }));
      for (let t = 0; t <= 560; t += 80) {
        scroller.dispatchEvent(new Event("scroll", { bubbles: false }));
        while (rafCallbacks.length > 0) {
          rafCallbacks.shift()!(t);
        }
        vi.advanceTimersByTime(80);
      }
      expect(rafSpy).toHaveBeenCalledTimes(8);

      // scrollend clears active continuous gesture -> subsequent programmatic scroll is skipped.
      scroller.dispatchEvent(new Event("scrollend", { bubbles: false }));
      scroller.dispatchEvent(new Event("scroll", { bubbles: false }));
      expect(rafSpy).toHaveBeenCalledTimes(8);

      // Scrollbar track click (pointerdown + pointerup on scroller) authenticates smooth scroll.
      scroller.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
      );
      scroller.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }),
      );
      scroller.dispatchEvent(new Event("scroll", { bubbles: false }));
      expect(rafSpy).toHaveBeenCalledTimes(9);
      while (rafCallbacks.length > 0) {
        rafCallbacks.shift()!(700);
      }

      // Clicking an external button does NOT authenticate programmatic scroll in another container.
      sendButton.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" }),
      );
      sendButton.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" }),
      );
      scroller.dispatchEvent(new Event("scroll", { bubbles: false }));
      expect(rafSpy).toHaveBeenCalledTimes(9);
    } finally {
      stop();
      vi.useRealTimers();
    }
  });
});
