import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, mkdir, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";

import type { ChatArchive } from "@spiritagent/agent-core";
import type { HostRecordedFileChange } from "@spiritagent/workspace";

import { sessionBlobsDir, sessionFilesDir, sessionsDatabasePath } from "./paths.js";
import { readHistoryMedia, SessionStore } from "./session-store.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function fixture(): Promise<{ dataDir: string; store: SessionStore }> {
  const dataDir = await mkdtemp(path.join(tmpdir(), "session-store-"));
  const store = new SessionStore(dataDir);
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }));
  cleanups.push(() => store.close());
  return { dataDir, store };
}

function newSession(store: SessionStore, overrides: Record<string, unknown> = {}): string {
  const id = randomUUID();
  store.createSession({ id, workspaceRoot: "/workspace", ...overrides });
  return id;
}

function user(text: string): ChatArchive["llmHistory"][number] {
  return { role: "user", content: [{ type: "text", text }] };
}

function archive(texts: string[], extra: Partial<ChatArchive> = {}): ChatArchive {
  return { messages: [], assistantAux: [], llmHistory: texts.map(user), ...extra };
}

function historyTexts(value: ChatArchive): string[] {
  return value.llmHistory.map((entry) => {
    const part = Array.isArray(entry.content) ? entry.content[0] : undefined;
    return part && part.type === "text" ? part.text : "";
  });
}

/** Reads the database through a second connection, as another process would. */
function query(dataDir: string, sql: string): Array<Record<string, unknown>> {
  const database = new DatabaseSync(sessionsDatabasePath(dataDir));
  try {
    return database.prepare(sql).all() as Array<Record<string, unknown>>;
  } finally {
    database.close();
  }
}

function count(dataDir: string, table: string): number {
  return Number(query(dataDir, `SELECT COUNT(*) AS rows FROM ${table}`)[0]?.rows);
}

function fileChange(filePath: string, before: string, after: string): HostRecordedFileChange {
  return {
    kind: "edit_file",
    path: filePath,
    resolvedPath: `/workspace/${filePath}`,
    toolName: "edit_file",
    toolCallId: `call-${filePath}`,
    request: { name: "edit_file", path: filePath },
    before: { exists: true, file: true, content: before },
    after: { exists: true, file: true, content: after },
    createdAtUnixMs: 1,
  };
}

it("lists initialized user-facing sessions by recent activity without drafts or helper sessions", async () => {
  const { store } = await fixture();
  const older = newSession(store, { title: "Older", updatedAtUnixMs: 10 });
  const newer = newSession(store, { title: "Newer", updatedAtUnixMs: 20 });
  const draft = newSession(store, { updatedAtUnixMs: 30 });
  const subagent = newSession(store, { kind: "subagent", updatedAtUnixMs: 40 });
  for (const id of [older, newer, subagent]) store.updateSession(id, { initialized: true });

  expect(store.listSessions().map((session) => session.id)).toEqual([newer, older]);
  expect(store.listSessions({ kinds: ["subagent"] }).map((session) => session.id)).toEqual([
    subagent,
  ]);
  expect(store.getSession(draft)?.initialized).toBe(false);

  store.updateSession(older, { updatedAtUnixMs: 50, pinnedAtUnixMs: 7, title: "Renamed" });
  expect(store.listSessions()[0]).toMatchObject({ id: older, title: "Renamed", pinnedAtUnixMs: 7 });
  expect(store.updateSession(older, { pinnedAtUnixMs: null }).pinnedAtUnixMs).toBeUndefined();
});

it("indexes initialized subagent links and summary fields across workspaces in listing order", async () => {
  const { store } = await fixture();
  const parentSessionId = newSession(store);
  store.updateSession(parentSessionId, { initialized: true });
  const origin = { subagentOrigin: { parentSessionId, parentToolCallId: "inspect" } };
  const first = newSession(store, {
    kind: "subagent",
    title: "Review",
    origin,
    createdAtUnixMs: 10,
    updatedAtUnixMs: 30,
    worktreePath: "/workspace/review",
    worktreeBranch: "topic",
    modelRef: { providerId: "fixture", name: "model" },
    clientState: { paneId: "main" },
  });
  const other = newSession(store, {
    kind: "subagent",
    workspaceRoot: "/other",
    createdAtUnixMs: 20,
  });
  newSession(store, { kind: "subagent", origin });
  for (const id of [other, first]) store.updateSession(id, { initialized: true });

  expect(store.listSubagentIndexEntries()).toEqual([
    {
      id: first,
      title: "Review",
      origin,
      createdAtUnixMs: 10,
      updatedAtUnixMs: 30,
      worktreePath: "/workspace/review",
      worktreeBranch: "topic",
    },
    { id: other, createdAtUnixMs: 20, updatedAtUnixMs: 20 },
  ]);
});

it("reports corrupt private metadata only for indexed subagents", async () => {
  const { dataDir, store } = await fixture();
  const draft = newSession(store, { kind: "subagent" });
  const child = newSession(store, { kind: "subagent" });
  store.updateSession(child, { initialized: true });
  const database = new DatabaseSync(sessionsDatabasePath(dataDir));
  try {
    const damage = database.prepare("UPDATE sessions SET client_state = ? WHERE id = ?");
    damage.run("{", draft);
    expect(store.listSubagentIndexEntries()).toHaveLength(1);
    damage.run("{}\u0000", child);
    expect(() => store.listSubagentIndexEntries()).toThrow(SyntaxError);
  } finally {
    database.close();
  }
});

it("rejects session IDs that are not canonical UUIDs", async () => {
  const { store } = await fixture();
  expect(() => store.createSession({ id: "../escape", workspaceRoot: "/workspace" })).toThrow(
    "Invalid session ID",
  );
});

it("appends only new history entries when a history grows", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);

  store.saveArchive(id, archive(["a", "b"]));
  expect(count(dataDir, "history_entries")).toBe(2);
  store.saveArchive(id, archive(["a", "b"]));
  store.saveArchive(id, archive(["a", "b", "c"]));

  expect(count(dataDir, "history_entries")).toBe(3);
  expect(historyTexts(store.readArchive(id))).toEqual(["a", "b", "c"]);
});

