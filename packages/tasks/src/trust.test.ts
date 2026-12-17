import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";

import { clearWorkspaceCapabilityTrustSessionForTests } from "@spiritagent/config/workspace-trust";
import type { LoadedTaskFile, TaskFileSourceKind } from "./schema.js";
import {
  applyWorkspaceTasksTrustDecision,
  computeWorkspaceTasksContentHash,
  evaluateWorkspaceTasksTrustGate,
} from "./trust.js";

function taskFile(path: string, sourceKind: TaskFileSourceKind, json: unknown): LoadedTaskFile {
  return { path, sourceKind, json, rawText: JSON.stringify(json) };
}

const WS = "/repo/.spirit/tasks.json";
const VS = "/repo/.vscode/tasks.json";
const USER = "/data/tasks.json";
const ROOT = "/repo";

test("task trust covers raw workspace files independently of user tasks and discovery order", () => {
  const workspace = taskFile(WS, "workspace", { schemaVersion: 1, tasks: [] });
  const vscode = taskFile(VS, "vscode-compat", { version: "2.0.0", tasks: [] });
  const hash = computeWorkspaceTasksContentHash([workspace, vscode]);
  assert.equal(
    computeWorkspaceTasksContentHash([
      vscode,
      workspace,
      taskFile(USER, "user", { tasks: [{ label: "personal" }] }),
    ]),
    hash,
  );
  assert.notEqual(
    computeWorkspaceTasksContentHash([{ ...workspace, rawText: workspace.rawText + "\n" }, vscode]),
    hash,
  );
  assert.notEqual(
    computeWorkspaceTasksContentHash([
      workspace,
      { ...vscode, rawText: "// comment\n" + vscode.rawText },
    ]),
    hash,
  );
});

test("the trust prompt lists only workspace commands and reopens on edits after a denial", async () => {
  const spiritDataDir = await mkdtemp(join(tmpdir(), "spirit-tasks-trust-"));
  const context = { spiritDataDir, workspaceRoot: ROOT };
  const user = taskFile(USER, "user", {
    schemaVersion: 1,
    tasks: [{ label: "personal", command: "local" }],
  });
  const build = taskFile(WS, "workspace", {
    schemaVersion: 1,
    tasks: [{ label: "build", command: "make", args: ["all"] }],
  });
  const files = [user, build];
  clearWorkspaceCapabilityTrustSessionForTests();
  try {
    assert.deepEqual(await evaluateWorkspaceTasksTrustGate({ ...context, files: [user] }), {
      status: "noWorkspaceFiles",
    });
    const first = await evaluateWorkspaceTasksTrustGate({ ...context, files });
    assert.equal(first.status, "needsPrompt");
    assert.deepEqual(first.tasks.items, [{ label: "build", command: "make all", sourcePath: WS }]);
    await applyWorkspaceTasksTrustDecision({
      ...context,
      contentHash: first.tasks.contentHash,
      decision: "deny",
    });
    assert.deepEqual(await evaluateWorkspaceTasksTrustGate({ ...context, files }), {
      status: "denied",
    });
    const changed = taskFile(WS, "workspace", {
      schemaVersion: 1,
      tasks: [{ label: "build", command: "make clean" }],
    });
    assert.equal(
      (await evaluateWorkspaceTasksTrustGate({ ...context, files: [user, changed] })).status,
      "needsPrompt",
    );
  } finally {
    clearWorkspaceCapabilityTrustSessionForTests();
    await rm(spiritDataDir, { recursive: true, force: true });
  }
});
