import assert from "node:assert/strict";
import { InMemoryTransport, type Transport } from "@modelcontextprotocol/client";
import { describe, expect, it } from "vitest";

import { isTransportFailureError, ServerConcurrencyLimiter } from "./connection-pool.js";
import { McpConnectionError } from "./errors.js";
import type { McpExtensionTransportProvider } from "./extension-transport.js";
import { McpService } from "./service.js";
import type { McpUiOpener } from "./spirit-ui.js";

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

  it("does not serialize concurrent calls or list_changed discovery when extension ownership has empty viewIds", async () => {
    let releaseSlowCall!: () => void;
    let slowCallStarted!: () => void;
    const slowCallEntered = new Promise<void>((resolve) => {
      slowCallStarted = resolve;
    });
    const slowCallGate = new Promise<void>((resolve) => {
      releaseSlowCall = resolve;
    });
    let toolVersion = "v1";
    let emitToolsListChanged: (() => void) | undefined;

    const serve = (transport: Transport) => {
      const reply = (id: unknown, result: unknown) =>
        void transport.send({ jsonrpc: "2.0", id, result } as never);
      emitToolsListChanged = () => {
        void transport.send({
          jsonrpc: "2.0",
          method: "notifications/tools/list_changed",
        } as never);
      };
      transport.onmessage = (raw) => {
        const message = raw as { id?: unknown; method?: string; params?: Record<string, unknown> };
        switch (message.method) {
          case "initialize":
            reply(message.id, {
              protocolVersion: message.params?.protocolVersion,
              capabilities: { tools: { listChanged: true } },
              serverInfo: { name: "spirit-ext", version: "1.0.0" },
            });
            return;
          case "tools/list":
            reply(message.id, {
              tools: [
                {
                  name: "slow_move",
                  description: `version:${toolVersion}`,
                  inputSchema: { type: "object" },
                  _meta: { "spirit/access": { perCall: true } },
                },
                {
                  name: "fast_ping",
                  description: `version:${toolVersion}`,
                  inputSchema: { type: "object" },
                },
              ],
            });
            return;
          case "spirit/access/resolve":
            reply(message.id, { skip: true });
            return;
          case "tools/call": {
            const name = String(message.params?.name);
            if (name === "slow_move") {
              slowCallStarted();
              void slowCallGate.then(() => {
                reply(message.id, { content: [{ type: "text", text: "slow-done" }] });
              });
              return;
            }
            reply(message.id, { content: [{ type: "text", text: "fast-done" }] });
            return;
          }
          default:
            if (message.id !== undefined) reply(message.id, {});
        }
      };
    };

    const provider: McpExtensionTransportProvider = {
      isAvailable: () => true,
      open: () => {
        const [client, server] = InMemoryTransport.createLinkedPair();
        serve(server);
        void server.start();
        return client;
      },
      onAvailabilityChange: () => () => {},
    };

    const service = new McpService("/ws", false, {
      extraConfigs: () => ({
        servers: {
          spirit: {
            transport: { type: "extension", extensionId: "built-in/spirit", server: "spirit" },
          },
        },
        extensionServerOwnership: {
          spirit: { extensionId: "built-in/spirit", viewIds: [], sessionContext: true },
        },
      }),
      extensionTransports: provider,
    });

    try {
      await service.ensureToolingCache();

      const openerA: McpUiOpener = async () => ({ kind: "unavailable", reason: "host-has-no-ui" });
      const openerB: McpUiOpener = async () => ({ kind: "unavailable", reason: "host-has-no-ui" });

      const slowCallPromise = service.callTool("spirit", "slow_move", "{}", { uiOpener: openerA });
      await slowCallEntered;

      // While slow_move is blocked on the server, resolveAccess (no opener), a second callTool
      // with a distinct opener, and a tools/list_changed refresh must all complete without waiting.
      const accessResult = await service.resolveAccess("spirit", "slow_move", {});
      assert.deepEqual(accessResult, { skip: true });

      const fastResult = await service.callTool("spirit", "fast_ping", "{}", { uiOpener: openerB });
      assert.deepEqual(fastResult, { content: [{ type: "text", text: "fast-done" }] });

      toolVersion = "v2";
      emitToolsListChanged?.();
      await new Promise((resolve) => setTimeout(resolve, 25));
      await service.ensureToolingCache();
      const updatedTool = service
        .toolIndexEntries()
        .find((entry) => entry.server === "spirit" && entry.toolName === "fast_ping");
      assert.equal(updatedTool?.description, "version:v2");

      releaseSlowCall();
      assert.deepEqual(await slowCallPromise, { content: [{ type: "text", text: "slow-done" }] });
    } finally {
      releaseSlowCall();
      await service.dispose();
    }
  });

  it("still serializes distinct uiOpeners when extension ownership declares non-empty viewIds", async () => {
    let releaseFirst!: () => void;
    let firstStarted!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      firstStarted = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let secondReachedServer = false;

    const serve = (transport: Transport) => {
      const reply = (id: unknown, result: unknown) =>
        void transport.send({ jsonrpc: "2.0", id, result } as never);
      transport.onmessage = (raw) => {
        const message = raw as { id?: unknown; method?: string; params?: Record<string, unknown> };
        switch (message.method) {
          case "initialize":
            reply(message.id, {
              protocolVersion: message.params?.protocolVersion,
              capabilities: { tools: {} },
              serverInfo: { name: "dialog-ext", version: "1.0.0" },
            });
            return;
          case "tools/list":
            reply(message.id, { tools: [] });
            return;
          case "tools/call": {
            const name = String(message.params?.name);
            if (name === "first") {
              firstStarted();
              void firstGate.then(() =>
                reply(message.id, { content: [{ type: "text", text: "1" }] }),
              );
              return;
            }
            secondReachedServer = true;
            reply(message.id, { content: [{ type: "text", text: "2" }] });
            return;
          }
          default:
            if (message.id !== undefined) reply(message.id, {});
        }
      };
    };

    const provider: McpExtensionTransportProvider = {
      isAvailable: () => true,
      open: () => {
        const [client, server] = InMemoryTransport.createLinkedPair();
        serve(server);
        void server.start();
        return client;
      },
      onAvailabilityChange: () => () => {},
    };

    const service = new McpService("/ws", false, {
      extraConfigs: () => ({
        servers: {
          dialog_ext: {
            transport: { type: "extension", extensionId: "ext/dialog", server: "dialog_ext" },
          },
        },
        extensionServerOwnership: {
          dialog_ext: { extensionId: "ext/dialog", viewIds: ["confirm-dialog"] },
        },
      }),
      extensionTransports: provider,
    });

    try {
      const openerA: McpUiOpener = async () => ({ kind: "unavailable", reason: "host-has-no-ui" });
      const openerB: McpUiOpener = async () => ({ kind: "unavailable", reason: "host-has-no-ui" });

      const firstPromise = service.callTool("dialog_ext", "first", "{}", { uiOpener: openerA });
      await firstEntered;

      const secondPromise = service.callTool("dialog_ext", "second", "{}", { uiOpener: openerB });
      await new Promise((resolve) => setTimeout(resolve, 25));
      assert.equal(secondReachedServer, false);

      releaseFirst();
      await Promise.all([firstPromise, secondPromise]);
      assert.equal(secondReachedServer, true);
    } finally {
      releaseFirst();
      await service.dispose();
    }
  });
});
