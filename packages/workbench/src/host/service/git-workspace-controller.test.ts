import assert from "node:assert/strict";
import { afterEach, describe, it, vi } from "vitest";

import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import type { WorkspaceGitSnapshotRead } from "@spiritagent/workspace/git";

const gitMocks = vi.hoisted(() => ({
  readWorkspaceGitSnapshot:
    vi.fn<typeof import("@spiritagent/workspace/git").readWorkspaceGitSnapshot>(),
  readWorkspaceGitWorkingTree:
    vi.fn<typeof import("@spiritagent/workspace/git").readWorkspaceGitWorkingTree>(),
  readPrimaryRepoRoot: vi.fn<(workspaceRoot: string) => Promise<string>>(),
  createWorkspaceGitWorktree: vi.fn(),
}));

vi.mock("@spiritagent/workspace/git", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@spiritagent/workspace/git")>();
  return {
    ...actual,
    readWorkspaceGitSnapshot: gitMocks.readWorkspaceGitSnapshot,
    readWorkspaceGitWorkingTree: gitMocks.readWorkspaceGitWorkingTree,
    readPrimaryRepoRoot: gitMocks.readPrimaryRepoRoot,
    createWorkspaceGitWorktree: gitMocks.createWorkspaceGitWorktree,
  };
});

import { GitWorkspaceController } from "./git-workspace-controller.js";
import type { HostState, WorkbenchServiceContext } from "./service-context.js";