it("writes bytes proportional to the change, not to the session size", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);
  const texts = Array.from({ length: 2_000 }, (_, index) => `${index}:${"x".repeat(2_000)}`);
  store.saveArchive(id, archive(texts));
  const checkpointer = new DatabaseSync(sessionsDatabasePath(dataDir));
  checkpointer.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  checkpointer.close();
  const databaseBytes = statSync(sessionsDatabasePath(dataDir)).size;
  expect(databaseBytes).toBeGreaterThan(4_000_000);

  store.saveArchive(id, archive([...texts, "one more message"]));

  const walBytes = statSync(`${sessionsDatabasePath(dataDir)}-wal`).size;
  expect(walBytes).toBeLessThan(64 * 1024);
});

it("starts a new chain when history diverges and drops the unreachable one", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);
  store.saveArchive(id, archive(["a", "b", "c"]));

  store.saveArchive(id, archive(["summary", "c", "d"]));

  expect(historyTexts(store.readArchive(id))).toEqual(["summary", "c", "d"]);
  expect(count(dataDir, "history_entries")).toBe(3);
});

it("round-trips subagent sessions and runtime state", async () => {
  const { store } = await fixture();
  const id = newSession(store);
  const subagent = {
    summary: {
      sessionId: "subagent-1",
      parentToolCallId: "call-1",
      title: "Child",
      status: "completed" as const,
      startedAtUnixMs: 1,
      updatedAtUnixMs: 2,
    },
    llmHistory: [user("child task"), user("child follow-up")],
  };

  store.saveArchive(
    id,
    archive(["a"], {
      subagentSessions: [subagent],
      nestedAgentsSeen: { "/workspace/AGENTS.md": "hash" },
    }),
  );

  const restored = store.readArchive(id);
  expect(restored.subagentSessions).toEqual([subagent]);
  expect(restored.nestedAgentsSeen).toEqual({ "/workspace/AGENTS.md": "hash" });

  store.saveArchive(id, archive(["a"]));
  expect(store.readArchive(id).subagentSessions).toEqual([]);
});

it("keeps the presentation journal as an acknowledged, append-only window", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);
  const entry = (sequence: number) => ({
    kind: "user" as const,
    text: `turn ${sequence}`,
    sequence,
  });

  store.savePresentation(id, { sequence: 3, entries: [entry(1), entry(2), entry(3)] });
  store.savePresentation(id, { sequence: 5, entries: [entry(3), entry(4), entry(5)] });

  expect(store.readPresentation(id)).toEqual({
    sequence: 5,
    entries: [entry(3), entry(4), entry(5)],
  });
  expect(count(dataDir, "presentation_events")).toBe(3);

  store.savePresentation(id, { sequence: 5, entries: [] });
  expect(store.readPresentation(id)).toEqual({ sequence: 5, entries: [] });
});

it.each([
  { sequence: -1, entries: [] },
  { sequence: 0.5, entries: [] },
  { sequence: 1, entries: [{ sequence: 2, kind: "user" as const, text: "invalid" }] },
  { sequence: 2, entries: [{ sequence: 0, kind: "user" as const, text: "invalid" }] },
  {
    sequence: 2,
    entries: [
      { sequence: 2, kind: "user" as const, text: "second" },
      { sequence: 1, kind: "user" as const, text: "first" },
    ],
  },
])("rejects an invalid presentation cursor or ordering: %j", async (presentation) => {
  const { store } = await fixture();
  const id = newSession(store);
  expect(() => store.savePresentation(id, presentation)).toThrow("Invalid presentation journal");
  expect(store.readPresentation(id)).toEqual({ sequence: 0, entries: [] });
});

it("stores a timeline one turn per row and rewrites only changed turns", async () => {
  const { store } = await fixture();
  const id = newSession(store);
  expect(store.readTimeline(id)).toBeUndefined();

  const first = store.applyTimeline(id, {
    turnCount: 2,
    turns: [
      { position: 0, turn: { turnId: 1, text: "first" } },
      { position: 1, turn: { turnId: 2, text: "streaming" } },
    ],
    presentationSequence: 4,
  });
  const second = store.applyTimeline(id, {
    turnCount: 3,
    turns: [
      { position: 1, turn: { turnId: 2, text: "done" } },
      { position: 2, turn: { turnId: 3, text: "next" } },
    ],
    presentationSequence: 9,
  });

  expect(second).toBe(first + 1);
  expect(store.readTimeline(id)).toMatchObject({
    revision: second,
    presentationSequence: 9,
    turns: [
      { turnId: 1, text: "first" },
      { turnId: 2, text: "done" },
      { turnId: 3, text: "next" },
    ],
  });

  store.applyTimeline(id, { turnCount: 1, turns: [] });
  expect(store.readTimeline(id)?.turns).toEqual([{ turnId: 1, text: "first" }]);
});

it("replaces a whole timeline while leaving unchanged turns untouched", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);
  store.replaceTimeline(id, [{ turnId: 1 }, { turnId: 2, text: "streaming" }], {
    presentationSequence: 3,
  });
  const before = query(dataDir, "SELECT position, hash FROM timeline_turns ORDER BY position");

  store.replaceTimeline(id, [{ turnId: 1 }, { turnId: 2, text: "done" }, { turnId: 3 }]);

  const after = query(dataDir, "SELECT position, hash FROM timeline_turns ORDER BY position");
  expect(after).toHaveLength(3);
  expect(after[0]?.hash).toBe(before[0]?.hash);
  expect(after[1]?.hash).not.toBe(before[1]?.hash);
  expect(store.readTimeline(id)).toMatchObject({
    revision: 2,
    presentationSequence: 3,
    turns: [{ turnId: 1 }, { turnId: 2, text: "done" }, { turnId: 3 }],
  });

  store.replaceTimeline(id, [{ turnId: 1 }]);
  expect(store.readTimeline(id)?.turns).toEqual([{ turnId: 1 }]);
});

