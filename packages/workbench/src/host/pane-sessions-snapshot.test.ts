import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, test, vi } from "vitest";
import { RuntimeController } from "./service/runtime-controller.js";

import i18n from "@spiritagent/i18n/host";
import type { PendingAssistantAux } from "@spiritagent/api/types";
import { DesktopConversationSnapshotView } from "@spiritagent/sessions/host/conversation-snapshot";
import {
  createEmptySessionBundle,
  type SessionBundle,
} from "@spiritagent/sessions/host/session-bundle";
import { SessionRegistry } from "@spiritagent/sessions/host/session-registry";
import { configFilePath, runWithSpiritDataDir } from "@spiritagent/sessions/host/storage";
import { ensureInitializedCommand } from "./host-initialization.js";
import {
  buildPaneSessionsSnapshot,
  type PaneSessionSliceCacheEntry,
} from "./pane-sessions-snapshot.js";

function createTestState(workspaceRoot: string) {
  return {
    workspaceRoot,
    workspaceBinding: "project" as const,
    git: {
      revision: 1,
      isRepository: true,
      branch: "main",
      hasChanges: false,
      branches: ["main"],
      aheadCount: 0,
      behindCount: 0,
      needsPush: false,
    },
    config: {
      activeModel: { providerId: "p1", name: "m1" },
      providers: [],
    },
  };
}

test("a remote poll projects the viewed model without changing the foreground selection", () => {
  const state = createTestState("/studio");
  const config = { ...state.config, providers: [{ id: "p1" }, { id: "p2" }] };
  const runtime = new RuntimeController({
    requireState: () => ({ ...state, config }),
    providers: {
      isModelReadyForSnapshot: (ref: { providerId: string }) => ref.providerId === "p2",
    },
  } as never);
  const base = { config };
  vi.spyOn(runtime, "buildSnapshot").mockReturnValue(base as never);
  vi.spyOn(runtime, "orchestrationFor").mockReturnValue({
    conversationSnapshotView: new DesktopConversationSnapshotView(),
  } as never);
  const remote = createEmptySessionBundle("/studio", { id: "viewed" });
  remote.activeModel = { providerId: "p2", name: "render" };
  remote.messageTimeline.beginUserTurn("Illustrate");
  const projected = runtime.buildSnapshotProjectedForBundle(remote);
  assert.deepEqual(projected.config.activeModel, remote.activeModel);
  assert.equal(projected.config.activeApiKeyConfigured, true);
  assert.deepEqual(base.config.activeModel, { providerId: "p1", name: "m1" });
});

