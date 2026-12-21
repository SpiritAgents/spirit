import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test, vi } from "vitest";

import {
  coalesceConversationDeltas,
  createWebHostApi,
  setWebClientViewingSessionId,
} from "../src/adapters/web.ts";
import { applyConversationDelta } from "../src/lib/live-update.ts";

const page = {
  kind: "page",
  extensionId: "personal/demo",
  contributionId: "overview",
  instanceId: "p1",
  method: "load",
  params: { sessionId: "session-a" },
};

function sessionSnapshot(sessionId, revision = 1) {
  return {
    sessionListRevision: 1,
    activeSession: { sessionId },
    conversation: { revision, messages: [] },
  };
}

describe("createWebHostApi extension and pending request routes", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {
      location: { href: "http://127.0.0.1:18800/" },
      history: { state: null, replaceState() {} },
    });
    vi.stubGlobal("localStorage", {
      getItem: () => "test-token",
      setItem() {},
      removeItem() {},
    });
  });

  afterEach(() => {
    setWebClientViewingSessionId("");
    vi.unstubAllGlobals();
  });

  test("forwards settings and keeps pending request IDs tied to the session", async () => {
    const calls = [];
    vi.stubGlobal("fetch", async (url, init = {}) => {
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, url: String(url), body });

      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const api = createWebHostApi();
    await api.updateExtensionSettings({ id: "ext.demo", values: { enabled: true } });
    await api.replyPendingApproval({
      requestId: "req-a1",
      decision: { kind: "allow" },
      sessionId: "sess-1",
    });
    await api.replyPendingQuestions({
      requestId: "req-q1",
      result: { status: "answered", answers: [] },
      sessionId: "sess-1",
    });

    assert.deepEqual(
      calls.map(({ method, url, body }) => ({ method, url, body })),
      [
        {
          method: "POST",
          url: "/api/extensions/settings",
          body: { id: "ext.demo", values: { enabled: true } },
        },
        {
          method: "POST",
          url: "/api/approval",
          body: { requestId: "req-a1", decision: { kind: "allow" }, sessionId: "sess-1" },
        },
        {
          method: "POST",
          url: "/api/questions",
          body: {
            requestId: "req-q1",
            result: { status: "answered", answers: [] },
            sessionId: "sess-1",
          },
        },
      ],
    );
  });

  test("forwards extension UI routes and rejects invokeExtensionWebView with HostCapabilityUnavailable", async () => {
    const calls = [];
    vi.stubGlobal("fetch", async (url, init = {}) => {
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, url: String(url), body });

      if (String(url).endsWith("/api/extensions/ui-grant")) {
        return new Response(
          JSON.stringify({
            url: "/api/extension-ui/s/tok/view/personal%2Fdemo/setup/i1/index.html",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (String(url).endsWith("/api/extensions/open-link")) {
        return new Response(JSON.stringify(true), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (String(url).endsWith("/api/workspace/tool-tabs")) {
        return new Response(
          JSON.stringify({
            windowId: "web",
            tabs: [],
            activeTabId: "",
            restoreReady: true,
            revision: 1,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const api = createWebHostApi();

    await api.invokeExtensionAction({ id: "personal/demo", actionId: "run", params: { x: 1 } });
    setWebClientViewingSessionId("session-b");
    await api.invokeExtensionPageRequest({ ...page, viewingSessionId: "spoofed" });
    await api.invokeExtensionPageRequest({
      kind: "view",
      extensionId: "personal/demo",
      contributionId: "setup",
      instanceId: "r1",
      method: "ping",
    });
    await api.invokeExtensionPageRequest({
      kind: "tab",
      extensionId: "personal/demo",
      contributionId: "notes",
      instanceId: "t1",
      method: "load",
    });
    await api.setExtensionTabChrome({
      extensionId: "personal/demo",
      instanceId: "t1",
      patch: { title: "Notes" },
    });
    assert.equal(await api.openExtensionLink({ url: "https://example.com" }), true);
    await api.getWorkspaceToolTabs();
    await api.syncWorkspaceToolTabs({ expectedRevision: 1, tabs: [], activeTabId: "" });
    const grant = await api.requestExtensionUiGrant({
      kind: "view",
      extensionId: "personal/demo",
      contributionId: "setup",
      instanceId: "i1",
    });
    assert.equal(grant.url, "/api/extension-ui/s/tok/view/personal%2Fdemo/setup/i1/index.html");
    await api.replyExtensionHostRequest({
      requestId: "host-1",
      ok: true,
      result: { response: 0 },
    });

    await assert.rejects(
      () =>
        api.invokeExtensionWebView({
          extensionId: "personal/browser",
          instanceId: "t1",
          operation: "create",
        }),
      (error) => {
        assert.equal(error?.name, "HostCapabilityUnavailableError");
        assert.equal(error?.domainError?.code, "HOST_CAPABILITY_UNAVAILABLE");
        assert.equal(error?.domainError?.params?.capability, "webViews");
        assert.match(error?.message ?? "", /<webview>/);
        return true;
      },
    );

    assert.deepEqual(
      calls.map(({ method, url, body }) => ({ method, url, body })),
      [
        {
          method: "POST",
          url: "/api/extensions/action",
          body: { id: "personal/demo", actionId: "run", params: { x: 1 } },
        },
        {
          method: "POST",
          url: "/api/extensions/page-request",
          body: { ...page, viewingSessionId: "session-b" },
        },
        {
          method: "POST",
          url: "/api/extensions/page-request",
          body: {
            kind: "view",
            extensionId: "personal/demo",
            contributionId: "setup",
            instanceId: "r1",
            method: "ping",
          },
        },
        {
          method: "POST",
          url: "/api/extensions/page-request",
          body: {
            kind: "tab",
            extensionId: "personal/demo",
            contributionId: "notes",
            instanceId: "t1",
            method: "load",
          },
        },
        {
          method: "POST",
          url: "/api/extensions/tab-chrome",
          body: {
            extensionId: "personal/demo",
            instanceId: "t1",
            patch: { title: "Notes" },
          },
        },
        {
          method: "POST",
          url: "/api/extensions/open-link",
          body: { url: "https://example.com" },
        },
        { method: "GET", url: "/api/workspace/tool-tabs", body: undefined },
        {
          method: "POST",
          url: "/api/workspace/tool-tabs",
          body: { expectedRevision: 1, tabs: [], activeTabId: "" },
        },
        {
          method: "POST",
          url: "/api/extensions/ui-grant",
          body: {
            kind: "view",
            extensionId: "personal/demo",
            contributionId: "setup",
            instanceId: "i1",
          },
        },
        {
          method: "POST",
          url: "/api/extensions/host-reply",
          body: { requestId: "host-1", ok: true, result: { response: 0 } },
        },
      ],
    );
  });

  test.each([
    ["session-b", 200],
    ["session-a", 200],
    ["session-b", 404],
  ])(
    "resyncs %s after navigation when the previous poll returns %i",
    async (currentSessionId, status) => {
      const polls = [];
      const oldPoll = Promise.withResolvers();
      let controller;
      const stream = new ReadableStream({
        start(value) {
          controller = value;
        },
      });
      vi.stubGlobal("fetch", async (url, init) => {
        if (url === "/api/events") return new Response(stream);
        const body = JSON.parse(init.body);
        if (url === "/api/poll") {
          polls.push(body.sessionId);
          return polls.length === 1
            ? oldPoll.promise
            : Response.json(sessionSnapshot(body.sessionId, 2));
        }
        if (url === "/api/sessions/open") return Response.json(sessionSnapshot(body.sessionId));
        if (url === "/api/extensions/page-request") return Response.json(body.viewingSessionId);
        throw new Error(`Unexpected request to ${url}`);
      });

      const api = createWebHostApi();
      setWebClientViewingSessionId("session-a");
      const updates = [];
      const unsubscribe = api.subscribeDreamUpdates((update) => updates.push(update));
      try {
        controller.enqueue(
          new TextEncoder().encode(`${JSON.stringify(sessionSnapshot("other"))}\n`),
        );
        await vi.waitFor(() => assert.deepEqual(polls, ["session-a"]));

        const opened = await api.openSession("session-b");
        setWebClientViewingSessionId(opened.activeSession.sessionId);
        if (currentSessionId === "session-a") {
          setWebClientViewingSessionId("session-a");
        }
        oldPoll.resolve(
          status === 200
            ? Response.json(sessionSnapshot("session-a", 99))
            : Response.json({ error: "Session not found" }, { status }),
        );
        await vi.waitFor(() => assert.equal(updates.length, 1));

        assert.equal(await api.invokeExtensionPageRequest(page), currentSessionId);
        assert.deepEqual(polls, ["session-a", currentSessionId]);
        assert.deepEqual(updates, [
          { kind: "full", snapshot: sessionSnapshot(currentSessionId, 2) },
        ]);
      } finally {
        unsubscribe();
        controller.close();
      }
    },
  );

  test.each(["submit", "reset"])(
    "preserves the page's viewing session when a previous %s completes after navigation",
    async (operation) => {
      const response = Promise.withResolvers();
      vi.stubGlobal("fetch", async (url, init) => {
        if (url === `/api/${operation}`) return response.promise;
        if (url === "/api/extensions/page-request") {
          return Response.json(JSON.parse(init.body).viewingSessionId);
        }
        throw new Error(`Unexpected request to ${url}`);
      });
      const api = createWebHostApi();
      setWebClientViewingSessionId("session-a");
      const pending =
        operation === "submit"
          ? api.submitUserTurn({ sessionId: "session-a", text: "Hello" })
          : api.resetSession();
      setWebClientViewingSessionId("session-b");
      const previous = sessionSnapshot(operation === "submit" ? "session-a" : "new-session");
      response.resolve(Response.json(previous));
      assert.deepEqual(await pending, previous);
      assert.equal(await api.invokeExtensionPageRequest(page), "session-b");
    },
  );

  test("applies streamed /api/events full and delta updates directly without polling /api/poll", async () => {
    const pollCalls = [];
    const encoder = new TextEncoder();
    let streamController;
    const stream = new ReadableStream({
      start(controller) {
        streamController = controller;
      },
    });

    vi.stubGlobal("fetch", async (url, init = {}) => {
      if (String(url).endsWith("/api/events")) {
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/x-ndjson" },
        });
      }
      if (String(url).endsWith("/api/poll")) {
        pollCalls.push(init.body);
        return new Response(
          JSON.stringify({
            sessionListRevision: 1,
            activeSession: { sessionId: "sess-1" },
            conversation: { revision: 99, messages: [] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const api = createWebHostApi();
    const healthStates = [];
    const unsubHealth = api.subscribeEventStreamHealth?.((healthy) => healthStates.push(healthy));
    const updates = [];
    const unsubUpdates = api.subscribeDreamUpdates((update) => updates.push(update));

    await new Promise((r) => setTimeout(r, 20));
    streamController.enqueue(
      encoder.encode(
        `${JSON.stringify({
          kind: "full",
          seq: 1,
          snapshot: {
            sessionListRevision: 1,
            activeSession: { sessionId: "sess-1" },
            conversation: {
              revision: 1,
              messages: [{ id: "m1", role: "assistant", content: "hi" }],
            },
          },
        })}\n`,
      ),
    );
    streamController.enqueue(
      encoder.encode(
        `${JSON.stringify({
          kind: "conversation-delta",
          seq: 2,
          sessionId: "sess-1",
          baseRevision: 1,
          revision: 2,
          conversationHead: {},
          fromIndex: 0,
          tailMessages: [{ id: "m1", role: "assistant", content: "hi there" }],
          totalCount: 1,
        })}\n`,
      ),
    );

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(updates.length, 2);
    assert.equal(updates[0].kind, "full");
    assert.equal(updates[1].kind, "conversation-delta");
    assert.equal(pollCalls.length, 0);
    assert.equal(healthStates.at(-1), true);

    // Sequence gap (seq 5 after seq 2) triggers a single coalesced resync via /api/poll
    streamController.enqueue(
      encoder.encode(
        `${JSON.stringify({
          kind: "conversation-delta",
          seq: 5,
          sessionId: "sess-1",
          baseRevision: 4,
          revision: 5,
          conversationHead: {},
          fromIndex: 0,
          tailMessages: [],
          totalCount: 1,
        })}\n`,
      ),
    );
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(pollCalls.length, 1);

    // Viewing sess-1: receiving a conversation-delta for a different sessionId triggers resync
    // instead of silently dropping updates for the viewed session.
    streamController.enqueue(
      encoder.encode(
        `${JSON.stringify({
          kind: "conversation-delta",
          seq: 6,
          sessionId: "sess-other",
          baseRevision: 10,
          revision: 11,
          conversationHead: {},
          fromIndex: 0,
          tailMessages: [{ id: "m11", role: "assistant", content: "other" }],
          totalCount: 1,
        })}\n`,
      ),
    );
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(pollCalls.length, 2);

    unsubUpdates();
    unsubHealth?.();
  });

  test("triggers resync instead of applying malformed streamed delta or snapshot payloads", async () => {
    const pollCalls = [];
    const encoder = new TextEncoder();
    let streamController;
    const stream = new ReadableStream({
      start(controller) {
        streamController = controller;
      },
    });

    vi.stubGlobal("fetch", async (url, init = {}) => {
      if (String(url).endsWith("/api/events")) {
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/x-ndjson" },
        });
      }
      if (String(url).endsWith("/api/poll")) {
        pollCalls.push(init.body);
        return new Response(
          JSON.stringify({
            sessionListRevision: 2,
            activeSession: { sessionId: "sess-1" },
            conversation: { revision: 2, messages: [] },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const api = createWebHostApi();
    const updates = [];
    const unsubUpdates = api.subscribeDreamUpdates((update) => updates.push(update));

    await new Promise((r) => setTimeout(r, 20));
    streamController.enqueue(
      encoder.encode(
        `${JSON.stringify({ kind: "conversation-delta", seq: 1, sessionId: "sess-1" })}\n`,
      ),
    );
    streamController.enqueue(
      encoder.encode(
        `${JSON.stringify({ kind: "full", seq: 2, snapshot: { sessionListRevision: 1 } })}\n`,
      ),
    );

    await new Promise((r) => setTimeout(r, 50));
    assert.equal(
      updates.some((u) => u.kind === "conversation-delta"),
      false,
    );
    assert.equal(pollCalls.length >= 1, true);

    unsubUpdates();
  });

  test("throttles /api/poll resyncs during foreign-session streaming bursts on isolated clients", async () => {
    const pollCalls = [];
    const encoder = new TextEncoder();
    let streamController;
    const stream = new ReadableStream({
      start(controller) {
        streamController = controller;
      },
    });

    vi.stubGlobal("fetch", async (url, init = {}) => {
      if (String(url).endsWith("/api/events")) {
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/x-ndjson" },
        });
      }
      if (String(url).endsWith("/api/poll")) {
        pollCalls.push(init.body);
        return Response.json(sessionSnapshot("session-isolated", 5));
      }
      return Response.json({ ok: true });
    });

    const api = createWebHostApi();
    setWebClientViewingSessionId("session-isolated");
    const updates = [];
    const unsub = api.subscribeDreamUpdates((update) => updates.push(update));

    await new Promise((r) => setTimeout(r, 15));
    for (let i = 1; i <= 100; i += 1) {
      streamController.enqueue(
        encoder.encode(
          `${JSON.stringify({
            kind: "conversation-delta",
            seq: i,
            sessionId: "session-foreign",
            baseRevision: i - 1,
            revision: i,
            conversationHead: {},
            fromIndex: 0,
            tailMessages: [],
            tailAppend: { index: 0, messageId: "m1", contentDelta: "x" },
            totalCount: 1,
          })}\n`,
        ),
      );
      if (i % 10 === 0) {
        await new Promise((r) => setTimeout(r, 5));
      }
    }
    await new Promise((r) => setTimeout(r, 40));

    // Leading-edge poll ran once; the remaining 99 foreign deltas within cooldown did not storm /api/poll.
    assert.equal(pollCalls.length, 1);

    unsub();
    streamController.close();
  });

  test("coalesces burst same-session conversation-delta lines in a chunk and reassembles split NDJSON frames", async () => {
    const encoder = new TextEncoder();
    let streamController;
    const stream = new ReadableStream({
      start(controller) {
        streamController = controller;
      },
    });

    vi.stubGlobal("fetch", async (url) => {
      if (String(url).endsWith("/api/events")) {
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/x-ndjson" },
        });
      }
      return Response.json({ ok: true });
    });

    const api = createWebHostApi();
    setWebClientViewingSessionId("sess-1");
    const updates = [];
    const unsub = api.subscribeDreamUpdates((update) => updates.push(update));

    await new Promise((r) => setTimeout(r, 15));

    // Enqueue 30 contiguous tailAppend deltas in a single chunk.
    const rawDeltas = [];
    let ndjsonBurst = "";
    for (let i = 1; i <= 30; i += 1) {
      const delta = {
        kind: "conversation-delta",
        seq: i,
        sessionId: "sess-1",
        baseRevision: i - 1,
        revision: i,
        conversationHead: { running: i < 30 },
        fromIndex: 0,
        tailMessages: [],
        tailAppend: {
          index: 0,
          messageId: "m1",
          contentDelta: `c${i}-`,
          thinkingDelta: `t${i}-`,
          ...(i === 30 ? { pending: false } : {}),
        },
        totalCount: 1,
      };
      rawDeltas.push(delta);
      ndjsonBurst += `${JSON.stringify(delta)}\n`;
    }
    streamController.enqueue(encoder.encode(ndjsonBurst));

    await vi.waitFor(() => assert.equal(updates.length, 1));
    assert.equal(updates[0].kind, "conversation-delta");
    assert.equal(updates[0].baseRevision, 0);
    assert.equal(updates[0].revision, 30);

    // Verify applying the single coalesced delta produces the exact same snapshot as applying all 30 sequentially.
    const baseSnapshot = {
      sessionListRevision: 1,
      activeSession: { sessionId: "sess-1" },
      conversation: {
        revision: 0,
        running: true,
        messages: [{ id: "m1", role: "assistant", content: "", pending: true }],
      },
    };
    let sequential = baseSnapshot;
    for (const d of rawDeltas) {
      sequential = applyConversationDelta(sequential, d);
    }
    const coalescedApplied = applyConversationDelta(baseSnapshot, updates[0]);
    assert.deepEqual(coalescedApplied, sequential);

    // Enqueue a large NDJSON line split across 32 small chunks with no intermediate newlines.
    const largeContent = "L".repeat(32 * 1024);
    const largeLine = `${JSON.stringify({
      kind: "full",
      seq: 31,
      snapshot: {
        sessionListRevision: 2,
        activeSession: { sessionId: "sess-1" },
        conversation: {
          revision: 31,
          messages: [{ id: "m1", role: "assistant", content: largeContent }],
        },
      },
    })}\n`;
    const encodedLarge = encoder.encode(largeLine);
    for (let off = 0; off < encodedLarge.length; off += 1024) {
      streamController.enqueue(encodedLarge.subarray(off, off + 1024));
    }

    await vi.waitFor(() => assert.equal(updates.length, 2));
    assert.equal(updates[1].kind, "full");
    assert.equal(updates[1].snapshot.conversation.messages[0].content.length, 32 * 1024);

    unsub();
    streamController.close();
  });

  test("coalesceConversationDeltas merges tailMessages + tailAppend and rejects non-contiguous revisions", () => {
    const first = {
      kind: "conversation-delta",
      sessionId: "sess-1",
      baseRevision: 1,
      revision: 2,
      conversationHead: {},
      fromIndex: 0,
      tailMessages: [{ id: "m1", role: "assistant", content: "Hello" }],
      totalCount: 1,
    };
    const second = {
      kind: "conversation-delta",
      sessionId: "sess-1",
      baseRevision: 2,
      revision: 3,
      conversationHead: {},
      fromIndex: 0,
      tailMessages: [],
      tailAppend: { index: 0, messageId: "m1", contentDelta: " world" },
      totalCount: 1,
      sessionListRevision: 4,
    };
    const merged = coalesceConversationDeltas(first, second);
    assert.ok(merged);
    assert.equal(merged.baseRevision, 1);
    assert.equal(merged.revision, 3);
    assert.equal(merged.tailMessages[0].content, "Hello world");
    assert.equal(merged.sessionListRevision, 4);

    const gapped = coalesceConversationDeltas(first, { ...second, baseRevision: 99 });
    assert.equal(gapped, null);
  });

  test("retries /api/poll after a transient failure while awaitingResync so streaming recovers", async () => {
    const encoder = new TextEncoder();
    let streamController;
    const stream = new ReadableStream({
      start(controller) {
        streamController = controller;
      },
    });

    let pollAttempts = 0;
    vi.stubGlobal("fetch", async (url) => {
      if (String(url).endsWith("/api/events")) {
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "application/x-ndjson" },
        });
      }
      if (String(url).endsWith("/api/poll")) {
        pollAttempts += 1;
        if (pollAttempts === 1) {
          return new Response(JSON.stringify({ error: "transient failure" }), { status: 503 });
        }
        return Response.json(sessionSnapshot("sess-1", 5));
      }
      return Response.json({ ok: true });
    });

    const api = createWebHostApi();
    setWebClientViewingSessionId("sess-1");
    const updates = [];
    const unsub = api.subscribeDreamUpdates((update) => updates.push(update));

    await new Promise((r) => setTimeout(r, 15));

    // Seed seq 1, then cause a sequence gap (seq 5) which sets awaitingResync = true.
    streamController.enqueue(
      encoder.encode(
        `${JSON.stringify({ kind: "full", seq: 1, snapshot: sessionSnapshot("sess-1", 1) })}\n`,
      ),
    );
    streamController.enqueue(
      encoder.encode(
        `${JSON.stringify({
          kind: "conversation-delta",
          seq: 5,
          sessionId: "sess-1",
          baseRevision: 4,
          revision: 5,
          conversationHead: {},
          fromIndex: 0,
          tailMessages: [],
          totalCount: 0,
        })}\n`,
      ),
    );

    // First poll fails (503); automatic backoff retry succeeds and clears awaitingResync.
    await vi.waitFor(() => assert.equal(pollAttempts, 2), { timeout: 1500 });
    assert.equal(updates.at(-1).kind, "full");
    assert.equal(updates.at(-1).snapshot.conversation.revision, 5);

    unsub();
    streamController.close();
  });
});
