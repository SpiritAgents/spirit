import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, it, vi } from "vitest";

import { SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import type { WorkspaceCapabilityTrustRequest } from "@spiritagent/api/workspace-trust";
import type { RemoteDesktopRuntime } from "@spiritagent/sessions/host/remote-runtime";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import { loadConfig, setSpiritDataDirOverride } from "@spiritagent/sessions/host/storage";

import { ConversationController } from "./conversation-controller.js";
import { ExtensionsMcpController } from "./extensions-mcp-controller.js";
import { GitWorkspaceController } from "./git-workspace-controller.js";
import { ProvidersConfigController } from "./providers-config-controller.js";
import { RemoteControlController } from "./remote-control-controller.js";
import type { HostState, WorkbenchServiceContext } from "./service-context.js";

const tempDirs: string[] = [];
afterEach(async () => {
  setSpiritDataDirOverride(undefined);
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0).reverse()) {
    await rm(dir, { recursive: true, force: true });
  }
});

describe("ExtensionsMcpController malformed MCP config handling", () => {
  it("reports parse errors instead of silently returning an empty list and automatically recovers after fixing mcp.json", async () => {
    const dataDir = await mkdtemp(path.join(tmpdir(), "spirit-wb-mcp-data-"));
    const workspaceRoot = await mkdtemp(path.join(tmpdir(), "spirit-wb-mcp-ws-"));
    tempDirs.push(dataDir, workspaceRoot);
    setSpiritDataDirOverride(dataDir);

    await mkdir(path.join(workspaceRoot, ".spirit"), { recursive: true });
    await writeFile(path.join(workspaceRoot, ".spirit", "mcp.json"), "{ invalid json", "utf8");

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const ctx = {
      state: () => undefined,
    } as unknown as WorkbenchServiceContext;
    const controller = new ExtensionsMcpController(ctx);
    try {
      const broken = controller.listMcpServersCached(workspaceRoot, "project");
      assert.deepEqual(broken.items, []);
      assert.ok(broken.errorMessage && broken.errorMessage.length > 0);
      assert.equal(warnSpy.mock.calls.length, 1);

      // Cached per key + file stat stamp so high-frequency buildSnapshot does not spam logs.
      const brokenCached = controller.listMcpServersCached(workspaceRoot, "project");
      assert.equal(brokenCached.errorMessage, broken.errorMessage);
      assert.equal(warnSpy.mock.calls.length, 1);

      // Fixing the file on disk recovers automatically without manual invalidateConfigListCaches().
      await writeFile(
        path.join(workspaceRoot, ".spirit", "mcp.json"),
        JSON.stringify({ servers: {} }),
        "utf8",
      );
      const fixed = controller.listMcpServersCached(workspaceRoot, "project");
      assert.deepEqual(fixed.items, []);
      assert.equal(fixed.errorMessage, undefined);
    } finally {
      await controller.shutdown();
    }
  });

  it("cancels pending secret-refresh timers synchronously via cancelPendingTimers()", async () => {
    vi.useFakeTimers();
    const runSerialized = vi.fn(async (work: () => Promise<unknown>) => work());
    const ctx = {
      state: () => ({ workspaceRoot: "/tmp/ws" }),
      runSerialized,
    } as unknown as WorkbenchServiceContext;
    const controller = new ExtensionsMcpController(ctx);
    try {
      (
        controller as unknown as {
          scheduleCoalescedExtensionSecretRefresh(extensionId: string): void;
        }
      ).scheduleCoalescedExtensionSecretRefresh("ext-a");
      controller.cancelPendingTimers();
      await vi.advanceTimersByTimeAsync(100);
      assert.equal(runSerialized.mock.calls.length, 0);
    } finally {
      vi.useRealTimers();
      await controller.shutdown();
    }
  });
});

