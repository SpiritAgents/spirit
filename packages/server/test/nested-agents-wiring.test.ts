import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, onTestFailed, test } from "vitest";

import { executeResponse, scriptedRuntime } from "./runtime-fixture.js";
import { sessionFixture } from "./session-fixture.js";

test("keeps nested AGENTS.md reminders model-only and renews them after compaction", async () => {
  const fixture = await sessionFixture();
  const { root, workspaceRoot } = fixture;
  const outerAgents = path.join(root, "AGENTS.md");
  const rootAgents = path.join(workspaceRoot, "AGENTS.md");
  const pkgAAgents = path.join(workspaceRoot, "packages", "alpha", "AGENTS.md");
  const pkgAFile = path.join(workspaceRoot, "packages", "alpha", "src", "index.ts");
  const pkgBAgents = path.join(workspaceRoot, "packages", "beta", "AGENTS.md");
  const pkgCAgents = path.join(workspaceRoot, "packages", "gamma", "AGENTS.md");

  await mkdir(path.dirname(pkgAFile), { recursive: true });
  await mkdir(path.dirname(pkgBAgents), { recursive: true });
  await mkdir(path.dirname(pkgCAgents), { recursive: true });

  await writeFile(outerAgents, "# Outer Projects Rule\n");
  await writeFile(rootAgents, "# Workspace Root Rule\n");
  await writeFile(pkgAAgents, "# Alpha v1\n");
  await writeFile(pkgAFile, "export const alpha = 1;\n");
  await writeFile(pkgBAgents, "# Beta Rule\n");
  await writeFile(pkgCAgents, "# Gamma Rule\n");

  const readAlpha = 'return await tools.read_file({ path: "packages/alpha/src/index.ts" });';
  const gammaResult = path.join(workspaceRoot, "packages", "gamma", "result.txt");
  // Keep the shell running through compaction and release it after the last scripted turn.
  const waitForGamma = `cd packages/gamma && ${JSON.stringify(process.execPath)} -e "
    const fs = require('node:fs');
    const timer = setInterval(() => {
      if (fs.statSync('result.txt', { throwIfNoEntry: false })?.size) {
        clearInterval(timer);
        console.log(fs.readFileSync('result.txt', 'utf8'));
      }
    }, 20);
    setTimeout(() => process.exit(1), 10000).unref();
  "`;
  const { runtime, requests, events } = await scriptedRuntime(fixture, [
    executeResponse("read-1", readAlpha),
    executeResponse(
      "foreground",
      'return await tools.shell({ reason: "Print beta directory", command: "cd packages/beta && pwd" });',
    ),
    executeResponse(
      "background",
      `return await tools.shell({ reason: "Read the gamma result", command: ${JSON.stringify(waitForGamma)} });`,
      0.4,
    ),
    "turn-1-done",
    JSON.stringify({ summary: "Compacted summary." }),
    executeResponse("read-2", readAlpha),
    "turn-2-done",
  ]);
  onTestFailed(() => writeFile(gammaResult, "cancelled"));

  function lastToolOutput(index: number) {
    const message = requests
      .at(index)
      ?.messages.filter((message) => message.role === "tool")
      .at(-1);
    assert.ok(message);
    return String(message.content);
  }

  function checkAlpha(output: string) {
    assert.ok(output.includes("export const alpha = 1;"));
    assert.ok(output.includes("<nested_agents>"));
    assert.ok(output.includes(pkgAAgents));
    assert.ok(output.includes(outerAgents));
    assert.ok(!output.includes(rootAgents));
    assert.ok(!output.includes("# Alpha v1"));
  }

  assert.equal((await runtime.submitUserTurn("inspect packages")).kind, "completed");
  checkAlpha(lastToolOutput(1));
  assert.ok(lastToolOutput(2).includes(pkgBAgents));
  const foreground = events.find(
    (event) =>
      event.kind === "tool-execution-finished" && event.execution.toolCallId === "foreground",
  );
  assert.ok(foreground?.kind === "tool-execution-finished");
  assert.ok(foreground.execution.output.includes("packages/beta"));
  assert.ok(!foreground.execution.output.includes("<nested_agents>"));

  const handoff = lastToolOutput(3);
  assert.ok(handoff.includes("Task running."));
  assert.ok(handoff.includes(pkgCAgents));
  const task = runtime.backgroundTaskRecords().find((record) => record.toolCallId === "background");
  assert.ok(task);

  const compaction = await runtime.runForegroundCompaction();
  assert.ok(compaction.droppedMessages > 0);
  assert.equal((await runtime.submitUserTurn("inspect alpha again")).kind, "completed");
  checkAlpha(lastToolOutput(-1));

  await writeFile(gammaResult, "gamma-finished");
  await expect
    .poll(() => runtime.backgroundTaskRecords().find((record) => record.id === task.id)?.status, {
      timeout: 5_000,
    })
    .toBe("completed");
  const archived = await readFile(task.outputPath, "utf8");
  assert.match(archived, /gamma-finished/);
  assert.doesNotMatch(archived, /<nested_agents>/);
});
