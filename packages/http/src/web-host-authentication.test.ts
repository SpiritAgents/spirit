import assert from "node:assert/strict";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { test } from "vitest";

import { hashRemoteControlToken } from "@spiritagent/remote-control";

import {
  createDesktopHttpHost,
  createDesktopHttpRequestHandler,
  isAllowedRequestHostHeader,
  isLoopbackHttpRequest,
} from "./http-host.js";
import {
  closeDesktopWebHostDeviceConnections,
  closeDesktopWebHostUnlistedDeviceConnections,
  isDesktopWebHostDeviceOnline,
  registerDesktopWebHostDeviceConnection,
} from "./web-host-state.js";

interface MockRequestOptions {
  method: string;
  url: string;
  host?: string | null;
  body?: unknown;
  token?: string;
  userAgent?: string;
  ip?: string;
}

interface MockResponse {
  statusCode: number;
  headers: Record<string, unknown>;
  body: string;
  setHeader(name: string, value: unknown): void;
  writeHead(statusCode: number, headers?: Record<string, unknown>): void;
  end(payload?: unknown): void;
  once(): void;
}

interface TestDevice {
  id: string;
  tokenHash: string;
  name: string;
  createdAt: string;
}

function makeRequest({
  method,
  url,
  host = "127.0.0.1:7788",
  body,
  token,
  userAgent,
  ip,
}: MockRequestOptions): IncomingMessage {
  const chunks = body === undefined ? [] : [Buffer.from(JSON.stringify(body), "utf8")];
  return {
    method,
    url,
    headers: {
      ...(host === null ? {} : { host }),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(userAgent ? { "user-agent": userAgent } : {}),
    },
    socket: { remoteAddress: ip ?? "127.0.0.1" },
    async *[Symbol.asyncIterator]() {
      for (const chunk of chunks) {
        yield chunk;
      }
    },
  } as unknown as IncomingMessage;
}

function makeResponse(): MockResponse {
  return {
    statusCode: 0,
    headers: {},
    body: "",
    setHeader(name: string, value: unknown) {
      this.headers[name] = value;
    },
    writeHead(statusCode: number, headers?: Record<string, unknown>) {
      this.statusCode = statusCode;
      Object.assign(this.headers, headers ?? {});
    },
    end(payload?: unknown) {
      this.body = payload === undefined ? "" : String(payload);
    },
    once() {},
  };
}

function makeDevice(id: string, token: string): TestDevice {
  return {
    id,
    tokenHash: hashRemoteControlToken(token),
    name: `Device ${id}`,
    createdAt: "2026-01-02T03:04:05.000Z",
  };
}

function makeHandler(devices: TestDevice[]) {
  const state: {
    devices: TestDevice[];
    commands: Array<{ command: string; payload: unknown }>;
    access: Array<{ token: string | undefined; metadata: unknown }>;
    pendingToken: string | undefined;
  } = { devices, commands: [], access: [], pendingToken: undefined };
  const handler = createDesktopHttpRequestHandler({
    host: "127.0.0.1",
    invokeHostCommand: async (command, payload) => {
      state.commands.push({ command, payload });
      return {};
    },
    auth: {
      requestAccess: async (token, metadata) => {
        state.access.push({ token, metadata });
        if (state.pendingToken === token) {
          return { code: "DEVICE_APPROVAL_REQUIRED", pairingId: "pending-device" };
        }
        const device = token
          ? state.devices.find((candidate) => candidate.tokenHash === hashRemoteControlToken(token))
          : undefined;
        return device ? { code: "OK", device } : { code: "TOKEN_REQUIRED" };
      },
    },
  });
  return { handler, state };
}

async function request(
  handler: ReturnType<typeof createDesktopHttpRequestHandler>,
  options: MockRequestOptions,
): Promise<MockResponse> {
  const response = makeResponse();
  await handler(makeRequest(options), response as unknown as ServerResponse);
  return response;
}

