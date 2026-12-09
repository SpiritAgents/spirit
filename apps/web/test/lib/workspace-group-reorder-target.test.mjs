import assert from "node:assert/strict";
import { test } from "vitest";

import {
  applyWorkspaceGroupReorderBoundaryTargetIndex,
  clampWorkspaceGroupDragOffsetY,
  computeWorkspaceGroupTargetIndexFromLayoutTops,
} from "../../src/lib/workspace-group-reorder-target.ts";

test("clampWorkspaceGroupDragOffsetY keeps visual top within first and last slot", () => {
  const order = ["a", "b", "c"];
  const layoutTops = new Map([
    ["a", 100],
    ["b", 200],
    ["c", 300],
  ]);

  assert.equal(clampWorkspaceGroupDragOffsetY(order, layoutTops, 200, -150), -100);
  assert.equal(clampWorkspaceGroupDragOffsetY(order, layoutTops, 200, 200), 100);
  assert.equal(clampWorkspaceGroupDragOffsetY(order, layoutTops, 200, 0), 0);
});

test("computeWorkspaceGroupTargetIndexFromLayoutTops uses header midpoints for tall groups", () => {
  const order = ["a", "b", "c"];
  const layoutTops = new Map([
    ["a", 194],
    ["b", 226],
    ["c", 258],
  ]);
  assert.equal(computeWorkspaceGroupTargetIndexFromLayoutTops(210, order, "c", layoutTops), 1);
  assert.equal(computeWorkspaceGroupTargetIndexFromLayoutTops(242, order, "c", layoutTops), 2);
});

test("applyWorkspaceGroupReorderBoundaryTargetIndex advances slot when pinned to top", () => {
  const bounds = { minOffset: -32, maxOffset: 32 };
  assert.equal(applyWorkspaceGroupReorderBoundaryTargetIndex(1, 1, 3, -32, bounds, -8), 0);
  assert.equal(applyWorkspaceGroupReorderBoundaryTargetIndex(1, 2, 3, -64, bounds, -8), 1);
  assert.equal(applyWorkspaceGroupReorderBoundaryTargetIndex(1, 1, 3, -32, bounds, 8), 1);
});

test("applyWorkspaceGroupReorderBoundaryTargetIndex advances down only when dragging down", () => {
  const bounds = { minOffset: -32, maxOffset: 98 };
  assert.equal(applyWorkspaceGroupReorderBoundaryTargetIndex(1, 1, 3, 98, bounds, 12), 2);
  assert.equal(applyWorkspaceGroupReorderBoundaryTargetIndex(1, 1, 3, 98, bounds, -4), 1);
});