describe("buildPaneSessionsSnapshot busy caching and invalidation", () => {
  test("caches unchanged busy split panes, defers conversationSnapshotViewFor, and invalidates on pendingAux changes", () => {
    const activeBundle = createEmptySessionBundle("/workspace/main", { id: "active" });
    const busyBundle = createEmptySessionBundle("/workspace/side", { id: "busy-pane" });
    busyBundle.messageTimeline.beginUserTurn("Hello from side pane");
    busyBundle.messageTimeline.beginAssistantSegment("initial");
    busyBundle.messageTimeline.appendAssistantTextChunk("Working...");
    busyBundle.messages = busyBundle.messageTimeline.toMessages();

    let pendingAux: PendingAssistantAux | undefined = {
      kind: "thinking",
      statusText: "| Thinking…",
      detailText: "Step 1",
    };
    busyBundle.runtime = {
      isBusy: () => true,
      currentPendingApproval: () => undefined,
      currentPendingQuestions: () => undefined,
      pendingAuxState: () => pendingAux,
      pendingUserTurn: () => undefined,
      pendingImagePaths: () => [],
      pendingMcpResources: () => [],
      childSessions: () => [],
    } as never;

    const bundles = new Map<string, SessionBundle>([
      [activeBundle.id, activeBundle],
      [busyBundle.id, busyBundle],
    ]);
    const state = createTestState("/workspace/main");
    const view = new DesktopConversationSnapshotView();
    const cache = new Map<string, PaneSessionSliceCacheEntry>();
    let viewCalls = 0;

    let ready = false;
    const build = () =>
      buildPaneSessionsSnapshot({
        visiblePaneSessionIds: [activeBundle.id, busyBundle.id],
        activeBundle,
        state,
        isModelReady: () => ready,
        getBundle: (id) => bundles.get(id),
        conversationSnapshotViewFor: () => {
          viewCalls += 1;
          return view;
        },
        cache,
      });

    const first = build();
    assert.equal(viewCalls, 1);
    assert.equal(first?.[busyBundle.id]?.conversation.pendingAuxState?.detailText, "Step 1");

    // Repeated call while busy with identical pendingAux hits cache and skips view construction.
    const second = build();
    assert.equal(viewCalls, 1);
    assert.equal(second?.[busyBundle.id], first?.[busyBundle.id]);

    // Changing pendingAux spinner or detailText invalidates cache immediately.
    pendingAux = {
      kind: "thinking",
      statusText: "/ Thinking…",
      detailText: "Step 2",
    };
    const third = build();
    assert.equal(viewCalls, 2);
    assert.notEqual(third?.[busyBundle.id], first?.[busyBundle.id]);
    assert.equal(third?.[busyBundle.id]?.conversation.pendingAuxState?.statusText, "/ Thinking…");
    assert.equal(third?.[busyBundle.id]?.conversation.pendingAuxState?.detailText, "Step 2");

    // Updating contextUsage on a busy pane also invalidates cache.
    busyBundle.contextUsage = { inputTokens: 12_000, contextLength: 128_000, percent: 9 };
    const fourth = build();
    assert.equal(viewCalls, 3);
    assert.equal(fourth?.[busyBundle.id]?.conversation.contextUsage?.inputTokens, 12_000);

    // Queueing a turn on a busy pane invalidates cache.
    busyBundle.queuedUserTurns.push({
      queueId: "q-1",
      messageId: 99,
      text: "Follow up",
      displayText: "Follow up",
      enqueuedAtUnixMs: 1,
    });
    const fifth = build();
    assert.equal(viewCalls, 4);
    assert.equal(fifth?.[busyBundle.id]?.conversation.messages.at(-1)?.queued, true);

    // Replacing scopedGit with another revision: 1 snapshot (e.g. reset: true) invalidates cache.
    busyBundle.scopedGit = {
      revision: 1,
      isRepository: false,
      hasChanges: false,
      branches: [],
      aheadCount: 0,
      behindCount: 0,
      needsPush: false,
    };
    const sixth = build();
    assert.equal(viewCalls, 5);
    assert.equal(sixth?.[busyBundle.id]?.git?.isRepository, false);

    busyBundle.scopedGit = {
      revision: 1,
      isRepository: true,
      branch: "feature",
      hasChanges: true,
      branches: ["feature", "main"],
      aheadCount: 1,
      behindCount: 0,
      needsPush: true,
    };
    const seventh = build();
    assert.equal(viewCalls, 6);
    assert.equal(seventh?.[busyBundle.id]?.git?.isRepository, true);
    assert.equal(seventh?.[busyBundle.id]?.git?.hasChanges, true);

    // Setting and clearing pendingGitBranch matching baseGit.branch still invalidates cache.
    busyBundle.pendingGitBranch = "feature";
    const eighth = build();
    assert.equal(viewCalls, 7);
    assert.equal(eighth?.[busyBundle.id]?.git?.selectedBranch, "feature");

    busyBundle.pendingGitBranch = undefined;
    const ninth = build();
    assert.equal(viewCalls, 8);
    assert.equal(ninth?.[busyBundle.id]?.git?.selectedBranch, undefined);
    assert.equal(ninth?.[busyBundle.id]?.activeApiKeyConfigured, false);

    ready = true;
    assert.equal(build()?.[busyBundle.id]?.activeApiKeyConfigured, true);
    assert.equal(ninth?.[busyBundle.id]?.activeApiKeyConfigured, false);
  });

  test("invalidates cached split panes when rewindableMessageIds, activeSession, or subagent fields change", () => {
    const activeBundle = createEmptySessionBundle("/workspace/main", { id: "active-sub" });
    const sideBundle = createEmptySessionBundle("/workspace/side", { id: "side-sub" });
    sideBundle.messageTimeline.beginUserTurn("Turn 1");
    sideBundle.messageTimeline.beginAssistantSegment("initial");
    sideBundle.messageTimeline.appendAssistantTextChunk("Reply 1");
    sideBundle.messageTimeline.beginUserTurn("Turn 2");
    sideBundle.messages = sideBundle.messageTimeline.toMessages();
    const firstUserId = sideBundle.messages.find((m) => m.role === "user")!.id;
    const secondUserId = sideBundle.messages.filter((m) => m.role === "user")[1]!.id;
    sideBundle.rewindableMessageIds = new Set([firstUserId]);

    let childSessions = [
      {
        sessionId: "sub-1",
        parentToolCallId: "call-1",
        title: "Worker",
        status: "running" as const,
        startedAtUnixMs: 100,
        updatedAtUnixMs: 100,
        latestMessage: "step 1",
      },
    ];
    sideBundle.runtime = {
      isBusy: () => true,
      currentPendingApproval: () => undefined,
      currentPendingQuestions: () => undefined,
      pendingAuxState: () => undefined,
      pendingUserTurn: () => undefined,
      pendingImagePaths: () => [],
      pendingMcpResources: () => [],
      childSessions: () => childSessions,
    } as never;

    const bundles = new Map<string, SessionBundle>([
      [activeBundle.id, activeBundle],
      [sideBundle.id, sideBundle],
    ]);
    const state = createTestState("/workspace/main");
    const view = new DesktopConversationSnapshotView();
    const cache = new Map<string, PaneSessionSliceCacheEntry>();
    let viewCalls = 0;

    const build = () =>
      buildPaneSessionsSnapshot({
        visiblePaneSessionIds: [activeBundle.id, sideBundle.id],
        activeBundle,
        state,
        isModelReady: () => true,
        getBundle: (id) => bundles.get(id),
        conversationSnapshotViewFor: () => {
          viewCalls += 1;
          return view;
        },
        cache,
      });

    const first = build();
    assert.equal(viewCalls, 1);
    assert.equal(
      first?.[sideBundle.id]?.conversation.messages.find((m) => m.id === firstUserId)?.canRewind,
      true,
    );

    // Replacing rewindableMessageIds with a different set of the SAME size must invalidate cache.
    sideBundle.rewindableMessageIds = new Set([secondUserId]);
    const second = build();
    assert.equal(viewCalls, 2);
    assert.equal(
      second?.[sideBundle.id]?.conversation.messages.find((m) => m.id === firstUserId)?.canRewind,
      undefined,
    );
    assert.equal(
      second?.[sideBundle.id]?.conversation.messages.find((m) => m.id === secondUserId)?.canRewind,
      true,
    );

    // Replacing activeSession with different non-displayName metadata must invalidate cache.
    sideBundle.activeSession = {
      ...sideBundle.activeSession!,
      draft: true,
    };
    const third = build();
    assert.equal(viewCalls, 3);
    assert.equal(third?.[sideBundle.id]?.activeSession?.draft, true);

    // Updating subagent latestMessage / updatedAtUnixMs while status & title stay identical must invalidate cache.
    childSessions = [
      {
        ...childSessions[0]!,
        updatedAtUnixMs: 200,
        latestMessage: "step 2",
      },
    ];
    build();
    assert.equal(viewCalls, 4);

    // Updating subagentDesktopMessagesBySessionId must invalidate cache.
    sideBundle.subagentDesktopMessagesBySessionId.set("sub-1", [
      { id: 1, role: "assistant", content: "Streaming", pending: true },
    ]);
    build();
    assert.equal(viewCalls, 5);
  });

  test("invalidates cached split-pane slices when i18n.language changes", async () => {
    const activeBundle = createEmptySessionBundle("/workspace/main", { id: "active-lang" });
    const busyBundle = createEmptySessionBundle("/workspace/side", { id: "busy-lang" });
    busyBundle.runtime = {
      isBusy: () => true,
      currentPendingApproval: () => undefined,
      currentPendingQuestions: () => undefined,
      pendingAuxState: () => undefined,
      pendingUserTurn: () => undefined,
      pendingImagePaths: () => [],
      pendingMcpResources: () => [],
      childSessions: () => [],
    } as never;

    const bundles = new Map<string, SessionBundle>([
      [activeBundle.id, activeBundle],
      [busyBundle.id, busyBundle],
    ]);
    const state = createTestState("/workspace/main");
    const view = new DesktopConversationSnapshotView();
    const cache = new Map<string, PaneSessionSliceCacheEntry>();
    let viewCalls = 0;

    const build = () =>
      buildPaneSessionsSnapshot({
        visiblePaneSessionIds: [activeBundle.id, busyBundle.id],
        activeBundle,
        state,
        isModelReady: () => true,
        getBundle: (id) => bundles.get(id),
        conversationSnapshotViewFor: () => {
          viewCalls += 1;
          return view;
        },
        cache,
      });

    const originalLanguage = i18n.language;
    try {
      await i18n.changeLanguage("en-US");
      build();
      assert.equal(viewCalls, 1);
      build();
      assert.equal(viewCalls, 1);

      await i18n.changeLanguage("zh-Hans-CN");
      build();
      assert.equal(viewCalls, 2);
    } finally {
      await i18n.changeLanguage(originalLanguage);
    }
  });
});

