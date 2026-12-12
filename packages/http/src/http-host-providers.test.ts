import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { afterEach, describe, it } from "vitest";

import { createDesktopHttpHost, isLoopbackHttpRequest, type DesktopHttpHost } from "./http-host.js";

function createFakeRequest(options: {
  method: string;
  url: string;
  headers?: Record<string, string>;
  remoteAddress?: string;
}): IncomingMessage {
  return {
    method: options.method,
    url: options.url,
    headers: options.headers ?? {},
    socket: { remoteAddress: options.remoteAddress ?? "127.0.0.1" },
  } as unknown as IncomingMessage;
}

describe("HTTP /api/providers/* routes and loopbackAvailable detection", () => {
  let host: DesktopHttpHost | undefined;

  afterEach(async () => {
    if (host) {
      await host.stop();
      host = undefined;
    }
  });

  it("classifies loopback vs remote HTTP requests accurately", () => {
    assert.equal(
      isLoopbackHttpRequest(
        createFakeRequest({
          method: "POST",
          url: "/api/providers/auth/begin",
          headers: { host: "127.0.0.1:7788" },
          remoteAddress: "127.0.0.1",
        }),
      ),
      true,
    );
    assert.equal(
      isLoopbackHttpRequest(
        createFakeRequest({
          method: "POST",
          url: "/api/providers/auth/begin",
          headers: { host: "[::1]:7788" },
          remoteAddress: "::1",
        }),
      ),
      true,
    );
    assert.equal(
      isLoopbackHttpRequest(
        createFakeRequest({
          method: "POST",
          url: "/api/providers/auth/begin",
          headers: { host: "192.168.1.50:7788" },
          remoteAddress: "192.168.1.10",
        }),
      ),
      false,
    );
    assert.equal(
      isLoopbackHttpRequest(
        createFakeRequest({
          method: "POST",
          url: "/api/providers/auth/begin",
          headers: { host: "127.0.0.1:7788", "x-forwarded-for": "203.0.113.5" },
          remoteAddress: "127.0.0.1",
        }),
      ),
      false,
    );
  });

  it("routes /api/providers/* and enforces server-side loopbackAvailable on /api/providers/auth/begin", async () => {
    const dispatched: Array<{ command: string; payload: unknown }> = [];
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
      async invokeHostCommand(command, payload) {
        dispatched.push({ command, payload });
        return { ok: true };
      },
      logger: { log() {}, error() {} },
    });
    const state = await host.start();
    const baseUrl = state.url!;

    // Direct loopback call -> loopbackAvailable: true
    const res1 = await fetch(`${baseUrl}/api/providers/auth/begin`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ extensionId: "built-in/demo", providerId: "demo" }),
    });
    assert.equal(res1.status, 200);
    assert.deepEqual(dispatched[0], {
      command: "providerAuthBegin",
      payload: {
        request: {
          extensionId: "built-in/demo",
          providerId: "demo",
          loopbackAvailable: true,
        },
      },
    });

    // Forwarded (non-same-host) call attempting to spoof loopbackAvailable: true -> forced to false!
    const res2 = await fetch(`${baseUrl}/api/providers/auth/begin`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
        "X-Forwarded-For": "203.0.113.5",
      },
      body: JSON.stringify({
        extensionId: "built-in/demo",
        providerId: "demo",
        loopbackAvailable: true,
      }),
    });
    assert.equal(res2.status, 200);
    assert.deepEqual(dispatched[1], {
      command: "providerAuthBegin",
      payload: {
        request: {
          extensionId: "built-in/demo",
          providerId: "demo",
          loopbackAvailable: false,
        },
      },
    });

    // Catalog GET route
    const res3 = await fetch(`${baseUrl}/api/providers/catalog?locale=en-US`, {
      headers: { Authorization: "Bearer test-token" },
    });
    assert.equal(res3.status, 200);
    assert.deepEqual(dispatched[2], {
      command: "providerListCatalog",
      payload: { request: { locale: "en-US" } },
    });

    // Connect with manualModels
    const res4 = await fetch(`${baseUrl}/api/providers/connect`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        extensionId: "built-in/demo",
        providerId: "demo",
        manualModels: [{ name: "manual-1" }],
      }),
    });
    assert.equal(res4.status, 200);
    assert.deepEqual(dispatched[3], {
      command: "providerConnect",
      payload: {
        request: {
          extensionId: "built-in/demo",
          providerId: "demo",
          manualModels: [{ name: "manual-1" }],
        },
      },
    });

    // Manual models add & remove
    const res5 = await fetch(`${baseUrl}/api/providers/manual-models/add`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        instanceId: "demo",
        models: [{ name: "manual-2" }],
      }),
    });
    assert.equal(res5.status, 200);
    assert.deepEqual(dispatched[4], {
      command: "providerManualModelsAdd",
      payload: {
        request: {
          instanceId: "demo",
          models: [{ name: "manual-2" }],
        },
      },
    });

    const res6 = await fetch(`${baseUrl}/api/providers/manual-models/remove`, {
      method: "POST",
      headers: {
        Authorization: "Bearer test-token",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        instanceId: "demo",
        modelName: "manual-2",
      }),
    });
    assert.equal(res6.status, 200);
    assert.deepEqual(dispatched[5], {
      command: "providerManualModelsRemove",
      payload: {
        request: {
          instanceId: "demo",
          modelName: "manual-2",
        },
      },
    });
  });
});
