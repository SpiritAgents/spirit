import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { afterEach, beforeEach, describe, test, vi } from "vitest";

import { coalesceConversationDeltas, createWebHostApi } from "../src/adapters/web.ts";
import { PAGE_STATE_HEADER, PAGE_VIEW_HEADER } from "@spiritagent/api/types";
import { applyConversationDelta } from "../src/lib/live-update.ts";

const page = {
  kind: "page",
  extensionId: "personal/demo",
  contributionId: "overview",
  instanceId: "p1",
  method: "load",
  params: { sessionId: "session-a" },
};

const encoder = new TextEncoder();

/**
 * A host with one session per page view. `routes` answers `(body, page)` with `{ body, view }`;
 * without a view the page stays where it is. Every `/api/events` connection is in `streams`.
 */
function fakeHost(routes = {}) {
  const host = { calls: [], streams: [], bootSession: "session-a" };
  const answer = (body, view) =>
    Response.json(body, {
      headers: view ? { [PAGE_VIEW_HEADER]: encodeURIComponent(JSON.stringify(view)) } : {},
    });
  const builtIn = {
    "/api/bootstrap": () => ({
      body: sessionSnapshot(host.bootSession),
      view: { sessionId: host.bootSession, paneSessionIds: [] },
    }),
    "/api/sessions/open": ({ sessionId }, page) => ({
      body: sessionSnapshot(sessionId),
      view: { sessionId, paneSessionIds: page.view.paneSessionIds },
    }),
    "/api/poll": (_body, page) => ({ body: sessionSnapshot(page.view.sessionId), view: page.view }),
    "/api/page-view": () => ({ body: { ok: true } }),
  };
  vi.stubGlobal("fetch", async (input, init = {}) => {
    const url = String(input);
    const page = JSON.parse(decodeURIComponent(init.headers[PAGE_STATE_HEADER]));
    if (url === "/api/events") {
      const stream = { page };
      const body = new ReadableStream({
        start(controller) {
          stream.send = (frame) => controller.enqueue(encoder.encode(`${JSON.stringify(frame)}\n`));
          stream.raw = (chunk) => controller.enqueue(chunk);
          stream.close = () => controller.close();
          init.signal?.addEventListener("abort", () => {
            stream.cancelled = true;
            controller.error(init.signal.reason);
          });
        },
      });
      host.streams.push(stream);
      return new Response(body);
    }
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    host.calls.push({ url, body, page });
    const result = await (routes[url] ?? builtIn[url])(body, page);
    return answer(result.body, result.view);
  });
  return host;
}

function fullFrame(seq, snapshot, page) {
  return { kind: "full", seq, snapshot, page: { revision: page.revision, view: page.view } };
}

function deltaFrame(seq, sessionId, revision, extra = {}) {
  return {
    kind: "conversation-delta",
    seq,
    sessionId,
    baseRevision: revision - 1,
    revision,
    conversationHead: {},
    fromIndex: 0,
    tailMessages: [],
    totalCount: 0,
    ...extra,
  };
}

function sessionSnapshot(sessionId, revision = 1, messages = []) {
  return {
    sessionListRevision: 1,
    workspaceRoot: "/project",
    workspaceBinding: "project",
    config: { activeModel: { providerId: "fixture", name: "model" } },
    activeSession: { sessionId },
    conversation: { revision, messages, approvalLevel: "default" },
    git: { branch: "main", selectedBranch: "topic", workLocation: "worktree" },
  };
}

