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
    create: (kind: "shell" | "subagent" = "shell") =>
      store.create({
        ownerSessionId,
        runtimeId: "main",
        toolCallId: "call-one",
        kind,
        input: "Inspect the workspace",
        argumentsJson: "{}",
      }),
  };
}

describe("background task storage", () => {
  it("allocates distinct task IDs for identical tool call IDs and separates output types", async () => {
    const { store, create } = await fixture();
    const records = await Promise.all([create(), create("subagent")]);
    expect(records[0]!.id).not.toBe(records[1]!.id);
    expect(backgroundTaskOutputKind(records[0]!.outputPath)).toBe("shell");
    expect(backgroundTaskOutputKind(records[1]!.outputPath)).toBe("subagent");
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
    await create();
    await openSessionStore(spiritDataDir).deleteSession(ownerSessionId);
    expect(await store.list()).toEqual([]);
  });
});
