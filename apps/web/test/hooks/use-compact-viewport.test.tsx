/** @vitest-environment jsdom */

import "../components/setup";

import { act, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import { useCompactViewport, useViewportWidth } from "@/hooks/useCompactViewport";

function createControllableMatchMedia(initialMatches: boolean) {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  let matches = initialMatches;

  const mql = {
    media: "(max-width: 767.98px)",
    get matches() {
      return matches;
    },
    onchange: null,
    addEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === "function") {
        listeners.add(listener as (event: MediaQueryListEvent) => void);
      }
    },
    removeEventListener: (_type: string, listener: EventListenerOrEventListenerObject) => {
      if (typeof listener === "function") {
        listeners.delete(listener as (event: MediaQueryListEvent) => void);
      }
    },
    addListener() {},
    removeListener() {},
    dispatchEvent: () => true,
  } as unknown as MediaQueryList;

  const setMatches = (next: boolean) => {
    matches = next;
    const event = { matches: next, media: mql.media } as MediaQueryListEvent;
    for (const listener of listeners) {
      listener(event);
    }
  };

  return { mql, setMatches, listenerCount: () => listeners.size };
}

describe("useCompactViewport and useViewportWidth", () => {
  const originalMatchMedia = window.matchMedia;
  const originalRaf = window.requestAnimationFrame;
  const originalCancelRaf = window.cancelAnimationFrame;

  beforeEach(() => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 1200,
    });
  });

  afterEach(() => {
    window.matchMedia = originalMatchMedia;
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 1200,
    });
  });

  test("useCompactViewport triggers 0 re-renders on non-crossing resize events and transitions cleanly on matchMedia change", () => {
    const controller = createControllableMatchMedia(false);
    window.matchMedia = () => controller.mql;

    let rerenders = 0;
    let latestCompact = false;

    function Probe() {
      const compact = useCompactViewport();
      const mounted = useRef(false);
      if (mounted.current) {
        rerenders += 1;
      } else {
        mounted.current = true;
      }
      latestCompact = compact;
      return <span>{String(compact)}</span>;
    }

    const { unmount } = render(<Probe />);
    expect(latestCompact).toBe(false);
    expect(controller.listenerCount()).toBe(1);

    // 50 resize pixels staying above 768px must produce 0 re-renders.
    for (let i = 1; i <= 50; i += 1) {
      act(() => {
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          writable: true,
          value: 1200 - i * 7,
        });
        window.dispatchEvent(new Event("resize"));
      });
    }
    expect(rerenders).toBe(0);
    expect(latestCompact).toBe(false);

    // Crossing via matchMedia change event updates compact state in 1 render (even without innerWidth change).
    act(() => {
      controller.setMatches(true);
    });
    expect(latestCompact).toBe(true);
    expect(rerenders).toBe(1);

    act(() => {
      controller.setMatches(false);
    });
    expect(latestCompact).toBe(false);
    expect(rerenders).toBe(2);

    // Subsequent resize events with integer innerWidth < 768 (e.g. fractional page zoom at 767.2px)
    // must not clobber the authoritative live matchMedia state.
    act(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: 767,
      });
      window.dispatchEvent(new Event("resize"));
    });
    expect(latestCompact).toBe(false);
    expect(rerenders).toBe(2);

    unmount();
    expect(controller.listenerCount()).toBe(0);
  });

  test("useViewportWidth rAF-coalesces non-crossing resizes, cancels on unmount, and flushes immediately across breakpoint", () => {
    const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
    let nextRafId = 1;
    let cancelledIds: number[] = [];

    window.requestAnimationFrame = (cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    };
    window.cancelAnimationFrame = (id: number) => {
      cancelledIds.push(id);
      const idx = rafQueue.findIndex((item) => item.id === id);
      if (idx >= 0) {
        rafQueue.splice(idx, 1);
      }
    };

    const flushRaf = () => {
      for (const item of rafQueue.splice(0, rafQueue.length)) {
        item.cb(performance.now());
      }
    };

    let rerenders = 0;
    let latestWidth = 0;

    function Probe() {
      const width = useViewportWidth();
      const mounted = useRef(false);
      if (mounted.current) {
        rerenders += 1;
      } else {
        mounted.current = true;
      }
      latestWidth = width;
      return <span>{width}</span>;
    }

    const { unmount } = render(<Probe />);
    expect(latestWidth).toBe(1200);

    // 20 non-crossing resize events in a single frame coalesce to 1 pending rAF and 1 render.
    for (let i = 1; i <= 20; i += 1) {
      act(() => {
        Object.defineProperty(window, "innerWidth", {
          configurable: true,
          writable: true,
          value: 1200 - i * 10,
        });
        window.dispatchEvent(new Event("resize"));
      });
    }
    expect(rafQueue.length).toBe(1);
    expect(rerenders).toBe(0);

    act(() => {
      flushRaf();
    });
    expect(rerenders).toBe(1);
    expect(latestWidth).toBe(1000);

    // Crossing below the compact breakpoint flushes synchronously without waiting for rAF.
    act(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: 640,
      });
      window.dispatchEvent(new Event("resize"));
    });
    expect(rerenders).toBe(2);
    expect(latestWidth).toBe(640);

    // Pending rAF on unmount is cleanly cancelled.
    act(() => {
      Object.defineProperty(window, "innerWidth", {
        configurable: true,
        writable: true,
        value: 600,
      });
      window.dispatchEvent(new Event("resize"));
    });
    expect(rafQueue.length).toBe(1);
    unmount();
    expect(cancelledIds.length).toBe(1);
    expect(rafQueue.length).toBe(0);
  });
});
