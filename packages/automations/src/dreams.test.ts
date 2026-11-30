import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "vitest";

import { createHostDreamStore } from "./dreams.js";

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
