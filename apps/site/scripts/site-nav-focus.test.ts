import assert from "node:assert/strict";
import test from "node:test";

import type * as FocusManagement from "../src/lib/focus-management";

const { getNextTrappedFocusTarget, shouldCloseOnBlurOut } = (await import(
  new URL("../src/lib/focus-management.ts", import.meta.url).href
)) as typeof FocusManagement;

test("getNextTrappedFocusTarget cycles forward and backward across trapped elements", () => {
  const elements = ["toggle", "first", "middle", "last"] as const;

  assert.equal(getNextTrappedFocusTarget(elements, "toggle", false), "first");
  assert.equal(getNextTrappedFocusTarget(elements, "middle", false), "last");
  assert.equal(getNextTrappedFocusTarget(elements, "last", false), "toggle");
  assert.equal(getNextTrappedFocusTarget(elements, null, false), "toggle");

  assert.equal(getNextTrappedFocusTarget(elements, "last", true), "middle");
  assert.equal(getNextTrappedFocusTarget(elements, "toggle", true), "last");
  assert.equal(getNextTrappedFocusTarget(elements, null, true), "last");
  assert.equal(getNextTrappedFocusTarget([], null, false), null);
});

test("shouldCloseOnBlurOut closes only when relatedTarget is null or outside container", () => {
  const insideNode = {} as EventTarget;
  const outsideNode = {} as EventTarget;
  const container = {
    contains: (node: Node | null) => node === (insideNode as unknown as Node),
  };

  assert.equal(shouldCloseOnBlurOut(container, null), true);
  assert.equal(shouldCloseOnBlurOut(container, outsideNode), true);
  assert.equal(shouldCloseOnBlurOut(container, insideNode), false);
});