it("rejects a timeline update that would leave a gap and changes nothing", async () => {
  const { store } = await fixture();
  const id = newSession(store);
  store.applyTimeline(id, { turnCount: 1, turns: [{ position: 0, turn: { turnId: 1 } }] });

  expect(() =>
    store.applyTimeline(id, { turnCount: 3, turns: [{ position: 2, turn: { turnId: 3 } }] }),
  ).toThrow("gap");

  expect(store.readTimeline(id)).toMatchObject({ revision: 1, turns: [{ turnId: 1 }] });
});

it("keeps subagent timelines apart from the session timeline", async () => {
  const { store } = await fixture();
  const id = newSession(store);
  store.applyTimeline(id, { turnCount: 1, turns: [{ position: 0, turn: { turnId: 1 } }] });
  store.applyTimeline(id, {
    scope: "subagent-1",
    turnCount: 1,
    turns: [{ position: 0, turn: { turnId: "child" } }],
  });
  store.applyTimeline(id, {
    scope: "subagent-2",
    turnCount: 1,
    turns: [{ position: 0, turn: { turnId: "other" } }],
  });

  expect(store.readTimeline(id)).toMatchObject({ revision: 1, turns: [{ turnId: 1 }] });
  store.retainSubagentTimelines(id, ["subagent-1"]);
  expect(store.readSubagentTimelines(id)).toEqual({ "subagent-1": [{ turnId: "child" }] });
});

it("rewinds history, timeline, todos, and files and discards later fork and prediction sources", async () => {
  const { store } = await fixture();
  const id = newSession(store);
  const todo = {
    id: "t1",
    title: "Before",
    status: "pending" as const,
    createdAtUnixMs: 1,
    updatedAtUnixMs: 1,
  };
  store.saveArchive(id, archive(["a", "b"]));
  store.applyTimeline(id, { turnCount: 1, turns: [{ position: 0, turn: { turnId: 1 } }] });
  store.writeTodos(id, [todo]);

  const point = store.captureRewindPoint(id);
  const checkpoint = store.saveRewindCheckpoint(id, {
    point,
    messageId: 7,
    messageIndex: 2,
    timelineTurns: 1,
  });
  const change = await store.recordFileChange(id, fileChange("a.ts", "old", "new"));
  store.saveArchive(id, archive(["a", "b", "c", "d"]));
  store.applyTimeline(id, { turnCount: 2, turns: [{ position: 1, turn: { turnId: 2 } }] });
  store.writeTodos(id, [{ ...todo, title: "After" }]);
  store.saveForkPoint(id, "d");
  const source = { sourceTurnId: "later", endedAt: 1042 };
  store.setComposerPredictionSource(id, source);
  expect(store.readComposerPredictionSource(id)).toEqual(source);
  const later = store.saveRewindCheckpoint(id, {
    point: store.captureRewindPoint(id),
    messageId: 9,
    messageIndex: 4,
    timelineTurns: 2,
  });
  expect(change.sequence).toBeGreaterThan(checkpoint.sequence);
  expect(store.listRewindCheckpoints(id).map((entry) => entry.id)).toEqual([
    checkpoint.id,
    later.id,
  ]);

  const toRestore = await store.listFileChangesAfter(id, checkpoint.sequence);
  expect(toRestore).toMatchObject([
    { id: change.id, before: { content: "old" }, after: { content: "new" } },
  ]);
  const restored = await store.rewindToCheckpoint(id, checkpoint.id);

  expect(historyTexts(restored.archive)).toEqual(["a", "b"]);
  expect(restored.timeline.turns).toEqual([{ turnId: 1 }]);
  expect(restored.todos).toEqual([todo]);
  expect(store.readComposerPredictionSource(id)).toBeUndefined();
  expect(
    store.readForkPoint(id, {
      answer: "d",
      after: 0,
      before: Number.MAX_SAFE_INTEGER,
      newerOccurrences: 0,
    }),
  ).toBeUndefined();
  expect(restored.checkpoints).toEqual([]);
  expect(await store.listFileChangesAfter(id, 0)).toEqual([]);
});

it("pins only the changed child history across replies and survives child deletion", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);
  const child = newSession(store, {
    kind: "subagent",
    origin: { subagentOrigin: { parentSessionId: id, parentToolCallId: "inspect" } },
  });
  store.updateSession(child, { initialized: true });
  store.saveArchive(id, archive(["request"]));
  store.saveArchive(child, archive(["one", "two"]));
  store.saveForkPoint(id, "First");
  store.saveArchive(child, archive(["one", "changed"]));
  store.saveForkPoint(id, "Second");
  store.saveForkPoint(id, "Third");
  await store.deleteSession(child);
  // One parent message and three distinct child entries shared across the snapshots.
  expect(count(dataDir, "history_entries")).toBe(4);
  for (const [answer, second] of [
    ["First", "two"],
    ["Second", "changed"],
    ["Third", "changed"],
  ] as const) {
    const point = store.readForkPoint(id, {
      answer,
      newerOccurrences: 0,
      after: 0,
      before: Number.MAX_SAFE_INTEGER,
    });
    expect(point?.archive.subagentSessions?.[0]?.llmHistory).toEqual([user("one"), user(second)]);
  }
});

it("keeps pre-compaction history reachable while a checkpoint needs it", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);
  store.saveArchive(id, archive(["a", "b"]));
  const checkpoint = store.saveRewindCheckpoint(id, {
    point: store.captureRewindPoint(id),
    messageId: 1,
    messageIndex: 2,
    timelineTurns: 0,
  });

  store.saveArchive(id, archive(["summary", "c"]));
  expect(count(dataDir, "history_entries")).toBe(4);

  const restored = await store.rewindToCheckpoint(id, checkpoint.id);
  expect(historyTexts(restored.archive)).toEqual(["a", "b"]);
  expect(count(dataDir, "history_entries")).toBe(2);
});

