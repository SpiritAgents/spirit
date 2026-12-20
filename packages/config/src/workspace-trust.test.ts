import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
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

test("sync and async trust loaders default missing tasks and MCP entries to empty lists", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-trust-partial-"));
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

test("session decisions suppress prompts only for matching workspace content", async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-trust-gate-"));
  try {
    const target = {
      spiritDataDir: dataDir,
      kind: "tasks" as const,
      workspaceRoot: "/repo",
      contentHash: "hash-1",
    };
    let itemCalls = 0;
    const request = {
      ...target,
      items: () => {
        itemCalls += 1;
        return [{ id: "a" }];
      },
    };
    assert.deepEqual(
      await evaluateWorkspaceCapabilityTrustGate({ ...request, workspaceRoot: undefined }),
      { status: "none" },
    );
    assert.deepEqual(
      await evaluateWorkspaceCapabilityTrustGate({ ...request, contentHash: undefined }),
      { status: "none" },
    );

    assert.deepEqual(await evaluateWorkspaceCapabilityTrustGate(request), {
      status: "needsPrompt",
      workspaceRoot: "/repo",
      contentHash: "hash-1",
      hashChanged: false,
      items: [{ id: "a" }],
    });
    assert.equal(itemCalls, 1);

    await applyWorkspaceCapabilityTrustDecision({ ...target, decision: "deny" });
    assert.deepEqual(await evaluateWorkspaceCapabilityTrustGate(request), { status: "denied" });
    assert.equal(itemCalls, 1);

    clearWorkspaceCapabilityTrustSessionForTests();
    await persistPermanentWorkspaceCapabilityTrust(dataDir, "tasks", "/repo", "hash-1");
    assert.deepEqual(await evaluateWorkspaceCapabilityTrustGate(request), {
      status: "allow",
      contentHash: "hash-1",
      hashChanged: false,
    });
    const changed = { ...target, contentHash: "hash-2" };
    const changedRequest = { ...changed, items: [{ id: "b" }] };
    assert.deepEqual(await evaluateWorkspaceCapabilityTrustGate(changedRequest), {
      status: "needsPrompt",
      workspaceRoot: "/repo",
      contentHash: "hash-2",
      hashChanged: true,
      items: [{ id: "b" }],
    });
    await applyWorkspaceCapabilityTrustDecision({ ...changed, decision: "allowOnce" });
    assert.deepEqual(await evaluateWorkspaceCapabilityTrustGate(changedRequest), {
      status: "allow",
      contentHash: "hash-2",
      hashChanged: true,
    });
  } finally {
    clearWorkspaceCapabilityTrustSessionForTests();
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("trust store cache invalidates on external edit/deletion, isolates mutations, and resolves symlink entries", async () => {
  clearWorkspaceCapabilityTrustSessionForTests();
  const dataDir = await mkdtemp(join(tmpdir(), "spirit-trust-cache-"));
  const realRepo = join(dataDir, "real-repo");
  const linkRepo = join(dataDir, "link-repo");
  const trustFile = workspaceCapabilityTrustPath(dataDir);
  try {
    await mkdir(realRepo, { recursive: true });
    await symlink(realRepo, linkRepo, process.platform === "win32" ? "junction" : "dir");

    // Seed a manually edited trust file containing a non-canonical symlink path.
    await writeFile(
      trustFile,
      JSON.stringify({
        version: WORKSPACE_CAPABILITY_TRUST_VERSION,
        hooks: [
          {
            workspaceRoot: linkRepo,
            contentHash: "hash-v1",
            decision: "allow",
            decidedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        tasks: [],
        mcp: [],
      }),
      "utf8",
    );

    const gateV1 = await evaluateWorkspaceCapabilityTrustGate({
      spiritDataDir: dataDir,
      kind: "hooks",
      workspaceRoot: realRepo,
      contentHash: "hash-v1",
      items: [],
    });
    assert.deepEqual(gateV1, { status: "allow", contentHash: "hash-v1", hashChanged: false });

    // Mutating the loaded store object must not corrupt cached state.
    const loaded = await loadWorkspaceCapabilityTrustStore(dataDir);
    loaded.hooks.length = 0;
    const loadedAgain = loadWorkspaceCapabilityTrustStoreSync(dataDir);
    assert.equal(loadedAgain.hooks.length, 1);

    // External edit replacing the hash must invalidate the stat-keyed cache immediately.
    await writeFile(
      trustFile,
      JSON.stringify({
        version: WORKSPACE_CAPABILITY_TRUST_VERSION,
        hooks: [
          {
            workspaceRoot: linkRepo,
            contentHash: "hash-v2-updated",
            decision: "allow",
            decidedAt: "2026-01-02T00:00:00.000Z",
          },
        ],
        tasks: [],
        mcp: [],
      }),
      "utf8",
    );

    const gateOldHash = await evaluateWorkspaceCapabilityTrustGate({
      spiritDataDir: dataDir,
      kind: "hooks",
      workspaceRoot: realRepo,
      contentHash: "hash-v1",
      items: [{ id: "h1" }],
    });
    assert.equal(gateOldHash.status, "needsPrompt");
    if (gateOldHash.status === "needsPrompt") {
      assert.equal(gateOldHash.hashChanged, true);
    }

    const gateNewHash = await evaluateWorkspaceCapabilityTrustGate({
      spiritDataDir: dataDir,
      kind: "hooks",
      workspaceRoot: realRepo,
      contentHash: "hash-v2-updated",
      items: [],
    });
    assert.deepEqual(gateNewHash, {
      status: "allow",
      contentHash: "hash-v2-updated",
      hashChanged: false,
    });

    // External deletion clears cached entries.
    await rm(trustFile, { force: true });
    const afterDelete = await loadWorkspaceCapabilityTrustStore(dataDir);
    assert.deepEqual(afterDelete.hooks, []);
  } finally {
    clearWorkspaceCapabilityTrustSessionForTests();
    await rm(dataDir, { recursive: true, force: true });
  }
});
