/** @vitest-environment jsdom */

import { act, createRef, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { Skeleton } from "./skeleton.js";

const originalMatchMedia = window.matchMedia;
const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;

let nextFrameId = 1;
let scheduledFrames = new Map<number, FrameRequestCallback>();

function flushAnimationFrame(ts: number): void {
  const entries = [...scheduledFrames.entries()];
  scheduledFrames.clear();
  for (const [, callback] of entries) {
    callback(ts);
  }
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("Skeleton ref merging and sweep registration", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    nextFrameId = 1;
    scheduledFrames = new Map();
    document.documentElement.className = "";
    document.documentElement.removeAttribute("data-spirit-reduce-motion");

    globalThis.requestAnimationFrame = vi.fn((callback: FrameRequestCallback) => {
      const id = nextFrameId++;
      scheduledFrames.set(id, callback);
      return id;
    });
    globalThis.cancelAnimationFrame = vi.fn((id: number) => {
      scheduledFrames.delete(id);
    });
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
    window.matchMedia = originalMatchMedia;
    globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
  });

  it("registers the sweep animation target even when the caller forwards a ref object", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    const callerRef = createRef<HTMLDivElement>();

    act(() => {
      root?.render(
        <StrictMode>
          <Skeleton ref={callerRef} className="h-4 w-24" />
        </StrictMode>,
      );
    });

    const el = callerRef.current;
    expect(el).not.toBeNull();
    expect(el?.getAttribute("data-slot")).toBe("skeleton");

    vi.spyOn(el!, "getBoundingClientRect").mockReturnValue({
      x: 10,
      y: 0,
      top: 0,
      bottom: 16,
      left: 10,
      right: 110,
      width: 100,
      height: 16,
      toJSON: () => ({}),
    });

    expect(scheduledFrames.size).toBe(1);
    flushAnimationFrame(16);
    expect(Number.parseFloat(el!.style.getPropertyValue("--skeleton-shimmer-band"))).toBeCloseTo(
      55,
    );

    act(() => {
      root?.unmount();
    });
    root = null;
    expect(callerRef.current).toBeNull();
    expect(scheduledFrames.size).toBe(0);
  });

  it("forwards callback refs and still registers and unregisters the sweep target", () => {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    const seenNodes: Array<HTMLDivElement | null> = [];
    const callbackRef = vi.fn((node: HTMLDivElement | null) => {
      seenNodes.push(node);
    });

    act(() => {
      root?.render(<Skeleton ref={callbackRef} />);
    });

    const el = seenNodes[seenNodes.length - 1];
    expect(el).toBeInstanceOf(HTMLDivElement);
    expect(scheduledFrames.size).toBe(1);

    act(() => {
      root?.unmount();
    });
    root = null;
    expect(seenNodes[seenNodes.length - 1]).toBeNull();
    expect(scheduledFrames.size).toBe(0);
  });

  it("exposes Skeleton as a forwardRef component with displayName for React 18+ compatibility", () => {
    expect(Skeleton.displayName).toBe("Skeleton");
    expect(typeof Skeleton).toBe("object");
  });
});
