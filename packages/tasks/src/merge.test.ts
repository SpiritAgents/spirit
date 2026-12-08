import assert from "node:assert/strict";
import { test } from "vitest";

import { mergeTaskLayers } from "./merge.js";
import { normalizeTaskFile, type MergedTask, type TaskPlatform } from "./schema.js";

function layeredFileJson(osKey: "windows" | "osx" | "linux"): Record<string, unknown> {
  return {
    schemaVersion: 1,
    command: "cmd-global",
    args: ["arg-global"],
    options: { cwd: "cwd-global", env: { SRC: "global", GLOBAL_ONLY: "g" } },
    [osKey]: { command: "cmd-file-os", options: { cwd: "cwd-file-os" } },
    tasks: [
      {
        label: "t",
        command: "cmd-task",
        args: ["arg-task"],
        options: { env: { SRC: "task" } },
        [osKey]: { options: { cwd: "cwd-task-os", env: { SRC: "task-os", OS_ONLY: "t" } } },
      },
    ],
  };
}

function mergeOne(json: unknown, platform: TaskPlatform, taskIndex = 0): MergedTask {
  const file = normalizeTaskFile(json);
  assert.ok(file);
  const task = file.tasks[taskIndex];
  assert.ok(task);
  return mergeTaskLayers(file, task, platform);
}

function assertLayerPrecedence(platform: TaskPlatform, osKey: "windows" | "osx" | "linux"): void {
  const merged = mergeOne(layeredFileJson(osKey), platform);
  // task beats file-OS and file-global
  assert.equal(merged.command, "cmd-task");
  // task beats file-global (file-OS has no args)
  assert.deepEqual(merged.args, ["arg-task"]);
  // task-OS beats file-OS and file-global
  assert.equal(merged.options?.cwd, "cwd-task-os");
  // env merges across layers with higher layers winning per key
  assert.deepEqual(merged.options?.env, { SRC: "task-os", GLOBAL_ONLY: "g", OS_ONLY: "t" });
}

test("merge precedence file-global < file-OS < task < task-OS across platforms", () => {
  assertLayerPrecedence("win32", "windows");
  assertLayerPrecedence("darwin", "osx");
  assertLayerPrecedence("linux", "linux");
});

test("OS blocks of other platforms do not apply", () => {
  const merged = mergeOne(layeredFileJson("windows"), "linux");
  assert.equal(merged.command, "cmd-task");
  assert.equal(merged.options?.cwd, "cwd-global");
  assert.deepEqual(merged.options?.env, { SRC: "task", GLOBAL_ONLY: "g" });
});
