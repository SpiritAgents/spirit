import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { captureIdentitySnapshot, matchesIdentitySnapshot } from "./identity-snapshot.js";

describe("identity-snapshot", () => {
  test("captures and matches primitives including NaN and signed zero via Object.is", () => {
    const nanSnap = captureIdentitySnapshot(Number.NaN, { remaining: 10 });
    assert.ok(nanSnap);
    assert.equal(matchesIdentitySnapshot(Number.NaN, nanSnap), true);
    assert.equal(matchesIdentitySnapshot(0, nanSnap), false);

    const negZeroSnap = captureIdentitySnapshot(-0, { remaining: 10 });
    assert.ok(negZeroSnap);
    assert.equal(matchesIdentitySnapshot(-0, negZeroSnap), true);
    assert.equal(matchesIdentitySnapshot(0, negZeroSnap), false);
  });

  test("detects in-place mutations on nested objects and arrays", () => {
    const payload = { a: 1, nested: [true, { label: "ok" }] };
    const snap = captureIdentitySnapshot(payload, { remaining: 64 });
    assert.ok(snap);
    assert.equal(matchesIdentitySnapshot(payload, snap), true);

    (payload.nested[1] as { label: string }).label = "mutated";
    assert.equal(matchesIdentitySnapshot(payload, snap), false);
  });

  test("supports null-prototype objects and rejects class instances, toJSON, and budget overflow", () => {
    const nullProto = Object.assign(Object.create(null) as Record<string, unknown>, { k: "v" });
    const nullProtoSnap = captureIdentitySnapshot(nullProto, { remaining: 10 });
    assert.ok(nullProtoSnap);
    assert.equal(matchesIdentitySnapshot(nullProto, nullProtoSnap), true);

    assert.equal(captureIdentitySnapshot(new Date(), { remaining: 10 }), null);
    assert.equal(captureIdentitySnapshot({ toJSON: () => "custom" }, { remaining: 10 }), null);
    assert.equal(captureIdentitySnapshot({ a: { b: { c: 1 } } }, { remaining: 2 }), null);
  });

  test("rejects cyclic graphs, supports shared DAG references, and detects mutations in >4096-node trees", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    assert.equal(captureIdentitySnapshot(cyclic, { remaining: 100 }), null);

    const shared = { label: "shared" };
    const dag = { left: shared, right: shared };
    const dagSnap = captureIdentitySnapshot(dag, { remaining: 10 });
    assert.ok(dagSnap);
    assert.equal(matchesIdentitySnapshot(dag, dagSnap), true);
    shared.label = "changed";
    assert.equal(matchesIdentitySnapshot(dag, dagSnap), false);

    const big = {
      items: Array.from({ length: 5_000 }, (_, i) => ({ id: i, flag: i % 2 === 0 })),
    };
    const bigSnap = captureIdentitySnapshot(big, { remaining: 65_536 });
    assert.ok(bigSnap);
    assert.equal(matchesIdentitySnapshot(big, bigSnap), true);
    big.items[4_999]!.flag = !big.items[4_999]!.flag;
    assert.equal(matchesIdentitySnapshot(big, bigSnap), false);
  });

  test("short-circuits deeply frozen data trees without hiding frozen getters", () => {
    const frozenLeaf = Object.freeze({ value: 42 });
    const frozenRoot = Object.freeze({ leaf: frozenLeaf, list: Object.freeze([1, 2]) });
    const snap = captureIdentitySnapshot(frozenRoot, { remaining: 16 });
    assert.ok(snap);
    assert.equal(matchesIdentitySnapshot(frozenRoot, snap), true);
    assert.equal(matchesIdentitySnapshot({ leaf: { value: 42 }, list: [1, 2] }, snap), true);
    assert.equal(matchesIdentitySnapshot({ leaf: { value: 43 }, list: [1, 2] }, snap), false);

    let counter = 0;
    const withGetter = Object.freeze(
      Object.defineProperty({}, "tick", {
        enumerable: true,
        get() {
          counter += 1;
          return counter;
        },
      }),
    );
    const getterSnap = captureIdentitySnapshot(withGetter, { remaining: 16 });
    assert.ok(getterSnap);
    assert.equal(matchesIdentitySnapshot(withGetter, getterSnap), false);
  });
});