describe("ensureInitializedCommand fastPath short-circuit", () => {
  test("returns immediately before reading config.json on initialized fastPath calls without overrides", async () => {
    const baseDir = await mkdtemp(path.join(tmpdir(), "spirit-fastpath-init-"));
    const dataDir = path.join(baseDir, "data");
    const wsDir = path.join(baseDir, "ws");
    await mkdir(dataDir, { recursive: true });
    await mkdir(wsDir, { recursive: true });

    try {
      await runWithSpiritDataDir(dataDir, async () => {
        let initialized = false;
        let state: any;
        const registry = new SessionRegistry(() => {});
        const ctx: any = {
          initialized: () => initialized,
          state: () => state,
          setState: (next: any) => {
            state = next;
          },
          setInitialized: (value: boolean) => {
            initialized = value;
          },
          setLastRuntimeError: () => {},
          setToolExecutor: () => {},
          sessionRegistry: () => registry,
          resetStreamingPlacementState: () => {},
          seedBuiltInExtensions: async () => {},
          refreshExtensionsList: async () => {},
          refreshRuntime: async () => {},
          refreshLspSnapshot: async () => {},
          deactivateExtensions: async () => {},
          invalidateExtensionWarmup: () => {},
          scheduleExtensionWarmup: () => {},
          listAvailableWorkspaces: async () => [{ path: wsDir, label: "ws" }],
          rememberWorkspaceInDaemon: async () => [{ path: wsDir, label: "ws" }],
        };

        await ensureInitializedCommand(ctx, wsDir);
        assert.equal(initialized, true);

        // Delete config.json so any loadConfig() disk read would recreate it.
        const cfgPath = configFilePath();
        await unlink(cfgPath);

        await ensureInitializedCommand(ctx, undefined, { fastPath: true });

        // Fast path must NOT have touched config.json on disk.
        const { existsSync } = await import("node:fs");
        assert.equal(existsSync(cfgPath), false);

        // Non-fastPath call still reads/recreates config.json as expected.
        const { revision } = state.git;
        await ensureInitializedCommand(ctx, undefined, { fastPath: false });
        assert.equal(existsSync(cfgPath), true);
        // Views reread Git data on a new revision, and their reads can initialize again.
        assert.equal(state.git.revision, revision);
      });
    } finally {
      await rm(baseDir, { recursive: true, force: true });
    }
  });
});
