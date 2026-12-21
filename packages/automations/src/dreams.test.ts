import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import {
  createHostDreamStore,
  DREAM_RETENTION_MS,
  dreamLogsDirPath,
  pruneDreamLogs,
} from "./dreams.js";

test("dream store preserves records and source session progress", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-dream-store-"));
  try {
    const store = createHostDreamStore({
      spiritDataDir,
      scope: { workspaceRoot: "/fixture", gitBranch: "main" },
    });
    const record = await store.record({
      title: "Fixture",
      summary: "Preserve the existing persistence contract",
      sourceSession: { sessionId: "11111111-1111-4111-8111-111111111111", displayName: "Chat" },
    });
    assert.equal((await store.read(record.id))?.title, "Fixture");

    await store.upsertSessionProgress({
      sessionId: "11111111-1111-4111-8111-111111111111",
      lastProcessedSavedAtUnixMs: 10,
      lastProcessedMessageCount: 2,
      lastProcessedPrefixHash: "prefix",
      lastRunAtUnixMs: 20,
    });
    const reloaded = createHostDreamStore({
      spiritDataDir,
      scope: { workspaceRoot: "/fixture", gitBranch: "main" },
    });
    assert.deepEqual((await reloaded.read(record.id))?.sourceSessions, record.sourceSessions);
    assert.equal(
      (await reloaded.readSessionProgress("11111111-1111-4111-8111-111111111111"))?.lastRunAtUnixMs,
      20,
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("concurrent dream store writes in one process do not lose updates", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-dream-store-concurrent-"));
  const scope = { workspaceRoot: "/fixture", gitBranch: "main" };
  try {
    const titles = Array.from({ length: 8 }, (_, index) => `Fixture ${index}`);
    await Promise.all(
      titles.map((title) =>
        createHostDreamStore({ spiritDataDir, scope }).record({ title, summary: "Summary" }),
      ),
    );
    const records = await createHostDreamStore({ spiritDataDir, scope }).list();
    assert.deepEqual(records.map((record) => record.title).sort(), titles);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("dream store stat cache returns isolated clones and invalidates on external writes", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-dream-store-cache-"));
  const scope = { workspaceRoot: "/fixture", gitBranch: "main" };
  try {
    const store = createHostDreamStore({ spiritDataDir, scope });
    const created = await store.record({
      title: "Original",
      summary: "Summary",
      tags: ["perf"],
      sourceSession: { sessionId: "11111111-1111-4111-8111-111111111111" },
    });

    const firstList = await store.pruneAndList();
    assert.equal(firstList.prunedCount, 0);
    assert.equal(firstList.records.length, 1);
    // Mutating returned objects must not poison the cached file.
    firstList.records[0]!.title = "Mutated";
    firstList.records[0]!.tags?.push("corrupted");
    firstList.records[0]!.sourceSessions.push({
      sessionId: "22222222-2222-4222-8222-222222222222",
    });

    const secondList = await createHostDreamStore({ spiritDataDir, scope }).list();
    assert.equal(secondList[0]?.title, "Original");
    assert.deepEqual(secondList[0]?.tags, ["perf"]);
    assert.equal(secondList[0]?.sourceSessions.length, 1);

    // Pruning after retention window removes expired dreams and session progress.
    await store.upsertSessionProgress({
      sessionId: "11111111-1111-4111-8111-111111111111",
      lastProcessedSavedAtUnixMs: created.updatedAtUnixMs,
      lastProcessedMessageCount: 1,
      lastProcessedPrefixHash: "hash",
      lastRunAtUnixMs: created.updatedAtUnixMs,
    });
    const futureNow = created.expiresAtUnixMs + 1;
    const pruned = await store.pruneAndListSessionProgress(futureNow);
    assert.equal(pruned.prunedCount, 1);
    assert.deepEqual(pruned.sessionProgress, []);
    assert.deepEqual(await store.list({ includeExpired: true }), []);
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});

test("pruneDreamLogs removes expired and excess logs while sparing unrelated entries", async () => {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-dream-logs-prune-"));
  const logsDir = dreamLogsDirPath(spiritDataDir);
  try {
    await mkdir(logsDir, { recursive: true });
    const now = 1_800_000_000_000;
    const expiredName = `${now - DREAM_RETENTION_MS - 1_000}-11111111-1111-4111-8111-111111111111.json`;
    const recentOldest = `${now - 3_000}-22222222-2222-4222-8222-222222222222.json`;
    const recentMiddle = `${now - 2_000}-33333333-3333-4333-8333-333333333333.json`;
    const recentNewest = `${now - 1_000}-44444444-4444-4444-8444-444444444444.json`;
    const unrelatedFile = "notes.json";
    const tempFile = `${now - DREAM_RETENTION_MS - 1_000}-55555555-5555-4555-8555-555555555555.json.tmp`;
    const subDir = `${now - DREAM_RETENTION_MS - 1_000}-66666666-6666-4666-8666-666666666666.json`;
    const symlinkTarget = path.join(spiritDataDir, "external.json");
    const symlinkName = `${now - DREAM_RETENTION_MS - 1_000}-77777777-7777-4777-8777-777777777777.json`;

    await writeFile(path.join(logsDir, expiredName), "{}", "utf8");
    await writeFile(path.join(logsDir, recentOldest), "{}", "utf8");
    await writeFile(path.join(logsDir, recentMiddle), "{}", "utf8");
    await writeFile(path.join(logsDir, recentNewest), "{}", "utf8");
    await writeFile(path.join(logsDir, unrelatedFile), "{}", "utf8");
    await writeFile(path.join(logsDir, tempFile), "{}", "utf8");
    await mkdir(path.join(logsDir, subDir));
    await writeFile(symlinkTarget, "{}", "utf8");
    await symlink(symlinkTarget, path.join(logsDir, symlinkName));

    const deleted = await pruneDreamLogs(spiritDataDir, { nowUnixMs: now, maxFiles: 2 });
    assert.equal(deleted, 2);

    const remaining = (await readdir(logsDir)).sort();
    assert.deepEqual(
      remaining,
      [recentMiddle, recentNewest, unrelatedFile, tempFile, subDir, symlinkName].sort(),
    );
  } finally {
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});