const deviceA = makeDevice("device-a", "fake-token-a");
const deviceB = makeDevice("device-b", "fake-token-b");

test("requires a valid device token for every API, including health", async () => {
  const { handler } = makeHandler([deviceA]);
  for (const options of [
    { method: "GET", url: "/api/health" },
    { method: "GET", url: "/api/health", token: "invalid-token" },
  ]) {
    const response = await request(handler, options);
    assert.equal(response.statusCode, 401);
    assert.equal(JSON.parse(response.body).code, "TOKEN_REQUIRED");
  }
});

test("allows independently authenticated devices concurrently", async () => {
  const { handler } = makeHandler([deviceA, deviceB]);
  const [first, second] = await Promise.all([
    request(handler, { method: "GET", url: "/api/health", token: "fake-token-a" }),
    request(handler, { method: "GET", url: "/api/health", token: "fake-token-b" }),
  ]);
  assert.equal(first.statusCode, 200);
  assert.equal(second.statusCode, 200);
});

test("rejects a removed device without affecting other devices", async () => {
  const { handler, state } = makeHandler([deviceA, deviceB]);
  state.devices = state.devices.filter((device) => device.id !== deviceA.id);

  const revoked = await request(handler, {
    method: "GET",
    url: "/api/health",
    token: "fake-token-a",
  });
  const allowed = await request(handler, {
    method: "GET",
    url: "/api/health",
    token: "fake-token-b",
  });
  assert.equal(revoked.statusCode, 401);
  assert.equal(allowed.statusCode, 200);
});

test("records connection metadata against the same device identity", async () => {
  const { handler, state } = makeHandler([deviceA]);
  const response = await request(handler, {
    method: "POST",
    url: "/api/bootstrap",
    token: "fake-token-a",
    userAgent: "Example Agent",
    ip: "127.0.0.1",
    body: {},
  });
  assert.equal(response.statusCode, 200);
  assert.deepEqual(state.access[0].metadata, {
    userAgent: "Example Agent",
    ip: "127.0.0.1",
    recordConnection: true,
  });
  assert.equal(state.commands[0].command, "bootstrap");
  assert.equal(state.devices.length, 1);
});

test("returns approval-required without running business commands for a pending token", async () => {
  const { handler, state } = makeHandler([]);
  state.pendingToken = "pending-fake-token";
  const response = await request(handler, {
    method: "POST",
    url: "/api/bootstrap",
    token: "pending-fake-token",
    body: {},
  });
  assert.equal(response.statusCode, 403);
  assert.equal(JSON.parse(response.body).code, "DEVICE_APPROVAL_REQUIRED");
  assert.equal(state.commands.length, 0);
});

test("API requests retain Host header validation before token authentication", async () => {
  const { handler } = makeHandler([deviceA]);
  const rejected = await request(handler, {
    method: "GET",
    url: "/api/health",
    host: "attacker.example.com:7788",
    token: "fake-token-a",
  });
  const missing = await request(handler, {
    method: "GET",
    url: "/api/health",
    host: null,
    token: "fake-token-a",
  });
  assert.equal(rejected.statusCode, 403);
  assert.equal(missing.statusCode, 403);
});

test("requires both the socket peer and the Host header to be loopback for OAuth", () => {
  const options = { method: "POST", url: "/api/providers/auth/begin" };
  assert.ok(isLoopbackHttpRequest(makeRequest({ ...options, host: "[::1]:7788", ip: "::1" })));
  assert.equal(isLoopbackHttpRequest(makeRequest({ ...options, ip: "192.168.1.10" })), false);
  assert.equal(
    isLoopbackHttpRequest(makeRequest({ ...options, host: "192.168.1.50:7788" })),
    false,
  );
});

