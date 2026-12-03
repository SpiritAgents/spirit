import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { HostService } from "../src/host-service.js";
import type { SessionManager } from "../src/session-manager.js";

test("remote RPC exposes pairing without leaking secrets into notifications", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "server-remote-control-"));
  const events: Array<{ method: string; params: unknown }> = [];
  const host = new HostService(dataDir, {} as SessionManager, (method, params) =>
    events.push({ method, params }),
  );
  try {
    await host.handle("remote.registerHost", {
      instanceId: "test-instance",
      pid: process.pid,
      host: "127.0.0.1",
      port: 7788,
    });
    await host.handle("remote.enable", {});
    const enrollment = (await host.handle("remote.pair", {
      ownerClientId: "desktop-test",
      origin: "http://127.0.0.1:7788",
      output: "svg",
    })) as { token: string };
    const access = (await host.handle("remote.requestAccess", {
      token: enrollment.token,
      userAgent: "Example Browser",
    })) as { code: string };
    assert.equal(access.code, "DEVICE_APPROVAL_REQUIRED");
    const state = (await host.handle("remote.getState", {})) as {
      pendingPairing: Record<string, unknown>;
    };
    assert.equal(state.pendingPairing.ownerClientId, "desktop-test");
    assert.equal("tokenHash" in state.pendingPairing, false);
    assert.equal("token" in state.pendingPairing, false);
    assert.ok(events.some((event) => event.method === "remote.confirmationRequested"));
    assert.ok(events.every((event) => !JSON.stringify(event.params).includes(enrollment.token)));
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("remote.reportConnection tracks cross-process online status and remote.revokeDevice broadcasts revocation", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "server-remote-control-presence-"));
  const events: Array<{ method: string; params: unknown }> = [];
  const host = new HostService(dataDir, {} as SessionManager, (method, params) =>
    events.push({ method, params }),
  );
  try {
    await host.handle("remote.registerHost", {
      instanceId: "workbench-instance-1",
      pid: process.pid,
      host: "127.0.0.1",
      port: 18502,
    });
    await host.handle("remote.enable", {});
    const enrollment = (await host.handle("remote.pair", {
      ownerClientId: "desktop-test",
      origin: "http://127.0.0.1:18502",
    })) as { token: string };
    const req = (await host.handle("remote.requestAccess", {
      token: enrollment.token,
      userAgent: "Example Browser",
    })) as { code: string; pairingId: string };
    assert.equal(req.code, "DEVICE_APPROVAL_REQUIRED");
    const approved = (await host.handle("remote.approvePairing", {
      pairingId: req.pairingId,
      ownerClientId: "desktop-test",
    })) as { devices: Array<{ id: string; status: string }> };
    const deviceId = approved.devices[0]!.id;
    assert.equal(approved.devices[0]!.status, "offline");

    // Two concurrent /api/events streams reported by the HTTP host process.
    const c1 = (await host.handle("remote.reportConnection", {
      instanceId: "workbench-instance-1",
      deviceId,
      connectionId: "conn-1",
      connected: true,
    })) as { active: boolean };
    assert.equal(c1.active, true);
    await host.handle("remote.reportConnection", {
      instanceId: "workbench-instance-1",
      deviceId,
      connectionId: "conn-2",
      connected: true,
    });

    const onlineState = (await host.handle("remote.getState", {})) as {
      devices: Array<{ id: string; status: string }>;
    };
    assert.equal(onlineState.devices[0]!.status, "online");

    // Closing one stream keeps the device online until the second stream closes.
    await host.handle("remote.reportConnection", {
      instanceId: "workbench-instance-1",
      deviceId,
      connectionId: "conn-1",
      connected: false,
    });
    const stillOnline = (await host.handle("remote.getState", {})) as {
      devices: Array<{ id: string; status: string }>;
    };
    assert.equal(stillOnline.devices[0]!.status, "online");

    // Revoking broadcasts remote.deviceRevoked and rejects subsequent connection reports.
    await host.handle("remote.revokeDevice", { deviceId });
    assert.ok(
      events.some(
        (event) =>
          event.method === "remote.deviceRevoked" &&
          (event.params as { deviceId?: string })?.deviceId === deviceId,
      ),
    );
    const afterRevoke = (await host.handle("remote.reportConnection", {
      instanceId: "workbench-instance-1",
      deviceId,
      connectionId: "conn-3",
      connected: true,
    })) as { active: boolean };
    assert.equal(afterRevoke.active, false);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("transient host lease staleness does not wipe live connections once heartbeat recovers", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "server-remote-control-lease-"));
  const host = new HostService(dataDir, {} as SessionManager);
  try {
    await host.handle("remote.registerHost", {
      instanceId: "workbench-instance-lease",
      pid: process.pid,
      host: "127.0.0.1",
      port: 18503,
    });
    await host.handle("remote.enable", {});
    const enrollment = (await host.handle("remote.pair", {
      ownerClientId: "desktop-test",
      origin: "http://127.0.0.1:18503",
    })) as { token: string };
    const req = (await host.handle("remote.requestAccess", {
      token: enrollment.token,
      userAgent: "Example Browser",
    })) as { code: string; pairingId: string };
    const approved = (await host.handle("remote.approvePairing", {
      pairingId: req.pairingId,
      ownerClientId: "desktop-test",
    })) as { devices: Array<{ id: string }> };
    const deviceId = approved.devices[0]!.id;

    await host.handle("remote.reportConnection", {
      instanceId: "workbench-instance-lease",
      deviceId,
      connectionId: "conn-live",
      connected: true,
    });

    // Simulate a brief heartbeat stall (>30s old).
    const leasePath = join(dataDir, "server", "remote-control-host.json");
    await writeFile(
      leasePath,
      JSON.stringify({
        instanceId: "workbench-instance-lease",
        pid: process.pid,
        host: "127.0.0.1",
        port: 18503,
        startedAt: Date.now() - 60_000,
        heartbeatAt: Date.now() - 60_000,
      }),
      "utf8",
    );
    const staleState = (await host.handle("remote.getState", {})) as {
      hostAvailable: boolean;
      devices: Array<{ id: string; status: string }>;
    };
    assert.equal(staleState.hostAvailable, false);
    assert.equal(staleState.devices[0]!.status, "offline");

    // Once the same host refreshes its heartbeat, live connections are preserved.
    await host.handle("remote.registerHost", {
      instanceId: "workbench-instance-lease",
      pid: process.pid,
      host: "127.0.0.1",
      port: 18503,
    });
    const recoveredState = (await host.handle("remote.getState", {})) as {
      hostAvailable: boolean;
      devices: Array<{ id: string; status: string }>;
    };
    assert.equal(recoveredState.hostAvailable, true);
    assert.equal(recoveredState.devices[0]!.status, "online");
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("concurrent revokeDevice wins over in-flight reportConnection", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "server-remote-control-race-"));
  const host = new HostService(dataDir, {} as SessionManager);
  try {
    await host.handle("remote.registerHost", {
      instanceId: "workbench-instance-race",
      pid: process.pid,
      host: "127.0.0.1",
      port: 18504,
    });
    await host.handle("remote.enable", {});
    const enrollment = (await host.handle("remote.pair", {
      ownerClientId: "desktop-test",
      origin: "http://127.0.0.1:18504",
    })) as { token: string };
    const req = (await host.handle("remote.requestAccess", {
      token: enrollment.token,
      userAgent: "Example Browser",
    })) as { code: string; pairingId: string };
    const approved = (await host.handle("remote.approvePairing", {
      pairingId: req.pairingId,
      ownerClientId: "desktop-test",
    })) as { devices: Array<{ id: string }> };
    const deviceId = approved.devices[0]!.id;

    // Launch connect report and revoke concurrently so revoke executes while connect awaits read().
    const [connectResult] = await Promise.all([
      host.handle("remote.reportConnection", {
        instanceId: "workbench-instance-race",
        deviceId,
        connectionId: "conn-race",
        connected: true,
      }) as Promise<{ active: boolean }>,
      host.handle("remote.revokeDevice", { deviceId }),
    ]);
    assert.equal(connectResult.active, false);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});
