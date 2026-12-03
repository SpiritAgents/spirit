import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";

import { SessionDatabase, SESSIONS_SCHEMA_VERSION } from "./database.js";
import { sessionsDatabasePath } from "./paths.js";
import { SessionStore } from "./session-store.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

it("migrates v1 history_entries to v2 by stripping only untagged providerState", async () => {
  expect(SESSIONS_SCHEMA_VERSION).toBe(2);

  const dataDir = await mkdtemp(path.join(tmpdir(), "session-db-v2-"));
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }));

  const dbPath = sessionsDatabasePath(dataDir);

  // Create a fresh database, then downgrade its user_version to 1 and seed v1 rows directly.
  const seedStore = new SessionStore(dataDir);
  const sessionId = randomUUID();
  seedStore.createSession({ id: sessionId, workspaceRoot: "/workspace" });
  seedStore.close();

  const rawDb = new DatabaseSync(dbPath);
  try {
    rawDb.exec("PRAGMA user_version = 1");

    const userPayload = JSON.stringify({
      role: "user",
      content: [{ type: "text", text: "hello" }],
    });
    const legacyUntaggedPayload = JSON.stringify({
      role: "assistant",
      content: [{ type: "text", text: "legacy reply" }],
      providerState: { responseId: "resp_legacy_001", reasoningToken: "opaque" },
    });
    const malformedEnvelopePayload = JSON.stringify({
      role: "assistant",
      content: [{ type: "text", text: "malformed envelope reply" }],
      providerState: { producer: { instanceId: "", model: "model-alpha" }, data: { ok: true } },
    });
    const producerScopedState = {
      producer: { instanceId: "inst-alpha", model: "model-alpha" },
      data: { cursor: "state_42" },
    };
    const scopedPayload = JSON.stringify({
      role: "assistant",
      content: [{ type: "text", text: "scoped reply" }],
      providerState: producerScopedState,
    });

    const insert = rawDb.prepare(
      "INSERT INTO history_entries (session_id, parent_id, hash, payload) VALUES (?, ?, ?, ?)",
    );
    const id1 = Number(insert.run(sessionId, null, "h1", userPayload).lastInsertRowid);
    const id2 = Number(insert.run(sessionId, id1, "h2", legacyUntaggedPayload).lastInsertRowid);
    const id3 = Number(insert.run(sessionId, id2, "h3", malformedEnvelopePayload).lastInsertRowid);
    const id4 = Number(insert.run(sessionId, id3, "h4", scopedPayload).lastInsertRowid);

    rawDb
      .prepare("UPDATE sessions SET history_head = ?, initialized = 1 WHERE id = ?")
      .run(id4, sessionId);
  } finally {
    rawDb.close();
  }

  // Opening via SessionDatabase triggers forward migration v1 -> v2.
  const migratedDb = new SessionDatabase(dbPath);
  cleanups.push(() => migratedDb.close());
  const versionRow = migratedDb.get("PRAGMA user_version");
  expect(Number(versionRow?.user_version)).toBe(2);
  migratedDb.close();

  // Verify the session remains readable via SessionStore and only untagged/malformed providerState was stripped.
  const store = new SessionStore(dataDir);
  cleanups.push(() => store.close());
  const archive = store.readArchive(sessionId);
  const history = archive.llmHistory;
  expect(history).toHaveLength(4);
  expect(history[0]).toEqual({
    role: "user",
    content: [{ type: "text", text: "hello" }],
  });
  expect(history[1]).toEqual({
    role: "assistant",
    content: [{ type: "text", text: "legacy reply" }],
  });
  expect("providerState" in history[1]!).toBe(false);
  expect(history[2]).toEqual({
    role: "assistant",
    content: [{ type: "text", text: "malformed envelope reply" }],
  });
  expect("providerState" in history[2]!).toBe(false);
  expect(history[3]).toEqual({
    role: "assistant",
    content: [{ type: "text", text: "scoped reply" }],
    providerState: {
      producer: { instanceId: "inst-alpha", model: "model-alpha" },
      data: { cursor: "state_42" },
    },
  });
});
