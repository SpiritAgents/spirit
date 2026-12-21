/** @vitest-environment jsdom */

import { act, cleanup, render } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, describe, expect, test } from "vitest";

import { useScrollTopBandOcclusion } from "./scroll-top-band-occlusion.js";
import { useShellDivider } from "./use-shell-divider.js";
import { getWorkspaceToolsShellDividerInsetBounds } from "./workspace-tools-panel-edge.js";

afterEach(() => {
  cleanup();
});

describe("useShellDivider read-then-write rAF batcher and useScrollTopBandOcclusion", () => {
  test("batches all mounted dividers in a single read-then-write rAF pass and skips unchanged writes", () => {
    const shell = document.createElement("div");
    shell.setAttribute("data-workspace-tools-split", "");
    document.body.appendChild(shell);

    let anchorTop = 40;
    let phase: "idle" | "read" | "write" = "idle";
    let readAfterWriteTransitions = 0;
    let shellRectReads = 0;
    let styleWrites = 0;

    const origGetBCR = Element.prototype.getBoundingClientRect;
    const origGetClientRects = Element.prototype.getClientRects;
    const origRO = globalThis.ResizeObserver;
    class NoopRO implements ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = NoopRO;

    Element.prototype.getBoundingClientRect = function (this: Element) {
      if (phase === "write") {
        readAfterWriteTransitions += 1;
      }
      phase = "read";
      if (this === shell) {
        shellRectReads += 1;
        return {
          left: 0,
          top: 0,
          right: 400,
          bottom: 600,
          width: 400,
          height: 600,
          x: 0,
          y: 0,
          toJSON() {},
        } as DOMRect;
      }
      return {
        left: 0,
        top: anchorTop,
        right: 400,
        bottom: anchorTop + 32,
        width: 400,
        height: 32,
        x: 0,
        y: anchorTop,
        toJSON() {},
      } as DOMRect;
    };
    Element.prototype.getClientRects = function () {
      return [
        { left: 0, top: anchorTop, right: 400, bottom: anchorTop + 32 },
      ] as unknown as DOMRectList;
    };

    let rafQueue: FrameRequestCallback[] = [];
    const origRaf = window.requestAnimationFrame;
    const origCaf = window.cancelAnimationFrame;
    window.requestAnimationFrame = (cb) => {
      rafQueue.push(cb);
      return rafQueue.length;
    };
    window.cancelAnimationFrame = () => {};

    function Divider({ index }: { index: number }) {
      const ref = useRef<HTMLDivElement>(null);
      useShellDivider(ref, {
        getShell: () => shell,
        dividerAttr: `data-test-divider-${index}`,
        orientation: "horizontal",
        edge: "bottom",
        getInsetBounds: getWorkspaceToolsShellDividerInsetBounds,
      });
      return <div ref={ref} />;
    }

    try {
      const { unmount } = render(
        <>
          <Divider index={0} />
          <Divider index={1} />
          <Divider index={2} />
          <Divider index={3} />
        </>,
      );

      const dividers = Array.from(shell.querySelectorAll<HTMLElement>("div"));
      expect(dividers).toHaveLength(4);
      for (const divider of dividers) {
        const origStyle = divider.style;
        const trackedStyle = new Proxy(origStyle, {
          set(target, prop, value) {
            styleWrites += 1;
            phase = "write";
            return Reflect.set(target, prop, value);
          },
          get(target, prop) {
            const val = Reflect.get(target, prop);
            return typeof val === "function" ? val.bind(target) : val;
          },
        });
        Object.defineProperty(divider, "style", { value: trackedStyle, configurable: true });
      }

      // Reset counters after initial mount sync
      phase = "idle";
      readAfterWriteTransitions = 0;
      shellRectReads = 0;
      styleWrites = 0;

      // Multiple resize events with identical geometry -> 1 rAF, 0 style writes, 0 read-after-write
      window.dispatchEvent(new Event("resize"));
      window.dispatchEvent(new Event("resize"));
      expect(rafQueue).toHaveLength(1);
      const q1 = rafQueue;
      rafQueue = [];
      for (const cb of q1) cb(0);
      expect(readAfterWriteTransitions).toBe(0);
      expect(styleWrites).toBe(0);
      // 1 cached shell rect read in frameContext + 1 inside cached insetBounds
      expect(shellRectReads).toBeLessThanOrEqual(2);

      // Resize with changed anchorTop -> all reads happen before all writes (0 read-after-write)
      anchorTop = 80;
      phase = "idle";
      readAfterWriteTransitions = 0;
      styleWrites = 0;
      window.dispatchEvent(new Event("resize"));
      const q2 = rafQueue;
      rafQueue = [];
      for (const cb of q2) cb(0);
      expect(readAfterWriteTransitions).toBe(0);
      // Only `top` changed on each of the 4 dividers
      expect(styleWrites).toBe(4);

      unmount();
    } finally {
      window.requestAnimationFrame = origRaf;
      window.cancelAnimationFrame = origCaf;
      Element.prototype.getBoundingClientRect = origGetBCR;
      Element.prototype.getClientRects = origGetClientRects;
      globalThis.ResizeObserver = origRO;
      shell.remove();
    }
  });

  test("useScrollTopBandOcclusion skips re-renders when clipPath is unchanged across window resize", () => {
    const origRO = globalThis.ResizeObserver;
    class NoopRO implements ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = NoopRO;

    let renders = 0;
    let rootHeight = 500;
    const rootEl = document.createElement("div");
    Object.defineProperty(rootEl, "clientWidth", { value: 600, configurable: true });
    Object.defineProperty(rootEl, "clientHeight", {
      get: () => rootHeight,
      configurable: true,
    });
    const bandEl = document.createElement("div");
    Object.defineProperty(bandEl, "offsetHeight", { value: 48, configurable: true });

    function Harness() {
      renders += 1;
      const [root] = useState<HTMLElement>(rootEl);
      const [band] = useState<HTMLElement>(bandEl);
      const { occlusionStyle } = useScrollTopBandOcclusion(root, band, true);
      return <div data-clip={occlusionStyle?.clipPath ?? ""} />;
    }

    try {
      const { container } = render(<Harness />);
      expect(container.firstElementChild?.getAttribute("data-clip")).toBe("inset(48px 0 0 0)");
      renders = 0;

      // Resizing the viewport while clientHeight stays >= bandHeight keeps clipPath identical -> 0 re-renders
      act(() => {
        for (let i = 0; i < 20; i += 1) {
          rootHeight = 500 + i;
          window.dispatchEvent(new Event("resize"));
        }
      });
      expect(renders).toBe(0);

      // Shrinking rootHeight below bandHeight changes clipPath -> updates once
      act(() => {
        rootHeight = 30;
        window.dispatchEvent(new Event("resize"));
      });
      expect(renders).toBe(1);
      expect(container.firstElementChild?.getAttribute("data-clip")).toBe("inset(30px 0 0 0)");
    } finally {
      globalThis.ResizeObserver = origRO;
    }
  });

  test("useScrollTopBandOcclusion clears stale clipPath when re-enabled on a zero-sized root", () => {
    const origRO = globalThis.ResizeObserver;
    class NoopRO implements ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = NoopRO;

    let rootHeight = 500;
    const rootEl = document.createElement("div");
    Object.defineProperty(rootEl, "clientWidth", { value: 600, configurable: true });
    Object.defineProperty(rootEl, "clientHeight", {
      get: () => rootHeight,
      configurable: true,
    });
    const bandEl = document.createElement("div");
    Object.defineProperty(bandEl, "offsetHeight", { value: 48, configurable: true });

    function Harness({ enabled }: { enabled: boolean }) {
      const [root] = useState<HTMLElement>(rootEl);
      const [band] = useState<HTMLElement>(bandEl);
      const { occlusionStyle } = useScrollTopBandOcclusion(root, band, enabled);
      return <div data-clip={occlusionStyle?.clipPath ?? ""} />;
    }

    try {
      const { container, rerender } = render(<Harness enabled={true} />);
      expect(container.firstElementChild?.getAttribute("data-clip")).toBe("inset(48px 0 0 0)");

      rerender(<Harness enabled={false} />);
      expect(container.firstElementChild?.getAttribute("data-clip")).toBe("");

      rootHeight = 0;
      rerender(<Harness enabled={true} />);
      expect(container.firstElementChild?.getAttribute("data-clip")).toBe("");
    } finally {
      globalThis.ResizeObserver = origRO;
    }
  });
});
