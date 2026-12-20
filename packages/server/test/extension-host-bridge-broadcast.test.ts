import assert from "node:assert/strict";
import { describe, it } from "vitest";

import { DaemonConnectionRegistry } from "../src/daemon/connection-registry.js";
import { handleExtensionHostRpc } from "../src/daemon/extension-host-rpc.js";
import {
  ExtensionHostBridge,
  HostCapabilityUnavailableError,
  type ExtensionHostClientChannel,
} from "../src/extension-host-bridge.js";
import { EXTENSION_HOST_ATTACH, EXTENSION_HOST_EVENT } from "../src/protocol/index.js";
import { WebSocketFrameParser, type WebSocketConnection } from "../src/ws/websocket-server.js";

describe("ExtensionHostBridge single-encode broadcasts and indexed detach", () => {
  it("encodes broadcastUiEvent once across notifyEncodedFrame clients while preserving notify fallback and origin exclusion", () => {
    const bridge = new ExtensionHostBridge();
    const framesA: Buffer[] = [];
    const framesB: Buffer[] = [];
    const fallbackCalls: Array<{ method: string; params: unknown }> = [];
    let nonUiCalls = 0;

    bridge.attachClient(
      {
        clientId: "ui-a",
        notify: () => assert.fail("expected notifyEncodedFrame fast path"),
        notifyEncodedFrame: (frame) => framesA.push(frame),
      },
      ["ui"],
    );
    bridge.attachClient(
      {
        clientId: "ui-b",
        notify: () => assert.fail("expected notifyEncodedFrame fast path"),
        notifyEncodedFrame: (frame) => framesB.push(frame),
      },
      ["ui"],
    );
    bridge.attachClient(
      {
        clientId: "ui-fallback",
        notify: (method, params) => fallbackCalls.push({ method, params }),
      },
      ["ui"],
    );
    bridge.attachClient(
      {
        clientId: "tabs-only",
        notify: () => {
          nonUiCalls += 1;
        },
        notifyEncodedFrame: () => {
          nonUiCalls += 1;
        },
      },
      ["tabs"],
    );

    const proxy = bridge.createHostProxy("ext/demo");
    proxy.pages.emit("counter.updated", { count: 42 });

    assert.equal(framesA.length, 1);
    assert.equal(framesB.length, 1);
    // Exact shared Buffer instance proves single JSON.stringify + single WS frame encoding.
    assert.equal(framesA[0], framesB[0]);
    assert.equal(nonUiCalls, 0);
    assert.equal(fallbackCalls.length, 1);
    assert.equal(fallbackCalls[0]!.method, EXTENSION_HOST_EVENT);

    // Decode the shared frame and confirm identical JSON-RPC payload.
    const parser = new WebSocketFrameParser();
    const decoded = parser.feed(framesA[0]!);
    assert.equal(decoded.length, 1);
    const parsed = JSON.parse(decoded[0]!.payload.toString("utf8")) as {
      jsonrpc: string;
      method: string;
      params: unknown;
    };
    assert.equal(parsed.jsonrpc, "2.0");
    assert.equal(parsed.method, EXTENSION_HOST_EVENT);
    assert.deepEqual(parsed.params, fallbackCalls[0]!.params);

    // Origin exclusion still works with notifyEncodedFrame.
    bridge.notifyExtensionsChanged("ui-a");
    assert.equal(framesA.length, 1);
    assert.equal(framesB.length, 2);
    assert.equal(fallbackCalls.length, 2);

    bridge.dispose();
  });

  it("wires notifyEncodedFrame to WebSocketConnection.sendEncodedFrame in handleExtensionHostRpc", () => {
    const bridge = new ExtensionHostBridge();
    const registry = new DaemonConnectionRegistry();
    const sentFrames: Buffer[] = [];
    const fakeConn = {
      send: () => true,
      sendEncodedFrame: (frame: Buffer) => {
        sentFrames.push(frame);
        return true;
      },
    } as unknown as WebSocketConnection;

    handleExtensionHostRpc(
      fakeConn,
      EXTENSION_HOST_ATTACH,
      { clientId: "ws-ui-1", capabilities: ["ui"] },
      { registry, extensionHostBridge: bridge },
    );
    bridge.notifyExtensionsChanged();
    assert.equal(sentFrames.length, 1);
    bridge.dispose();
  });

  it("detachClient cleans only the detached client's pending calls, views, subscriptions, and debuggers", async () => {
    const bridge = new ExtensionHostBridge();
    const callsByClient = new Map<string, Array<{ callId: string; method: string }>>();
    const makeChannel = (clientId: string): ExtensionHostClientChannel => ({
      clientId,
      notify: (_method, params) => {
        const record = params as { callId?: string; method?: string };
        if (record.callId && record.method) {
          const list = callsByClient.get(clientId) ?? [];
          list.push({ callId: record.callId, method: record.method });
          callsByClient.set(clientId, list);
        }
      },
    });

    bridge.attachClient(makeChannel("c1"), ["ui", "webViews", "tabs"]);
    bridge.attachClient(makeChannel("c2"), ["ui", "webViews", "tabs"]);

    const proxy1 = bridge.createHostProxy("ext/test", "c1");
    const proxy2 = bridge.createHostProxy("ext/test", "c2");

    // Open a pending call on each client.
    const pending1 = proxy1.tabs.list();
    const pending2 = proxy2.tabs.list();

    // Open a view session on c1.
    const view1Promise = proxy1.ui.open("modal-1");
    const openCall1 = callsByClient.get("c1")!.find((c) => c.method === "ui.open")!;
    bridge.handleReply("c1", {
      callId: openCall1.callId,
      ok: true,
      result: { requestId: "req-1" },
    });
    const view1 = await view1Promise;

    // Attach a debugger on c1.
    const dbg1Promise = proxy1.webViews.attachDebugger("wv-1");
    const dbgCall1 = callsByClient.get("c1")!.find((c) => c.method === "webViews.attachDebugger")!;
    bridge.handleReply("c1", {
      callId: dbgCall1.callId,
      ok: true,
      result: { debuggerId: "dbg-1" },
    });
    const dbg1 = await dbg1Promise;
    const detachReasons: string[] = [];
    dbg1.onDetach((reason) => detachReasons.push(reason));

    // Detach c1; c1 entries must settle/reject/detach while c2 remains intact.
    bridge.detachClient("c1");

    await assert.rejects(() => pending1, HostCapabilityUnavailableError);
    assert.deepEqual(await view1.result, { dismissed: true });
    assert.deepEqual(detachReasons, ["client-disconnected"]);

    // c2's pending call still resolves normally.
    const call2 = callsByClient.get("c2")!.find((c) => c.method === "tabs.list")!;
    bridge.handleReply("c2", { callId: call2.callId, ok: true, result: [] });
    assert.deepEqual(await pending2, []);

    bridge.dispose();
  });
});
