import assert from "node:assert/strict";
import { test } from "vitest";

import {
  clampUiLayoutScale,
  DEFAULT_UI_LAYOUT_SCALE,
  normalizeUiLayoutScale,
  stepUiLayoutScale,
  UI_LAYOUT_SCALE_STEPS,
} from "../../src/lib/ui-layout-scale.ts";

test("stepUiLayoutScale traverses discrete stops cleanly in both directions without float drift", () => {
  let scale = DEFAULT_UI_LAYOUT_SCALE;
  const up = [];
  for (let i = 0; i < 4; i += 1) {
    scale = stepUiLayoutScale(scale, "in");
    up.push(scale);
  }
  assert.deepEqual(up, [1.1, 1.2, 1.25, 1.25]);

  const down = [];
  for (let i = 0; i < 6; i += 1) {
    scale = stepUiLayoutScale(scale, "out");
    down.push(scale);
  }
  assert.deepEqual(down, [1.2, 1.1, 1, 0.9, 0.8, 0.8]);
  // Returns to exact 1 when stepping back up from 0.8.
  assert.equal(stepUiLayoutScale(stepUiLayoutScale(0.8, "in"), "in"), 1);
});

test("stepUiLayoutScale snaps legacy off-grid stored values onto the discrete stop table", () => {
  assert.equal(stepUiLayoutScale(1.15, "in"), 1.2);
  assert.equal(stepUiLayoutScale(1.15, "out"), 1.1);
  assert.equal(stepUiLayoutScale(1.0499999999999998, "out"), 1);
  assert.equal(stepUiLayoutScale(1.0000000000000002, "in"), 1.1);
  assert.deepEqual(UI_LAYOUT_SCALE_STEPS, [0.8, 0.9, 1, 1.1, 1.2, 1.25]);
});

test("clampUiLayoutScale and normalizeUiLayoutScale handle invalid and out-of-range values", () => {
  assert.equal(clampUiLayoutScale(Number.NaN), 1);
  assert.equal(clampUiLayoutScale(0.1), 0.8);
  assert.equal(clampUiLayoutScale(5), 1.25);
  assert.equal(normalizeUiLayoutScale(""), 1);
  assert.equal(normalizeUiLayoutScale("1.25"), 1.25);
});
