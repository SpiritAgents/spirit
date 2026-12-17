/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  REDUCE_MOTION_ATTR,
  applyReduceMotionToDocument,
  prefersReducedMotion,
} from "@/lib/reduce-motion";

const originalMatchMedia = window.matchMedia;
let systemReducedMotion = false;

beforeEach(() => {
  systemReducedMotion = false;
  document.documentElement.className = "";
  document.documentElement.removeAttribute(REDUCE_MOTION_ATTR);
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    get matches() {
      return systemReducedMotion;
    },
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
  document.documentElement.className = "";
  document.documentElement.removeAttribute(REDUCE_MOTION_ATTR);
  window.matchMedia = originalMatchMedia;
});

describe("applyReduceMotionToDocument", () => {
  it("honors explicit motion preferences and tracks the system setting", () => {
    systemReducedMotion = true;

    applyReduceMotionToDocument("off");
    expect(document.documentElement.getAttribute(REDUCE_MOTION_ATTR)).toBe("off");
    expect(prefersReducedMotion()).toBe(false);

    applyReduceMotionToDocument("system");
    expect(document.documentElement.getAttribute(REDUCE_MOTION_ATTR)).toBe("system");
    expect(prefersReducedMotion()).toBe(true);

    systemReducedMotion = false;
    applyReduceMotionToDocument("on");
    expect(document.documentElement.getAttribute(REDUCE_MOTION_ATTR)).toBe("on");
    expect(prefersReducedMotion()).toBe(true);

    applyReduceMotionToDocument("system");
    expect(document.documentElement.getAttribute(REDUCE_MOTION_ATTR)).toBe("system");
    expect(prefersReducedMotion()).toBe(false);
  });
});
