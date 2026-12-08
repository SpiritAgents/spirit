import assert from "node:assert/strict";
import { test } from "vitest";

import { applyWorkspaceGroupOrder } from "../../src/lib/workspace-sidebar-order.ts";

function group(id, latestModifiedAtUnixMs) {
  return { id, latestModifiedAtUnixMs, label: id };
}

test("applyWorkspaceGroupOrder falls back to modified desc when saved order is empty", () => {
  const groups = [group("b", 100), group("a", 200), group("c", 50)];
  assert.deepEqual(applyWorkspaceGroupOrder(groups, []), [
    group("a", 200),
    group("b", 100),
    group("c", 50),
  ]);
});

test("applyWorkspaceGroupOrder appends new groups by modified desc and ignores stale ids", () => {
  const groups = [group("a", 200), group("b", 100), group("d", 150)];
  assert.deepEqual(applyWorkspaceGroupOrder(groups, ["missing", "b", "a"]), [
    group("b", 100),
    group("a", 200),
    group("d", 150),
  ]);
});

test("applyWorkspaceGroupOrder deduplicates saved order entries", () => {
  const groups = [group("a", 200), group("b", 100)];
  assert.deepEqual(applyWorkspaceGroupOrder(groups, ["b", "b", "a"]), [
    group("b", 100),
    group("a", 200),
  ]);
});
