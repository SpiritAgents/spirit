import assert from "node:assert/strict";
import test from "node:test";

import type * as DocsTocHelpers from "../src/lib/docs-toc-helpers";
import type { MinimalMutationObserver } from "../src/lib/docs-toc-helpers";

const {
  computeReadingOffsetPx,
  observeUntilElement,
  parseCssLengthPx,
  resolveActiveHeadingId,
} = (await import(
  new URL("../src/lib/docs-toc-helpers.ts", import.meta.url).href
)) as typeof DocsTocHelpers;

test("parseCssLengthPx parses rem and px CSS lengths without DOM probes", () => {
  assert.equal(parseCssLengthPx("3.75rem", 16), 60);
  assert.equal(parseCssLengthPx("4rem", 16), 64);
  assert.equal(parseCssLengthPx(" 4rem ", 20), 80);
  assert.equal(parseCssLengthPx("64px", 16), 64);
  assert.equal(parseCssLengthPx("0px", 16), null);
  assert.equal(parseCssLengthPx("-10px", 16), null);
  assert.equal(parseCssLengthPx("calc(4rem + 1px)", 16), null);
  assert.equal(parseCssLengthPx("", 16), null);
});

test("computeReadingOffsetPx adds reading gap and falls back cleanly", () => {
  assert.equal(computeReadingOffsetPx("3.75rem", 16), 92);
  assert.equal(computeReadingOffsetPx("4rem", 16), 96);
  assert.equal(computeReadingOffsetPx("", 16), 92);
  assert.equal(computeReadingOffsetPx("auto", 16, 72, 24), 96);
});

test("resolveActiveHeadingId selects the last heading above offset plus slack", () => {
  const headings = [
    { id: "intro", top: 40, height: 32 },
    { id: "setup", top: 120, height: 28 },
    { id: "usage", top: 400, height: 28 },
  ];

  assert.equal(resolveActiveHeadingId(headings, 96, "intro"), "setup");
  assert.equal(resolveActiveHeadingId(headings, 60, "intro"), "intro");
  assert.equal(resolveActiveHeadingId([], 96, "intro"), "intro");
  assert.equal(resolveActiveHeadingId([], 96), null);
});

test("observeUntilElement skips MutationObserver when element already exists", () => {
  let constructed = 0;
  class FakeObserver implements MinimalMutationObserver {
    constructor(_callback: () => void) {
      constructed += 1;
    }
    observe() {}
    disconnect() {}
  }

  let foundCount = 0;
  const unsubscribe = observeUntilElement(
    {} as Node,
    () => ({}) as Element,
    () => {
      foundCount += 1;
    },
    FakeObserver,
  );
  unsubscribe();

  assert.equal(constructed, 0);
  assert.equal(foundCount, 0);
});

test("observeUntilElement disconnects as soon as the target element appears", () => {
  const callbackBox: { current: (() => void) | null } = { current: null };
  let observed = 0;
  let disconnected = 0;

  class FakeObserver implements MinimalMutationObserver {
    constructor(callback: () => void) {
      callbackBox.current = callback;
    }
    observe() {
      observed += 1;
    }
    disconnect() {
      disconnected += 1;
    }
  }

  let element: Element | null = null;
  let foundCount = 0;
  const unsubscribe = observeUntilElement(
    {} as Node,
    () => element,
    () => {
      foundCount += 1;
    },
    FakeObserver,
  );

  assert.equal(observed, 1);
  assert.equal(disconnected, 0);

  // Unrelated mutation before element mounts: stays connected and does not fire callback.
  callbackBox.current?.();
  assert.equal(disconnected, 0);
  assert.equal(foundCount, 0);

  // Target element mounts: disconnects immediately and notifies once.
  element = {} as Element;
  callbackBox.current?.();
  assert.equal(disconnected, 1);
  assert.equal(foundCount, 1);

  unsubscribe();
});