it("restores the subagent sessions a checkpoint captured", async () => {
  const { store } = await fixture();
  const id = newSession(store);
  const child = (texts: string[]) => ({
    summary: {
      sessionId: "subagent-1",
      parentToolCallId: "call-1",
      title: "Child",
      status: "completed" as const,
      startedAtUnixMs: 1,
      updatedAtUnixMs: 2,
    },
    llmHistory: texts.map(user),
  });
  store.saveArchive(id, archive(["a"], { subagentSessions: [child(["task"])] }));
  const checkpoint = store.saveRewindCheckpoint(id, {
    point: store.captureRewindPoint(id),
    messageId: 1,
    messageIndex: 1,
    timelineTurns: 0,
  });
  store.saveArchive(id, archive(["a", "b"], { subagentSessions: [child(["task", "more"])] }));

  const restored = await store.rewindToCheckpoint(id, checkpoint.id);

  expect(restored.archive.subagentSessions).toEqual([child(["task"])]);
});

it("stores a file's content once and spills large content to a blob file", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);
  const large = "L".repeat(300 * 1024);
  const checkpoint = store.saveRewindCheckpoint(id, {
    point: store.captureRewindPoint(id),
    messageId: 1,
    messageIndex: 0,
    timelineTurns: 0,
  });

  await store.recordFileChange(id, fileChange("a.ts", "shared", large));
  await store.recordFileChange(id, fileChange("b.ts", large, "shared"));

  expect(count(dataDir, "file_contents")).toBe(2);
  expect(await readdir(sessionBlobsDir(dataDir, id))).toHaveLength(1);
  const changes = await store.listFileChangesAfter(id, 0);
  expect(changes[0]?.after.content).toBe(large);
  expect(changes[1]?.before.content).toBe(large);

  await store.rewindToCheckpoint(id, checkpoint.id);
  expect(count(dataDir, "file_contents")).toBe(0);
  expect(await readdir(sessionBlobsDir(dataDir, id))).toEqual([]);
});

it("deletes a session's rows and files and leaves other sessions alone", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);
  const other = newSession(store);
  store.saveArchive(id, archive(["a"]));
  store.saveArchive(other, archive(["keep"]));
  store.applyTimeline(id, { turnCount: 1, turns: [{ position: 0, turn: { turnId: 1 } }] });
  store.savePresentation(id, { sequence: 1, entries: [{ kind: "user", text: "a", sequence: 1 }] });
  store.saveRewindCheckpoint(id, {
    point: store.captureRewindPoint(id),
    messageId: 1,
    messageIndex: 0,
    timelineTurns: 0,
  });
  await store.recordFileChange(id, fileChange("a.ts", "old", "L".repeat(300 * 1024)));
  await mkdir(sessionFilesDir(dataDir, id), { recursive: true });
  await writeFile(path.join(sessionFilesDir(dataDir, id), "transcript.jsonl"), "{}\n");

  expect(await store.deleteSession(id)).toBe(true);
  expect(await store.deleteSession(id)).toBe(false);

  expect(store.getSession(id)).toBeUndefined();
  for (const table of [
    "timeline_turns",
    "presentation_events",
    "rewind_checkpoints",
    "rewind_file_changes",
    "file_contents",
  ]) {
    expect(count(dataDir, table)).toBe(0);
  }
  expect(count(dataDir, "history_entries")).toBe(1);
  expect(existsSync(sessionFilesDir(dataDir, id))).toBe(false);
  expect(existsSync(sessionBlobsDir(dataDir, id))).toBe(false);
  expect(historyTexts(store.readArchive(other))).toEqual(["keep"]);
});

it("lets one runtime hold a session and hands a dead owner's lease over", async () => {
  const { store } = await fixture();
  const id = newSession(store);
  const lease = await store.acquireLease(id, { id: "first", pid: 1 }, async () => true);

  await expect(store.acquireLease(id, { id: "second", pid: 2 }, async () => true)).rejects.toThrow(
    "active in another runtime",
  );
  const takeover = await store.acquireLease(id, { id: "second", pid: 2 }, async () => false);

  lease.release();
  await expect(store.acquireLease(id, { id: "third", pid: 3 }, async () => true)).rejects.toThrow(
    "active in another runtime",
  );
  takeover.release();
  (await store.acquireLease(id, { id: "third", pid: 3 }, async () => true)).release();
});

it("persists suggestions and abstentions across reopen and ignores stale results", async () => {
  const { store, dataDir } = await fixture();
  const first = newSession(store),
    second = newSession(store);
  const source = { sourceTurnId: "first", endedAt: 100 };
  store.setComposerPredictionSource(first, source);
  store.setComposerPredictionSource(second, source);
  store.setComposerPredictionSource(first, { ...source, suggestion: "Check both paths." });
  store.setComposerPredictionSource(second, { ...source, suggestion: null });
  store.close();
  const reopened = new SessionStore(dataDir);
  cleanups.push(() => reopened.close());
  expect(reopened.readComposerPredictionSource(first)).toEqual({
    ...source,
    suggestion: "Check both paths.",
  });
  expect(reopened.readComposerPredictionSource(second)).toEqual({ ...source, suggestion: null });
  const next = { sourceTurnId: "second", endedAt: 200 };
  reopened.setComposerPredictionSource(first, next);
  reopened.setComposerPredictionSource(first, { ...source, suggestion: "Stale" });
  expect(reopened.readComposerPredictionSource(first)).toEqual(next);
  await reopened.deleteSession(second);
  expect(reopened.readComposerPredictionSource(second)).toBeUndefined();
});

it("keeps data across reopen and refuses a database from a newer version", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);
  store.saveArchive(id, archive(["a"]));
  store.close();

  const reopened = new SessionStore(dataDir);
  expect(historyTexts(reopened.readArchive(id))).toEqual(["a"]);
  reopened.close();

  const database = new DatabaseSync(sessionsDatabasePath(dataDir));
  database.exec("PRAGMA user_version = 999");
  database.close();
  expect(() => new SessionStore(dataDir)).toThrow("newer version");
});

it("exports everything stored for a session", async () => {
  const { store } = await fixture();
  const id = newSession(store, { title: "Export" });
  store.saveArchive(id, archive(["a"]));
  store.applyTimeline(id, { turnCount: 1, turns: [{ position: 0, turn: { turnId: 1 } }] });
  store.writeTodos(id, [
    { id: "t1", title: "Todo", status: "pending", createdAtUnixMs: 1, updatedAtUnixMs: 1 },
  ]);

  const exported = await store.exportSession(id);

  expect(exported.session).toMatchObject({ id, title: "Export" });
  expect(historyTexts(exported.archive)).toEqual(["a"]);
  expect(exported.timeline?.turns).toEqual([{ turnId: 1 }]);
  expect(exported.todos).toHaveLength(1);
  expect(exported.rewind).toEqual({ checkpoints: [], fileChanges: [] });
});

