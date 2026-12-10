import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ResolvedTask } from "@spiritagent/tasks";

import {
  createBoundedUtf8Accumulator,
  listWorkspaceTasksSnapshot,
  runWorkspaceTaskOnce,
  selectTaskForRun,
} from "./host-tasks-commands.js";

const tempDirs: string[] = [];

function freshDir(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("host-tasks-commands", () => {
  it("decodes split multi-byte UTF-8 chunks and truncates on valid UTF-8 character boundaries", () => {
    const acc = createBoundedUtf8Accumulator(10);
    // "汉" is 3 bytes (E6 B1 89), "🚀" is 4 bytes (F0 9F 9A 80).
    const sample = Buffer.from("汉汉🚀tail", "utf8");
    // Feed one byte at a time so multi-byte sequences split across chunks.
    for (let i = 0; i < sample.length; i += 1) {
      acc.push(sample.subarray(i, i + 1));
    }
    const output = acc.end();
    expect(output).toBe("汉汉🚀\n…(output truncated)");
    expect(output).not.toContain("\uFFFD");

    // Truncating mid-codepoint (budget = 8 bytes: "汉汉" is 6 bytes, leaving 2 bytes for 4-byte 🚀)
    const mid = createBoundedUtf8Accumulator(8);
    mid.push(sample);
    const midOutput = mid.end();
    expect(midOutput).toBe("汉汉\n…(output truncated)");
    expect(midOutput).not.toContain("\uFFFD");
  });

  it("truncates large multi-byte stdout from runWorkspaceTaskOnce without U+FFFD corruption", async () => {
    const dataDir = freshDir("spirit-tasks-utf8-data-");
    const workspaceRoot = freshDir("spirit-tasks-utf8-ws-");
    writeFileSync(
      path.join(dataDir, "tasks.json"),
      JSON.stringify({
        schemaVersion: 1,
        tasks: [
          {
            label: "Emit UTF8",
            type: "process",
            command: process.execPath,
            args: ["-e", 'process.stdout.write("汉".repeat(30000))'],
          },
        ],
      }),
    );

    const result = await runWorkspaceTaskOnce({
      spiritDataDir: dataDir,
      workspaceRoot,
      task: "Emit UTF8",
    });

    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
    expect(result.stdout).toContain("…(output truncated)");
    expect(result.stdout).not.toContain("\uFFFD");
  });

  it("escalates timeout termination for SIGTERM-ignoring children and grandchildren", async () => {
    const dataDir = freshDir("spirit-tasks-timeout-data-");
    const workspaceRoot = freshDir("spirit-tasks-timeout-ws-");
    // Child ignores SIGTERM and spawns a grandchild that holds stdout open.
    const script = [
      'process.on("SIGTERM", () => {});',
      'const { spawn } = require("node:child_process");',
      'spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"], { stdio: ["ignore", "inherit", "inherit"] });',
      'process.stdout.write("started\\n");',
      "setTimeout(() => {}, 30000);",
    ].join(" ");
    writeFileSync(
      path.join(dataDir, "tasks.json"),
      JSON.stringify({
        schemaVersion: 1,
        tasks: [
          {
            label: "Hang On Term",
            type: "process",
            command: process.execPath,
            args: ["-e", script],
          },
        ],
      }),
    );

    const startedAt = Date.now();
    const result = await runWorkspaceTaskOnce({
      spiritDataDir: dataDir,
      workspaceRoot,
      task: "Hang On Term",
      timeoutMs: 200,
    });
    const elapsedMs = Date.now() - startedAt;

    expect(result.timedOut).toBe(true);
    expect(result.stdout).toContain("started");
    expect(elapsedMs).toBeLessThan(5000);
  });

  it("reports plain Task not found when there are no workspace task files (noWorkspaceFiles)", async () => {
    const dataDir = freshDir("spirit-tasks-missing-data-");
    const workspaceRoot = freshDir("spirit-tasks-missing-ws-");

    await expect(
      runWorkspaceTaskOnce({
        spiritDataDir: dataDir,
        workspaceRoot,
        task: "does-not-exist",
      }),
    ).rejects.toThrow("Task not found: does-not-exist");
  });

  it("rejects duplicate exact task labels as ambiguous while allowing selection by task key", async () => {
    const makeTask = (key: string, label: string): ResolvedTask =>
      ({
        key,
        label,
        type: "shell",
        command: "echo ok",
        args: [],
        options: {},
        isBackground: false,
        hide: false,
        sourceFile: "/tmp/tasks.json",
        runOptions: {},
      }) as unknown as ResolvedTask;

    const duplicateExactTasks = [
      makeTask("file-a#Build", "Build"),
      makeTask("file-b#Build", "Build"),
    ];
    expect(() =>
      selectTaskForRun(duplicateExactTasks, "Build", { status: "noWorkspaceFiles" }),
    ).toThrow(/Multiple tasks match "Build"/);
    expect(
      selectTaskForRun(duplicateExactTasks, "file-b#Build", { status: "noWorkspaceFiles" }).key,
    ).toBe("file-b#Build");

    // End-to-end: case-insensitive collision rejects ambiguous selector while exact label & key work.
    const dataDir = freshDir("spirit-tasks-dup-data-");
    const workspaceRoot = freshDir("spirit-tasks-dup-ws-");
    writeFileSync(
      path.join(dataDir, "tasks.json"),
      JSON.stringify({
        schemaVersion: 1,
        tasks: [
          {
            label: "Build",
            type: "process",
            command: process.execPath,
            args: ["-e", 'process.stdout.write("upper-build")'],
          },
          {
            label: "build",
            type: "process",
            command: process.execPath,
            args: ["-e", 'process.stdout.write("lower-build")'],
          },
        ],
      }),
    );

    await expect(
      runWorkspaceTaskOnce({
        spiritDataDir: dataDir,
        workspaceRoot,
        task: "BUILD",
      }),
    ).rejects.toThrow(/Multiple tasks match "BUILD"/);

    const listed = await listWorkspaceTasksSnapshot({
      spiritDataDir: dataDir,
      workspaceRoot,
    });
    expect(listed.items).toHaveLength(2);
    const lowerTask = listed.items.find((item) => item.label === "build");
    expect(lowerTask).toBeDefined();
    const result = await runWorkspaceTaskOnce({
      spiritDataDir: dataDir,
      workspaceRoot,
      task: lowerTask!.key,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("lower-build");
  });
});
