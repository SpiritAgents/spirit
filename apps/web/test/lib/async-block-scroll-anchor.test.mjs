import { describe, expect, it } from "vitest";
import {
  createAsyncBlockHeightCache,
  decideVirtualRowScrollAdjustment,
} from "@spiritagent/ui/rendering";

describe("AsyncBlockHeightCache", () => {
  it("stores rounded heights, refreshes LRU order on reads, and evicts oldest entries", () => {
    const cache = createAsyncBlockHeightCache(2);
    cache.set("a", 240.4);
    cache.set("b", 380.6);
    expect(cache.get("a")).toBe(240);
    cache.set("c", 190);
    expect(cache.get("b")).toBeUndefined();
    expect(cache.get("a")).toBe(240);
    expect(cache.get("c")).toBe(190);
    cache.set("invalid", 0);
    cache.set("nan", Number.NaN);
    expect(cache.get("invalid")).toBeUndefined();
    expect(cache.get("nan")).toBeUndefined();
  });
});

describe("decideVirtualRowScrollAdjustment", () => {
  it("compensates for an async block above the viewport in a partially visible row", () => {
    expect(
      decideVirtualRowScrollAdjustment({
        pendingAsyncResize: { compensate: true, expiresAt: 1000 },
        now: 500,
        isFirstMeasure: false,
        itemStart: 400,
        itemEnd: 650,
        scrollOffsetWithAdj: 600,
      }),
    ).toBe(true);
  });

  it("does not shift scrollTop when an async block top is already visible inside the viewport", () => {
    expect(
      decideVirtualRowScrollAdjustment({
        pendingAsyncResize: { compensate: false, expiresAt: 1000 },
        now: 500,
        isFirstMeasure: false,
        itemStart: 620,
        itemEnd: 820,
        scrollOffsetWithAdj: 600,
      }),
    ).toBe(false);
  });

  it("anchors content below a remeasured offscreen row as its image loads", () => {
    expect(
      decideVirtualRowScrollAdjustment({
        pendingAsyncResize: undefined,
        now: 500,
        isFirstMeasure: false,
        itemStart: 100,
        itemEnd: 300,
        scrollOffsetWithAdj: 600,
      }),
    ).toBe(true);
  });

  it("ignores an expired anchor when a partially visible row grows below the reader", () => {
    expect(
      decideVirtualRowScrollAdjustment({
        pendingAsyncResize: { compensate: true, expiresAt: 400 },
        now: 500,
        isFirstMeasure: false,
        itemStart: 100,
        itemEnd: 750,
        scrollOffsetWithAdj: 600,
      }),
    ).toBe(false);
  });

  it("corrects the initial estimate for a row crossing the top edge", () => {
    expect(
      decideVirtualRowScrollAdjustment({
        pendingAsyncResize: undefined,
        now: 500,
        isFirstMeasure: true,
        itemStart: 200,
        itemEnd: 700,
        scrollOffsetWithAdj: 600,
      }),
    ).toBe(true);
  });
});
