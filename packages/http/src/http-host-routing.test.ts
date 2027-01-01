import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  PAGE_STATE_HEADER,
  PAGE_VIEW_HEADER,
  type PageState,
  type PageView,
} from "@spiritagent/api/types";

import { createDesktopHttpHost } from "./http-host.js";
import { writeJson } from "./http-io.js";
import { createApiRouter } from "./routes/index.js";

it("skips serialization after disconnect but reports errors for a live response", async () => {
  const request = new IncomingMessage(new Socket());
  const response = new ServerResponse(request);
  const payload = {
    toJSON() {
      throw new Error("Cannot serialize snapshot");
    },
  };
  try {
    await expect(writeJson(request, response, 200, payload)).rejects.toThrow(
      "Cannot serialize snapshot",
    );
    response.destroy();
    await expect(writeJson(request, response, 200, payload)).resolves.toBeUndefined();
    expect(response.headersSent).toBe(false);
  } finally {
    request.socket.destroy();
  }
});

it("rejects duplicate static route registrations at router creation time", () => {
  expect(() =>
    createApiRouter({
      staticRoutes: [
        { method: "GET", path: "/api/demo", handler: () => ({ a: 1 }) },
        { method: "GET", path: "/api/demo", handler: () => ({ a: 2 }) },
      ],
    }),
  ).toThrow(/Duplicate API route registration/);
});