function makeSnapshot(branch: string, hasChanges = false): WorkspaceGitSnapshotRead {
  return {
    isRepository: true,
    branch,
    hasChanges,
    branches: [branch],
    aheadCount: 0,
    behindCount: 0,
    needsPush: false,
    workLocation: "local",
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createController(workspaceRoot = "/ws/project") {
  const state = {
    workspaceRoot,
    workspaceBinding: "project" as const,
    availableWorkspaces: [{ path: workspaceRoot, label: "project" }],
    git: { ...makeSnapshot("main"), revision: 1 },
  } as unknown as HostState;

  const bundle = { id: "sess-1", workLocation: "local" } as SessionBundle;
  const ctx = {
    state: () => state,
    requireState: () => state,
    ensureInitialized: async () => {},
    activeBundle: () => bundle,
    sessionRegistry: {
      activeSessionId: () => bundle.id,
      getActive: () => bundle,
      get: () => bundle,
      all: () => [bundle],
    },
    sessions: {
      visiblePaneSessionIds: () => ["sess-1"],
      clearPaneSessionSliceCache: () => {},
      ensureVisiblePaneScopedGit: async () => {},
    },
    runtime: {
      emitLiveSnapshotUpdate: () => {},
      notifySessionListUpdated: () => {},
      refreshHostMetadata: async () => {},
      refreshLspSnapshot: async () => {},
      refreshRuntimeForBundle: async () => {},
      loadWorkspaceMetadata: async () => {},
    },
    extensions: {
      notifyWorkspaceStartup: () => {},
    },
    runSerialized: async <T>(work: () => Promise<T>) => work(),
  } as unknown as WorkbenchServiceContext;

  return { controller: new GitWorkspaceController(ctx), state, bundle };
}

afterEach(() => {
  vi.clearAllMocks();
});

it("creates a sibling worktree from a linked pane without naming an available branch", async () => {
  const { controller, state } = createController();
  const source = "/ws/project.worktrees/source";
  const destination = "/ws/project.worktrees/destination";
  const generateWorktreeNames = vi.fn();
  const setWorktreeStarting = vi.fn(async (_active: boolean) => {});
  const pane = {
    id: "sess-2",
    workspaceBinding: "project",
    workspaceRoot: source,
    workLocation: "worktree",
    pendingGitBranch: "topic",
    runtime: { generateWorktreeNames, setWorktreeStarting },
  } as unknown as SessionBundle;
  gitMocks.readPrimaryRepoRoot.mockResolvedValueOnce(state.workspaceRoot);
  gitMocks.readWorkspaceGitSnapshot
    .mockResolvedValueOnce({ ...makeSnapshot("source"), isWorktreeSession: true })
    .mockResolvedValueOnce({ ...makeSnapshot("topic"), isWorktreeSession: true });
  gitMocks.createWorkspaceGitWorktree.mockResolvedValueOnce({
    worktreePath: destination,
    branchName: "topic",
  });
  try {
    await controller.executeWorktreeBootstrap(pane, "Continue");
    assert.deepEqual(gitMocks.createWorkspaceGitWorktree.mock.calls[0].slice(0, 2), [
      state.workspaceRoot,
      "topic",
    ]);
    assert.deepEqual(setWorktreeStarting.mock.calls, [[true]]);
    assert.ok(
      setWorktreeStarting.mock.invocationCallOrder[0]! <
        gitMocks.createWorkspaceGitWorktree.mock.invocationCallOrder[0]!,
    );
    assert.equal(generateWorktreeNames.mock.calls.length, 0);
    assert.equal(pane.workspaceRoot, destination);
    assert.equal(pane.pendingGitBranch, undefined);
    assert.equal(pane.scopedGit?.branch, "topic");
    assert.equal(state.workspaceRoot, "/ws/project");
  } finally {
    controller.shutdown();
  }
});

it("releases a failed checkout without masking the Git error if the daemon disconnects", async () => {
  const { controller, state, bundle } = createController();
  const setWorktreeStarting = vi.fn(async (active: boolean) => {
    if (!active) throw new Error("Disconnected");
  });
  bundle.runtime = { setWorktreeStarting } as unknown as SessionBundle["runtime"];
  gitMocks.readPrimaryRepoRoot.mockResolvedValueOnce(state.workspaceRoot);
  gitMocks.readWorkspaceGitSnapshot.mockResolvedValueOnce(makeSnapshot("main"));
  gitMocks.createWorkspaceGitWorktree.mockRejectedValueOnce(new Error("Checkout failed"));
  try {
    await assert.rejects(controller.executeWorktreeBootstrap(bundle, "Check"), /Checkout failed/);
    assert.deepEqual(setWorktreeStarting.mock.calls, [[true], [false]]);
  } finally {
    controller.shutdown();
  }
});

describe("GitWorkspaceController git snapshot coalescing", () => {
  it("returns paths from the requested status even when the Git revision is unchanged", async () => {
    const { controller, state } = createController();
    gitMocks.readWorkspaceGitSnapshot.mockImplementationOnce(async (_root, options) => {
      options?.onWorkingTree?.({ isRepository: true, changes: [] });
      return makeSnapshot("main");
    });
    try {
      assert.deepEqual(await controller.readGitWorkingTree(), { isRepository: true, changes: [] });
      assert.equal(gitMocks.readWorkspaceGitWorkingTree.mock.calls.length, 0);
      assert.equal(state.git.revision, 1);
    } finally {
      controller.shutdown();
    }
  });

  it("reads the new workspace if the active root changes during the refresh", async () => {
    const { controller, state } = createController();
    gitMocks.readWorkspaceGitSnapshot.mockImplementationOnce(async (_root, options) => {
      options?.onWorkingTree?.({ isRepository: true, changes: [] });
      state.workspaceRoot = "/ws/other";
      return makeSnapshot("main");
    });
    gitMocks.readWorkspaceGitWorkingTree.mockResolvedValueOnce({
      isRepository: false,
      changes: [],
    });
    try {
      const view = await controller.readGitWorkingTree();
      assert.equal(view.isRepository, false);
      assert.deepEqual(gitMocks.readWorkspaceGitWorkingTree.mock.calls, [["/ws/other"]]);
    } finally {
      controller.shutdown();
    }
  });

  it("rereads the working tree when a newer refresh overtakes the requested status", async () => {
    const { controller } = createController();
    const started = deferred<void>();
    const stale = deferred<WorkspaceGitSnapshotRead>();
    gitMocks.readWorkspaceGitSnapshot
      .mockImplementationOnce((_root, options) => {
        options?.onWorkingTree?.({ isRepository: true, changes: [] });
        started.resolve();
        return stale.promise;
      })
      .mockResolvedValueOnce(makeSnapshot("main", true));
    const updated = {
      isRepository: true,
      changes: [{ path: "new.txt", code: "??", indexStatus: "?", worktreeStatus: "?" }],
    };
    gitMocks.readWorkspaceGitWorkingTree.mockResolvedValueOnce(updated);
    try {
      const view = controller.readGitWorkingTree();
      await started.promise;
      await controller.refreshGitState({ forceFresh: true });
      stale.resolve(makeSnapshot("main"));
      assert.deepEqual(await view, updated);
    } finally {
      controller.shutdown();
    }
  });

  it("coalesces concurrent in-flight readWorkspaceGitSnapshot calls for the same workspace", async () => {
    const first = deferred<WorkspaceGitSnapshotRead>();
    gitMocks.readWorkspaceGitSnapshot.mockImplementationOnce(() => first.promise);

    const { controller, state } = createController("/ws/project");
    try {
      const p1 = controller.refreshGitState();
      const p2 = controller.refreshGitState();
      const p3 = controller.refreshGitState();

      assert.equal(gitMocks.readWorkspaceGitSnapshot.mock.calls.length, 1);

      first.resolve(makeSnapshot("feat/coalesced", true));
      await Promise.all([p1, p2, p3]);

      assert.equal(state.git.branch, "feat/coalesced");
      assert.equal(state.git.hasChanges, true);

      // Once settled, a subsequent call starts a fresh read rather than reusing stale data.
      gitMocks.readWorkspaceGitSnapshot.mockResolvedValueOnce(makeSnapshot("feat/next", false));
      await controller.refreshGitState();
      assert.equal(gitMocks.readWorkspaceGitSnapshot.mock.calls.length, 2);
      assert.equal(state.git.branch, "feat/next");
    } finally {
      controller.shutdown();
    }
  });

  it("bypasses stale in-flight snapshot when forceFresh is requested after a git mutation", async () => {
    const stale = deferred<WorkspaceGitSnapshotRead>();
    const fresh = deferred<WorkspaceGitSnapshotRead>();
    gitMocks.readWorkspaceGitSnapshot
      .mockImplementationOnce(() => stale.promise)
      .mockImplementationOnce(() => fresh.promise);

    const { controller, state } = createController("/ws/project");
    try {
      const pStale = controller.refreshGitState();
      const pFresh = controller.refreshGitState({ forceFresh: true });
      const pJoinedFresh = controller.refreshGitState();

      // forceFresh starts a second read; subsequent concurrent callers join the fresh one.
      assert.equal(gitMocks.readWorkspaceGitSnapshot.mock.calls.length, 2);

      stale.resolve(makeSnapshot("old-branch", true));
      await pStale;
      fresh.resolve(makeSnapshot("new-branch", false));
      await Promise.all([pFresh, pJoinedFresh]);

      assert.equal(state.git.branch, "new-branch");
      assert.equal(state.git.hasChanges, false);
    } finally {
      controller.shutdown();
    }
  });

  it("invalidates in-flight snapshot on recorded file change and runs a fresh follow-up read", async () => {
    const preEdit = deferred<WorkspaceGitSnapshotRead>();
    const postEdit = deferred<WorkspaceGitSnapshotRead>();
    gitMocks.readWorkspaceGitSnapshot
      .mockImplementationOnce(() => preEdit.promise)
      .mockImplementationOnce(() => postEdit.promise);

    const { controller, state, bundle } = createController("/ws/project");
    try {
      const firstRun = controller.runCoalescedGitRefresh();
      assert.equal(gitMocks.readWorkspaceGitSnapshot.mock.calls.length, 1);

      controller.applyRecordedWorkspaceFileChange(
        { resolvedPath: "/ws/project/src/index.ts", kind: "edit" } as never,
        bundle,
      );

      preEdit.resolve(makeSnapshot("main", false));
      // Allow the queued second pass to start
      await new Promise((resolve) => setTimeout(resolve, 10));
      assert.equal(gitMocks.readWorkspaceGitSnapshot.mock.calls.length, 2);

      postEdit.resolve(makeSnapshot("main", true));
      await firstRun;

      assert.equal(state.git.hasChanges, true);
    } finally {
      controller.shutdown();
    }
  });

  it("clears in-flight entry on rejection so subsequent reads recover", async () => {
    gitMocks.readWorkspaceGitSnapshot
      .mockRejectedValueOnce(new Error("git busy"))
      .mockResolvedValueOnce(makeSnapshot("recovered", false));

    const { controller, state } = createController("/ws/project");
    try {
      await assert.rejects(() => controller.refreshGitState(), /git busy/);
      await controller.refreshGitState();
      assert.equal(gitMocks.readWorkspaceGitSnapshot.mock.calls.length, 2);
      assert.equal(state.git.branch, "recovered");
    } finally {
      controller.shutdown();
    }
  });
});
