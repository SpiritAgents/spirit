import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "vitest";

import type { DesktopSnapshot } from "@spiritagent/api/types";
import { loadConfig, setSpiritDataDirOverride } from "@spiritagent/sessions/host/storage";

import {
  memoizeShallowObject,
  projectConfigSlices,
  sameWebHostSnapshot,
  shallowObjectsEqual,
} from "./snapshot-slices.js";

const tempDirs: string[] = [];
afterEach(async () => {
  setSpiritDataDirOverride(undefined);
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

const SHARED_POLICY: DesktopSnapshot["remoteControl"]["policy"] = {
  healthRequiresAuth: true,
  cors: "same-origin",
  allowHttpLan: true,
  allowRemoteControl: true,
};

function makeRemoteControlSnapshot(): DesktopSnapshot["remoteControl"] {
  return {
    policy: SHARED_POLICY,
    config: {
      enabled: true,
      host: "127.0.0.1",
      port: 3777,
      hasCompletedPairing: true,
    },
    status: {
      state: "running",
      host: "127.0.0.1",
      port: 3777,
      url: "http://127.0.0.1:3777",
    },
    pendingPairing: {
      id: "pair-1",
      origin: "http://127.0.0.1:3777",
      ownerClientId: "desktop-1",
      createdAt: "2026-01-01T00:00:00.000Z",
    },
    devices: [
      {
        id: "dev-1",
        name: "Workstation",
        createdAt: "2026-01-01T00:00:00.000Z",
        status: "online",
      },
    ],
  };
}

describe("shallowObjectsEqual", () => {
  it("compares typed objects without unsafe casts", () => {
    const base = { host: "127.0.0.1", port: 3777, enabled: true };
    assert.equal(shallowObjectsEqual(base, base), true);
    assert.equal(shallowObjectsEqual(base, { host: "127.0.0.1", port: 3777, enabled: true }), true);
    assert.equal(
      shallowObjectsEqual(base, { host: "127.0.0.1", port: 3778, enabled: true }),
      false,
    );
    assert.equal(
      shallowObjectsEqual(
        { a: 1, b: undefined } as { a: number; b?: number },
        { a: 1 } as { a: number; b?: number },
      ),
      false,
    );
    assert.equal(shallowObjectsEqual({ score: Number.NaN }, { score: Number.NaN }), true);
  });
});

describe("sameWebHostSnapshot", () => {
  it("treats structurally equal remote control snapshots as equal", () => {
    const left = makeRemoteControlSnapshot();
    const right = makeRemoteControlSnapshot();
    assert.equal(sameWebHostSnapshot(left, left), true);
    assert.equal(sameWebHostSnapshot(left, right), true);
  });

  it("detects diffs across policy, config, status, pendingPairing, and devices", () => {
    const base = makeRemoteControlSnapshot();

    assert.equal(sameWebHostSnapshot(base, { ...base, policy: { ...SHARED_POLICY } }), false);
    assert.equal(
      sameWebHostSnapshot(base, { ...base, config: { ...base.config, port: 4000 } }),
      false,
    );
    assert.equal(
      sameWebHostSnapshot(base, { ...base, status: { ...base.status, state: "stopped" } }),
      false,
    );
    assert.equal(sameWebHostSnapshot(base, { ...base, pendingPairing: undefined }), false);
    assert.equal(
      sameWebHostSnapshot(base, {
        ...base,
        pendingPairing: { ...base.pendingPairing!, id: "pair-2" },
      }),
      false,
    );
    assert.equal(sameWebHostSnapshot(base, { ...base, devices: [] }), false);
    assert.equal(
      sameWebHostSnapshot(base, {
        ...base,
        devices: [{ ...base.devices[0]!, status: "offline" }],
      }),
      false,
    );
  });
});

describe("memoizeShallowObject & projectConfigSlices", () => {
  it("reuses shallow clones until a property mutates", () => {
    const source = { state: "idle", pendingCount: 0, processedCount: 0 };
    const first = memoizeShallowObject(source);
    const second = memoizeShallowObject(source);
    assert.notEqual(first, source);
    assert.equal(first, second);

    source.processedCount = 1;
    const third = memoizeShallowObject(source);
    assert.notEqual(third, first);
    assert.equal(third.processedCount, 1);
  });

  it("caches config projections by config reference and invalidates when fields change", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-slices-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);

    const config = await loadConfig();
    const first = projectConfigSlices(config, "/tmp/ws", true);
    const second = projectConfigSlices(config, "/tmp/ws", true);

    assert.equal(first.configSlice, second.configSlice);
    assert.equal(first.availableWorkspaces, second.availableWorkspaces);
    assert.equal(first.remoteControl, second.remoteControl);
    assert.equal(first.dreamsSettings, second.dreamsSettings);

    config.agentMode = "plan";
    const afterModeChange = projectConfigSlices(config, "/tmp/ws", true);
    assert.notEqual(afterModeChange.configSlice, first.configSlice);
    assert.equal(afterModeChange.configSlice.agentMode, "plan");

    const rev1 = projectConfigSlices(config, "/tmp/ws", true, 1);
    const rev1Again = projectConfigSlices(config, "/tmp/ws", true, 1);
    assert.equal(rev1.configSlice, rev1Again.configSlice);
    assert.equal(rev1.configSlice.providerRevision, 1);

    const rev2 = projectConfigSlices(config, "/tmp/ws", true, 2);
    assert.notEqual(rev2.configSlice, rev1.configSlice);
    assert.equal(rev2.configSlice.providerRevision, 2);
  });
});
