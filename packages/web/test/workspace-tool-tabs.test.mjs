import assert from "node:assert/strict";
import { test } from "vitest";

import {
  addWorkspaceTaskTab,
  addWorkspaceToolTab,
  closeWorkspaceToolTab,
  createDefaultWorkspaceToolTabs,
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

test("createDefaultWorkspaceToolTabs has files, terminal, and git", () => {
  const tabs = createDefaultWorkspaceToolTabs();
  assert.equal(tabs.length, 3);
  const kinds = tabs.map((t) => t.builtInKind);
  assert.deepEqual(kinds, ["files", "terminal", "git"]);
  assert.ok(tabs.every((t) => typeof t.id === "string" && t.id.length > 0));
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
  const tabs = createDefaultWorkspaceToolTabs();
  const filesId = focusFirstTabOfKind(tabs, "files");
  assert.equal(filesId, tabs[0].id);
  assert.equal(focusFirstTabOfKind([], "files"), null);
});

test("addWorkspaceToolTab appends and focuses new tab", () => {
  const tabs = createDefaultWorkspaceToolTabs();
  const { tabs: next, activeId } = addWorkspaceToolTab(tabs, "terminal");
  assert.equal(next.length, 4);
  assert.equal(next.at(-1)?.builtInKind, "terminal");
  assert.equal(activeId, next.at(-1)?.id);
});

test("closeWorkspaceToolTab recreates terminal when last terminal tab closes", () => {
  const tabs = [createWorkspaceToolTab("terminal")];
  const originalTerminalId = tabs[0].id;
  const closed = closeWorkspaceToolTab(tabs, originalTerminalId, originalTerminalId);
  assert.equal(closed.tabs.length, 1);
  assert.equal(closed.tabs[0]?.builtInKind, "terminal");
  assert.notEqual(closed.tabs[0]?.id, originalTerminalId);
  assert.equal(closed.activeId, closed.tabs[0]?.id);
});

test("closeWorkspaceToolTab recreates kind without resetting other tabs", () => {
  const tabs = createDefaultWorkspaceToolTabs();
  const terminalId = tabs[1].id;
  const closed = closeWorkspaceToolTab(tabs, terminalId, terminalId);
  assert.equal(closed.tabs.length, 3);
  assert.equal(closed.tabs.filter((tab) => tab.builtInKind === "terminal").length, 1);
  assert.equal(closed.tabs.filter((tab) => tab.builtInKind === "files").length, 1);
  assert.equal(closed.tabs.filter((tab) => tab.builtInKind === "git").length, 1);
  assert.equal(closed.activeId, closed.tabs.find((tab) => tab.builtInKind === "terminal")?.id);
});

test("closeWorkspaceToolTab prefers left neighbor when kind still has tabs", () => {
  const files = createWorkspaceToolTab("files");
  const terminal1 = createWorkspaceToolTab("terminal");
  const terminal2 = createWorkspaceToolTab("terminal");
  const git = createWorkspaceToolTab("git");
  const tabs = [files, terminal1, terminal2, git];
  const closed = closeWorkspaceToolTab(tabs, terminal2.id, terminal2.id);
  assert.equal(closed.activeId, terminal1.id);
  assert.equal(closed.tabs.filter((tab) => tab.builtInKind === "terminal").length, 1);
});

test("defaultActiveWorkspaceToolTabId prefers files", () => {
  const tabs = createDefaultWorkspaceToolTabs();
  assert.equal(defaultActiveWorkspaceToolTabId(tabs), tabs[0].id);
});

test("createInitialWorkspaceToolsState uses same tabs for active id", () => {
  const { tabs, activeTabId } = createInitialWorkspaceToolsState();
  assert.ok(tabs.some((t) => t.id === activeTabId));
  assert.equal(tabs.find((t) => t.id === activeTabId)?.builtInKind, "files");
});

test("addWorkspaceTaskTab carries task metadata", () => {
  const tabs = createDefaultWorkspaceToolTabs();
  const { tabs: next, activeId } = addWorkspaceTaskTab(tabs, {
    taskKey: "/repo/.spirit/tasks.json#build",
    label: "build",
  });
  const taskTab = next.find((t) => t.id === activeId);
  assert.ok(taskTab);
  assert.equal(taskTab.builtInKind, "task");
  assert.equal(taskTab.taskKey, "/repo/.spirit/tasks.json#build");
  assert.equal(taskTab.tabTitle, "build");
  assert.equal(taskTab.pinnedTitle, undefined);
  assert.equal(next.length, tabs.length + 1);
});

test("addWorkspaceTaskTab pins the title only when requested", () => {
  const { tabs } = addWorkspaceTaskTab([], {
    taskKey: "/repo/.spirit/tasks.json#build",
    label: "build",
    pinnedTitle: true,
  });
  assert.equal(tabs[0].pinnedTitle, true);
});

test("closeWorkspaceToolTab does not recreate anything when the last task tab closes", () => {
  const { tabs } = addWorkspaceTaskTab([], {
    taskKey: "/repo/.spirit/tasks.json#build",
    label: "build",
  });
  const closed = closeWorkspaceToolTab(tabs, tabs[0].id, tabs[0].id);
  assert.deepEqual(closed, { tabs: [], activeId: "" });
});

test("closeWorkspaceToolTab keeps other tabs when the last task tab closes", () => {
  const base = createDefaultWorkspaceToolTabs();
  const { tabs } = addWorkspaceTaskTab(base, {
    taskKey: "/repo/.spirit/tasks.json#build",
    label: "build",
  });
  const taskTab = tabs.find((t) => t.builtInKind === "task");
  assert.ok(taskTab);
  const closed = closeWorkspaceToolTab(tabs, taskTab.id, taskTab.id);
  assert.equal(
    closed.tabs.some((t) => t.builtInKind === "task"),
    false,
  );
  assert.deepEqual(
    closed.tabs.map((t) => t.builtInKind),
    base.map((t) => t.builtInKind),
  );
});

test("closeWorkspaceToolTab still recreates the interactive terminal when task tabs exist", () => {
  const base = createDefaultWorkspaceToolTabs();
  const { tabs } = addWorkspaceTaskTab(base, {
    taskKey: "/repo/.spirit/tasks.json#build",
    label: "build",
  });
  const terminalTab = tabs.find((t) => t.builtInKind === "terminal");
  assert.ok(terminalTab);
  const closed = closeWorkspaceToolTab(tabs, terminalTab.id, terminalTab.id);
  const terminals = closed.tabs.filter((t) => t.builtInKind === "terminal");
  assert.equal(terminals.length, 1);
  assert.notEqual(terminals[0].id, terminalTab.id);
  assert.equal(
    closed.tabs.some((t) => t.builtInKind === "task"),
    true,
  );
});

test("built-in and extension tabs are discriminated and extension close is non-recreating", () => {
  const builtIn = createWorkspaceToolTab("files");
  assert.equal(builtIn.kind, "built-in");
  assert.equal(builtIn.builtInKind, "files");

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

  const closed = closeWorkspaceToolTab([extension], extension.id, extension.id);
  assert.deepEqual(closed, { tabs: [], activeId: "" });
});
