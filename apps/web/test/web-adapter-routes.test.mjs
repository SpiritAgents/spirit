import assert from "node:assert/strict";
import { afterEach, describe, test, vi } from "vitest";

import { createWebHostApi } from "../src/adapters/web.ts";

describe("createWebHostApi automation, extension settings, and requestId requests", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  test("sends expected routes and normalizes null getAutomation response to undefined", async () => {
    const calls = [];
    vi.stubGlobal("window", {
      location: { href: "http://127.0.0.1:18800/" },
      history: { state: null, replaceState() {} },
    });
    vi.stubGlobal("localStorage", {
      getItem: () => "test-token",
      setItem() {},
      removeItem() {},
    });
    vi.stubGlobal("fetch", async (url, init = {}) => {
      const method = init.method ?? "GET";
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ method, url: String(url), body });

      if (String(url).endsWith("/api/automations/missing")) {
        return new Response(JSON.stringify(null), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (String(url).endsWith("/api/automations")) {
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });

    const api = createWebHostApi();
    assert.deepEqual(await api.listAutomations(), []);
    assert.equal(await api.getAutomation("missing"), undefined);
    await api.createAutomation({
      title: "Daily",
      overview: "Check",
      trigger: { kind: "interval", everyMinutes: 60 },
      workspaceRoot: "/tmp/ws",
      modelRef: { providerId: "p", name: "m" },
      approvalLevel: "default",
    });
    await api.updateAutomation("auto/1", { title: "Updated" });
    await api.deleteAutomation("auto/1");
    await api.setAutomationEnabled("auto/1", false);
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
        { method: "GET", url: "/api/automations", body: undefined },
        { method: "GET", url: "/api/automations/missing", body: undefined },
        {
          method: "POST",
          url: "/api/automations",
          body: {
            title: "Daily",
            overview: "Check",
            trigger: { kind: "interval", everyMinutes: 60 },
            workspaceRoot: "/tmp/ws",
            modelRef: { providerId: "p", name: "m" },
            approvalLevel: "default",
          },
        },
        { method: "POST", url: "/api/automations/auto%2F1", body: { title: "Updated" } },
        { method: "POST", url: "/api/automations/auto%2F1/delete", body: undefined },
        { method: "POST", url: "/api/automations/auto%2F1/enabled", body: { enabled: false } },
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
    vi.stubGlobal("window", {
      location: { href: "http://127.0.0.1:18800/" },
      history: { state: null, replaceState() {} },
    });
    vi.stubGlobal("localStorage", {
      getItem: () => "test-token",
      setItem() {},
      removeItem() {},
    });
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
    await api.invokeExtensionViewRequest({
      extensionId: "personal/demo",
      viewId: "setup",
      requestId: "r1",
      method: "ping",
    });
    await api.invokeExtensionTabRequest({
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
          url: "/api/extensions/view-request",
          body: {
            extensionId: "personal/demo",
            viewId: "setup",
            requestId: "r1",
            method: "ping",
          },
        },
        {
          method: "POST",
          url: "/api/extensions/tab-request",
          body: {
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
});
