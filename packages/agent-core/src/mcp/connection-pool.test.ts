import assert from "node:assert/strict";
import { describe, expect, it } from "vitest";

import { isTransportFailureError, ServerConcurrencyLimiter } from "./connection-pool.js";
import { McpConnectionError } from "./errors.js";

describe("connection-pool helpers", () => {
  it("enforces max concurrency and drains queued tasks in FIFO order", async () => {
    const limiter = new ServerConcurrencyLimiter(2);
    let active = 0;
    let maxActive = 0;
    const order: number[] = [];

    const tasks = [1, 2, 3, 4, 5].map((id) =>
      limiter.run(async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        order.push(id);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        return id * 10;
      }),
    );

    const results = await Promise.all(tasks);
    assert.equal(maxActive, 2);
    expect(order).toEqual([1, 2, 3, 4, 5]);
    expect(results).toEqual([10, 20, 30, 40, 50]);
  });

  it("hands permits directly to queued waiters so concurrent arrivals cannot exceed maxConcurrent", async () => {
    const limiter = new ServerConcurrencyLimiter(1);
    let active = 0;
    let maxActive = 0;
    const order: string[] = [];
    let thirdPromise: Promise<void> | undefined;

    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = limiter.run(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push("first");
      await firstGate;
      // Schedule a new arrival ahead of the microtask that wakes `second` from `next()`.
      queueMicrotask(() => {
        thirdPromise = limiter.run(async () => {
          active += 1;
          maxActive = Math.max(maxActive, active);
          order.push("third");
          await Promise.resolve();
          active -= 1;
        });
      });
      active -= 1;
    });

    const second = limiter.run(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      order.push("second");
      await Promise.resolve();
      active -= 1;
    });

    releaseFirst();
    await first;
    await Promise.all([second, thirdPromise]);
    assert.equal(maxActive, 1);
    expect(order).toEqual(["first", "second", "third"]);
  });

  it("classifies transport failure errors across nested causes and avoids cycles", () => {
    assert.equal(isTransportFailureError(new McpConnectionError("closed")), true);
    assert.equal(isTransportFailureError({ code: "ECONNRESET", message: "boom" }), true);
    assert.equal(
      isTransportFailureError(
        new Error("wrapper", { cause: new Error("socket hang up during request") }),
      ),
      true,
    );

    const cyclic: { message: string; cause?: unknown } = { message: "validation error" };
    cyclic.cause = cyclic;
    assert.equal(isTransportFailureError(cyclic), false);
    assert.equal(isTransportFailureError(new Error("invalid tool arguments")), false);
  });
});
