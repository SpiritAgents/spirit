import { test } from "vitest";
import assert from "node:assert/strict";

import { createWorkspaceToolTab } from "../../src/lib/workspace-tool-tabs.ts";
import { resolveWorkspaceGitTab } from "../../src/lib/workspace-git-navigation.ts";

test("resolveWorkspaceGitTab keeps focus when active tab is Git", () => {
  const files = createWorkspaceToolTab("files");
  const git = createWorkspaceToolTab("git");
  const tabs = [files, git];

  const navigation = resolveWorkspaceGitTab(tabs, git.id);

  assert.equal(navigation.activeTabId, git.id);
  assert.equal(navigation.gitTabId, git.id);
  assert.equal(navigation.tabs.length, tabs.length);
});

test("resolveWorkspaceGitTab focuses first Git tab when active tab is not Git", () => {
  const files = createWorkspaceToolTab("files");
  const git = createWorkspaceToolTab("git");
  const tabs = [files, git];

  const navigation = resolveWorkspaceGitTab(tabs, files.id);

  assert.equal(navigation.activeTabId, git.id);
  assert.equal(navigation.gitTabId, git.id);
});

test("resolveWorkspaceGitTab creates Git tab when missing", () => {
  const navigation = resolveWorkspaceGitTab([], "");

  assert.equal(navigation.tabs.length, 1);
  assert.equal(navigation.tabs[0]?.builtInKind, "git");
  assert.equal(navigation.activeTabId, navigation.tabs[0]?.id);
  assert.equal(navigation.gitTabId, navigation.activeTabId);
});