it("avoids re-stringifying unchanged history entries on incremental append while detecting in-place mutations", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);
  const sharedEntries = Array.from({ length: 50 }, (_, index) =>
    user(`entry-${index}:${"a".repeat(4_000)}`),
  );

  store.saveArchive(id, { messages: [], assistantAux: [], llmHistory: sharedEntries });
  expect(count(dataDir, "history_entries")).toBe(50);

  // Append 1 new entry while reusing the 50 settled entry objects: only the new entry is serialized.
  const stringifySpy = vi.spyOn(JSON, "stringify");
  try {
    const appended = user("entry-50:new");
    store.saveArchive(id, {
      messages: [],
      assistantAux: [],
      llmHistory: [...sharedEntries, appended],
    });
    expect(stringifySpy).toHaveBeenCalledTimes(1);
    expect(stringifySpy).toHaveBeenCalledWith(appended);
  } finally {
    stringifySpy.mockRestore();
  }
  expect(count(dataDir, "history_entries")).toBe(51);

  // In-place mutation of an already-cached nested content text part must be detected and persisted.
  const target = sharedEntries[10]!;
  if (Array.isArray(target.content) && target.content[0]?.type === "text") {
    target.content[0].text = "mutated-in-place";
  }
  store.saveArchive(id, { messages: [], assistantAux: [], llmHistory: sharedEntries });
  expect(historyTexts(store.readArchive(id))[10]).toBe("mutated-in-place");
  expect(count(dataDir, "history_entries")).toBe(50);

  // In-place array push on an already-cached entry must also be detected and persisted.
  if (Array.isArray(target.content)) {
    target.content.push({ type: "text", text: "extra-part" });
  }
  store.saveArchive(id, { messages: [], assistantAux: [], llmHistory: sharedEntries });
  const restoredTarget = store.readArchive(id).llmHistory[10]!;
  expect(Array.isArray(restoredTarget.content) ? restoredTarget.content.length : 0).toBe(2);

  // Divergence from the start and rewind/truncation stay identical to uncached behavior.
  const compacted = [user("compacted-summary"), sharedEntries[49]!];
  store.saveArchive(id, { messages: [], assistantAux: [], llmHistory: compacted });
  expect(historyTexts(store.readArchive(id))).toEqual([
    "compacted-summary",
    `entry-49:${"a".repeat(4_000)}`,
  ]);
  expect(count(dataDir, "history_entries")).toBe(2);

  store.saveArchive(id, { messages: [], assistantAux: [], llmHistory: [compacted[0]!] });
  expect(historyTexts(store.readArchive(id))).toEqual(["compacted-summary"]);
  expect(count(dataDir, "history_entries")).toBe(1);
});

it("avoids re-stringifying unchanged turns in replaceTimeline while detecting in-place mutations", async () => {
  const { store } = await fixture();
  const id = newSession(store);
  const turns = Array.from({ length: 20 }, (_, index) => ({
    turnId: index + 1,
    content: `turn-${index}:${"b".repeat(2_000)}`,
  }));
  store.replaceTimeline(id, turns, { presentationSequence: 1 });

  const stringifySpy = vi.spyOn(JSON, "stringify");
  try {
    const appended = { turnId: 21, content: "latest" };
    store.replaceTimeline(id, [...turns, appended], { presentationSequence: 2 });
    expect(stringifySpy).toHaveBeenCalledTimes(1);
    expect(stringifySpy).toHaveBeenCalledWith(appended);
  } finally {
    stringifySpy.mockRestore();
  }

  turns[5]!.content = "mutated-turn";
  store.replaceTimeline(id, turns, { presentationSequence: 3 });
  expect((store.readTimeline(id)?.turns[5] as { content?: string })?.content).toBe("mutated-turn");
});

it("isolates late title updates when a provider reuses call IDs across turns", async () => {
  const { store, dataDir } = await fixture();
  const id = newSession(store, { updatedAtUnixMs: 10 });
  store.saveArchive(id, archive(["Initial"]));
  store.captureRewindPoint(id);
  const first = {
    sequence: store.processGroupSequence(id),
    firstCallId: "a",
    throughCallId: "b",
    title: "Review files",
  };
  store.saveProcessGroupTitle(id, { ...first, throughCallId: "a", title: "Check directory" });
  const point = store.captureRewindPoint(id);
  const cp = store.saveRewindCheckpoint(id, {
    point,
    messageId: 3,
    messageIndex: 2,
    timelineTurns: 0,
  });
  const second = { ...first, sequence: store.processGroupSequence(id), title: "Run tests" };
  store.saveProcessGroupTitle(id, second);
  store.saveProcessGroupTitle(id, first);
  expect(store.readProcessGroupTitles(id)).toEqual([first, second]);
  const fork = newSession(store, { updatedAtUnixMs: 20 });
  store.copyForkPoints(id, fork, point.sequence - 1);
  expect(store.readProcessGroupTitles(fork)).toEqual([first]);
  await store.rewindToCheckpoint(id, cp.id);
  expect(store.readProcessGroupTitles(id)).toEqual([first]);
  await store.deleteSession(id);
  await store.deleteSession(fork);
  expect(count(dataDir, "process_group_titles")).toBe(0);
});

