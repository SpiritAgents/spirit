import { afterEach, describe, expect, it } from "vitest";

import { createDesktopHttpHost, type DesktopHttpHost } from "./http-host.js";
import { createApiRouter } from "./routes/index.js";

describe("createDesktopHttpHost route dispatch and payload validation", () => {
  let host: DesktopHttpHost | undefined;

  afterEach(async () => {
    if (host) {
      await host.stop();
      host = undefined;
    }
  });

  async function startTestHost() {
    const dispatched: Array<{ command: string; payload: unknown }> = [];
    host = createDesktopHttpHost({
      host: "127.0.0.1",
      port: 0,
      auth: {
        async requestAccess(token) {
          if (token === "valid-token") {
            return {
              code: "OK",
              device: {
                id: "dev-1",
                name: "Test Device",
                createdAt: new Date().toISOString(),
                lastSeenAt: new Date().toISOString(),
              },
            };
          }
          return { code: "TOKEN_REQUIRED" };
        },
      },
      async invokeHostCommand(command, payload) {
        dispatched.push({ command, payload });
        if (
          command === "getAutomation" &&
          (payload as { automationId?: string })?.automationId === "missing"
        ) {
          return undefined;
        }
        return { ok: true, command };
      },
      logger: { log() {}, error() {} },
    });

    const state = await host.start();
    const baseUrl = state.url!;
    const authHeaders = {
      Authorization: "Bearer valid-token",
      "Content-Type": "application/json",
    };
    return { baseUrl, authHeaders, dispatched };
  }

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

  it("returns 404 on unknown routes and 405 with Allow header on wrong HTTP methods", async () => {
    const { baseUrl, authHeaders, dispatched } = await startTestHost();

    const notFound = await fetch(`${baseUrl}/api/does-not-exist`, {
      method: "GET",
      headers: authHeaders,
    });
    expect(notFound.status).toBe(404);

    const unknownAutoSub = await fetch(`${baseUrl}/api/automations/auto-1/unknown`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(unknownAutoSub.status).toBe(404);

    const wrongHealthMethod = await fetch(`${baseUrl}/api/health`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(wrongHealthMethod.status).toBe(405);
    expect(wrongHealthMethod.headers.get("allow")).toBe("GET");

    const wrongBootstrapMethod = await fetch(`${baseUrl}/api/bootstrap`, {
      method: "GET",
      headers: authHeaders,
    });
    expect(wrongBootstrapMethod.status).toBe(405);
    expect(wrongBootstrapMethod.headers.get("allow")).toBe("POST");

    const wrongEventsMethod = await fetch(`${baseUrl}/api/events`, {
      method: "POST",
      headers: authHeaders,
    });
    expect(wrongEventsMethod.status).toBe(405);
    expect(wrongEventsMethod.headers.get("allow")).toBe("GET");

    const wrongAutoItemMethod = await fetch(`${baseUrl}/api/automations/auto-1`, {
      method: "DELETE",
      headers: authHeaders,
    });
    expect(wrongAutoItemMethod.status).toBe(405);
    expect(wrongAutoItemMethod.headers.get("allow")).toBe("GET, POST");

    const wrongAutoDeleteMethod = await fetch(`${baseUrl}/api/automations/auto-1/delete`, {
      method: "GET",
      headers: authHeaders,
    });
    expect(wrongAutoDeleteMethod.status).toBe(405);
    expect(wrongAutoDeleteMethod.headers.get("allow")).toBe("POST");

    expect(dispatched).toEqual([]);
  });

  it("returns 400 on malformed JSON, wrong types, missing required fields, and malformed modelRef", async () => {
    const { baseUrl, authHeaders, dispatched } = await startTestHost();

    // Malformed JSON syntax
    const badJson = await fetch(`${baseUrl}/api/sessions/delete`, {
      method: "POST",
      headers: authHeaders,
      body: "{not-valid-json",
    });
    expect(badJson.status).toBe(400);

    // Non-object JSON body
    const arrayBody = await fetch(`${baseUrl}/api/bootstrap`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify(["unexpected"]),
    });
    expect(arrayBody.status).toBe(400);

    // Missing required string field (must NOT coerce to "")
    const missingSessionId = await fetch(`${baseUrl}/api/sessions/delete`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({}),
    });
    expect(missingSessionId.status).toBe(400);

    // Wrong type for required finite number (must NOT coerce to NaN)
    const badMessageId = await fetch(`${baseUrl}/api/continue`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ messageId: "42" }),
    });
    expect(badMessageId.status).toBe(400);

    // Wrong type for boolean
    const badLoop = await fetch(`${baseUrl}/api/loop`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ enabled: "yes" }),
    });
    expect(badLoop.status).toBe(400);

    // Malformed modelRef on /api/sessions/split/model
    for (const badPayload of [
      { sessionId: "sess-1" },
      { sessionId: "sess-1", modelRef: null },
      { sessionId: "sess-1", modelRef: { providerId: 123, name: "model-1" } },
      { sessionId: "sess-1", modelRef: { providerId: "", name: "" } },
      { sessionId: "sess-1", modelRef: { providerId: "provider-a", name: "  " } },
    ]) {
      const res = await fetch(`${baseUrl}/api/sessions/split/model`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify(badPayload),
      });
      expect(res.status).toBe(400);
    }

    // Invalid automation ID percent encoding
    const badAutoId = await fetch(`${baseUrl}/api/automations/%E0%A4%A`, {
      method: "GET",
      headers: authHeaders,
    });
    expect(badAutoId.status).toBe(400);

    // Invalid approval level / decision
    const badApproval = await fetch(`${baseUrl}/api/approval`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ approvalLevel: "always-yes" }),
    });
    expect(badApproval.status).toBe(400);

    const badDecision = await fetch(`${baseUrl}/api/approval`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ decision: { kind: "guidance" } }),
    });
    expect(badDecision.status).toBe(400);

    // Nothing invalid should have reached invokeHostCommand
    expect(dispatched).toEqual([]);
  });

  it("dispatches valid requests across domain route modules with exact typed payloads", async () => {
    const { baseUrl, authHeaders, dispatched } = await startTestHost();

    // GET /api/health
    const healthRes = await fetch(`${baseUrl}/api/health`, { headers: authHeaders });
    expect(healthRes.status).toBe(200);
    expect(await healthRes.json()).toEqual({ ok: true });

    // POST /api/config strips legacy planMode, apiBase, and apiKey
    const configRes = await fetch(`${baseUrl}/api/config`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        activeModel: { providerId: "provider-a", name: "model-1" },
        apiBase: "http://127.0.0.1:9999/v1",
        apiKey: "sk-legacy-should-be-dropped",
        agentMode: "agent",
        planMode: true,
      }),
    });
    expect(configRes.status).toBe(200);

    // POST /api/providers/models/preferences forwards field-level patch with set and null clear
    const modelUpdateRes = await fetch(`${baseUrl}/api/providers/models/preferences`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        instanceId: "provider-a",
        modelName: "model-1",
        patch: { effort: "high", serviceTier: null },
      }),
    });
    expect(modelUpdateRes.status).toBe(200);

    // POST /api/sessions/split/model with valid modelRef
    const splitModelRes = await fetch(`${baseUrl}/api/sessions/split/model`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        sessionId: "sess-1",
        modelRef: { providerId: "provider-a", name: "model-1" },
      }),
    });
    expect(splitModelRes.status).toBe(200);

    // POST /api/submit with chipNavigateMeta
    const submitRes = await fetch(`${baseUrl}/api/submit`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        text: "hello",
        sessionId: "  sess-1  ",
        chipNavigateMeta: [{ kind: "workspaceFile", isPlan: true }],
      }),
    });
    expect(submitRes.status).toBe(200);

    // POST /api/git/checkout
    const checkoutRes = await fetch(`${baseUrl}/api/git/checkout`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ branch: "feature/demo" }),
    });
    expect(checkoutRes.status).toBe(200);

    // Dynamic automation routes (GET missing -> null, POST enabled)
    const missingAutoRes = await fetch(`${baseUrl}/api/automations/missing`, {
      method: "GET",
      headers: authHeaders,
    });
    expect(missingAutoRes.status).toBe(200);
    expect(await missingAutoRes.json()).toBeNull();

    const enableAutoRes = await fetch(`${baseUrl}/api/automations/auto%2F1/enabled`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ enabled: true }),
    });
    expect(enableAutoRes.status).toBe(200);

    // Workspace root explorer with empty relativePath ("")
    const explorerRes = await fetch(`${baseUrl}/api/workspace/explorer`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ relativePath: "" }),
    });
    expect(explorerRes.status).toBe(200);

    expect(dispatched).toEqual([
      {
        command: "updateConfig",
        payload: {
          request: {
            activeModel: { providerId: "provider-a", name: "model-1" },
            agentMode: "agent",
          },
        },
      },
      {
        command: "providerModelsUpdatePreferences",
        payload: {
          request: {
            instanceId: "provider-a",
            modelName: "model-1",
            patch: { effort: "high", serviceTier: null },
          },
        },
      },
      {
        command: "switchPaneModel",
        payload: {
          request: {
            sessionId: "sess-1",
            modelRef: { providerId: "provider-a", name: "model-1" },
          },
        },
      },
      {
        command: "submitUserTurn",
        payload: {
          text: "hello",
          sessionId: "sess-1",
          chipNavigateMeta: [{ kind: "workspaceFile", isPlan: true }],
        },
      },
      {
        command: "checkoutGitBranch",
        payload: {
          branch: "feature/demo",
          discardLocalChanges: false,
        },
      },
      {
        command: "getAutomation",
        payload: { automationId: "missing" },
      },
      {
        command: "setAutomationEnabled",
        payload: { automationId: "auto/1", enabled: true },
      },
      {
        command: "listWorkspaceExplorerChildren",
        payload: { relativePath: "" },
      },
    ]);
  });

  it("forwards optional sessionId on loop, approval level, fork, and compact routes", async () => {
    const { baseUrl, authHeaders, dispatched } = await startTestHost();

    expect(
      (
        await fetch(`${baseUrl}/api/loop`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ enabled: true, sessionId: "sess-pane-2" }),
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await fetch(`${baseUrl}/api/approval`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ approvalLevel: "bypass-approval", sessionId: "sess-pane-2" }),
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await fetch(`${baseUrl}/api/fork-session`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ messageId: 42, sessionId: "sess-pane-2" }),
        })
      ).status,
    ).toBe(200);

    expect(
      (
        await fetch(`${baseUrl}/api/compact`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ sessionId: "sess-pane-2" }),
        })
      ).status,
    ).toBe(200);

    expect(dispatched).toEqual([
      {
        command: "setLoopEnabled",
        payload: { enabled: true, sessionId: "sess-pane-2" },
      },
      {
        command: "setApprovalLevel",
        payload: { approvalLevel: "bypass-approval", sessionId: "sess-pane-2" },
      },
      {
        command: "forkSession",
        payload: { request: { messageId: 42, sessionId: "sess-pane-2" } },
      },
      {
        command: "compactHistory",
        payload: { sessionId: "sess-pane-2" },
      },
    ]);
  });
});
