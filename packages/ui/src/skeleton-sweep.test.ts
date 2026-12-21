/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { registerSkeletonSweepTarget } from "./skeleton-sweep.js";

const originalMatchMedia = window.matchMedia;
const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;

let nextFrameId = 1;
let scheduledFrames = new Map<number, FrameRequestCallback>();
let mediaMatches = false;
let mediaListeners = new Set<() => void>();
let cleanups: Array<() => void> = [];

function flushAnimationFrame(ts: number): void {
  const entries = [...scheduledFrames.entries()];
  scheduledFrames.clear();
  for (const [, callback] of entries) {
    callback(ts);
  }
}

function createTarget(rect: { left: number; right: number; width: number; height: number }) {
  const el = document.createElement("div");
  document.body.appendChild(el);
  vi.spyOn(el, "getBoundingClientRect").mockReturnValue({
    x: rect.left,
    y: 0,
    top: 0,
    bottom: rect.height,
    left: rect.left,
    right: rect.right,
    width: rect.width,
    height: rect.height,
    toJSON: () => ({}),
  });
  return el;
}

beforeEach(() => {
  nextFrameId = 1;
  scheduledFrames = new Map();
  mediaMatches = false;
  mediaListeners = new Set();
  cleanups = [];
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
    get matches() {
      return mediaMatches;
    },
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: (_event: string, listener: () => void) => {
      mediaListeners.add(listener);
    },
    removeEventListener: (_event: string, listener: () => void) => {
      mediaListeners.delete(listener);
    },
    dispatchEvent: vi.fn(),
  }));
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    cleanup();
  }
  document.body.innerHTML = "";
  document.documentElement.className = "";
  document.documentElement.removeAttribute("data-spirit-reduce-motion");
  window.matchMedia = originalMatchMedia;
  globalThis.requestAnimationFrame = originalRequestAnimationFrame;
  globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
});