it.each([false, true])(
  "keeps interrupted titles when rewinding new work on a full fork (prior reply: %s)",
  async (priorReply) => {
    const { store } = await fixture();
    const id = newSession(store);
    store.saveArchive(id, archive(["Initial"]));
    if (priorReply) store.saveForkPoint(id, "First reply");
    store.captureRewindPoint(id);
    const interrupted = {
      sequence: store.processGroupSequence(id),
      firstCallId: "a",
      throughCallId: "a",
      title: "Inspect source",
    };
    store.saveProcessGroupTitle(id, interrupted);
    const fork = newSession(store);
    store.copyForkPoints(id, fork);
    const point = store.captureRewindPoint(fork);
    const cp = store.saveRewindCheckpoint(fork, {
      point,
      messageId: 3,
      messageIndex: 2,
      timelineTurns: 0,
    });
    store.saveProcessGroupTitle(fork, {
      ...interrupted,
      sequence: point.sequence,
      title: "Run checks",
    });
    await store.rewindToCheckpoint(fork, cp.id);
    expect(store.readProcessGroupTitles(fork)).toEqual([interrupted]);
  },
);

it("keeps usage across history replacement and removes it with its owning session", async () => {
  const { store, dataDir } = await fixture();
  const id = newSession(store, { updatedAtUnixMs: 10 });
  store.saveArchive(id, archive(["Initial"]));
  store.recordUsage(id, {
    startedAtUnixMs: 42,
    harness: "spirit",
    providerId: "provider",
    instanceId: "local",
    model: "test-model",
    purpose: "compaction-summary",
    knobs: { effort: "high", serviceTier: "fast" },
    usage: { inputTokens: 150, outputTokens: 20, reasoningTokens: 0, cacheReadTokens: 100 },
  });
  store.saveArchive(id, archive([]));
  expect(query(dataDir, "SELECT * FROM session_usage")).toMatchObject([
    {
      session_id: id,
      started_at: 42,
      harness: "spirit",
      provider_id: "provider",
      instance_id: "local",
      model: "test-model",
      purpose: "compaction-summary",
      effort: "high",
      service_tier: "fast",
      input_tokens: 150,
      output_tokens: 20,
      reasoning_tokens: 0,
      cache_read_tokens: 100,
      cache_write_tokens: null,
    },
  ]);
  await store.deleteSession(id);
  expect(count(dataDir, "session_usage")).toBe(0);
});

it("upgrades an existing v1 database with composite indexes idempotently and removes temp sorts", async () => {
  const dataDir = await mkdtemp(path.join(tmpdir(), "session-store-v1-upgrade-"));
  cleanups.push(() => rm(dataDir, { recursive: true, force: true }));

  // Build a v1 database using only the original schema (without v2 composite indexes).
  const dbPath = sessionsDatabasePath(dataDir);
  await mkdir(path.dirname(dbPath), { recursive: true });
  const legacyDb = new DatabaseSync(dbPath);
  legacyDb.exec(`
    CREATE TABLE sessions (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      workspace_root TEXT NOT NULL,
      title TEXT,
      title_source TEXT,
      git_branch TEXT,
      work_location TEXT,
      worktree_path TEXT,
      worktree_branch TEXT,
      model_ref TEXT,
      approval_level TEXT,
      pinned_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      origin TEXT,
      initialized INTEGER NOT NULL DEFAULT 0,
      history_head INTEGER,
      runtime_state TEXT,
      client_state TEXT,
      todos TEXT,
      presentation_sequence INTEGER NOT NULL DEFAULT 0,
      timeline_revision INTEGER NOT NULL DEFAULT 0,
      timeline_presentation_sequence INTEGER NOT NULL DEFAULT 0,
      timeline_updated_at INTEGER,
      rewind_next_sequence INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE INDEX sessions_listing ON sessions (initialized, kind, updated_at DESC);
    CREATE TABLE history_entries (
      id INTEGER PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
      parent_id INTEGER,
      hash TEXT NOT NULL,
      payload TEXT NOT NULL
    ) STRICT;
    CREATE INDEX history_entries_session ON history_entries (session_id);
    CREATE TABLE subagent_sessions (
      session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
      subagent_session_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      state TEXT NOT NULL,
      history_head INTEGER,
      PRIMARY KEY (session_id, subagent_session_id)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE timeline_turns (
      session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
      scope TEXT NOT NULL,
      position INTEGER NOT NULL,
      hash TEXT NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (session_id, scope, position)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE presentation_events (
      session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
      sequence INTEGER NOT NULL,
      payload TEXT NOT NULL,
      PRIMARY KEY (session_id, sequence)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE rewind_checkpoints (
      session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      message_id INTEGER NOT NULL,
      message_index INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      history_head INTEGER,
      timeline_turns INTEGER NOT NULL,
      state TEXT NOT NULL,
      PRIMARY KEY (session_id, id)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE rewind_file_changes (
      session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      sequence INTEGER NOT NULL,
      record TEXT NOT NULL,
      before_hash TEXT,
      after_hash TEXT,
      PRIMARY KEY (session_id, id)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE file_contents (
      session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
      hash TEXT NOT NULL,
      size INTEGER NOT NULL,
      content BLOB,
      PRIMARY KEY (session_id, hash)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE background_tasks (
      session_id TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
      id TEXT NOT NULL,
      record TEXT NOT NULL,
      PRIMARY KEY (session_id, id)
    ) STRICT, WITHOUT ROWID;
    CREATE TABLE session_leases (
      session_id TEXT PRIMARY KEY,
      token TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      owner_pid INTEGER NOT NULL
    ) STRICT, WITHOUT ROWID;
    PRAGMA user_version = 1;
  `);
  const existingId = randomUUID();
  legacyDb
    .prepare(
      `INSERT INTO sessions (id, kind, workspace_root, created_at, updated_at, initialized)
       VALUES (?, 'default', '/workspace', 1, 10, 1)`,
    )
    .run(existingId);
  // Seed a malformed legacy duplicate (session_id, message_id) pair to verify v2 deduplication.
  legacyDb
    .prepare(
      `INSERT INTO rewind_checkpoints (session_id, id, sequence, message_id, message_index, created_at, history_head, timeline_turns, state)
       VALUES (?, 'cp-old', 1, 7, 0, 100, NULL, 0, '{"subagents":[],"todos":[],"runtimeState":null}'),
              (?, 'cp-new', 2, 7, 0, 200, NULL, 1, '{"subagents":[],"todos":[],"runtimeState":null}')`,
    )
    .run(existingId, existingId);
  legacyDb.close();

  const upgraded = new SessionStore(dataDir);
  cleanups.push(() => upgraded.close());
  expect(upgraded.listSessions().map((s) => s.id)).toEqual([existingId]);
  expect(upgraded.listRewindCheckpoints(existingId).map((cp) => cp.id)).toEqual(["cp-new"]);
  upgraded.close();

  // Re-opening is idempotent and preserves schema version and all v2 indexes.
  const reopened = new SessionStore(dataDir);
  cleanups.push(() => reopened.close());
  const version = Number(query(dataDir, "PRAGMA user_version")[0]?.user_version);
  expect(version).toBe(6);
  expect(count(dataDir, "session_usage")).toBe(0);

  const indexNames = new Set(
    query(dataDir, "SELECT name FROM sqlite_master WHERE type = 'index'").map((r) =>
      String(r.name),
    ),
  );
  for (const expectedIndex of [
    "sessions_initialized_updated",
    "sessions_initialized_workspace_updated",
    "rewind_checkpoints_session_sequence",
    "rewind_checkpoints_session_message",
    "rewind_file_changes_session_sequence",
  ]) {
    expect(indexNames.has(expectedIndex)).toBe(true);
  }

  const checkPlan = (sql: string) =>
    query(dataDir, `EXPLAIN QUERY PLAN ${sql}`).map((row) => String(row.detail));
  expect(
    checkPlan(
      `SELECT id FROM rewind_checkpoints WHERE session_id = '${existingId}' ORDER BY sequence`,
    ).join(" | "),
  ).not.toContain("TEMP B-TREE");
  expect(
    checkPlan(
      `SELECT sequence FROM rewind_file_changes WHERE session_id = '${existingId}' AND sequence > 0 ORDER BY sequence`,
    ).join(" | "),
  ).not.toContain("TEMP B-TREE");
  expect(
    checkPlan(
      `SELECT id FROM sessions WHERE initialized = 1 AND kind IN ('default', 'automation') AND workspace_root = '/workspace' ORDER BY updated_at DESC, id`,
    ).join(" | "),
  ).not.toContain("TEMP B-TREE");
  expect(
    checkPlan(
      `DELETE FROM rewind_checkpoints WHERE session_id = '${existingId}' AND message_id = 7`,
    ).join(" | "),
  ).toContain("rewind_checkpoints_session_message");
});

