import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { AsyncSerialQueue } from "./serial-queue.js";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("AsyncSerialQueue", () => {
  it("runs tasks strictly in FIFO order even when earlier tasks settle slower", async () => {
    const queue = new AsyncSerialQueue();
    const order: string[] = [];
    const gate = deferred<void>();

    const first = queue.enqueue(async () => {
      order.push("first:start");
      await gate.promise;
      order.push("first:end");
      return 1;
    });
    const second = queue.enqueue(async () => {
      order.push("second:start");
      order.push("second:end");
      return 2;
    });

    await Promise.resolve();
    assert.deepEqual(order, ["first:start"]);

    gate.resolve();
    assert.deepEqual(await Promise.all([first, second]), [1, 2]);
    assert.deepEqual(order, ["first:start", "first:end", "second:start", "second:end"]);
  });

  it("isolates errors so a rejected task never poisons subsequent items or drain()", async () => {
    const queue = new AsyncSerialQueue();
    const executed: string[] = [];

    const failing = queue.enqueue(async () => {
      executed.push("fail");
      throw new Error("boom");
    });
    const succeeding = queue.enqueue(async () => {
      executed.push("ok");
      return "recovered";
    });

    await assert.rejects(() => failing, /boom/);
    assert.equal(await succeeding, "recovered");
    await queue.drain();
    assert.deepEqual(executed, ["fail", "ok"]);
  });
});
