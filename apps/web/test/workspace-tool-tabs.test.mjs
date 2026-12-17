import assert from "node:assert/strict";
import { test } from "vitest";

import {
  addWorkspaceTaskTab,
  closeWorkspaceToolTab,
  createWorkspaceToolTab,
  workspaceTerminalChipDisplayName,
  workspaceToolTabLabel,
} from "../src/lib/workspace-tool-tabs.ts";

const t = (key) =>
  ({
    "workspace.files": "Files",
    "workspace.terminal": "Terminal",
    "workspace.gitTab": "Git",
    "workspace.terminalChipDefaultName": "Terminal",
  })[key] ?? key;

test("workspaceToolTabLabel numbers duplicate kinds", () => {
  const a = createWorkspaceToolTab("files");
  const b = createWorkspaceToolTab("files");
  const tabs = [a, b];
  assert.equal(workspaceToolTabLabel("files", tabs, a.id, t), "Files");
  assert.equal(workspaceToolTabLabel("files", tabs, b.id, t), "Files 2");
  assert.equal(
    workspaceToolTabLabel("terminal", tabs, createWorkspaceToolTab("terminal").id, t),
    "Terminal",
  );
});

test("workspaceTerminalChipDisplayName prefers tab title then default label", () => {
  const terminalA = createWorkspaceToolTab("terminal");
  const terminalB = createWorkspaceToolTab("terminal");
  terminalA.tabTitle = "npm run dev";
  const tabs = [terminalA, terminalB];
  assert.equal(workspaceTerminalChipDisplayName(terminalA, tabs, t), "npm run dev");
  assert.equal(workspaceTerminalChipDisplayName(terminalB, tabs, t), "Terminal 2");
});

test("closeWorkspaceToolTab closes the last built-in tab without recreating it", () => {
  for (const kind of ["files", "terminal", "git"]) {
    const tab = createWorkspaceToolTab(kind);
    const closed = closeWorkspaceToolTab([tab], tab.id, tab.id);
    assert.deepEqual(closed, { tabs: [], activeId: "" });
  }
});

test("closeWorkspaceToolTab prefers left neighbor, else first remaining tab", () => {
  const files = createWorkspaceToolTab("files");
  const terminal = createWorkspaceToolTab("terminal");
  const git = createWorkspaceToolTab("git");
  const tabs = [files, terminal, git];

  const closedMiddle = closeWorkspaceToolTab(tabs, terminal.id, terminal.id);
  assert.deepEqual(
    closedMiddle.tabs.map((tab) => tab.id),
    [files.id, git.id],
  );
  assert.equal(closedMiddle.activeId, files.id);

  const closedFirst = closeWorkspaceToolTab(tabs, files.id, files.id);
  assert.deepEqual(
    closedFirst.tabs.map((tab) => tab.id),
    [terminal.id, git.id],
  );
  assert.equal(closedFirst.activeId, terminal.id);

  const closedInactive = closeWorkspaceToolTab(tabs, files.id, git.id);
  assert.equal(closedInactive.activeId, files.id);
});

test("addWorkspaceTaskTab carries task metadata", () => {
  const base = [createWorkspaceToolTab("files")];
  const { tabs: next, activeId } = addWorkspaceTaskTab(base, {
    taskKey: "/repo/.spirit/tasks.json#build",
    label: "build",
  });
  const taskTab = next.find((t) => t.id === activeId);
  assert.ok(taskTab);
  assert.equal(taskTab.builtInKind, "task");
  assert.equal(taskTab.taskKey, "/repo/.spirit/tasks.json#build");
  assert.equal(taskTab.tabTitle, "build");
  assert.equal(taskTab.pinnedTitle, undefined);
  assert.equal(next.length, base.length + 1);
});
