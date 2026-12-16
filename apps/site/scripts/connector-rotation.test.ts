import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const { pickNextConnectorOrder } = (await import(
  new URL("../src/lib/connector-rotation.ts", import.meta.url).href
)) as typeof import("@/lib/connector-rotation");

test("pickNextConnectorOrder produces a unique derangement when pool size matches slot count", () => {
  const pool = ["alpha", "beta", "gamma", "delta", "epsilon"] as const;
  let current: readonly string[] = pool;

  for (let step = 0; step < 40; step += 1) {
    const next = pickNextConnectorOrder(pool, current, 5);
    assert.equal(next.length, 5);
    assert.equal(new Set(next).size, 5, "all slots must hold distinct connectors");
    for (let i = 0; i < 5; i += 1) {
      assert.notEqual(next[i], current[i], `slot ${i} should transition to a different connector`);
    }
    current = next;
  }
});

test("pickNextConnectorOrder prioritizes unseen connectors when pool exceeds slot count", () => {
  const pool = ["alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta"];
  const previous = ["alpha", "beta", "gamma", "delta", "epsilon"];
  const next = pickNextConnectorOrder(pool, previous, 5);

  assert.equal(next.length, 5);
  assert.equal(new Set(next).size, 5);
  assert.ok(next.includes("zeta"));
  assert.ok(next.includes("eta"));
  assert.ok(next.includes("theta"));
  for (let i = 0; i < 5; i += 1) {
    assert.notEqual(next[i], previous[i]);
  }
});

test("LandingConnectorsScaffold gates rotation on visibility, hover, and reduced motion", () => {
  const source = readFileSync(
    new URL("../src/components/landing-connectors-scaffold.tsx", import.meta.url),
    "utf8",
  );
  assert.ok(source.includes("useLandingSectionInView()"));
  assert.ok(source.includes("usePrefersReducedMotion()"));
  assert.ok(source.includes("onMouseEnter"));
  assert.ok(source.includes("onMouseLeave"));
  assert.ok(source.includes("grid-cols-2"));
  assert.ok(source.includes("md:grid-cols-5"));
});