it("loads inline, external, duplicated, and absent file contents in listFileChangesAfter with error parity", async () => {
  const { dataDir, store } = await fixture();
  const id = newSession(store);
  const largeA = `A:${"x".repeat(280 * 1024)}`;
  const largeB = `B:${"y".repeat(280 * 1024)}`;

  const cp1 = store.saveRewindCheckpoint(id, {
    point: store.captureRewindPoint(id),
    messageId: 1,
    messageIndex: 0,
    timelineTurns: 0,
  });
  await store.recordFileChange(id, fileChange("inline.ts", "small-1", "small-2"));
  const cp2 = store.saveRewindCheckpoint(id, {
    point: store.captureRewindPoint(id),
    messageId: 2,
    messageIndex: 1,
    timelineTurns: 0,
  });
  await store.recordFileChange(id, fileChange("big-1.ts", largeA, largeB));
  await store.recordFileChange(id, fileChange("big-2.ts", largeB, "small-2"));
  await store.recordFileChange(id, {
    ...fileChange("created.ts", "", "fresh"),
    before: { exists: false, file: false },
    after: { exists: true, file: true, content: "fresh" },
  });

  const allChanges = await store.listFileChangesAfter(id, cp1.sequence);
  expect(allChanges).toHaveLength(4);
  expect(allChanges[0]?.before.content).toBe("small-1");
  expect(allChanges[0]?.after.content).toBe("small-2");
  expect(allChanges[1]?.before.content).toBe(largeA);
  expect(allChanges[1]?.after.content).toBe(largeB);
  expect(allChanges[2]?.before.content).toBe(largeB);
  expect(allChanges[2]?.after.content).toBe("small-2");
  expect(allChanges[3]?.before.content).toBeUndefined();
  expect(allChanges[3]?.after.content).toBe("fresh");

  // Rewind to cp2 removes external blobs only referenced after cp2 while retaining inline before cp2.
  await store.rewindToCheckpoint(id, cp2.sequence ? cp2.id : cp1.id);
  expect(await readdir(sessionBlobsDir(dataDir, id))).toEqual([]);
  expect(await store.listFileChangesAfter(id, 0)).toHaveLength(1);

  // Deleting the backing file_contents row still surfaces Missing rewind file content.
  const db = new DatabaseSync(sessionsDatabasePath(dataDir));
  db.exec("DELETE FROM file_contents");
  db.close();
  await expect(store.listFileChangesAfter(id, 0)).rejects.toThrow("Missing rewind file content");
});

it("caches >4096-node history entries and timeline turns while detecting deep in-place mutations", async () => {
  const { store } = await fixture();
  const id = newSession(store);
  const largeEntry = {
    role: "user" as const,
    content: [
      {
        type: "text" as const,
        text: "big-entry",
        meta: Array.from({ length: 5_000 }, (_, i) => ({ idx: i, val: `v-${i}` })),
      },
    ],
  } as ChatArchive["llmHistory"][number];
  const entries = [largeEntry, user("second")];
  store.saveArchive(id, { messages: [], assistantAux: [], llmHistory: entries });

  const stringifySpy = vi.spyOn(JSON, "stringify");
  try {
    const appended = user("third");
    store.saveArchive(id, { messages: [], assistantAux: [], llmHistory: [...entries, appended] });
    expect(stringifySpy).toHaveBeenCalledTimes(1);
    expect(stringifySpy).toHaveBeenCalledWith(appended);
  } finally {
    stringifySpy.mockRestore();
  }

  // Deep in-place mutation past node 4096 must be detected and persisted.
  const meta = (
    largeEntry.content as unknown as Array<{ meta: Array<{ idx: number; val: string }> }>
  )[0]!.meta;
  meta[4_999]!.val = "mutated-deep";
  store.saveArchive(id, { messages: [], assistantAux: [], llmHistory: entries });
  const restored = store.readArchive(id);
  const restoredMeta = (
    restored.llmHistory[0]!.content as unknown as Array<{
      meta: Array<{ idx: number; val: string }>;
    }>
  )[0]!.meta;
  expect(restoredMeta[4_999]!.val).toBe("mutated-deep");

  // Same >4096-node caching & mutation detection for replaceTimeline.
  const largeTurn = {
    turnId: 1,
    rows: Array.from({ length: 5_000 }, (_, i) => ({ idx: i, label: `t-${i}` })),
  };
  store.replaceTimeline(id, [largeTurn], { presentationSequence: 1 });
  const tlSpy = vi.spyOn(JSON, "stringify");
  try {
    const secondTurn = { turnId: 2, rows: [] };
    store.replaceTimeline(id, [largeTurn, secondTurn], { presentationSequence: 2 });
    expect(tlSpy).toHaveBeenCalledTimes(1);
    expect(tlSpy).toHaveBeenCalledWith(secondTurn);
  } finally {
    tlSpy.mockRestore();
  }
  largeTurn.rows[4_999]!.label = "mutated-turn-deep";
  store.replaceTimeline(id, [largeTurn], { presentationSequence: 3 });
  const restoredTurn = store.readTimeline(id)?.turns[0] as {
    rows: Array<{ label: string }>;
  };
  expect(restoredTurn.rows[4_999]!.label).toBe("mutated-turn-deep");
});

