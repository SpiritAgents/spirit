import { randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it, vi } from "vitest";

import type { ChatArchive } from "@spiritagent/agent-core";
import type { HostRecordedFileChange } from "@spiritagent/workspace";

import { sessionBlobsDir, sessionFilesDir, sessionsDatabasePath } from "./paths.js";
import { SessionStore } from "./session-store.js";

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

it("round-trips subagent sessions, loop mode, and runtime state", async () => {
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
      loopEnabled: true,
      nestedAgentsSeen: { "/workspace/AGENTS.md": "hash" },
    }),
  );

  const restored = store.readArchive(id);
  expect(restored.subagentSessions).toEqual([subagent]);
  expect(restored.loopEnabled).toBe(true);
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

it("rewinds history, timeline, todos, and files to the state before a message", async () => {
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
  expect(restored.checkpoints).toEqual([]);
  expect(await store.listFileChangesAfter(id, 0)).toEqual([]);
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