describe("HTTP route dispatch and payload validation", () => {
  const dispatched: Array<{ command: string; payload: unknown }> = [];
  const host = createDesktopHttpHost({
    host: "127.0.0.1",
    port: 0,
    auth: {
      async requestAccess(token) {
        if (token !== "test-token") return { code: "TOKEN_REQUIRED" };
        return {
          code: "OK",
          device: { id: "dev-1", name: "Test", createdAt: new Date().toISOString() },
        };
      },
    },
    async invokeHostCommand(command, payload) {
      dispatched.push({ command, payload });
      return { ok: true };
    },
    logger: { log() {}, error() {} },
  });
  let baseUrl: string;
  const headers = { Authorization: "Bearer test-token", "Content-Type": "application/json" };

  beforeAll(async () => {
    const state = await host.start();
    baseUrl = state.url!;
  });
  beforeEach(() => {
    dispatched.length = 0;
  });
  afterAll(async () => {
    await host.stop();
  });

  function post(path: string, body: unknown, extraHeaders?: Record<string, string>) {
    return fetch(`${baseUrl}/api/${path}`, {
      method: "POST",
      headers: { ...headers, ...extraHeaders },
      body: JSON.stringify(body),
    });
  }

  it("distinguishes unknown paths from methods disallowed on registered routes", async () => {
    for (const [path, method, allow] of [
      ["does-not-exist", "GET"],
      ["health", "POST", "GET"],
      ["bootstrap", "GET", "POST"],
      ["events", "POST", "GET"],
      ["host/media/image", "GET", "POST"],
      ["host/media/video", "GET", "POST"],
    ]) {
      const response = await fetch(`${baseUrl}/api/${path}`, { method, headers });
      expect(response.status, path).toBe(allow ? 405 : 404);
      if (allow) expect(response.headers.get("allow"), path).toBe(allow);
    }
    expect(dispatched).toEqual([]);
  });

  it("rejects malformed JSON and command payloads before dispatch", async () => {
    const badJson = await fetch(`${baseUrl}/api/sessions/delete`, {
      method: "POST",
      headers,
      body: "{not-valid-json",
    });
    expect(badJson.status).toBe(400);
    for (const [path, body] of [
      ["bootstrap", ["unexpected"]],
      ["sessions/delete", {}],
      ["continue", { messageId: "42" }],
      ["sessions/split/model", { sessionId: "sess-1" }],
      ["sessions/split/model", { sessionId: "sess-1", modelRef: { providerId: "p", name: " " } }],
      ["approval", { approvalLevel: "always-yes" }],
      ["approval", { decision: { kind: "guidance" } }],
      ["extensions/host-reply", { ok: true }],
    ] as const) {
      expect((await post(path, body)).status, path).toBe(400);
    }
    expect(dispatched).toEqual([]);
  });

  it("normalizes session and workspace requests", async () => {
    const health = await fetch(`${baseUrl}/api/health`, { headers });
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true });
    const modelRef = { providerId: "provider-a", name: "model-1" };
    const config = { activeModel: modelRef };
    const split = { sessionId: "sess-1", modelRef };
    const turn = {
      text: "hello",
      chipNavigateMeta: [{ kind: "workspaceFile", sourceTabId: "source" }],
    };
    expect((await post("config", config)).status).toBe(200);
    expect((await post("sessions/split/model", split)).status).toBe(200);
    expect((await post("submit", { ...turn, sessionId: "  sess-1  " })).status).toBe(200);
    expect((await post("git/checkout", { branch: "feature/demo" })).status).toBe(200);
    expect((await post("workspace/explorer", { relativePath: "" })).status).toBe(200);
    expect(dispatched).toEqual([
      { command: "updateConfig", payload: { request: config } },
      { command: "switchPaneModel", payload: { request: split } },
      { command: "submitUserTurn", payload: { ...turn, sessionId: "sess-1" } },
      {
        command: "checkoutGitBranch",
        payload: { branch: "feature/demo", discardLocalChanges: false },
      },
      { command: "listWorkspaceExplorerChildren", payload: { relativePath: "" } },
    ]);
  });

  it("forwards the target pane on approval, fork and compact", async () => {
    const sessionId = "sess-pane-2";
    const approval = { approvalLevel: "bypass-approval", sessionId };
    const fork = { messageId: 42, sessionId };
    expect((await post("approval", approval)).status).toBe(200);
    expect((await post("fork-session", fork)).status).toBe(200);
    expect((await post("compact", { sessionId })).status).toBe(200);
    expect(dispatched).toEqual([
      { command: "setApprovalLevel", payload: approval },
      { command: "forkSession", payload: { request: fork } },
      { command: "compactHistory", payload: { sessionId } },
    ]);
  });

  it("forwards explicit installation consent and rejects ambiguous poll input", async () => {
    const request = { sessionId: "session", advance: true, confirmInstall: "prompt" };
    const poll = "providers/auth/poll";
    expect((await post(poll, { ...request, confirmInstall: true })).status).toBe(400);
    expect((await post(poll, { ...request, authorizationCode: "code" })).status).toBe(400);
    expect((await post(poll, { ...request, advance: false })).status).toBe(400);
    expect((await post(poll, request)).status).toBe(200);
    expect(dispatched).toEqual([{ command: "providerAuthPoll", payload: { request } }]);
  });

  it("prevents forwarded requests from claiming loopback OAuth support", async () => {
    const provider = { extensionId: "built-in/demo", providerId: "demo" };
    expect((await post("providers/auth/begin", provider)).status).toBe(200);
    const forwarded = await post(
      "providers/auth/begin",
      { ...provider, loopbackAvailable: true },
      {
        "X-Forwarded-For": "203.0.113.5",
      },
    );
    expect(forwarded.status).toBe(200);
    expect(dispatched).toEqual([
      {
        command: "providerAuthBegin",
        payload: { request: { ...provider, loopbackAvailable: true } },
      },
      {
        command: "providerAuthBegin",
        payload: { request: { ...provider, loopbackAvailable: false } },
      },
    ]);
  });

  it("forwards catalog locale, manual models and nullable preferences", async () => {
    const catalog = await fetch(`${baseUrl}/api/providers/catalog?locale=en-US`, { headers });
    expect(catalog.status).toBe(200);
    const connect = {
      extensionId: "built-in/demo",
      providerId: "demo",
      manualModels: [{ name: "manual-1" }],
    };
    const add = {
      instanceId: "demo",
      models: [
        {
          name: "manual-2",
          protocol: "second",
          profile: { effort: { values: ["none", "medium", "max"] } },
          metadata: { object: "model", ownedBy: "team", createdAtUnixSeconds: 123 },
        },
      ],
    };
    const model = { instanceId: "demo", modelName: "manual-2" };
    const replace = { ...add, expectedModels: connect.manualModels };
    const preferences = { ...model, patch: { effort: "high", serviceTier: null } };
    expect((await post("providers/connect", connect)).status).toBe(200);
    expect((await post("providers/manual-models/add", add)).status).toBe(200);
    expect((await post("providers/manual-models/replace", replace)).status).toBe(200);
    expect((await post("providers/models/preferences", preferences)).status).toBe(200);
    expect((await post("providers/manual-models/remove", model)).status).toBe(200);
    expect(dispatched).toEqual([
      { command: "providerListCatalog", payload: { request: { locale: "en-US" } } },
      { command: "providerConnect", payload: { request: connect } },
      { command: "providerManualModelsAdd", payload: { request: add } },
      { command: "providerManualModelsReplace", payload: { request: replace } },
      { command: "providerModelsUpdatePreferences", payload: { request: preferences } },
      { command: "providerManualModelsRemove", payload: { request: model } },
    ]);
  });

  it("forwards MCP app requests and link previews", async () => {
    const read = { server: "demo", uri: "ui://demo/widget" };
    const call = { server: "demo", tool: "refresh", arguments: { step: 1 } };
    const context = { appId: "app-1", server: "demo", text: "selected: item-2" };
    const preview = { url: "https://example.com/" };
    expect((await post("mcp-apps/read-resource", read)).status).toBe(200);
    expect((await post("mcp-apps/call-tool", call)).status).toBe(200);
    expect((await post("mcp-apps/update-model-context", context)).status).toBe(200);
    expect((await post("link-preview", preview)).status).toBe(200);
    expect(dispatched).toEqual([
      { command: "mcpAppReadResource", payload: { request: read } },
      { command: "mcpAppCallTool", payload: { request: call } },
      { command: "mcpAppUpdateModelContext", payload: { request: context } },
      { command: "fetchLinkPreview", payload: { request: preview } },
    ]);
  });

  it("scopes extension UI and workspace tab requests to the web window", async () => {
    const extensionId = "personal/demo";
    const action = { id: extensionId, actionId: "auth.start", params: { scope: "repo" } };
    const view = {
      extensionId,
      kind: "view",
      contributionId: "setup",
      instanceId: "req-1",
      method: "state.get",
      params: { page: 1 },
    };
    const tab = {
      extensionId,
      kind: "tab",
      contributionId: "notes",
      instanceId: "tab-1",
      method: "notes.list",
      params: { limit: 10 },
    };
    const chrome = {
      extensionId,
      instanceId: "tab-1",
      patch: { title: "Updated Notes", dirty: true },
    };
    const link = { url: "https://example.com/pr/1", sourceTabId: "tab-1" };
    const tabs = { expectedRevision: 3, tabs: [], activeTabId: "" };
    const reply = { requestId: "host-req-1", ok: true, result: { response: 0 } };
    expect((await post("extensions/action", action)).status).toBe(200);
    const page = { ...tab, kind: "page", instanceId: "page-1" };
    expect((await post("extensions/page-request", { ...page, kind: "unknown" })).status).toBe(400);
    expect((await post("extensions/page-request", page)).status).toBe(200);
    expect((await post("extensions/page-request", { ...view })).status).toBe(200);
    expect((await post("extensions/page-request", { ...tab })).status).toBe(200);
    expect((await post("extensions/tab-chrome", chrome)).status).toBe(200);
    expect((await post("extensions/open-link", link)).status).toBe(200);
    const searched = {
      extensionId: "personal/demo",
      contributionId: "notes",
      path: ["folder"],
    };
    const query = { ...searched, pickerId: "picker", query: "", scope: "tab" };
    expect((await post("extensions/search", { ...query, scope: "files" })).status).toBe(400);
    expect((await post("extensions/search", { ...query, path: "folder" })).status).toBe(400);
    expect((await post("extensions/search", query)).status).toBe(200);
    expect((await post("extensions/search-run", { ...searched, id: "a" })).status).toBe(200);
    expect((await fetch(`${baseUrl}/api/workspace/tool-tabs`, { headers })).status).toBe(200);
    expect((await post("workspace/tool-tabs", tabs)).status).toBe(200);
    expect((await post("extensions/host-reply", reply)).status).toBe(200);
    expect(dispatched).toEqual([
      { command: "invokeExtensionAction", payload: { request: action } },
      { command: "invokeExtensionPageRequest", payload: { windowId: "web", ...page } },
      { command: "invokeExtensionPageRequest", payload: { windowId: "web", ...view } },
      { command: "invokeExtensionPageRequest", payload: { windowId: "web", ...tab } },
      { command: "setExtensionTabChrome", payload: { windowId: "web", ...chrome } },
      { command: "openExtensionLink", payload: { windowId: "web", ...link } },
      { command: "queryExtensionSearch", payload: { windowId: "web", ...query } },
      { command: "runExtensionSearchItem", payload: { windowId: "web", ...searched, id: "a" } },
      { command: "getWorkspaceToolTabs", payload: { windowId: "web" } },
      { command: "syncWorkspaceToolTabs", payload: { windowId: "web", ...tabs } },
      { command: "replyExtensionHostRequest", payload: { request: reply } },
    ]);
  });
});

