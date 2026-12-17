import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";

import { executeResponse, scriptedRuntime } from "./runtime-fixture.js";
import { sessionFixture } from "./session-fixture.js";

test("Code Mode exposes lazy tool docs, reads files and archives detached executions", async () => {
  const fixture = await sessionFixture();
  await writeFile(path.join(fixture.workspaceRoot, "hello.txt"), "alpha\nbeta\ngamma\n");
  const { runtime, requests } = await scriptedRuntime(fixture, [
    executeResponse(
      "inspect",
      `
      const autoDoc = describe("desktop.create_automation");
      const file = await tools.read_file({ path: "hello.txt" });
      return { hasAutoDoc: autoDoc.includes("tools.desktop.create_automation"), hasBeta: file.content.includes("beta") };
    `,
    ),
    executeResponse(
      "detached",
      `
      console.log("starting background script");
      const res = await tools.shell({ reason: "Short sleep", command: "sleep 0.2 && echo bg-finished" });
      return { output: res.output.trim(), exitCode: res.exitCode };
    `,
      0,
    ),
    "Code Mode finished.",
  ]);
  const turn = await runtime.submitUserTurn("Run Code Mode checks");
  assert.equal(turn.kind, "completed");
  assert.equal(turn.assistantText, "Code Mode finished.");
  assert.deepEqual(
    requests[0]?.tools?.map((tool) => tool.function.name),
    ["execute"],
  );

  const firstExec = turn.toolExecutions.find((e) => e.toolCallId === "inspect");
  assert.ok(firstExec);
  assert.equal(firstExec.failed, false);
  assert.match(firstExec.output, /"hasAutoDoc": true/);
  assert.match(firstExec.output, /"hasBeta": true/);

  const bgExec = turn.toolExecutions.find((e) => e.toolCallId === "detached");
  assert.ok(bgExec);
  assert.match(bgExec.output, /Task (starting|running)\./);
  assert.ok(bgExec.hostUi?.backgroundTask);
  assert.equal(bgExec.hostUi.backgroundTask.kind, "execute");
  assert.match(bgExec.hostUi.backgroundTask.outputPath, /execute-task_[a-f0-9]{12}\.log$/);

  const task = bgExec.hostUi.backgroundTask;
  await expect
    .poll(() => runtime.backgroundTaskRecords().find((record) => record.id === task.id)?.status, {
      timeout: 5000,
    })
    .toBe("completed");
  const archivedText = await readFile(task.outputPath, "utf8");
  assert.match(archivedText, /starting background script/);
  assert.match(archivedText, /bg-finished/);
});
