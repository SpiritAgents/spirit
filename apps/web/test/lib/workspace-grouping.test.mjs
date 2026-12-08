import assert from "node:assert/strict";
import { test } from "vitest";

import { resolveWorkspaceGroupingRoot } from "../../src/lib/workspace-grouping.ts";

test("resolveWorkspaceGroupingRoot maps linked worktrees to primary repo", () => {
  assert.equal(
    resolveWorkspaceGroupingRoot("D:\\Spirit.worktrees\\spirit-hello-test"),
    "D:/Spirit",
  );
  assert.equal(
    resolveWorkspaceGroupingRoot("/Users/dev/Spirit.worktrees/spirit-a"),
    "/Users/dev/Spirit",
  );
});

test("resolveWorkspaceGroupingRoot returns local repo path unchanged", () => {
  assert.equal(resolveWorkspaceGroupingRoot("D:\\Spirit"), "D:/Spirit");
  assert.equal(resolveWorkspaceGroupingRoot("/Users/dev/Spirit/"), "/Users/dev/Spirit");
});