test("isAllowedRequestHostHeader keeps configured host and wildcard rules", () => {
  assert.equal(isAllowedRequestHostHeader("127.0.0.1:7788", "127.0.0.1"), true);
  assert.equal(isAllowedRequestHostHeader("localhost", "127.0.0.1"), true);
  assert.equal(isAllowedRequestHostHeader("myhost.lan:7788", "myhost.lan"), true);
  assert.equal(isAllowedRequestHostHeader("attacker.com", "127.0.0.1"), false);
  assert.equal(isAllowedRequestHostHeader("192.168.1.5:7788", "192.168.1.5"), true);
  assert.equal(isAllowedRequestHostHeader("attacker.com:7788", "0.0.0.0"), false);
});

test("tracks concurrent streams and closes only the selected device connections", () => {
  let firstCloseCount = 0;
  let secondCloseCount = 0;
  const unregisterFirst = registerDesktopWebHostDeviceConnection(deviceA.id, () => {
    firstCloseCount += 1;
  });
  registerDesktopWebHostDeviceConnection(deviceA.id, () => {
    firstCloseCount += 1;
  });
  registerDesktopWebHostDeviceConnection(deviceB.id, () => {
    secondCloseCount += 1;
  });

  assert.equal(isDesktopWebHostDeviceOnline(deviceA.id), true);
  assert.equal(isDesktopWebHostDeviceOnline(deviceB.id), true);
  closeDesktopWebHostDeviceConnections(deviceA.id);
  assert.equal(firstCloseCount, 2);
  assert.equal(secondCloseCount, 0);
  assert.equal(isDesktopWebHostDeviceOnline(deviceA.id), false);
  assert.equal(isDesktopWebHostDeviceOnline(deviceB.id), true);

  unregisterFirst();
  closeDesktopWebHostDeviceConnections(deviceB.id);
  assert.equal(secondCloseCount, 1);

  registerDesktopWebHostDeviceConnection(deviceB.id, () => {
    secondCloseCount += 1;
  });
  assert.equal(secondCloseCount, 2);
  assert.equal(isDesktopWebHostDeviceOnline(deviceB.id), false);
});

