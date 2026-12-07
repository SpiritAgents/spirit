import assert from "node:assert/strict";
import { test } from "vitest";

import {
  addWorkspaceTaskTab,
  addWorkspaceToolTab,
  closeWorkspaceToolTab,
  createInitialWorkspaceToolsState,
  createWorkspaceToolTab,
  createExtensionWorkspaceToolTab,
  defaultActiveWorkspaceToolTabId,
  focusFirstTabOfKind,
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

test("createInitialWorkspaceToolsState starts with no open tabs", () => {
  assert.deepEqual(createInitialWorkspaceToolsState(), { tabs: [], activeTabId: "" });
});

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

test("focusFirstTabOfKind returns first matching id", () => {
  const files = createWorkspaceToolTab("files");
  const git = createWorkspaceToolTab("git");
  assert.equal(focusFirstTabOfKind([files, git], "files"), files.id);
  assert.equal(focusFirstTabOfKind([], "files"), null);
});

test("addWorkspaceToolTab appends and focuses new tab", () => {
  const { tabs: next, activeId } = addWorkspaceToolTab([], "terminal");
  assert.equal(next.length, 1);
  assert.equal(next[0]?.builtInKind, "terminal");
  assert.equal(activeId, next[0]?.id);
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

test("defaultActiveWorkspaceToolTabId picks first tab or empty string", () => {
  const terminal = createWorkspaceToolTab("terminal");
  const files = createWorkspaceToolTab("files");
  assert.equal(defaultActiveWorkspaceToolTabId([terminal, files]), terminal.id);
  assert.equal(defaultActiveWorkspaceToolTabId([]), "");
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

test("addWorkspaceTaskTab pins the title only when requested", () => {
  const { tabs } = addWorkspaceTaskTab([], {
    taskKey: "/repo/.spirit/tasks.json#build",
    label: "build",
    pinnedTitle: true,
  });
  assert.equal(tabs[0].pinnedTitle, true);
});

test("closeWorkspaceToolTab removes task and extension tabs cleanly", () => {
  const { tabs: taskTabs } = addWorkspaceTaskTab([], {
    taskKey: "/repo/.spirit/tasks.json#build",
    label: "build",
  });
  assert.deepEqual(closeWorkspaceToolTab(taskTabs, taskTabs[0].id, taskTabs[0].id), {
    tabs: [],
    activeId: "",
  });

  const extension = createExtensionWorkspaceToolTab({
    extensionId: "personal/demo",
    contributionId: "notes",
    instanceId: "instance-1",
    scope: { kind: "workspace", workspaceRoot: "/repo" },
    initialParams: { note: "hello" },
  });
  assert.equal(extension.kind, "extension");
  assert.equal(extension.id, "instance-1");
  assert.deepEqual(extension.scope, { kind: "workspace", workspaceRoot: "/repo" });
  assert.deepEqual(closeWorkspaceToolTab([extension], extension.id, extension.id), {
    tabs: [],
    activeId: "",
  });
});
