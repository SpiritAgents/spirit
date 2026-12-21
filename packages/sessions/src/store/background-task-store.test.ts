import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { backgroundTaskOutputKind } from "../background-task-path.js";
import { SessionBackgroundTaskStore } from "./background-task-store.js";
import { closeSessionStore, openSessionStore } from "./session-store.js";

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) {
    closeSessionStore(directory);
    await rm(directory, { recursive: true, force: true });
  }
});

async function fixture() {
  const spiritDataDir = await mkdtemp(path.join(tmpdir(), "spirit-background-store-"));
  directories.push(spiritDataDir);
  const ownerSessionId = randomUUID();
  openSessionStore(spiritDataDir).createSession({ id: ownerSessionId, workspaceRoot: "/w" });
  const store = new SessionBackgroundTaskStore({
    spiritDataDir,
    ownerSessionId,
    owner: { id: "test-owner", pid: process.pid },
  });
  return {
    store,
    spiritDataDir,
    ownerSessionId,
    create: () =>
      store.create({
        ownerSessionId,
        runtimeId: "main",
        toolCallId: "call-one",
        kind: "execute",
        input: "await tools.ls({})",
        argumentsJson: "{}",
      }),
  };
}

describe("background task storage", () => {
  it("allocates distinct task IDs for identical tool call IDs", async () => {
    const { store, create } = await fixture();
    const records = await Promise.all([create(), create()]);
    expect(records[0]!.id).not.toBe(records[1]!.id);
    expect(backgroundTaskOutputKind(records[0]!.outputPath)).toBe("execute");
    expect(backgroundTaskOutputKind(records[1]!.outputPath)).toBe("execute");
    expect(await store.list()).toHaveLength(2);
    expect((await readdir(store.directory)).sort()).toEqual(
      records.map((record) => path.basename(record.outputPath)).sort(),
    );
  });

  it("serializes live output and keeps the full file beyond the returned tail", async () => {
    const { store, create } = await fixture();
    const record = await create();
    await Promise.all(
      Array.from({ length: 100 }, (_, index) => store.appendOutput(record.id, `${index} 阅读\n`)),
    );
    const fullOutput = Array.from({ length: 100 }, (_, index) => `${index} 阅读\n`).join("");
    expect(await readFile(record.outputPath, "utf8")).toBe(fullOutput);
    expect(await store.readOutputTail(record.id, 8)).toBe(
      Array.from(fullOutput).slice(-8).join(""),
    );
    await store.appendOutput(record.id, "🙂完成");
    expect(await store.readOutputTail(record.id, 3)).toBe("🙂完成");
  });

  it("flushes output before recording a terminal state and forbids resurrection", async () => {
    const { store, create } = await fixture();
    const record = await create();
    const terminal = {
      ...record,
      status: "completed" as const,
      terminalEventId: `${record.id}:completed`,
      elapsedMs: 3500,
    };
    await Promise.all([store.appendOutput(record.id, "result"), store.save(terminal)]);
    expect(await readFile(record.outputPath, "utf8")).toBe("result");
    expect((await store.list())[0]).toMatchObject({ status: "completed", elapsedMs: 3500 });
    await expect(store.save(record)).rejects.toThrow("already completed");
    await expect(store.appendOutput(record.id, "late")).rejects.toThrow("has finished");
    await store.save({ ...terminal, notificationDelivered: true });
    await expect(store.save(terminal)).rejects.toThrow("cannot become pending");
  });

  it("reports a missing output file instead of a success-shaped fallback", async () => {
    const { store, create } = await fixture();
    const record = await create();
    await rm(record.outputPath);
    await expect(store.appendOutput(record.id, "lost")).rejects.toThrow();
    await expect(store.readOutputTail(record.id, 10)).rejects.toThrow();

    if (process.platform !== "win32") {
      // On POSIX, unlinking the output file while a pooled append handle is open must fail on reuse.
      const active = await create();
      await store.appendOutput(active.id, "first");
      await rm(active.outputPath);
      await expect(store.appendOutput(active.id, "after-unlink")).rejects.toThrow();
    }
  });

  it("does not accept path traversal or record identity changes", async () => {
    const { store, create } = await fixture();
    const record = await create();
    await expect(store.readOutputTail("../outside", 10)).rejects.toThrow("Invalid task ID");
    await expect(store.save({ ...record, outputPath: "/outside.log" })).rejects.toThrow(
      "path mismatch",
    );
    await expect(store.save({ ...record, runtimeId: "another-runtime" })).rejects.toThrow(
      "identity",
    );
  });

  it("recovers only dead owners without counting downtime or duplicating terminal events", async () => {
    const { store, create, spiritDataDir, ownerSessionId } = await fixture();
    const record = await create();
    await store.save({
      ...record,
      status: "running",
      background: true,
      elapsedMs: 12000,
      updatedAtUnixMs: record.startedAtUnixMs + 12000,
    });
    const restored = new SessionBackgroundTaskStore({
      spiritDataDir,
      ownerSessionId,
      owner: { id: "new-owner", pid: process.pid },
    });
    expect(await restored.recoverInterrupted(async () => true)).toEqual([]);
    const records = await restored.recoverInterrupted(async () => false);
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({
      id: record.id,
      status: "interrupted",
      elapsedMs: 12000,
      elapsedApproximate: true,
      endedAtUnixMs: record.startedAtUnixMs + 12000,
      outputPath: record.outputPath,
      notificationDelivered: false,
    });
    expect(records[0]!.exitCode).toBeUndefined();
    expect(await restored.recoverInterrupted(async () => false)).toEqual([]);
  });

  it("returns no tasks for a new session while retaining isolation between sessions", async () => {
    const { create, spiritDataDir } = await fixture();
    const record = await create();
    const otherSessionId = randomUUID();
    openSessionStore(spiritDataDir).createSession({ id: otherSessionId, workspaceRoot: "/w" });
    const other = new SessionBackgroundTaskStore({
      spiritDataDir,
      ownerSessionId: otherSessionId,
      owner: { id: "same-owner", pid: process.pid },
    });
    expect(await other.list()).toEqual([]);
    await expect(other.readOutputTail(record.id, 10)).rejects.toThrow();
  });

  it("removes task records together with their session", async () => {
    const { store, create, spiritDataDir, ownerSessionId } = await fixture();
    const record = await create();
    await store.appendOutput(record.id, "open-handle-data");
    await openSessionStore(spiritDataDir).deleteSession(ownerSessionId);
    expect(await store.list()).toEqual([]);
  });

  it("handles surrogate pairs, lone surrogates, and pool eviction across many tasks", async () => {
    const { store, create } = await fixture();
    const record = await create();
    // Mix ASCII, BMP CJK, consecutive surrogate pairs, and exact boundaries.
    const text = "a中🙂🔥🚀完成z";
    await store.appendOutput(record.id, text);
    for (let k = 1; k <= 12; k += 1) {
      expect(await store.readOutputTail(record.id, k)).toBe(Array.from(text).slice(-k).join(""));
    }

    // Stream concurrently to more than MAX_OPEN_APPEND_HANDLES (8) tasks to exercise LRU eviction.
    const many = await Promise.all(Array.from({ length: 12 }, () => create()));
    await Promise.all(
      many.map(async (task, index) => {
        for (let chunk = 0; chunk < 5; chunk += 1) {
          await store.appendOutput(task.id, `t${index}-${chunk}\n`);
        }
      }),
    );
    await store.close();
    for (let index = 0; index < many.length; index += 1) {
      const task = many[index]!;
      const expected = Array.from({ length: 5 }, (_, c) => `t${index}-${c}\n`).join("");
      expect(await readFile(task.outputPath, "utf8")).toBe(expected);
    }

    // Deleting a task invalidates cached metadata and closes any pooled handle.
    await store.appendOutput(many[0]!.id, "before-delete");
    await store.delete(many[0]!.id);
    await expect(store.appendOutput(many[0]!.id, "after-delete")).rejects.toThrow(
      "Unknown background task",
    );
  });

  it("invalidates cached task metadata across sibling store instances and session deletion", async () => {
    const { store, create, spiritDataDir, ownerSessionId } = await fixture();
    const record = await create();
    await store.appendOutput(record.id, "from-owner");

    // A second store instance transitions the task to terminal; the first instance must observe it.
    const sibling = new SessionBackgroundTaskStore({
      spiritDataDir,
      ownerSessionId,
      owner: { id: "test-owner", pid: process.pid },
    });
    await sibling.save({
      ...record,
      status: "completed",
      terminalEventId: `${record.id}:completed`,
      elapsedMs: 100,
    });
    await expect(store.appendOutput(record.id, "late-write")).rejects.toThrow("has finished");

    // Deleting the session invalidates cached metadata even when no append handle is currently open.
    const second = await create();
    await store.readOutputTail(second.id, 10);
    await openSessionStore(spiritDataDir).deleteSession(ownerSessionId);
    await expect(store.appendOutput(second.id, "after-session-delete")).rejects.toThrow(
      "Unknown background task",
    );
    await expect(store.readOutputTail(second.id, 10)).rejects.toThrow("Unknown background task");
  });
});