test("createDesktopHttpHost reports /api/events connection lifecycle and closes stream on revocation", async () => {
  const deviceC = makeDevice("device-c-stream", "fake-token-c");
  const connectionEvents: Array<{ deviceId: string; connected: boolean; connectionId: string }> =
    [];
  const listeners = new Set<(event: unknown) => void>();
  let emitRevoked: (deviceId: string) => void = () => {};

  const host = createDesktopHttpHost({
    host: "127.0.0.1",
    port: 0,
    invokeHostCommand: async () => ({ ok: true }),
    subscribeHostUpdates: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    auth: {
      requestAccess: async (token) =>
        token === "fake-token-c" ? { code: "OK", device: deviceC } : { code: "TOKEN_REQUIRED" },
      onConnectionChanged: async (event) => {
        connectionEvents.push(event);
        return { active: true };
      },
      onDeviceRevoked: (listener) => {
        emitRevoked = listener;
        return () => {
          emitRevoked = () => {};
        };
      },
    },
  });

  const started = await host.start();
  let req: http.ClientRequest | undefined;
  try {
    const chunks: string[] = [];
    let ended = false;
    await new Promise<void>((resolve, reject) => {
      req = http.request(
        {
          hostname: "127.0.0.1",
          port: started.port,
          path: "/api/events",
          method: "GET",
          headers: {
            Host: `127.0.0.1:${started.port}`,
            Authorization: "Bearer fake-token-c",
          },
        },
        (res) => {
          assert.equal(res.statusCode, 200);
          res.setEncoding("utf8");
          res.once("data", (chunk: string) => {
            chunks.push(chunk);
            resolve();
          });
          res.on("data", (chunk: string) => chunks.push(chunk));
          res.on("end", () => {
            ended = true;
          });
          res.on("close", () => {
            ended = true;
          });
        },
      );
      req.on("error", reject);
      req.end();
    });

    assert.equal(connectionEvents.length, 1);
    assert.equal(connectionEvents[0].deviceId, deviceC.id);
    assert.equal(connectionEvents[0].connected, true);
    assert.equal(listeners.size, 1);

    // Revoking immediately unsubscribes and closes the live stream.
    emitRevoked(deviceC.id);
    assert.equal(listeners.size, 0);
    for (const listener of listeners) {
      listener({ secret: "MUST_NOT_DELIVER" });
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(ended, true);
    assert.equal(
      chunks.some((c) => c.includes("MUST_NOT_DELIVER")),
      false,
    );
    assert.equal(connectionEvents.length, 2);
    assert.equal(connectionEvents[1].connected, false);
  } finally {
    req?.destroy();
    await host.stop();
  }
});

test("closeDesktopWebHostUnlistedDeviceConnections closes active streams without permanently banning the device", () => {
  const deviceId = "device-unlisted-reconcile";
  let closed = 0;
  registerDesktopWebHostDeviceConnection(deviceId, () => {
    closed += 1;
  });
  assert.equal(isDesktopWebHostDeviceOnline(deviceId), true);

  closeDesktopWebHostUnlistedDeviceConnections(new Set());
  assert.equal(closed, 1);
  assert.equal(isDesktopWebHostDeviceOnline(deviceId), false);

  // Device can reconnect later if it was merely absent from a stale snapshot.
  const unregister = registerDesktopWebHostDeviceConnection(deviceId, () => {
    closed += 1;
  });
  assert.equal(closed, 1);
  assert.equal(isDesktopWebHostDeviceOnline(deviceId), true);
  unregister();
});

test("sends disconnect when a stream is revoked while onConnectionChanged(connected: true) is in flight", async () => {
  const deviceD = makeDevice("device-d-inflight", "fake-token-d");
  const connectionEvents: Array<{ deviceId: string; connected: boolean; connectionId: string }> =
    [];
  let resolveConnect: (() => void) | undefined;
  let markConnectStarted: (() => void) | undefined;
  const connectStarted = new Promise<void>((resolve) => {
    markConnectStarted = resolve;
  });
  let emitRevoked: (deviceId: string) => void = () => {};

  const host = createDesktopHttpHost({
    host: "127.0.0.1",
    port: 0,
    invokeHostCommand: async () => ({ ok: true }),
    subscribeHostUpdates: () => () => {},
    auth: {
      requestAccess: async (token) =>
        token === "fake-token-d" ? { code: "OK", device: deviceD } : { code: "TOKEN_REQUIRED" },
      onConnectionChanged: async (event) => {
        connectionEvents.push(event);
        if (event.connected) {
          await new Promise<void>((resolve) => {
            resolveConnect = resolve;
            markConnectStarted?.();
          });
          return { active: true };
        }
        return { active: false };
      },
      onDeviceRevoked: (listener) => {
        emitRevoked = listener;
        return () => {
          emitRevoked = () => {};
        };
      },
    },
  });

  const started = await host.start();
  let req: http.ClientRequest | undefined;
  try {
    req = http.request({
      hostname: "127.0.0.1",
      port: started.port,
      path: "/api/events",
      method: "GET",
      headers: {
        Host: `127.0.0.1:${started.port}`,
        Authorization: "Bearer fake-token-d",
      },
    });
    req.on("error", () => {});
    req.end();

    // Wait for connect RPC to enter flight.
    await connectStarted;

    // Revoke while connect RPC is still pending, then let connect resolve with { active: true }.
    emitRevoked(deviceD.id);
    resolveConnect?.();
    await new Promise((r) => setTimeout(r, 100));

    assert.equal(connectionEvents.length, 2);
    assert.equal(connectionEvents[0].connected, true);
    assert.equal(connectionEvents[1].connected, false);
    assert.equal(connectionEvents[1].connectionId, connectionEvents[0].connectionId);
  } finally {
    req?.destroy();
    await host.stop();
  }
});
