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
});