describe("ConversationController typed runtime delegation & capability trust queue", () => {
  it("delegates abortShell, moveToBackground, and replyWorkspaceCapabilityTrust directly to RemoteDesktopRuntime", async () => {
    const abortShell = vi.fn(async () => true);
    const moveTaskToBackground = vi.fn(async () => {});
    const replyWorkspaceCapabilityTrust = vi.fn(async () => {});
    const fakeRuntime = {
      abortShell,
      moveTaskToBackground,
      replyWorkspaceCapabilityTrust,
    } as unknown as RemoteDesktopRuntime;

    const fakeSnapshot = { workspaceRoot: "/tmp/ws" } as DesktopSnapshot;
    const emitSpy = vi.fn();
    const activeBundle = {
      id: "session-1",
      runtime: fakeRuntime,
    } as unknown as SessionBundle;

    const ctx = {
      activeBundle: () => activeBundle,
      runtime: {
        buildSnapshot: () => fakeSnapshot,
        emitLiveSnapshotUpdate: emitSpy,
        emitCapabilityTrustSnapshotUpdate: () => {},
      },
      automationsTasks: {
        applyTasksCapabilityTrustDecision: async () => {},
      },
      extensions: {
        mcpServiceMap: () => new Map(),
      },
    } as unknown as WorkbenchServiceContext;

    const controller = new ConversationController(ctx);
    await controller.abortShell("call-1");
    await controller.moveToBackground("call-2");
    assert.deepEqual(abortShell.mock.calls, [["call-1"]]);
    assert.deepEqual(moveTaskToBackground.mock.calls, [["call-2"]]);

    const firstReq: WorkspaceCapabilityTrustRequest = {
      workspaceRoot: "/tmp/ws-a",
      contentHash: "hash-a",
      hashChanged: false,
      hooks: [],
    };
    const secondReq: WorkspaceCapabilityTrustRequest = {
      workspaceRoot: "/tmp/ws-b",
      contentHash: "hash-b",
      hashChanged: false,
      hooks: [],
    };

    controller.enqueueRemoteWorkspaceCapabilityTrust("req-1", firstReq, fakeRuntime);
    controller.enqueueRemoteWorkspaceCapabilityTrust("req-2", secondReq, fakeRuntime);

    // First queued trust request becomes pending immediately on next microtask; second waits.
    await Promise.resolve();
    assert.equal(controller.pendingWorkspaceCapabilityTrust(), firstReq);

    await controller.replyWorkspaceCapabilityTrust({ decision: "allowOnce" });
    assert.deepEqual(replyWorkspaceCapabilityTrust.mock.calls, [["req-1", "allowOnce"]]);

    // After replying to req-1, req-2 advances into pending state.
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(controller.pendingWorkspaceCapabilityTrust(), secondReq);

    await controller.replyWorkspaceCapabilityTrust({ decision: "deny" });
    assert.deepEqual(replyWorkspaceCapabilityTrust.mock.calls, [
      ["req-1", "allowOnce"],
      ["req-2", "deny"],
    ]);
    assert.equal(controller.pendingWorkspaceCapabilityTrust(), undefined);
  });
});

describe("RemoteControlController", () => {
  it("reloads webHost config from disk and emits live snapshot update", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-remote-ctrl-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);

    await writeFile(
      path.join(dir, "config.json"),
      JSON.stringify({
        schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
        providers: [],
        webHost: {
          enabled: true,
          host: "127.0.0.1",
          port: 4999,
        },
      }),
      "utf8",
    );

    const state = { config: await loadConfig() } as HostState;
    state.config.webHost = {
      ...state.config.webHost,
      enabled: false,
      host: "127.0.0.1",
      port: 3777,
    };
    const emitSpy = vi.fn();
    let initialized = false;
    const ctx = {
      state: () => (initialized ? state : undefined),
      requireState: () => state,
      runtime: {
        emitLiveSnapshotUpdate: emitSpy,
      },
    } as unknown as WorkbenchServiceContext;

    const controller = new RemoteControlController(ctx);
    await controller.refreshRemoteControlConfig();
    assert.equal(emitSpy.mock.calls.length, 0);

    initialized = true;
    await controller.refreshRemoteControlConfig();
    assert.equal(state.config.webHost.enabled, true);
    assert.equal(state.config.webHost.port, 4999);
    assert.equal(emitSpy.mock.calls.length, 1);
  });
});

