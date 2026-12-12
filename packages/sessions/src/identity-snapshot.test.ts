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
});
