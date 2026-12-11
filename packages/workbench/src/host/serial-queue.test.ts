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

  it("shares FIFO ordering with external tailAccessors() collaborators", async () => {
    const queue = new AsyncSerialQueue();
    const { getTail, setTail } = queue.tailAccessors();
    const gate = deferred<void>();
    const events: string[] = [];

    setTail(
      getTail().then(async () => {
        events.push("ext:start");
        await gate.promise;
        events.push("ext:end");
      }),
    );

    const next = queue.enqueue(async () => {
      events.push("enqueued");
    });

    await Promise.resolve();
    await Promise.resolve();
    assert.deepEqual(events, ["ext:start"]);

    gate.resolve();
    await next;
    assert.deepEqual(events, ["ext:start", "ext:end", "enqueued"]);
  });
});
