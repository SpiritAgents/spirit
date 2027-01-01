import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, vi } from "vitest";

import { ProviderContractError } from "@spiritagent/provider";
import {
  ProviderCapabilityUnsupportedError,
  ProviderInstanceUnavailableError,
  ProviderLoopbackUnavailableError,
  ProviderModelNotFoundError,
} from "@spiritagent/provider-host";

import { DaemonConnectionRegistry } from "../src/daemon/connection-registry.js";
import { IdleExitController } from "../src/daemon/idle-exit.js";
import {
  createRpcFrameHandler,
  extractPresentedToken,
  serializeProviderHostError,
} from "../src/daemon/rpc-dispatcher.js";
import { ExtensionHostBridge } from "../src/extension-host-bridge.js";
import { HostService } from "../src/host-service.js";
import { JSON_RPC_INVALID_PARAMS } from "../src/protocol/json-rpc.js";
import type { DaemonProviderRuntime } from "../src/provider-runtime.js";
import type { SessionManager } from "../src/session-manager.js";
import type { WebSocketConnection } from "../src/ws/websocket-server.js";

function createFakeConnection(): {
  conn: WebSocketConnection;
  sent: string[];
  encodedCount: number;
  closedWith: { code: number; reason: string } | undefined;
} {
  const sent: string[] = [];
  const state = {
    encodedCount: 0,
    closedWith: undefined as { code: number; reason: string } | undefined,
  };
  const conn = {
    send: (text: string) => {
      sent.push(text);
    },
    sendEncodedFrame: () => {
      state.encodedCount += 1;
    },
    close: (code: number, reason: string) => {
      state.closedWith = { code, reason };
    },
  } as unknown as WebSocketConnection;
  return {
    conn,
    sent,
    get encodedCount() {
      return state.encodedCount;
    },
    get closedWith() {
      return state.closedWith;
    },
  };
}