describe("requests of browser pages", () => {
  const view: PageView = { sessionId: "session-é", paneSessionIds: ["session-é"] };
  const page: PageState = { pageId: "page-1", windowId: "window-1", revision: 2, view };
  const moved: PageView = { ...view, subagentToolCallId: "call-1" };
  const calls: unknown[] = [];
  const snapshot = (revision: number) => ({
    sessionListRevision: 1,
    activeSession: { sessionId: view.sessionId },
    conversation: { revision, messages: [], isBusy: false },
  });
  let send!: (frame: { snapshot: unknown; revision: number; view: PageView }) => void;
  let pageClosed = false;
  const host = createDesktopHttpHost({
    host: "127.0.0.1",
    port: 0,
    auth: {
      async requestAccess() {
        return {
          code: "OK",
          device: { id: "dev-1", name: "Test", createdAt: new Date().toISOString() },
        };
      },
    },
    async invokeHostCommand(command) {
      calls.push(["host", command]);
      return { ok: true };
    },
    pages: {
      async invoke(state, command, payload) {
        calls.push(["page", state, command, payload]);
        return { result: { ok: true }, view: moved };
      },
      async sync(state) {
        calls.push(["sync", state]);
      },
      async open(_state, listener) {
        send = listener.send;
        return () => {
          pageClosed = true;
        };
      },
    },
    logger: { log() {}, error() {} },
  });
  let baseUrl: string;
  const header = (value: unknown) => ({
    [PAGE_STATE_HEADER]: encodeURIComponent(JSON.stringify(value)),
    Authorization: "Bearer test-token",
  });
  const post = (path: string, headers: Record<string, string> = {}) =>
    fetch(`${baseUrl}/api/${path}`, {
      method: "POST",
      headers: { Authorization: "Bearer test-token", ...headers },
    });

  beforeAll(async () => {
    baseUrl = (await host.start()).url!;
  });
  beforeEach(() => {
    calls.length = 0;
  });
  afterAll(async () => {
    await host.stop();
  });

  it("runs a command on the page's view and answers with the view it left", async () => {
    const response = await post("poll", header(page));
    expect(response.status).toBe(200);
    expect(JSON.parse(decodeURIComponent(response.headers.get(PAGE_VIEW_HEADER)!))).toEqual(moved);
    expect(calls).toEqual([["page", page, "poll", undefined]]);

    calls.length = 0;
    const plain = await post("poll");
    expect(plain.headers.get(PAGE_VIEW_HEADER)).toBeNull();
    expect(calls).toEqual([["host", "poll"]]);
  });

  it("takes a new view only from a valid page state", async () => {
    expect((await post("page-view", header(page))).status).toBe(200);
    expect(calls).toEqual([["sync", page]]);
    calls.length = 0;
    expect((await post("page-view")).status).toBe(400);
    expect((await post("poll", { [PAGE_STATE_HEADER]: "%7B" })).status).toBe(400);
    expect((await post("poll", header({ ...page, view: {} }))).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("streams a full snapshot whenever the page's view changes and deltas in between", async () => {
    const abort = new AbortController();
    const response = await fetch(`${baseUrl}/api/events`, {
      headers: header(page),
      signal: abort.signal,
    });
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    const lines: Array<Record<string, unknown>> = [];
    let buffered = "";
    const read = async (count: number) => {
      while (lines.length < count) {
        buffered += (await reader.read()).value ?? "";
        const parts = buffered.split("\n");
        buffered = parts.pop()!;
        lines.push(...parts.filter(Boolean).map((line) => JSON.parse(line)));
      }
    };
    send({ snapshot: snapshot(1), revision: 2, view });
    send({ snapshot: snapshot(2), revision: 2, view });
    send({ snapshot: snapshot(3), revision: 3, view: moved });
    await read(3);
    expect(lines.map(({ kind, page: sent }) => [kind, sent])).toEqual([
      ["full", { revision: 2, view }],
      ["conversation-delta", undefined],
      ["full", { revision: 3, view: moved }],
    ]);
    abort.abort();
    await expect.poll(() => pageClosed).toBe(true);
  });
});
