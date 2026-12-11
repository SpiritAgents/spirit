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
      remoteControl: {
        notifyDaemonWorkspaceMcpTrust: async () => {},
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