describe("daemon extracted helpers", () => {
  it("extractPresentedToken parses Authorization Bearer and query token", () => {
    assert.equal(extractPresentedToken("Bearer secret-123", undefined), "secret-123");
    assert.equal(extractPresentedToken("bearer   padded-tok  ", undefined), "padded-tok");
    assert.equal(extractPresentedToken(undefined, "/ws?token=query-tok"), "query-tok");
    assert.equal(extractPresentedToken("Basic abc", "/ws?token=fallback-tok"), "fallback-tok");
    assert.equal(extractPresentedToken(undefined, "/ws"), "");
    assert.equal(extractPresentedToken(undefined, undefined), "");
  });

  it("serializeProviderHostError serializes structured provider errors", () => {
    assert.deepEqual(
      serializeProviderHostError(
        new ProviderInstanceUnavailableError("inst-1", "activation-failed", "detail"),
      ),
      {
        name: "ProviderInstanceUnavailableError",
        instanceId: "inst-1",
        reason: "activation-failed",
        detail: "detail",
      },
    );
    assert.deepEqual(
      serializeProviderHostError(new ProviderModelNotFoundError("inst-1", "model-x")),
      {
        name: "ProviderModelNotFoundError",
        instanceId: "inst-1",
        modelName: "model-x",
      },
    );
    assert.deepEqual(
      serializeProviderHostError(
        new ProviderCapabilityUnsupportedError("inst-1", "imageGeneration"),
      ),
      {
        name: "ProviderCapabilityUnsupportedError",
        instanceId: "inst-1",
        capability: "imageGeneration",
      },
    );
    assert.deepEqual(serializeProviderHostError(new ProviderLoopbackUnavailableError()), {
      name: "ProviderLoopbackUnavailableError",
    });
    assert.deepEqual(
      serializeProviderHostError(
        new ProviderContractError({
          kind: "rate-limit",
          message: "slow down",
          retryable: true,
        }),
      ),
      {
        name: "ProviderContractError",
        kind: "rate-limit",
        retryable: true,
      },
    );
    assert.equal(serializeProviderHostError(new Error("plain error")), undefined);
  });

  it("IdleExitController schedules, cancels, and respects closed/active state", () => {
    vi.useFakeTimers();
    try {
      let triggered = 0;
      let active = false;
      const controller = new IdleExitController({
        graceMs: 15,
        hasActiveConnections: () => active,
        onTrigger: () => {
          triggered += 1;
        },
        log: () => {},
      });

      controller.schedule();
      controller.cancel();
      vi.advanceTimersByTime(30);
      assert.equal(triggered, 0);

      active = true;
      controller.schedule();
      vi.advanceTimersByTime(30);
      assert.equal(triggered, 0);

      active = false;
      controller.schedule();
      vi.advanceTimersByTime(30);
      assert.equal(triggered, 1);

      controller.markClosed();
      controller.schedule();
      vi.advanceTimersByTime(30);
      assert.equal(triggered, 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a disconnected daemon alive until all background holds have been released", () => {
    vi.useFakeTimers();
    try {
      const onTrigger = vi.fn();
      const controller = new IdleExitController({
        graceMs: 10,
        hasActiveConnections: () => false,
        onTrigger,
        log: () => {},
      });
      controller.schedule();
      const first = controller.keepAlive();
      const second = controller.keepAlive();
      first();
      first();
      vi.advanceTimersByTime(100);
      assert.equal(onTrigger.mock.calls.length, 0);
      second();
      vi.advanceTimersByTime(10);
      assert.equal(onTrigger.mock.calls.length, 1);

      const reconnected = controller.keepAlive();
      controller.schedule();
      controller.cancel();
      reconnected();
      vi.advanceTimersByTime(20);
      assert.equal(onTrigger.mock.calls.length, 1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("DaemonConnectionRegistry tracks attachments and routes session broadcasts", () => {
    const registry = new DaemonConnectionRegistry();
    const first = createFakeConnection();
    const second = createFakeConnection();

    registry.addConnection(first.conn);
    registry.addConnection(second.conn);
    assert.equal(registry.size, 2);

    registry.trackAttachment(first.conn, "sess-1");
    assert.doesNotThrow(() =>
      registry.requireAttachedToSession(registry.getClientState(first.conn), "sess-1"),
    );
    assert.throws(
      () => registry.requireAttachedToSession(registry.getClientState(second.conn), "sess-1"),
      /not attached/,
    );

    assert.equal(registry.broadcastToSession("sess-unattached", "runtime.event", { ok: true }), 0);
    assert.equal(registry.broadcastToSession("sess-1", "runtime.event", { ok: true }), 1);
    assert.equal(first.encodedCount, 1);
    assert.equal(second.encodedCount, 0);

    registry.broadcastAll("remote.updated", { enabled: true });
    assert.equal(first.encodedCount, 2);
    assert.equal(second.encodedCount, 1);

    registry.closeAll(1001, "shutting down");
    assert.equal(registry.size, 0);
    assert.deepEqual(first.closedWith, { code: 1001, reason: "shutting down" });
  });

  it("revokes every attachment to a closed session while keeping other subscriptions", () => {
    const registry = new DaemonConnectionRegistry();
    const clients = [createFakeConnection(), createFakeConnection(), createFakeConnection()];
    for (const { conn } of clients) {
      registry.addConnection(conn);
      registry.trackAttachment(conn, "shared");
    }
    registry.trackAttachment(clients[0]!.conn, "other");

    registry.untrackSessionForAll("shared");
    for (const { conn } of clients) {
      assert.throws(
        () => registry.requireAttachedToSession(registry.getClientState(conn), "shared"),
        /not attached/,
      );
    }
    assert.equal(registry.broadcastToSession("shared", "runtime.event", {}), 0);
    assert.equal(registry.broadcastToSession("other", "runtime.event", {}), 1);

    registry.trackAttachment(clients[1]!.conn, "shared");
    assert.equal(registry.broadcastToSession("shared", "runtime.event", {}), 1);
    assert.deepEqual(
      clients.map((client) => client.encodedCount),
      [1, 1, 0],
    );
  });

  it("createRpcFrameHandler returns JSON_RPC_INVALID_PARAMS (-32602) on invalid host params", async () => {
    const dir = await mkdtemp(join(tmpdir(), "spirit-rpc-dispatch-"));
    try {
      const registry = new DaemonConnectionRegistry();
      const fake = createFakeConnection();
      registry.addConnection(fake.conn);
      const hostService = new HostService(dir, undefined as unknown as SessionManager);
      const handleFrame = createRpcFrameHandler({
        instanceId: "inst-test",
        version: "0.0.1",
        startedAt: new Date().toISOString(),
        dataDir: dir,
        registry,
        sessionManager: {} as SessionManager,
        hostService,
        providerRuntime: {} as DaemonProviderRuntime,
        extensionHostBridge: new ExtensionHostBridge(),
      });

      for (const [method, params] of [
        ["host.loadCliMetadata", { workspaceRoot: 42 }],
        ["host.checkPermission", "not-an-object"],
        ["host.setExtensionEnabled", { id: "ext-1", enabled: "yes" }],
      ] as const) {
        await handleFrame(fake.conn, JSON.stringify({ jsonrpc: "2.0", id: 7, method, params }));
        const response = JSON.parse(fake.sent.shift()!);
        assert.equal(response.id, 7);
        assert.equal(response.error?.code, JSON_RPC_INVALID_PARAMS, method);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