it("clears cached history chains when an outer transaction rolls back after saveArchive", async () => {
  const { store } = await fixture();
  const id = newSession(store);
  store.saveArchive(id, archive(["seed"]));

  expect(() =>
    store.transaction(() => {
      store.saveArchive(id, archive(["seed", "rolled-back"]));
      throw new Error("outer-failure");
    }),
  ).toThrow("outer-failure");

  expect(historyTexts(store.readArchive(id))).toEqual(["seed"]);
  store.saveArchive(id, archive(["seed", "committed"]));
  expect(historyTexts(store.readArchive(id))).toEqual(["seed", "committed"]);
});

it("shares media ownership and verifies snapshots across data directory aliases", async () => {
  const { dataDir, store } = await fixture();
  const alias = path.join(dataDir, "alias");
  await symlink(dataDir, alias, "junction");
  const aliased = new SessionStore(alias);
  cleanups.push(() => aliased.close());
  const first = newSession(store);
  const second = newSession(aliased);
  const bytes = Buffer.from("shared");
  const file = await aliased.saveHistoryMedia(second, bytes, ".png");
  expect(file).toBe(await realpath(file));
  expect(await store.saveHistoryMedia(first, bytes, ".png")).toBe(file);

  await store.deleteSession(first);
  expect(await readHistoryMedia(alias, file)).toEqual(bytes);
  await writeFile(file, "damage");
  await expect(readHistoryMedia(alias, file)).rejects.toThrow("Invalid history media");
  const aliasFile = path.join(alias, "history-media", path.basename(file));
  await expect(readHistoryMedia(dataDir, aliasFile)).rejects.toThrow("Invalid history media");
  await aliased.deleteSession(second);
  await expect(readHistoryMedia(dataDir, file)).rejects.toMatchObject({ code: "ENOENT" });
});

it("rejects a redirected media directory while keeping legacy workspace paths readable", async () => {
  const { dataDir, store } = await fixture();
  const workspace = path.join(dataDir, "workspace");
  const legacy = path.join(workspace, "history-media");
  await mkdir(legacy, { recursive: true });
  const bytes = Buffer.from("legacy");
  const file = path.join(legacy, "image.png");
  await writeFile(file, bytes);
  await symlink(legacy, path.join(dataDir, "history-media"), "junction");

  expect(await readHistoryMedia(dataDir, file)).toEqual(bytes);
  await expect(store.saveHistoryMedia(newSession(store), bytes, ".png")).rejects.toThrow(
    "Invalid history media directory",
  );
  await expect(
    readHistoryMedia(dataDir, path.join(dataDir, "history-media", "image.png")),
  ).rejects.toThrow("Invalid history media directory");
});

it("retains media referenced only by a fork's tool timeline", async () => {
  const { store } = await fixture();
  const owner = newSession(store);
  const fork = newSession(store);
  const image = await store.saveHistoryMedia(owner, Buffer.from("image"), ".png");
  const video = await store.saveHistoryMedia(owner, Buffer.from("video"), ".mp4");
  const tool = { imagePaths: [image], videoPaths: [video] };
  store.replaceTimeline(fork, [{ segments: [{ rows: [{ tool }] }] }]);

  await store.deleteSession(owner);
  expect(existsSync(image)).toBe(true);
  expect(existsSync(video)).toBe(true);
  await store.deleteSession(fork);
  expect(existsSync(image)).toBe(false);
  expect(existsSync(video)).toBe(false);
});

it("retains immutable media across a pinned child, compaction and deletion of the source", async () => {
  const { dataDir, store } = await fixture();
  const owner = newSession(store);
  const child = newSession(store, {
    kind: "subagent",
    origin: { subagentOrigin: { parentSessionId: owner, parentToolCallId: "inspect" } },
  });
  store.updateSession(child, { initialized: true });
  const bytes = Buffer.from("first");
  const file = await store.saveHistoryMedia(child, bytes, ".png");
  expect(await store.saveHistoryMedia(child, bytes, ".PNG")).toBe(file);
  const other = await store.saveHistoryMedia(child, Buffer.from("second"), ".png");
  expect(other).not.toBe(file);
  store.saveArchive(owner, archive(["inspect"]));
  store.saveArchive(
    child,
    archive([], { llmHistory: [{ role: "user", content: [{ type: "image", path: file }] }] }),
  );
  store.saveForkPoint(owner, "Done");
  store.saveArchive(child, archive(["summary"]));
  await store.deleteSession(child);
  expect(existsSync(other)).toBe(false);
  expect(await readHistoryMedia(dataDir, file)).toEqual(bytes);
  await writeFile(file, "damage");
  await expect(readHistoryMedia(dataDir, file)).rejects.toThrow("Invalid history media");
  await store.deleteSession(owner);
  expect(existsSync(file)).toBe(false);
});
