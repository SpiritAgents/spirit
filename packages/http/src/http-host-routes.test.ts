import { afterEach, describe, expect, it } from "vitest";
import { createDesktopHttpHost, type DesktopHttpHost } from "./http-host.js";

describe("createDesktopHttpHost automation, extension settings, and requestId routes", () => {
  let host: DesktopHttpHost | undefined;

  afterEach(async () => {
    if (host) {
      await host.stop();
      host = undefined;
    }
  });

  async function startTestHost(
    handler: (command: string, payload: unknown) => Promise<unknown>,
  ): Promise<{ baseUrl: string; headers: Record<string, string> }> {
    host = createDesktopHttpHost({
      host: "127.0.0.1",
      port: 0,
      auth: {
        async requestAccess(token) {
          if (token === "test-token") {
            return {
              code: "OK",
              device: {
                id: "dev-1",
                name: "Test",
                createdAt: new Date().toISOString(),
                lastSeenAt: new Date().toISOString(),
              },
            };
          }
          return { code: "TOKEN_REQUIRED" };
        },
      },
      invokeHostCommand: handler,
      logger: { log() {}, error() {} },
    });
    const state = await host.start();
    return {
      baseUrl: state.url!,
      headers: {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      },
    };
  }

  it("routes all automation CRUD endpoints and extension settings to matching host commands", async () => {
    const invoked: Array<{ command: string; payload: unknown }> = [];
    const { baseUrl, headers } = await startTestHost(async (command, payload) => {
      invoked.push({ command, payload });
      if (command === "listAutomations") {
        return [{ id: "auto/1", title: "Daily summary", enabled: true }];
      }
      if (command === "getAutomation") {
        const id = (payload as { automationId?: string } | undefined)?.automationId;
        if (id === "missing") {
          return undefined;
        }
        return { definition: { id, title: "Daily summary" }, runs: [] };
      }
      return { ok: true, command };
    });

    const listRes = await fetch(`${baseUrl}/api/automations`, { headers });
    expect(listRes.status).toBe(200);
    expect(await listRes.json()).toEqual([{ id: "auto/1", title: "Daily summary", enabled: true }]);

    const encodedId = encodeURIComponent("auto/1");
    const getRes = await fetch(`${baseUrl}/api/automations/${encodedId}`, { headers });
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({
      definition: { id: "auto/1", title: "Daily summary" },
      runs: [],
    });

    const missingRes = await fetch(`${baseUrl}/api/automations/missing`, { headers });
    expect(missingRes.status).toBe(200);
    expect(await missingRes.json()).toBeNull();

    const createPayload = { title: "Nightly", overview: "Run checks", enabled: true };
    const createRes = await fetch(`${baseUrl}/api/automations`, {
      method: "POST",
      headers,
      body: JSON.stringify(createPayload),
    });
    expect(createRes.status).toBe(200);

    const updatePatch = { title: "Nightly v2" };
    const updateRes = await fetch(`${baseUrl}/api/automations/${encodedId}`, {
      method: "POST",
      headers,
      body: JSON.stringify(updatePatch),
    });
    expect(updateRes.status).toBe(200);

    const deleteRes = await fetch(`${baseUrl}/api/automations/${encodedId}/delete`, {
      method: "POST",
      headers,
    });
    expect(deleteRes.status).toBe(200);

    const enabledRes = await fetch(`${baseUrl}/api/automations/${encodedId}/enabled`, {
      method: "POST",
      headers,
      body: JSON.stringify({ enabled: false }),
    });
    expect(enabledRes.status).toBe(200);

    const settingsRes = await fetch(`${baseUrl}/api/extensions/settings`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        id: "ext.sample",
        values: { token: "abc", retries: 3, active: true },
      }),
    });
    expect(settingsRes.status).toBe(200);

    const malformedRes = await fetch(`${baseUrl}/api/automations/%E0%A4%A`, { headers });
    expect(malformedRes.status).toBe(400);

    const unknownSubrouteRes = await fetch(`${baseUrl}/api/automations/${encodedId}/unknown`, {
      method: "POST",
      headers,
    });
    expect(unknownSubrouteRes.status).toBe(404);

    expect(invoked).toEqual([
      { command: "listAutomations", payload: undefined },
      { command: "getAutomation", payload: { automationId: "auto/1" } },
      { command: "getAutomation", payload: { automationId: "missing" } },
      { command: "createAutomation", payload: { request: createPayload } },
      { command: "updateAutomation", payload: { automationId: "auto/1", patch: updatePatch } },
      { command: "deleteAutomation", payload: { automationId: "auto/1" } },
      { command: "setAutomationEnabled", payload: { automationId: "auto/1", enabled: false } },
      {
        command: "updateExtensionSettings",
        payload: {
          request: { id: "ext.sample", values: { token: "abc", retries: 3, active: true } },
        },
      },
    ]);
  });

  it("preserves requestId when forwarding /api/approval and /api/questions", async () => {
    const invoked: Array<{ command: string; payload: unknown }> = [];
    const { baseUrl, headers } = await startTestHost(async (command, payload) => {
      invoked.push({ command, payload });
      return { ok: true };
    });

    const approvalRes = await fetch(`${baseUrl}/api/approval`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        requestId: "approval-req-42",
        decision: { kind: "allow" },
        sessionId: "sess-9",
      }),
    });
    expect(approvalRes.status).toBe(200);

    const questionsRes = await fetch(`${baseUrl}/api/questions`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        requestId: "question-req-99",
        result: { status: "answered", answers: [] },
        sessionId: "sess-9",
      }),
    });
    expect(questionsRes.status).toBe(200);

    expect(invoked).toEqual([
      {
        command: "replyPendingApproval",
        payload: {
          request: {
            requestId: "approval-req-42",
            decision: { kind: "allow" },
            sessionId: "sess-9",
          },
        },
      },
      {
        command: "replyPendingQuestions",
        payload: {
          request: {
            requestId: "question-req-99",
            result: { status: "answered", answers: [] },
            sessionId: "sess-9",
          },
        },
      },
    ]);
  });

  it("routes POST /api/locale to syncLocale with the requested locale payload", async () => {
    const invoked: Array<{ command: string; payload: unknown }> = [];
    const { baseUrl, headers } = await startTestHost(async (command, payload) => {
      invoked.push({ command, payload });
      return { ok: true, locale: (payload as { request?: { locale?: string } })?.request?.locale };
    });

    const res = await fetch(`${baseUrl}/api/locale`, {
      method: "POST",
      headers,
      body: JSON.stringify({ locale: "zh-Hans-CN" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, locale: "zh-Hans-CN" });
    expect(invoked).toEqual([
      {
        command: "syncLocale",
        payload: { request: { locale: "zh-Hans-CN" } },
      },
    ]);
  });
});
