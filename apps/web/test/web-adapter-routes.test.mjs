import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test, vi } from "vitest";

import { createWebHostApi, setWebClientViewingSessionId } from "../src/adapters/web.ts";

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
});