describe("createWebHostApi extension and pending request routes", () => {
  beforeEach(() => {
    vi.stubGlobal("window", {
      location: { href: "http://127.0.0.1:18800/" },
      history: { state: null, replaceState() {} },
      addEventListener() {},
    });
    vi.stubGlobal("document", Object.assign(new EventTarget(), { visibilityState: "visible" }));
    vi.stubGlobal("localStorage", {
      getItem: () => "test-token",
      setItem() {},
      removeItem() {},
    });
  });

  afterEach(() => {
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
    await api.invokeExtensionPageRequest(page);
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
          body: page,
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

  test("sends the page's own view with every request and follows the moves it asked for", async () => {
    const host = fakeHost({
      "/api/reset": (_body, page) => ({
        body: sessionSnapshot("draft"),
        view: { ...page.view, sessionId: "draft" },
      }),
      "/api/subagent-viewer-target": ({ parentToolCallId }, page) => ({
        body: sessionSnapshot(page.view.sessionId),
        view: {
          ...page.view,
          ...(parentToolCallId ? { subagentToolCallId: parentToolCallId } : {}),
        },
      }),
    });
    const api = createWebHostApi();
    await api.bootstrap();
    await api.setSubagentViewerTarget("call-1");
    await api.poll();
    await api.openSession("session-b");
    await api.poll();
    await api.resetSession();
    await api.poll();

    assert.deepEqual(
      host.calls.filter(({ url }) => url === "/api/poll").map(({ page }) => page.view),
      [
        { sessionId: "session-a", paneSessionIds: [], subagentToolCallId: "call-1" },
        { sessionId: "session-b", paneSessionIds: [] },
        { sessionId: "draft", paneSessionIds: [] },
      ],
    );
    assert.equal(new Set(host.calls.map(({ page }) => page.pageId)).size, 1);
    assert.equal(new Set(host.calls.map(({ page }) => page.windowId)).size, 1);
  });

  test.each(["submit", "reset"])(
    "a %s that completes after a later navigation does not move the page back",
    async (operation) => {
      const release = Promise.withResolvers();
      const host = fakeHost({
        [`/api/${operation}`]: async (_body, page) => {
          await release.promise;
          const sessionId = operation === "submit" ? page.view.sessionId : "new-session";
          return { body: sessionSnapshot(sessionId, 9), view: { ...page.view, sessionId } };
        },
      });
      const api = createWebHostApi();
      await api.bootstrap();
      const pending =
        operation === "submit" ? api.submitUserTurn({ text: "Hello" }) : api.resetSession();
      await api.openSession("session-b");
      release.resolve();

      assert.deepEqual(await pending, sessionSnapshot("session-b"));
      await api.poll();
      assert.equal(host.calls.at(-1).page.view.sessionId, "session-b");
    },
  );

  test("a navigation replaced by a failing one does not move the page", async () => {
    const release = Promise.withResolvers();
    const host = fakeHost({
      "/api/sessions/open": async ({ sessionId }, page) => {
        if (sessionId === "missing") throw new Error("Session not found.");
        await release.promise;
        return { body: sessionSnapshot(sessionId), view: { ...page.view, sessionId } };
      },
    });
    const api = createWebHostApi();
    await api.bootstrap();
    const replaced = api.openSession("session-b");
    await assert.rejects(api.openSession("missing"));
    release.resolve();
    await replaced;
    await api.poll();
    assert.equal(host.calls.at(-1).page.view.sessionId, "session-a");
  });

  test.each([
    ["earlier", [0, 1]],
    ["later", [1, 0]],
  ])("reopening a subagent wins when the %s answer arrives first", async (_name, arrival) => {
    const answers = [];
    let hold = false;
    const host = fakeHost({
      "/api/subagent-viewer-target": async ({ parentToolCallId }, page) => {
        if (hold) await new Promise((resolve) => answers.push(resolve));
        const { subagentToolCallId: _previous, ...view } = page.view;
        return {
          body: sessionSnapshot(view.sessionId),
          view: { ...view, ...(parentToolCallId ? { subagentToolCallId: parentToolCallId } : {}) },
        };
      },
    });
    const api = createWebHostApi();
    await api.bootstrap();
    await api.setSubagentViewerTarget("call-1");
    hold = true;
    const moves = [api.setSubagentViewerTarget(null), api.setSubagentViewerTarget("call-1")];
    await vi.waitFor(() => assert.equal(answers.length, 2));
    for (const index of arrival) {
      answers[index]();
      await moves[index];
    }
    await api.poll();
    assert.equal(host.calls.at(-1).page.view.subagentToolCallId, "call-1");
  });

  test("changes to different parts of the view keep each other", async () => {
    const release = Promise.withResolvers();
    const host = fakeHost({
      "/api/sessions/split/visible": async ({ sessionIds }, page) => {
        await release.promise;
        return {
          body: sessionSnapshot(page.view.sessionId),
          view: { ...page.view, paneSessionIds: sessionIds },
        };
      },
    });
    const api = createWebHostApi();
    await api.bootstrap();
    const panes = api.setVisiblePaneSessions({ sessionIds: ["session-a", "session-b"] });
    await api.openSession("session-b");
    release.resolve();
    await panes;
    await api.poll();
    assert.deepEqual(host.calls.at(-1).page.view, {
      sessionId: "session-b",
      paneSessionIds: ["session-a", "session-b"],
    });
  });

  test("opens the stream after the bootstrap and applies only frames of the current view", async () => {
    const host = fakeHost();
    const api = createWebHostApi();
    const healthStates = [];
    api.subscribeEventStreamHealth((healthy) => healthStates.push(healthy));
    const updates = [];
    const unsubscribe = api.subscribeDreamUpdates((update) => updates.push(update));
    assert.equal(host.streams.length, 0);
    await api.bootstrap();
    await vi.waitFor(() => assert.equal(healthStates.at(-1), true));
    const [stream] = host.streams;
    assert.equal(stream.page.view.sessionId, "session-a");

    stream.send(fullFrame(1, sessionSnapshot("session-a"), stream.page));
    stream.send(deltaFrame(2, "session-a", 2));
    await vi.waitFor(() =>
      assert.deepEqual(
        updates.map(({ kind }) => kind),
        ["full", "conversation-delta"],
      ),
    );

    await api.openSession("session-b");
    await vi.waitFor(() => assert.equal(host.calls.at(-1).url, "/api/page-view"));
    const moved = host.calls.at(-1).page;
    assert.equal(moved.view.sessionId, "session-b");
    assert.ok(moved.revision > stream.page.revision);

    await new Promise((resolve) => setTimeout(resolve));

    // Frames sent before the host knew about the move are ignored.
    stream.send(deltaFrame(3, "session-a", 3));
    stream.send(fullFrame(4, sessionSnapshot("session-a", 4), stream.page));
    stream.send(fullFrame(5, sessionSnapshot("session-b"), moved));
    await vi.waitFor(() => assert.equal(updates.length, 3));
    assert.equal(updates[2].snapshot.activeSession.sessionId, "session-b");
    // The outdated frame could also mean that the host missed the move.
    assert.equal(host.calls.filter(({ url }) => url === "/api/page-view").length, 2);
    unsubscribe();
  });

  test("takes the view the host streams when a session of the page is gone", async () => {
    const host = fakeHost();
    const api = createWebHostApi();
    const updates = [];
    const unsubscribe = api.subscribeDreamUpdates((update) => updates.push(update));
    await api.bootstrap();
    await vi.waitFor(() => assert.equal(host.streams.length, 1));
    const { page } = host.streams[0];
    host.streams[0].send(
      fullFrame(1, sessionSnapshot("draft"), {
        ...page,
        view: { sessionId: "draft", paneSessionIds: [] },
      }),
    );
    await vi.waitFor(() => assert.equal(updates.length, 1));
    await api.poll();
    assert.equal(host.calls.at(-1).page.view.sessionId, "draft");
    unsubscribe();
  });

  test("tells the host again about a view it missed, even if only deltas arrive", async () => {
    let failing = true;
    const host = fakeHost({
      "/api/page-view": () => {
        if (failing) throw new Error("Offline");
        return { body: { ok: true } };
      },
    });
    const api = createWebHostApi();
    const updates = [];
    const unsubscribe = api.subscribeDreamUpdates((update) => updates.push(update));
    await api.bootstrap();
    await vi.waitFor(() => assert.equal(host.streams.length, 1));
    const [stream] = host.streams;
    stream.send(fullFrame(1, sessionSnapshot("session-a"), stream.page));
    await vi.waitFor(() => assert.equal(updates.length, 1));
    const syncs = () => host.calls.filter(({ url }) => url === "/api/page-view");
    await api.openSession("session-b");
    await vi.waitFor(() => assert.equal(syncs().length, 1));
    await new Promise((resolve) => setTimeout(resolve));
    failing = false;
    stream.send(deltaFrame(2, "session-a", 2));
    await vi.waitFor(() => assert.equal(syncs().length, 2));
    assert.equal(syncs().at(-1).page.view.sessionId, "session-b");
    unsubscribe();
  });

  test("describes the session to the host only while it is empty", async () => {
    const host = fakeHost({
      "/api/submit": (_body, page) => ({
        body: sessionSnapshot("session-a", 2, [{ id: 1 }]),
        view: page.view,
      }),
    });
    const api = createWebHostApi();
    await api.bootstrap();
    await api.poll();
    assert.deepEqual(host.calls.at(-1).page.draft, {
      workspaceRoot: "/project",
      workspaceBinding: "project",
      activeModel: { providerId: "fixture", name: "model" },
      approvalLevel: "default",
      workLocation: "worktree",
      gitBranch: "topic",
    });
    await api.submitUserTurn({ text: "Hello" });
    await api.poll();
    assert.equal(host.calls.at(-1).page.draft, undefined);
  });

  test("a hidden page gives up its connection and gets a new one when it is shown", async () => {
    const host = fakeHost();
    const api = createWebHostApi();
    const health = [];
    api.subscribeEventStreamHealth((healthy) => health.push(healthy));
    const unsubscribe = api.subscribeDreamUpdates(() => {});
    await api.bootstrap();
    await vi.waitFor(() => assert.equal(health.at(-1), true));
    const show = (state) => {
      document.visibilityState = state;
      document.dispatchEvent(new Event("visibilitychange"));
    };
    vi.useFakeTimers();
    try {
      show("hidden");
      await vi.advanceTimersByTimeAsync(60_000);
      assert.equal(host.streams[0].cancelled, true);
      assert.equal(host.streams.length, 1);
      assert.deepEqual(health, [false, true]);
      show("visible");
      await vi.advanceTimersByTimeAsync(0);
      assert.equal(host.streams.length, 2);
    } finally {
      vi.useRealTimers();
      unsubscribe();
    }
  });

  test("each stream retry releases its abort listener on timeout or cancellation", async () => {
    const host = fakeHost();
    const api = createWebHostApi();
    await api.bootstrap();
    vi.useFakeTimers();
    // The subscription outlives the individual connections and their retry timers.
    let subscription;
    vi.stubGlobal(
      "AbortController",
      class extends AbortController {
        constructor() {
          super();
          subscription ??= this.signal;
        }
      },
    );
    const revisions = [];
    const unsubscribe = api.subscribeDreamUpdates((update) =>
      revisions.push(update.snapshot.conversation.revision),
    );
    try {
      for (let i = 0; i < 4; i++) {
        await vi.advanceTimersByTimeAsync(i === 0 ? 0 : 250);
        assert.equal(host.streams.length, i + 1);
        const stream = host.streams[i];
        stream.send(fullFrame(1, sessionSnapshot("session-a", i + 1), stream.page));
        stream.close();
        await vi.advanceTimersByTimeAsync(0);
        assert.equal(getEventListeners(subscription, "abort").length, 1);
      }
      assert.deepEqual(revisions, [1, 2, 3, 4]);
      unsubscribe();
      assert.equal(getEventListeners(subscription, "abort").length, 0);
      assert.equal(vi.getTimerCount(), 0);
      await vi.advanceTimersByTimeAsync(10_000);
      assert.equal(host.streams.length, 4);
    } finally {
      unsubscribe();
      vi.useRealTimers();
    }
  });

  test("unsubscribing as the stream goes offline leaves no retry timer", async () => {
    const host = fakeHost();
    const api = createWebHostApi();
    await api.bootstrap();
    vi.useFakeTimers();
    const unsubscribe = api.subscribeDreamUpdates(() => {});
    try {
      await vi.advanceTimersByTimeAsync(0);
      const health = [];
      api.subscribeEventStreamHealth((healthy) => {
        health.push(healthy);
        if (!healthy) unsubscribe();
      });
      host.streams[0].close();
      await vi.advanceTimersByTimeAsync(0);
      assert.deepEqual(health, [true, false]);
      assert.equal(vi.getTimerCount(), 0);
    } finally {
      unsubscribe();
      vi.useRealTimers();
    }
  });

  test("keeps one stream when subscribers leave and come back", async () => {
    const host = fakeHost();
    const api = createWebHostApi();
    await api.bootstrap();
    const subscribe = () => api.subscribeDreamUpdates(() => {});
    const leave = subscribe();
    leave();
    const unsubscribe = subscribe();
    await vi.waitFor(() => assert.equal(host.streams.length, 1));
    await new Promise((resolve) => setTimeout(resolve));
    assert.equal(host.streams.filter(({ cancelled }) => !cancelled).length, 1);
    unsubscribe();
  });

  test("a copy of an open tab gets its own tool tabs", async () => {
    const host = fakeHost();
    const key = "spirit-tool-tabs-window";
    sessionStorage.setItem(key, "window-1");
    await createWebHostApi().bootstrap();
    assert.equal(host.calls.at(-1).page.windowId, "window-1");
    // Duplicating a hidden tab copies the ID it left in its storage.
    sessionStorage.setItem(key, "window-1");
    const copy = createWebHostApi();
    await vi.waitFor(async () => {
      await copy.bootstrap();
      assert.notEqual(host.calls.at(-1).page.windowId, "window-1");
    });
  });

  test.each([
    ["a sequence gap", deltaFrame(5, "session-a", 5)],
    ["a malformed delta", { kind: "conversation-delta", seq: 2, sessionId: "session-a" }],
    ["a malformed snapshot", { kind: "full", seq: 2, snapshot: { sessionListRevision: 1 } }],
  ])("connects again after %s", async (_name, frame) => {
    const host = fakeHost();
    const api = createWebHostApi();
    const updates = [];
    const unsubscribe = api.subscribeDreamUpdates((update) => updates.push(update));
    await api.bootstrap();
    await vi.waitFor(() => assert.equal(host.streams.length, 1));
    host.streams[0].send(fullFrame(1, sessionSnapshot("session-a"), host.streams[0].page));
    host.streams[0].send(frame);
    await vi.waitFor(() => assert.equal(host.streams.length, 2));
    host.streams[1].send(fullFrame(1, sessionSnapshot("session-a", 7), host.streams[1].page));
    await vi.waitFor(() => assert.equal(updates.length, 2));
    assert.equal(updates[1].snapshot.conversation.revision, 7);
    unsubscribe();
  });

  test("coalesces burst same-session conversation-delta lines in a chunk and reassembles split NDJSON frames", async () => {
    const host = fakeHost();
    const api = createWebHostApi();
    const updates = [];
    const unsub = api.subscribeDreamUpdates((update) => updates.push(update));
    await api.bootstrap();
    await vi.waitFor(() => assert.equal(host.streams.length, 1));
    const [stream] = host.streams;
    stream.send(fullFrame(0, sessionSnapshot("session-a", 0), stream.page));
    await vi.waitFor(() => assert.equal(updates.length, 1));
    updates.length = 0;

    // Enqueue 30 contiguous tailAppend deltas in a single chunk.
    const rawDeltas = [];
    let ndjsonBurst = "";
    for (let i = 1; i <= 30; i += 1) {
      const delta = {
        kind: "conversation-delta",
        seq: i,
        sessionId: "session-a",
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
    stream.raw(encoder.encode(ndjsonBurst));

    await vi.waitFor(() => assert.equal(updates.length, 1));
    assert.equal(updates[0].kind, "conversation-delta");
    assert.equal(updates[0].baseRevision, 0);
    assert.equal(updates[0].revision, 30);

    // Verify applying the single coalesced delta produces the exact same snapshot as applying all 30 sequentially.
    const baseSnapshot = {
      sessionListRevision: 1,
      activeSession: { sessionId: "session-a" },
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
      page: { revision: stream.page.revision, view: stream.page.view },
      snapshot: {
        sessionListRevision: 2,
        activeSession: { sessionId: "session-a" },
        conversation: {
          revision: 31,
          messages: [{ id: "m1", role: "assistant", content: largeContent }],
        },
      },
    })}\n`;
    const encodedLarge = encoder.encode(largeLine);
    for (let off = 0; off < encodedLarge.length; off += 1024) {
      stream.raw(encodedLarge.subarray(off, off + 1024));
    }

    await vi.waitFor(() => assert.equal(updates.length, 2));
    assert.equal(updates[1].kind, "full");
    assert.equal(updates[1].snapshot.conversation.messages[0].content.length, 32 * 1024);

    unsub();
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
});
