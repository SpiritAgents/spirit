import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import {
  applyWorkspaceCapabilityTrustDecision,
  clearWorkspaceCapabilityTrustSessionForTests,
  evaluateWorkspaceCapabilityTrustGate,
  loadWorkspaceCapabilityTrustStore,
  loadWorkspaceCapabilityTrustStoreSync,
  persistPermanentWorkspaceCapabilityTrust,
  WORKSPACE_CAPABILITY_TRUST_VERSION,
  workspaceCapabilityTrustPath,
} from "./workspace-trust.js";

test("concurrent persistPermanentWorkspaceCapabilityTrust calls are serialized and lose no records", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-trust-concurrent-"));
  try {
    await Promise.all([
      persistPermanentWorkspaceCapabilityTrust(dataDir, "hooks", "/repo-1", "h1"),
      persistPermanentWorkspaceCapabilityTrust(dataDir, "hooks", "/repo-2", "h2"),
      persistPermanentWorkspaceCapabilityTrust(dataDir, "tasks", "/repo-1", "t1"),
      persistPermanentWorkspaceCapabilityTrust(dataDir, "tasks", "/repo-3", "t3"),
      persistPermanentWorkspaceCapabilityTrust(dataDir, "mcp", "/repo-1", "m1"),
      persistPermanentWorkspaceCapabilityTrust(dataDir, "mcp", "/repo-2", "m2"),
      persistPermanentWorkspaceCapabilityTrust(dataDir, "mcp", "/repo-3", "m3"),
    ]);

    const asyncStore = await loadWorkspaceCapabilityTrustStore(dataDir);
    const syncStore = loadWorkspaceCapabilityTrustStoreSync(dataDir);
    assert.deepEqual(syncStore, asyncStore);

    assert.deepEqual(asyncStore.hooks.map((e) => `${e.workspaceRoot}:${e.contentHash}`).sort(), [
      "/repo-1:h1",
      "/repo-2:h2",
    ]);
    assert.deepEqual(asyncStore.tasks.map((e) => `${e.workspaceRoot}:${e.contentHash}`).sort(), [
      "/repo-1:t1",
      "/repo-3:t3",
    ]);
    assert.deepEqual(asyncStore.mcp.map((e) => `${e.workspaceRoot}:${e.contentHash}`).sort(), [
      "/repo-1:m1",
      "/repo-2:m2",
      "/repo-3:m3",
    ]);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("legacy on-disk trust store without tasks/mcp keys normalizes to empty arrays in sync and async loaders", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-trust-legacy-"));
  try {
    await writeFile(
      workspaceCapabilityTrustPath(dataDir),
      JSON.stringify({
        version: WORKSPACE_CAPABILITY_TRUST_VERSION,
        hooks: [
          {
            workspaceRoot: "/repo",
            contentHash: "h1",
            decision: "allow",
            decidedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      }),
      "utf8",
    );

    const asyncStore = await loadWorkspaceCapabilityTrustStore(dataDir);
    const syncStore = loadWorkspaceCapabilityTrustStoreSync(dataDir);
    assert.deepEqual(syncStore, asyncStore);
    assert.equal(asyncStore.hooks.length, 1);
    assert.deepEqual(asyncStore.tasks, []);
    assert.deepEqual(asyncStore.mcp, []);
  } finally {
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("evaluateWorkspaceCapabilityTrustGate handles none, needsPrompt, allow, hashChanged, and denied consistently", async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-trust-gate-"));
  try {
    // Missing root or hash -> none
    assert.deepEqual(
      await evaluateWorkspaceCapabilityTrustGate({
        spiritDataDir: dataDir,
        kind: "tasks",
        workspaceRoot: undefined,
        contentHash: "hash-1",
        items: [{ id: "a" }],
      }),
      { status: "none" },
    );
    assert.deepEqual(
      await evaluateWorkspaceCapabilityTrustGate({
        spiritDataDir: dataDir,
        kind: "tasks",
        workspaceRoot: "/repo",
        contentHash: undefined,
        items: [{ id: "a" }],
      }),
      { status: "none" },
    );

    // Untrusted -> needsPrompt with items resolved lazily
    let itemCalls = 0;
    const first = await evaluateWorkspaceCapabilityTrustGate({
      spiritDataDir: dataDir,
      kind: "tasks",
      workspaceRoot: "/repo",
      contentHash: "hash-1",
      items: () => {
        itemCalls += 1;
        return [{ id: "a" }];
      },
    });
    assert.deepEqual(first, {
      status: "needsPrompt",
      workspaceRoot: "/repo",
      contentHash: "hash-1",
      hashChanged: false,
      items: [{ id: "a" }],
    });
    assert.equal(itemCalls, 1);

    // Session deny suppresses re-prompt without invoking items thunk
    await applyWorkspaceCapabilityTrustDecision({
      spiritDataDir: dataDir,
      kind: "tasks",
      workspaceRoot: "/repo",
      contentHash: "hash-1",
      decision: "deny",
    });
    assert.deepEqual(
      await evaluateWorkspaceCapabilityTrustGate({
        spiritDataDir: dataDir,
        kind: "tasks",
        workspaceRoot: "/repo",
        contentHash: "hash-1",
        items: () => {
          itemCalls += 1;
          return [{ id: "a" }];
        },
      }),
      { status: "denied" },
    );
    assert.equal(itemCalls, 1);

    // Permanent trust allows matching hash and flags hashChanged on mismatch
    clearWorkspaceCapabilityTrustSessionForTests();
    await persistPermanentWorkspaceCapabilityTrust(dataDir, "tasks", "/repo", "hash-1");
    assert.deepEqual(
      await evaluateWorkspaceCapabilityTrustGate({
        spiritDataDir: dataDir,
        kind: "tasks",
        workspaceRoot: "/repo",
        contentHash: "hash-1",
        items: [{ id: "a" }],
      }),
      { status: "allow", contentHash: "hash-1", hashChanged: false },
    );
    const changed = await evaluateWorkspaceCapabilityTrustGate({
      spiritDataDir: dataDir,
      kind: "tasks",
      workspaceRoot: "/repo",
      contentHash: "hash-2",
      items: [{ id: "b" }],
    });
    assert.deepEqual(changed, {
      status: "needsPrompt",
      workspaceRoot: "/repo",
      contentHash: "hash-2",
      hashChanged: true,
      items: [{ id: "b" }],
    });

    // Session allow with stale permanent record reports hashChanged: true
    await applyWorkspaceCapabilityTrustDecision({
      spiritDataDir: dataDir,
      kind: "tasks",
      workspaceRoot: "/repo",
      contentHash: "hash-2",
      decision: "allowOnce",
    });
    assert.deepEqual(
      await evaluateWorkspaceCapabilityTrustGate({
        spiritDataDir: dataDir,
        kind: "tasks",
        workspaceRoot: "/repo",
        contentHash: "hash-2",
        items: [{ id: "b" }],
      }),
      { status: "allow", contentHash: "hash-2", hashChanged: true },
    );
  } finally {
    clearWorkspaceCapabilityTrustSessionForTests();
    await rm(dataDir, { recursive: true, force: true });
  }
});
