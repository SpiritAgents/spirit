import assert from "node:assert/strict";
import { describe, test, vi } from "vitest";

const readWorkspaceGitSnapshotMock = vi.fn();

vi.mock("@spiritagent/workspace/git", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spiritagent/workspace/git")>();
  return {
    ...actual,
    readWorkspaceGitSnapshot: (...args: unknown[]) => readWorkspaceGitSnapshotMock(...args),
  };
});

import {
  ensureVisiblePaneScopedGitSnapshots,
  prefetchScopedGitBeforeGlobalWorkspaceChange,
  type PaneWorkspaceHostContext,
} from "./host-pane-workspace.js";
import { SessionRegistry } from "./session-registry.js";

describe("host-pane-workspace concurrent & deduplicated git snapshot reads", () => {
  test("deduplicates shared roots, fetches distinct roots concurrently, and isolates per-pane scopedGit", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const requestedRoots: string[] = [];

    readWorkspaceGitSnapshotMock.mockImplementation(async (root: string) => {
      requestedRoots.push(root);
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 15));
      inFlight -= 1;
      return {
        isRepository: true,
        branch: `branch-${root}`,
        hasChanges: false,
        branches: [`branch-${root}`, "main"],
        aheadCount: 0,
        behindCount: 0,
        needsPush: false,
      };
    });

    const registry = new SessionRegistry(() => {});
    const active = registry.beginNewActive("/repo/main");
    const paneA1 = registry.beginNewBackground("/repo/alpha");
    paneA1.draft = false;
    const paneA2 = registry.beginNewBackground("/repo/alpha");
    paneA2.draft = false;
    const paneB = registry.beginNewBackground("/repo/beta");
    paneB.draft = false;
    assert.notEqual(paneA1.id, paneA2.id);
    paneA1.pendingGitBranch = "main";
    paneA2.workLocation = "worktree";

    const ctx: Pick<
      PaneWorkspaceHostContext,
      "sessionRegistry" | "requireState" | "visiblePaneSessionIds"
    > = {
      sessionRegistry: () => registry,
      requireState: () =>
        ({
          workspaceRoot: "/repo/main",
          workspaceBinding: "project" as const,
        }) as ReturnType<PaneWorkspaceHostContext["requireState"]>,
      visiblePaneSessionIds: () => [active.id, paneA1.id, paneA2.id, paneB.id],
    };

    const synced = await ensureVisiblePaneScopedGitSnapshots(ctx);
    assert.deepEqual(synced.syncedSessionIds, [paneA1.id, paneA2.id, paneB.id]);
    assert.deepEqual(requestedRoots, ["/repo/alpha", "/repo/beta"]);
    assert.equal(maxInFlight, 2);

    // Sibling panes sharing /repo/alpha must NOT share mutable scopedGit objects or branches arrays.
    assert.notEqual(paneA1.scopedGit, paneA2.scopedGit);
    assert.notEqual(paneA1.scopedGit?.branches, paneA2.scopedGit?.branches);
    assert.equal(paneA1.scopedGit?.selectedBranch, "main");
    assert.equal(paneA2.scopedGit?.selectedBranch, undefined);
    assert.equal(paneA1.scopedGit?.workLocation, "local");
    assert.equal(paneA2.scopedGit?.workLocation, "worktree");

    // Prefetch before switching global workspace to /repo/alpha clears s-a1/s-a2 and prefetches /repo/beta once.
    requestedRoots.length = 0;
    await prefetchScopedGitBeforeGlobalWorkspaceChange(ctx, "/repo/alpha", "project");
    assert.equal(paneA1.scopedGit, undefined);
    assert.equal(paneA2.scopedGit, undefined);
    assert.deepEqual(requestedRoots, ["/repo/beta"]);
    assert.equal(paneB.scopedGit?.branch, "branch-/repo/beta");
  });
});