describe("GitWorkspaceController daemon workspace sync", () => {
  it("syncs foreground workspace state, resets toolExecutor, notifies extension startup, and ignores subagents", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-git-sync-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);
    const targetDir = path.join(dir, "target-ws");
    await mkdir(targetDir, { recursive: true });

    const config = await loadConfig();
    const state = {
      workspaceRoot: dir,
      workspaceBinding: "project" as const,
      availableWorkspaces: [{ path: dir, label: path.basename(dir) }],
      config,
      git: {
        revision: 1,
        isRepository: false,
        hasChanges: false,
        branches: [],
        aheadCount: 0,
        behindCount: 0,
        needsPush: false,
        workLocation: "local" as const,
      },
    } as unknown as HostState;

    const activeBundle = {
      id: "sess-1",
      workspaceRoot: dir,
      workspaceBinding: "project" as const,
      workLocation: "worktree" as const,
      worktreePath: path.join(dir, "wt"),
      worktreeBranch: "feat/x",
      toolExecutor: { marker: "stale-executor" },
      toolExecutorWorkspaceRoot: dir,
      scopedGit: { revision: 9 },
    } as unknown as SessionBundle;

    const emitLiveSpy = vi.fn();
    const notifyListSpy = vi.fn();
    const refreshMetadataSpy = vi.fn(async () => {});
    const refreshLspSpy = vi.fn(async () => {});
    const syncTasksSpy = vi.fn();
    const evalTasksSpy = vi.fn(async () => {});
    const setToolExecutorSpy = vi.fn();
    const notifyWorkspaceStartupSpy = vi.fn();
    const runSerializedSpy = vi.fn(async <T>(work: () => Promise<T>) => work());

    const ctx = {
      state: () => state,
      requireState: () => state,
      runSerialized: runSerializedSpy,
      setToolExecutor: setToolExecutorSpy,
      sessionRegistry: {
        get: (id: string) => (id === "sess-1" ? activeBundle : undefined),
        getActive: () => activeBundle,
      },
      sessions: {
        visiblePaneSessionIds: () => ["sess-1"],
        clearPaneSessionSliceCache: () => {},
        ensureVisiblePaneScopedGit: async () => {},
      },
      runtime: {
        emitLiveSnapshotUpdate: emitLiveSpy,
        notifySessionListUpdated: notifyListSpy,
        refreshHostMetadata: refreshMetadataSpy,
        refreshLspSnapshot: refreshLspSpy,
      },
      extensions: {
        notifyWorkspaceStartup: notifyWorkspaceStartupSpy,
      },
      automationsTasks: {
        syncTasksWatcher: syncTasksSpy,
        evaluateWorkspaceTasksTrust: evalTasksSpy,
      },
    } as unknown as WorkbenchServiceContext;

    const controller = new GitWorkspaceController(ctx);
    try {
      // Subagent notification must be ignored completely.
      (
        controller as unknown as {
          handleSessionWorkspaceChangedNotification(params: unknown): void;
        }
      ).handleSessionWorkspaceChangedNotification({
        sessionId: "sess-sub",
        sessionKind: "subagent",
        previousWorkspaceRoot: dir,
        workspaceRoot: targetDir,
        workspaceBinding: "project",
        workLocation: "local",
        updatedAtUnixMs: Date.now(),
      });
      assert.equal(state.workspaceRoot, dir);
      assert.equal(notifyListSpy.mock.calls.length, 0);

      // Foreground session move syncs state, resets toolExecutor/worktree/scopedGit, and notifies sidebar & extensions.
      await (
        controller as unknown as {
          syncSessionWorkspaceFromDaemon(params: unknown): Promise<void>;
        }
      ).syncSessionWorkspaceFromDaemon({
        sessionId: "sess-1",
        sessionKind: "default",
        previousWorkspaceRoot: dir,
        workspaceRoot: targetDir,
        workspaceBinding: "project",
        workLocation: "local",
        updatedAtUnixMs: Date.now(),
      });
      assert.equal(runSerializedSpy.mock.calls.length, 1);
      assert.equal(state.workspaceRoot, path.resolve(targetDir));
      assert.equal(activeBundle.workspaceRoot, path.resolve(targetDir));
      assert.equal(activeBundle.workLocation, "local");
      assert.equal(activeBundle.worktreePath, undefined);
      assert.equal(activeBundle.toolExecutor, undefined);
      assert.equal(activeBundle.toolExecutorWorkspaceRoot, undefined);
      assert.equal(activeBundle.scopedGit, undefined);
      assert.deepEqual(setToolExecutorSpy.mock.calls, [[undefined]]);
      assert.deepEqual(notifyWorkspaceStartupSpy.mock.calls, [[path.resolve(targetDir)]]);
      assert.equal(refreshMetadataSpy.mock.calls.length, 1);
      assert.equal(syncTasksSpy.mock.calls.length, 1);
      assert.equal(emitLiveSpy.mock.calls.length, 1);
      assert.equal(notifyListSpy.mock.calls.length, 1);
    } finally {
      controller.shutdown();
    }
  });

  it("serializes concurrent workspace-change notifications and drops stale work", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-git-race-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);
    const wsA = path.join(dir, "ws-a");
    const wsB = path.join(dir, "ws-b");
    await Promise.all([mkdir(wsA, { recursive: true }), mkdir(wsB, { recursive: true })]);

    const config = await loadConfig();
    const state = {
      workspaceRoot: dir,
      workspaceBinding: "project" as const,
      availableWorkspaces: [],
      config,
      git: {
        revision: 1,
        isRepository: false,
        hasChanges: false,
        branches: [],
        aheadCount: 0,
        behindCount: 0,
        needsPush: false,
        workLocation: "local" as const,
      },
    } as unknown as HostState;

    const activeBundle = {
      id: "sess-1",
      workspaceRoot: dir,
      workspaceBinding: "project" as const,
      workLocation: "local" as const,
    } as unknown as SessionBundle;

    let queue = Promise.resolve();
    const runSerialized = <T>(work: () => Promise<T>): Promise<T> => {
      const next = queue.then(work, work);
      queue = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    };

    let releaseFirstMetadataRefresh!: () => void;
    let firstMetadataRefreshEntered!: () => void;
    const firstEnteredPromise = new Promise<void>((resolve) => {
      firstMetadataRefreshEntered = resolve;
    });
    let refreshMetadataCalls = 0;
    const refreshMetadataSpy = vi.fn(async () => {
      refreshMetadataCalls += 1;
      if (refreshMetadataCalls === 1) {
        firstMetadataRefreshEntered();
        await new Promise<void>((resolve) => {
          releaseFirstMetadataRefresh = resolve;
        });
      }
    });

    const emitLiveSpy = vi.fn();
    const notifyListSpy = vi.fn();
    const notifyWorkspaceStartupSpy = vi.fn();
    const ctx = {
      state: () => state,
      requireState: () => state,
      runSerialized,
      setToolExecutor: vi.fn(),
      sessionRegistry: {
        get: (id: string) => (id === "sess-1" ? activeBundle : undefined),
        getActive: () => activeBundle,
      },
      sessions: {
        visiblePaneSessionIds: () => ["sess-1"],
        clearPaneSessionSliceCache: () => {},
        ensureVisiblePaneScopedGit: async () => {},
      },
      runtime: {
        emitLiveSnapshotUpdate: emitLiveSpy,
        notifySessionListUpdated: notifyListSpy,
        refreshHostMetadata: refreshMetadataSpy,
        refreshLspSnapshot: async () => {},
      },
      extensions: {
        notifyWorkspaceStartup: notifyWorkspaceStartupSpy,
      },
      automationsTasks: {
        syncTasksWatcher: () => {},
        evaluateWorkspaceTasksTrust: async () => {},
      },
    } as unknown as WorkbenchServiceContext;

    const controller = new GitWorkspaceController(ctx);
    try {
      const handle = (
        controller as unknown as {
          handleSessionWorkspaceChangedNotification(params: unknown): void;
        }
      ).handleSessionWorkspaceChangedNotification.bind(controller);

      handle({
        sessionId: "sess-1",
        sessionKind: "default",
        previousWorkspaceRoot: dir,
        workspaceRoot: wsA,
        workspaceBinding: "project",
        workLocation: "local",
        updatedAtUnixMs: 1,
      });
      await firstEnteredPromise;

      // Second notification arrives while the first is awaiting refreshHostMetadata.
      handle({
        sessionId: "sess-1",
        sessionKind: "default",
        previousWorkspaceRoot: wsA,
        workspaceRoot: wsB,
        workspaceBinding: "project",
        workLocation: "local",
        updatedAtUnixMs: 2,
      });

      releaseFirstMetadataRefresh();
      await queue;

      assert.equal(state.workspaceRoot, path.resolve(wsB));
      assert.equal(activeBundle.workspaceRoot, path.resolve(wsB));
      // Stale notification #1 must not emit a snapshot or trigger workspace startup for wsA.
      assert.deepEqual(notifyWorkspaceStartupSpy.mock.calls, [[path.resolve(wsB)]]);
      assert.equal(emitLiveSpy.mock.calls.length, 1);
      assert.equal(notifyListSpy.mock.calls.length, 1);
    } finally {
      controller.shutdown();
    }
  });

  it("aborts foreground mutation after await when active session switches mid-sync", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-git-active-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);
    const wsTarget = path.join(dir, "ws-target");
    await mkdir(wsTarget, { recursive: true });

    const config = await loadConfig();
    const initialGit = {
      revision: 42,
      isRepository: false,
      hasChanges: false,
      branches: ["other-session-branch"],
      aheadCount: 0,
      behindCount: 0,
      needsPush: false,
      workLocation: "local" as const,
    };
    const state = {
      workspaceRoot: dir,
      workspaceBinding: "project" as const,
      availableWorkspaces: [],
      config,
      git: initialGit,
    } as unknown as HostState;

    const bundle1 = {
      id: "sess-1",
      workspaceRoot: dir,
      workspaceBinding: "project" as const,
      workLocation: "local" as const,
    } as unknown as SessionBundle;
    const bundle2 = {
      id: "sess-2",
      workspaceRoot: dir,
      workspaceBinding: "project" as const,
      workLocation: "local" as const,
    } as unknown as SessionBundle;

    let currentActive: SessionBundle = bundle1;
    const emitLiveSpy = vi.fn();
    const notifyListSpy = vi.fn();
    const notifyWorkspaceStartupSpy = vi.fn();
    const refreshMetadataSpy = vi.fn(async () => {
      // Simulate active session switching away before the awaited work finishes.
      currentActive = bundle2;
    });

    const ctx = {
      state: () => state,
      requireState: () => state,
      runSerialized: async <T>(work: () => Promise<T>) => work(),
      setToolExecutor: vi.fn(),
      sessionRegistry: {
        get: (id: string) => (id === "sess-1" ? bundle1 : id === "sess-2" ? bundle2 : undefined),
        getActive: () => currentActive,
      },
      sessions: {
        visiblePaneSessionIds: () => ["sess-1"],
        clearPaneSessionSliceCache: () => {},
        ensureVisiblePaneScopedGit: async () => {},
      },
      runtime: {
        emitLiveSnapshotUpdate: emitLiveSpy,
        notifySessionListUpdated: notifyListSpy,
        refreshHostMetadata: refreshMetadataSpy,
        refreshLspSnapshot: async () => {},
      },
      extensions: {
        notifyWorkspaceStartup: notifyWorkspaceStartupSpy,
      },
      automationsTasks: {
        syncTasksWatcher: () => {},
        evaluateWorkspaceTasksTrust: async () => {},
      },
    } as unknown as WorkbenchServiceContext;

    const controller = new GitWorkspaceController(ctx);
    try {
      await (
        controller as unknown as {
          syncSessionWorkspaceFromDaemon(params: unknown): Promise<void>;
        }
      ).syncSessionWorkspaceFromDaemon({
        sessionId: "sess-1",
        sessionKind: "default",
        previousWorkspaceRoot: dir,
        workspaceRoot: wsTarget,
        workspaceBinding: "project",
        workLocation: "local",
        updatedAtUnixMs: Date.now(),
      });

      assert.equal(state.git, initialGit);
      assert.equal(notifyWorkspaceStartupSpy.mock.calls.length, 0);
      assert.equal(emitLiveSpy.mock.calls.length, 0);
      assert.equal(notifyListSpy.mock.calls.length, 1);
    } finally {
      controller.shutdown();
    }
  });

  it("leaves scopedGit undefined when a visible split-pane moves onto the foreground workspace and populates it when different", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-git-pane-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);
    const otherWs = path.join(dir, "other-ws");
    await mkdir(otherWs, { recursive: true });

    const config = await loadConfig();
    const state = {
      workspaceRoot: dir,
      workspaceBinding: "project" as const,
      availableWorkspaces: [],
      config,
      git: {
        revision: 1,
        isRepository: false,
        hasChanges: false,
        branches: [],
        aheadCount: 0,
        behindCount: 0,
        needsPush: false,
        workLocation: "local" as const,
      },
    } as unknown as HostState;

    const foregroundBundle = {
      id: "sess-fg",
      workspaceRoot: dir,
      workspaceBinding: "project" as const,
      workLocation: "local" as const,
    } as unknown as SessionBundle;
    const splitBundle = {
      id: "sess-split",
      workspaceRoot: otherWs,
      workspaceBinding: "project" as const,
      workLocation: "local" as const,
      toolExecutor: { marker: "stale-split-exec" },
      toolExecutorWorkspaceRoot: otherWs,
      scopedGit: { revision: 3 },
    } as unknown as SessionBundle;
    const hiddenBundle = {
      id: "sess-hidden",
      workspaceRoot: otherWs,
      workspaceBinding: "project" as const,
      workLocation: "local" as const,
      toolExecutor: { marker: "stale-hidden-exec" },
      toolExecutorWorkspaceRoot: otherWs,
      scopedGit: { revision: 5 },
    } as unknown as SessionBundle;

    const clearCacheSpy = vi.fn();
    const emitLiveSpy = vi.fn();
    const notifyListSpy = vi.fn();
    const ctx = {
      state: () => state,
      requireState: () => state,
      runSerialized: async <T>(work: () => Promise<T>) => work(),
      setToolExecutor: vi.fn(),
      sessionRegistry: {
        get: (id: string) =>
          id === "sess-fg"
            ? foregroundBundle
            : id === "sess-split"
              ? splitBundle
              : id === "sess-hidden"
                ? hiddenBundle
                : undefined,
        getActive: () => foregroundBundle,
      },
      sessions: {
        visiblePaneSessionIds: () => ["sess-fg", "sess-split"],
        clearPaneSessionSliceCache: clearCacheSpy,
        ensureVisiblePaneScopedGit: async () => {},
      },
      runtime: {
        emitLiveSnapshotUpdate: emitLiveSpy,
        notifySessionListUpdated: notifyListSpy,
        refreshHostMetadata: async () => {},
        refreshLspSnapshot: async () => {},
      },
      extensions: {
        notifyWorkspaceStartup: vi.fn(),
      },
      automationsTasks: {
        syncTasksWatcher: () => {},
        evaluateWorkspaceTasksTrust: async () => {},
      },
    } as unknown as WorkbenchServiceContext;

    const controller = new GitWorkspaceController(ctx);
    try {
      const sync = (
        controller as unknown as {
          syncSessionWorkspaceFromDaemon(params: unknown): Promise<void>;
        }
      ).syncSessionWorkspaceFromDaemon.bind(controller);

      // Visible split pane moves onto the foreground workspace -> scopedGit must stay undefined.
      await sync({
        sessionId: "sess-split",
        sessionKind: "default",
        previousWorkspaceRoot: otherWs,
        workspaceRoot: dir,
        workspaceBinding: "project",
        workLocation: "local",
        updatedAtUnixMs: 1,
      });
      assert.equal(splitBundle.workspaceRoot, path.resolve(dir));
      assert.equal(splitBundle.toolExecutor, undefined);
      assert.equal(splitBundle.toolExecutorWorkspaceRoot, undefined);
      assert.equal(splitBundle.scopedGit, undefined);
      assert.equal(clearCacheSpy.mock.calls.length, 1);

      // Visible split pane moves to a workspace differing from foreground -> scopedGit is populated.
      await sync({
        sessionId: "sess-split",
        sessionKind: "default",
        previousWorkspaceRoot: dir,
        workspaceRoot: otherWs,
        workspaceBinding: "project",
        workLocation: "local",
        updatedAtUnixMs: 2,
      });
      assert.equal(splitBundle.workspaceRoot, path.resolve(otherWs));
      assert.equal((splitBundle as SessionBundle).scopedGit?.workLocation, "local");

      // Non-visible background bundle clears stale toolExecutor and scopedGit on move.
      await sync({
        sessionId: "sess-hidden",
        sessionKind: "default",
        previousWorkspaceRoot: otherWs,
        workspaceRoot: dir,
        workspaceBinding: "project",
        workLocation: "local",
        updatedAtUnixMs: 3,
      });
      assert.equal(hiddenBundle.toolExecutor, undefined);
      assert.equal(hiddenBundle.toolExecutorWorkspaceRoot, undefined);
      assert.equal(hiddenBundle.scopedGit, undefined);
    } finally {
      controller.shutdown();
    }
  });

  it("does not overwrite config.recentWorkspaces on workspaces.changed notification", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "spirit-wb-ws-changed-"));
    tempDirs.push(dir);
    setSpiritDataDirOverride(dir);
    const config = await loadConfig();
    config.recentWorkspaces = ["/volumes/unmounted-ws"];
    const state = {
      workspaceRoot: dir,
      workspaceBinding: "project" as const,
      availableWorkspaces: [],
      config,
    } as unknown as HostState;

    const emitLiveSpy = vi.fn();
    const ctx = {
      state: () => state,
      runtime: {
        emitLiveSnapshotUpdate: emitLiveSpy,
      },
    } as unknown as WorkbenchServiceContext;

    const controller = new GitWorkspaceController(ctx);
    try {
      (
        controller as unknown as {
          applyWorkspacesChangedNotification(params: unknown): void;
        }
      ).applyWorkspacesChangedNotification({
        workspaces: [{ path: dir, label: "mounted" }],
      });
      assert.deepEqual(state.availableWorkspaces, [{ path: dir, label: "mounted" }]);
      assert.deepEqual(state.config.recentWorkspaces, ["/volumes/unmounted-ws"]);
      assert.equal(emitLiveSpy.mock.calls.length, 1);
    } finally {
      controller.shutdown();
    }
  });
});

describe("ProvidersConfigController.syncLocale snapshot ordering", () => {
  it("emits the live snapshot update before building the returned snapshot", async () => {
    const order: string[] = [];
    let rev = 0;
    const ctx = {
      runSerialized: async <T>(work: () => Promise<T>) => work(),
      state: () => ({ workspaceRoot: "/tmp/ws" }) as unknown as HostState,
      extensions: {
        relocalizeExtensionsForLocale: async () => {
          order.push("relocalize");
        },
      },
      runtime: {
        emitLiveSnapshotUpdate: () => {
          rev += 1;
          order.push(`emit:${rev}`);
        },
        buildSnapshot: () => {
          rev += 1;
          order.push(`build:${rev}`);
          return { snapshotRevision: rev } as unknown as DesktopSnapshot;
        },
      },
    } as unknown as WorkbenchServiceContext;

    const controller = new ProvidersConfigController(ctx);
    const snapshot = await controller.syncLocale({ locale: "en-US" });
    assert.deepEqual(order, ["relocalize", "emit:1", "build:2"]);
    assert.equal(snapshot.snapshotRevision, 2);
  });
});