describe("skeleton-sweep", () => {
  it("batches all getBoundingClientRect reads before any style writes on each frame", () => {
    const events: string[] = [];
    const elA = createTarget({ left: 10, right: 110, width: 100, height: 16 });
    const elB = createTarget({ left: 120, right: 210, width: 90, height: 16 });

    vi.spyOn(elA, "getBoundingClientRect").mockImplementation(() => {
      events.push("read:a");
      return {
        x: 10,
        y: 0,
        top: 0,
        bottom: 16,
        left: 10,
        right: 110,
        width: 100,
        height: 16,
        toJSON: () => ({}),
      };
    });
    vi.spyOn(elB, "getBoundingClientRect").mockImplementation(() => {
      events.push("read:b");
      return {
        x: 120,
        y: 0,
        top: 0,
        bottom: 16,
        left: 120,
        right: 210,
        width: 90,
        height: 16,
        toJSON: () => ({}),
      };
    });

    const originalSetA = elA.style.setProperty.bind(elA.style);
    const originalSetB = elB.style.setProperty.bind(elB.style);
    vi.spyOn(elA.style, "setProperty").mockImplementation((prop, value, priority) => {
      events.push(`write:a:${prop}`);
      originalSetA(prop, value, priority);
    });
    vi.spyOn(elB.style, "setProperty").mockImplementation((prop, value, priority) => {
      events.push(`write:b:${prop}`);
      originalSetB(prop, value, priority);
    });

    cleanups.push(registerSkeletonSweepTarget(elA));
    cleanups.push(registerSkeletonSweepTarget(elB));

    flushAnimationFrame(16);

    expect(events).toEqual([
      "read:a",
      "read:b",
      "write:a:--skeleton-shimmer-band",
      "write:a:--skeleton-shimmer-from-x",
      "write:a:--skeleton-shimmer-to-x",
      "write:a:--skeleton-shimmer-delay",
      "write:b:--skeleton-shimmer-band",
      "write:b:--skeleton-shimmer-from-x",
      "write:b:--skeleton-shimmer-to-x",
      "write:b:--skeleton-shimmer-delay",
    ]);
    expect(Number.parseFloat(elA.style.getPropertyValue("--skeleton-shimmer-band"))).toBeCloseTo(
      110,
    );
    expect(Number.parseFloat(elB.style.getPropertyValue("--skeleton-shimmer-band"))).toBeCloseTo(
      110,
    );
    expect(Number.parseFloat(elA.style.getPropertyValue("--skeleton-shimmer-from-x"))).toBeCloseTo(
      -110,
    );
    expect(Number.parseFloat(elA.style.getPropertyValue("--skeleton-shimmer-to-x"))).toBeCloseTo(
      200,
    );
    expect(Number.parseFloat(elB.style.getPropertyValue("--skeleton-shimmer-from-x"))).toBeCloseTo(
      -220,
    );
    expect(Number.parseFloat(elB.style.getPropertyValue("--skeleton-shimmer-to-x"))).toBeCloseTo(
      90,
    );
    // Compositor-driven CSS animation schedules no further rAF loop once measured.
    expect(scheduledFrames.size).toBe(0);
  });

  it("stops and resumes the sweep when html.spirit-reduce-motion toggles dynamically", async () => {
    document.documentElement.classList.add("spirit-reduce-motion");
    const el = createTarget({ left: 0, right: 200, width: 200, height: 16 });
    cleanups.push(registerSkeletonSweepTarget(el));

    expect(scheduledFrames.size).toBe(0);

    document.documentElement.classList.remove("spirit-reduce-motion");
    await Promise.resolve();
    expect(scheduledFrames.size).toBe(1);

    flushAnimationFrame(16);
    expect(Number.parseFloat(el.style.getPropertyValue("--skeleton-shimmer-band"))).toBeCloseTo(
      110,
    );
    expect(scheduledFrames.size).toBe(0);

    document.documentElement.classList.add("spirit-reduce-motion");
    await Promise.resolve();
    expect(scheduledFrames.size).toBe(0);
    expect(el.style.getPropertyValue("--skeleton-shimmer-band")).toBe("");
    expect(el.style.getPropertyValue("--skeleton-shimmer-from-x")).toBe("");
    expect(el.style.getPropertyValue("--skeleton-shimmer-to-x")).toBe("");
    expect(el.style.getPropertyValue("--skeleton-shimmer-delay")).toBe("");
  });

  it("respects prefers-reduced-motion fallback, media query changes, explicit off override, and listener cleanup", async () => {
    mediaMatches = true;
    const el = createTarget({ left: 0, right: 100, width: 100, height: 12 });
    const unregister = registerSkeletonSweepTarget(el);
    cleanups.push(unregister);

    expect(scheduledFrames.size).toBe(0);
    expect(mediaListeners.size).toBe(1);

    // Explicit host override ("off") allows motion even when OS prefers reduced motion.
    document.documentElement.setAttribute("data-spirit-reduce-motion", "off");
    await Promise.resolve();
    expect(scheduledFrames.size).toBe(1);

    document.documentElement.removeAttribute("data-spirit-reduce-motion");
    await Promise.resolve();
    expect(scheduledFrames.size).toBe(0);

    mediaMatches = false;
    for (const listener of mediaListeners) {
      listener();
    }
    expect(scheduledFrames.size).toBe(1);

    unregister();
    cleanups.pop();
    expect(scheduledFrames.size).toBe(0);
    expect(mediaListeners.size).toBe(0);
  });

  it("skips hidden zero-sized targets without writing shimmer custom properties", () => {
    const visible = createTarget({ left: 20, right: 120, width: 100, height: 16 });
    const hidden = createTarget({ left: 0, right: 0, width: 0, height: 0 });

    cleanups.push(registerSkeletonSweepTarget(visible));
    cleanups.push(registerSkeletonSweepTarget(hidden));

    flushAnimationFrame(16);

    expect(
      Number.parseFloat(visible.style.getPropertyValue("--skeleton-shimmer-band")),
    ).toBeCloseTo(55);
    expect(hidden.style.getPropertyValue("--skeleton-shimmer-band")).toBe("");
    expect(hidden.style.getPropertyValue("--skeleton-shimmer-from-x")).toBe("");
    expect(hidden.style.getPropertyValue("--skeleton-shimmer-to-x")).toBe("");
  });

  it("preserves existing animation delay when another skeleton mounts later so animations stay phase-locked", () => {
    const first = createTarget({ left: 0, right: 100, width: 100, height: 16 });
    cleanups.push(registerSkeletonSweepTarget(first));
    flushAnimationFrame(100);
    expect(first.style.getPropertyValue("--skeleton-shimmer-delay")).toBe("0s");

    const second = createTarget({ left: 100, right: 200, width: 100, height: 16 });
    cleanups.push(registerSkeletonSweepTarget(second));
    flushAnimationFrame(700);
    // First target keeps its original 0s delay; second target joins at -0.6s phase offset.
    expect(first.style.getPropertyValue("--skeleton-shimmer-delay")).toBe("0s");
    expect(second.style.getPropertyValue("--skeleton-shimmer-delay")).toBe("-0.6000s");
  });
});
