import assert from "node:assert/strict";
import test from "node:test";

import type * as DocsTocHelpers from "../src/lib/docs-toc-helpers";

const {
  computeReadingOffsetPx,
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
