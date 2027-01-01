/** @vitest-environment jsdom */

import "../components/setup";

import { act, render, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { readComposerDraft } from "@/lib/composer-draft-store";
import type { HostApi } from "@/host-api";
import type { DesktopSnapshot, SessionListItem } from "@spiritagent/api/types";
import { composerAttachmentViewFromPath, segmentsToPlainText } from "@spiritagent/ui/composer";

const { showDesktopErrorToastMock } = vi.hoisted(() => ({
  showDesktopErrorToastMock: vi.fn(),
}));

let mockHostApi: HostApi | null = null;
let mockHostReady = false;
let mockBuildAskQuestionsError: string | null = null;

vi.mock("@/hooks/useHostApi", () => ({
  useHostApi: () => ({
    api: mockHostApi,
    ready: mockHostReady,
    error: "",
    kind: mockHostApi?.kind ?? null,
  }),
}));

vi.mock("@/hooks/desktop-runtime/helpers", async () => {
  const actual = await vi.importActual<typeof import("@/hooks/desktop-runtime/helpers")>(
    "@/hooks/desktop-runtime/helpers",
  );
  return {
    ...actual,
    buildAskQuestionsResult: (...args: Parameters<typeof actual.buildAskQuestionsResult>) => {
      if (mockBuildAskQuestionsError !== null) {
        return { error: mockBuildAskQuestionsError };
      }
      return actual.buildAskQuestionsResult(...args);
    },
  };
});

vi.mock("@/lib/desktop-error-toast", () => ({
  showDesktopErrorToast: showDesktopErrorToastMock,
}));

import { useDesktopRuntime, type DesktopRuntime } from "@/hooks/useDesktopRuntime";

function makeSnapshot(overrides?: {
  sessionId?: string;
  workspaceRoot?: string;
  displayName?: string;
  revision?: number;
  sessionListRevision?: number;
  providerRevision?: number;
  runtimeError?: string;
  pendingQuestions?: DesktopSnapshot["conversation"]["pendingQuestions"];
}): DesktopSnapshot {
  return {
    runtimeReady: true,
    workspaceRoot: overrides?.workspaceRoot ?? "/workspace/a",
    workspaceBinding: "project",
    availableWorkspaces: [],
    sessionListRevision: overrides?.sessionListRevision ?? 1,
    ...(overrides?.runtimeError !== undefined ? { runtimeError: overrides.runtimeError } : {}),
    activeSession: {
      sessionId: overrides?.sessionId ?? "session-1",
      displayName: overrides?.displayName ?? "Thread 1",
    },
    config: {
      activeModel: { providerId: "prov-1", name: "model-a" },
      models: [],
      providers: [],
      providerRevision: overrides?.providerRevision ?? 1,
      translucency: "off",
      systemNotifications: true,
      trayIcon: true,
      onboardingCompleted: true,
      uiLocale: "en-US",
    },
    remoteControl: {
      config: { enabled: false, host: "127.0.0.1", port: 7788 },
    },
    dreams: {
      settings: { enabled: false, debugMode: false },
      collector: { state: "idle", processedCount: 0 },
    },
    lsp: { userEnabled: true },
    attribution: { commitEnabled: true, prEnabled: true },
    webToolExposure: { webFetchEnabled: true },
    git: { isRepository: false },
    conversation: {
      revision: overrides?.revision ?? 1,
      isBusy: false,
      messages: [],
      pendingQuestions: overrides?.pendingQuestions,
    },
  } as unknown as DesktopSnapshot;
}

function createMockHostApi(
  kind: "electron" | "web" = "electron",
  initialSnapshot: DesktopSnapshot = makeSnapshot(),
) {
  let dreamListener:
    | ((update: { kind: "snapshot"; snapshot: DesktopSnapshot }) => void)
    | undefined;
  const api = {
    kind,
    bootstrap: vi.fn(async () => initialSnapshot),
    listSessions: vi.fn(async () => [] as SessionListItem[]),
    providerListCatalog: vi.fn(async () => ({ items: [] })),
    providerListInstances: vi.fn(async () => ({ instances: [] })),
    updateConfig: vi.fn(async () => initialSnapshot),
    switchPaneWorkspace: vi.fn(async () => initialSnapshot),
    renameSession: vi.fn(async () => initialSnapshot),
    forkSession: vi.fn(async () => initialSnapshot),
    providerConnect: vi.fn(async () => ({ instance: { id: "prov-1" } })),
    poll: vi.fn(async () => initialSnapshot),
    subscribeDreamUpdates: vi.fn(
      (onUpdate: (update: { kind: "snapshot"; snapshot: DesktopSnapshot }) => void) => {
        dreamListener = onUpdate;
        return () => {
          dreamListener = undefined;
        };
      },
    ),
    subscribeEventStreamHealth: vi.fn((cb: (healthy: boolean) => void) => {
      cb(true);
      return () => {};
    }),
  } as unknown as HostApi & {
    bootstrap: ReturnType<typeof vi.fn>;
    listSessions: ReturnType<typeof vi.fn>;
    providerListCatalog: ReturnType<typeof vi.fn>;
    providerListInstances: ReturnType<typeof vi.fn>;
    updateConfig: ReturnType<typeof vi.fn>;
    switchPaneWorkspace: ReturnType<typeof vi.fn>;
    renameSession: ReturnType<typeof vi.fn>;
    forkSession: ReturnType<typeof vi.fn>;
    providerConnect: ReturnType<typeof vi.fn>;
    poll: ReturnType<typeof vi.fn>;
  };

  return {
    api,
    emitDreamSnapshot: (snapshot: DesktopSnapshot) => {
      dreamListener?.({ kind: "snapshot", snapshot });
    },
  };
}

async function flushMicrotasks(rounds = 6) {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  mockHostApi = null;
  mockHostReady = false;
  mockBuildAskQuestionsError = null;
  showDesktopErrorToastMock.mockClear();
});

describe("useDesktopRuntime effect regressions", () => {
  test("drops unsent Git choices when a different workspace wins", async () => {
    const { api } = createMockHostApi("electron", makeSnapshot());
    const setWorkLocation = vi.fn();
    Object.assign(api, { setWorkLocation });
    mockHostApi = api;
    mockHostReady = true;
    const { result } = renderHook(() => useDesktopRuntime());
    await flushMicrotasks();
    const first = Promise.withResolvers<DesktopSnapshot>();
    const beta = makeSnapshot({ workspaceRoot: "/workspace/b" });
    beta.git = { ...beta.git, isRepository: true };
    const gamma = { ...beta, workspaceRoot: "/workspace/c" };
    api.bootstrap.mockReturnValueOnce(first.promise).mockResolvedValueOnce(gamma);
    let operation!: Promise<boolean>;
    act(() => {
      operation = result.current.switchWorkspaceRoot(beta.workspaceRoot);
    });
    const pending = result.current.pendingWorkspaceSwitches.get(undefined)!;
    act(() => pending.selectGit({ workLocation: "worktree" }));
    await act(async () => {
      const latest = result.current.switchWorkspaceRoot(gamma.workspaceRoot);
      pending.selectGit({ workLocation: "local" });
      first.resolve(beta);
      expect(await operation).toBe(false);
      expect(await latest).toBe(true);
    });
    expect(result.current.snapshot?.workspaceRoot).toBe(gamma.workspaceRoot);
    expect(setWorkLocation).not.toHaveBeenCalled();
  });

  test("previews the target repository and applies only the latest Git choices after confirmation", async () => {
    const alpha = makeSnapshot();
    alpha.git = {
      ...alpha.git,
      isRepository: true,
      branch: "main",
      branches: ["main", "topic"],
      workLocation: "local",
    };
    const beta = makeSnapshot({ workspaceRoot: "/workspace/b" });
    const { api } = createMockHostApi("electron", alpha);
    const setBranch = vi.fn(async () => ({
      ...alpha,
      git: { ...alpha.git, selectedBranch: "topic" },
    }));
    const setLocation = vi.fn(async () => ({
      ...alpha,
      git: { ...alpha.git, selectedBranch: "topic", workLocation: "worktree" },
    }));
    Object.assign(api, { setPanePendingGitBranch: setBranch, setPaneWorkLocation: setLocation });
    mockHostApi = api;
    mockHostReady = true;
    const { result } = renderHook(() => useDesktopRuntime());
    await flushMicrotasks();
    const gate = Promise.withResolvers<DesktopSnapshot>();
    api.switchPaneWorkspace.mockResolvedValueOnce(beta).mockReturnValueOnce(gate.promise);
    const sessionId = "session-1";
    await act(async () => {
      await result.current.switchPaneWorkspace(sessionId, beta.workspaceRoot);
    });
    let operation!: Promise<boolean>;
    act(() => {
      operation = result.current.switchPaneWorkspace(sessionId, alpha.workspaceRoot);
    });
    const pending = () => result.current.pendingWorkspaceSwitches.get(sessionId)!;
    expect(pending().git?.branch).toBe("main");
    act(() => {
      pending().selectGit({ selectedBranch: "main" });
      pending().selectGit({ selectedBranch: "topic" });
      pending().selectGit({ workLocation: "worktree" });
    });
    expect(pending()).toMatchObject({ selectedBranch: "topic", workLocation: "worktree" });
    expect(setBranch).not.toHaveBeenCalled();
    expect(setLocation).not.toHaveBeenCalled();
    await act(async () => {
      gate.resolve(alpha);
      expect(await operation).toBe(true);
    });
    expect(setBranch).toHaveBeenCalledExactlyOnceWith({ sessionId, branch: "topic" });
    expect(setLocation).toHaveBeenCalledExactlyOnceWith({ sessionId, workLocation: "worktree" });
    expect(result.current.snapshot?.git).toMatchObject({
      selectedBranch: "topic",
      workLocation: "worktree",
    });
  });

  test.each([undefined, "session-1"])(
    "only the latest workspace choice in %s can update the snapshot or release the pending selection",
    async (sessionId) => {
      const { api } = createMockHostApi("electron", makeSnapshot());
      mockHostApi = api;
      mockHostReady = true;
      const { result } = renderHook(() => useDesktopRuntime());
      await flushMicrotasks();
      const first = Promise.withResolvers<DesktopSnapshot>();
      const second = Promise.withResolvers<DesktopSnapshot>();
      const last = Promise.withResolvers<DesktopSnapshot>();
      const switchApi = sessionId ? api.switchPaneWorkspace : api.bootstrap;
      switchApi
        .mockReturnValueOnce(first.promise)
        .mockReturnValueOnce(second.promise)
        .mockReturnValueOnce(last.promise);
      const select = (root: string) =>
        sessionId
          ? result.current.switchPaneWorkspace(sessionId, root)
          : result.current.switchWorkspaceRoot(root);
      let firstResult!: Promise<boolean>;
      let secondResult!: Promise<boolean>;
      let lastResult!: Promise<boolean>;
      act(() => {
        firstResult = select("/workspace/b");
        secondResult = sessionId
          ? result.current.switchPaneToNoWorkspaceBinding(sessionId)
          : result.current.switchToNoWorkspaceBinding();
        lastResult = select("/workspace/a");
      });
      expect(result.current.busyAction).toBe("");
      await act(async () => {
        second.reject(new Error("Superseded"));
        expect(await secondResult).toBe(false);
      });
      expect(showDesktopErrorToastMock).not.toHaveBeenCalled();
      expect(result.current.pendingWorkspaceSwitches.get(sessionId)?.workspaceRoot).toBe(
        "/workspace/a",
      );
      act(() => result.current.setComposerFromPlain("Still typing"));
      await act(async () => {
        last.resolve(makeSnapshot({ displayName: "Latest" }));
        expect(await lastResult).toBe(true);
        first.resolve(makeSnapshot({ workspaceRoot: "/workspace/b" }));
        expect(await firstResult).toBe(false);
      });
      expect(result.current.snapshot?.activeSession?.displayName).toBe("Latest");
      expect(result.current.pendingWorkspaceSwitches.size).toBe(0);
      expect(result.current.composer).toBe("Still typing");
    },
  );

  test("switches in different panes keep independent pending selections", async () => {
    const { api } = createMockHostApi("electron", makeSnapshot());
    mockHostApi = api;
    mockHostReady = true;
    const { result } = renderHook(() => useDesktopRuntime());
    await flushMicrotasks();
    const second = Promise.withResolvers<DesktopSnapshot>();
    const switched = makeSnapshot({ workspaceRoot: "/workspace/b" });
    api.switchPaneWorkspace.mockResolvedValueOnce(switched).mockReturnValueOnce(second.promise);
    let pending!: Promise<boolean>;
    await act(async () => {
      const first = result.current.switchPaneWorkspace("session-1", "/workspace/b");
      pending = result.current.switchPaneToNoWorkspaceBinding("session-2");
      expect(await first).toBe(true);
    });
    expect(result.current.snapshot?.workspaceRoot).toBe("/workspace/b");
    expect(result.current.pendingWorkspaceSwitches.has("session-1")).toBe(false);
    expect(result.current.pendingWorkspaceSwitches.get("session-2")?.workspaceBinding).toBe("none");
    await act(async () => {
      second.resolve(switched);
      expect(await pending).toBe(true);
    });
    expect(result.current.pendingWorkspaceSwitches.size).toBe(0);
  });

  test("recovers the host workspace if a replacement selection fails", async () => {
    const { api } = createMockHostApi("electron", makeSnapshot());
    mockHostApi = api;
    mockHostReady = true;
    const { result } = renderHook(() => useDesktopRuntime());
    await flushMicrotasks();
    const committed = makeSnapshot({ workspaceRoot: "/workspace/b" });
    api.bootstrap.mockResolvedValueOnce(committed).mockRejectedValueOnce(new Error("Unavailable"));
    api.poll.mockResolvedValueOnce(committed);
    await act(async () => {
      const first = result.current.switchWorkspaceRoot("/workspace/b");
      const second = result.current.switchWorkspaceRoot("/workspace/c");
      expect(await first).toBe(false);
      expect(await second).toBe(false);
    });
    expect(result.current.snapshot?.workspaceRoot).toBe("/workspace/b");
    expect(result.current.pendingWorkspaceSwitches.size).toBe(0);
    expect(result.current.runtimeError).toBe("Unavailable");
  });

  test("gates concurrent snapshots synchronously before paint during switchPaneWorkspace and accepts snapshots immediately after release", async () => {
    const initial = makeSnapshot({
      sessionId: "session-1",
      workspaceRoot: "/workspace/a",
      displayName: "Initial",
      revision: 1,
    });
    const { api, emitDreamSnapshot } = createMockHostApi("electron", initial);
    const switchDeferred = Promise.withResolvers<DesktopSnapshot>();
    api.switchPaneWorkspace.mockReturnValueOnce(switchDeferred.promise);
    mockHostApi = api;
    mockHostReady = true;

    let latest!: DesktopRuntime;
    function Harness() {
      latest = useDesktopRuntime();
      return null;
    }
    render(<Harness />);
    await flushMicrotasks();

    let switchPromise!: Promise<boolean>;
    // Start switchPaneWorkspace and push a concurrent snapshot inside the same synchronous turn
    // (before React commits the new workspace selection).
    act(() => {
      switchPromise = latest.switchPaneWorkspace("session-1", "/workspace/b");
      emitDreamSnapshot(
        makeSnapshot({
          sessionId: "session-1",
          workspaceRoot: "/workspace/a",
          displayName: "Stale Concurrent Push",
          revision: 2,
        }),
      );
    });

    expect(latest.snapshot?.activeSession?.displayName).toBe("Initial");

    const switchedSnap = makeSnapshot({
      sessionId: "session-1",
      workspaceRoot: "/workspace/b",
      displayName: "Switched Workspace",
      revision: 3,
    });
    const postReleaseSnap = makeSnapshot({
      sessionId: "session-1",
      workspaceRoot: "/workspace/b",
      displayName: "Post Release Push",
      revision: 4,
    });

    // Immediately after switchPaneWorkspace resolves (and releases the lock in finally),
    // a snapshot arriving before the next paint must NOT be dropped.
    await act(async () => {
      switchDeferred.resolve(switchedSnap);
      expect(await switchPromise).toBe(true);
      emitDreamSnapshot(postReleaseSnap);
    });

    expect(latest.snapshot?.activeSession?.displayName).toBe("Post Release Push");
    expect(latest.snapshot?.workspaceRoot).toBe("/workspace/b");
  });

  test("deduplicates bootstrap per api under StrictMode and flushes pending settings patch once", async () => {
    const initial = makeSnapshot({ revision: 1 });
    const bootstrapDeferred = Promise.withResolvers<DesktopSnapshot>();
    const { api } = createMockHostApi("electron", initial);
    api.bootstrap.mockReturnValueOnce(bootstrapDeferred.promise);

    let latest!: DesktopRuntime;
    function StrictHarness() {
      latest = useDesktopRuntime();
      return null;
    }

    const { rerender } = render(
      <StrictMode>
        <StrictHarness />
      </StrictMode>,
    );

    await act(async () => {
      await latest.saveSettingsPatch({ dreamEnabled: true });
    });
    expect(api.updateConfig).not.toHaveBeenCalled();

    mockHostApi = api;
    mockHostReady = true;
    rerender(
      <StrictMode>
        <StrictHarness />
      </StrictMode>,
    );

    expect(api.bootstrap).toHaveBeenCalledTimes(1);

    await act(async () => {
      bootstrapDeferred.resolve(initial);
    });
    await flushMicrotasks();

    expect(api.bootstrap).toHaveBeenCalledTimes(1);
    expect(api.listSessions).toHaveBeenCalledTimes(1);
    expect(api.updateConfig).toHaveBeenCalledTimes(1);
    expect(api.updateConfig.mock.calls[0]?.[0]).toMatchObject({
      dreams: { enabled: true },
    });
  });

  test("deduplicates bootstrap in remote Web Host mode when a re-render happens mid-bootstrap", async () => {
    const webSnap = makeSnapshot({ sessionId: "session-web", revision: 1 });
    const catalogDeferred = Promise.withResolvers<{ items: [] }>();
    const { api } = createMockHostApi("web", webSnap);
    api.providerListCatalog.mockReturnValueOnce(catalogDeferred.promise);
    mockHostApi = api;
    mockHostReady = true;

    let latest!: DesktopRuntime;
    function Harness() {
      latest = useDesktopRuntime();
      return null;
    }

    render(<Harness />);
    await flushMicrotasks();

    expect(latest.snapshot).toBeNull();
    expect(api.bootstrap).toHaveBeenCalledTimes(1);

    await act(async () => {
      catalogDeferred.resolve({ items: [] });
    });
    await flushMicrotasks();

    expect(api.bootstrap).toHaveBeenCalledTimes(1);
    expect(latest.snapshot?.activeSession?.sessionId).toBe("session-web");
  });

  test.each(["web", "electron"] as const)(
    "shares the initial %s reads with a full push without delaying the sidebar",
    async (kind) => {
      const initial = { ...makeSnapshot(), snapshotEpoch: "a", snapshotRevision: 1 };
      const { api, emitDreamSnapshot } = createMockHostApi(kind, initial);
      const catalog = Promise.withResolvers<{ items: { providerId: string }[] }>();
      api.providerListCatalog.mockReturnValueOnce(catalog.promise);
      api.listSessions.mockResolvedValue([{ sessionId: "session-1", displayName: "Thread 1" }]);
      mockHostApi = api;
      mockHostReady = true;
      const { result } = renderHook(() => useDesktopRuntime());
      await flushMicrotasks();
      const live = { ...makeSnapshot({ revision: 2 }), snapshotEpoch: "a", snapshotRevision: 2 };
      await act(async () => emitDreamSnapshot(live));
      expect(result.current.snapshot?.conversation.revision).toBe(2);
      expect(result.current.sessions[0]?.sessionId).toBe("session-1");
      await act(async () => catalog.resolve({ items: [{ providerId: "sample" }] }));
      expect(api.providerListCatalog).toHaveBeenCalledTimes(1);
      expect(api.providerListInstances).toHaveBeenCalledTimes(1);
      expect(api.listSessions).toHaveBeenCalledTimes(1);
      expect(result.current.snapshot?.conversation.revision).toBe(2);
      expect(result.current.providerCatalog[0]?.providerId).toBe("sample");
      expect(result.current.providerInstancesLoaded).toBe(true);

      await act(async () =>
        emitDreamSnapshot({
          ...makeSnapshot({ revision: 3, providerRevision: 2, sessionListRevision: 2 }),
          snapshotEpoch: "a",
          snapshotRevision: 3,
        }),
      );
      expect(api.providerListInstances).toHaveBeenCalledTimes(2);
      expect(api.listSessions).toHaveBeenCalledTimes(2);
    },
  );

  test.each([
    { first: "bootstrap", pairing: false },
    { first: "live", pairing: false },
    { first: "bootstrap", pairing: true },
    { first: "live", pairing: true },
  ])(
    "keeps a replacement host epoch when $first resolves first (pairing retry $pairing)",
    async ({ first, pairing }) => {
      const initial = { ...makeSnapshot(), snapshotEpoch: "a", snapshotRevision: 9 };
      const replacement = {
        ...makeSnapshot({ runtimeError: "Live error" }),
        snapshotEpoch: "b",
        snapshotRevision: 1,
      };
      const { api, emitDreamSnapshot } = createMockHostApi("web", initial);
      if (pairing) api.bootstrap.mockRejectedValueOnce({ status: 401 });
      const old = Promise.withResolvers<{ items: { providerId: string }[] }>();
      const live = Promise.withResolvers<{ items: { providerId: string }[] }>();
      api.providerListCatalog.mockReturnValueOnce(old.promise).mockReturnValueOnce(live.promise);
      mockHostApi = api;
      mockHostReady = true;
      const { result } = renderHook(() => useDesktopRuntime());
      await flushMicrotasks();
      if (pairing) {
        expect(result.current.webHostAuthRequired).toBe(true);
        await act(async () => {
          void result.current.bootstrap({ locale: "en-US" });
        });
      }
      await act(async () => emitDreamSnapshot(replacement));
      const finishOld = () => act(async () => old.resolve({ items: [{ providerId: "old" }] }));
      const finishLive = () => act(async () => live.resolve({ items: [{ providerId: "live" }] }));
      if (first === "bootstrap") {
        await finishOld();
        await finishLive();
      } else {
        await finishLive();
        await finishOld();
      }
      expect(result.current.snapshot?.snapshotEpoch).toBe("b");
      expect(result.current.webHostAuthRequired).toBe(false);
      expect(result.current.runtimeError).toBe("Live error");
      expect(result.current.providerCatalog[0]?.providerId).toBe("live");
      expect(result.current.providerInstancesLoaded).toBe(true);
      expect(result.current.busyAction).toBe("");
    },
  );

  test.each([
    { order: ["rename", "list", "providers"] },
    { order: ["rename", "providers", "list"] },
    { order: ["providers", "rename", "list"] },
  ])("keeps a same-revision rename across $order", async ({ order }) => {
    const { api, emitDreamSnapshot } = createMockHostApi("web");
    const catalog = Promise.withResolvers<{ items: [] }>();
    const list = Promise.withResolvers<SessionListItem[]>();
    const original: SessionListItem = {
      sessionId: "session-1",
      displayName: "Thread 1",
      workspaceRoot: "/workspace/a",
      transcriptPath: "/sessions/1",
      modifiedAtUnixMs: 1,
    };
    api.providerListCatalog.mockReturnValueOnce(catalog.promise);
    api.listSessions
      .mockReturnValueOnce(list.promise)
      .mockResolvedValue([{ ...original, displayName: "Updated" }]);
    mockHostApi = api;
    mockHostReady = true;
    const { result } = renderHook(() => useDesktopRuntime());
    await flushMicrotasks();
    await act(async () => emitDreamSnapshot(makeSnapshot({ revision: 2 })));
    for (const event of order) {
      await act(async () => {
        if (event === "rename") {
          emitDreamSnapshot(makeSnapshot({ revision: 3, displayName: "Updated" }));
        } else if (event === "list") {
          list.resolve([original]);
        } else {
          catalog.resolve({ items: [] });
        }
      });
    }
    expect(result.current.sessions[0]?.displayName).toBe("Updated");
    expect(result.current.snapshot?.activeSession?.displayName).toBe("Updated");
  });

  test("restarts a superseded provider retry when extensions return to their original state", async () => {
    const { api, emitDreamSnapshot } = createMockHostApi("web");
    const shared = Promise.withResolvers<{ items: [] }>();
    const retry = Promise.withResolvers<{ items: [] }>();
    const temporary = Promise.withResolvers<{ items: [] }>();
    api.providerListCatalog
      .mockReturnValueOnce(shared.promise)
      .mockReturnValueOnce(retry.promise)
      .mockReturnValueOnce(temporary.promise)
      .mockResolvedValue({ items: [{ providerId: "current" }] });
    mockHostApi = api;
    mockHostReady = true;
    const { result } = renderHook(() => useDesktopRuntime());
    await flushMicrotasks();
    await act(async () => emitDreamSnapshot(makeSnapshot({ revision: 2 })));
    await act(async () => shared.reject(new Error("Unavailable")));

    const changed = makeSnapshot({ revision: 3 });
    changed.extensionsList = [
      { id: "local", displayName: "Local", version: "1", enabled: true, supportedHosts: [] },
    ];
    await act(async () => emitDreamSnapshot(changed));
    await act(async () => emitDreamSnapshot(makeSnapshot({ revision: 4 })));
    await act(async () => {
      retry.resolve({ items: [] });
      temporary.resolve({ items: [] });
    });

    expect(result.current.providerCatalog[0]?.providerId).toBe("current");
    expect(result.current.providerInstancesLoaded).toBe(true);
  });

  test("refreshes the catalog again when an extension change only partially succeeds", async () => {
    const { api, emitDreamSnapshot } = createMockHostApi("web");
    api.providerListCatalog
      .mockResolvedValueOnce({ items: [{ providerId: "initial" }] })
      .mockResolvedValueOnce({ items: [{ providerId: "temporary" }] })
      .mockResolvedValue({ items: [{ providerId: "current" }] });
    api.providerListInstances
      .mockResolvedValueOnce({ instances: [] })
      .mockRejectedValueOnce(new Error("Unavailable"));
    mockHostApi = api;
    mockHostReady = true;
    const { result } = renderHook(() => useDesktopRuntime());
    await flushMicrotasks();

    const changed = makeSnapshot({ revision: 2 });
    changed.extensionsList = [
      { id: "local", displayName: "Local", version: "1", enabled: true, supportedHosts: [] },
    ];
    await act(async () => emitDreamSnapshot(changed));
    expect(result.current.providerCatalog[0]?.providerId).toBe("temporary");
    await act(async () => emitDreamSnapshot(makeSnapshot({ revision: 3 })));
    expect(result.current.providerCatalog[0]?.providerId).toBe("current");
  });

  test.each(["approval", "debug"])(
    "discards a pending sidebar result sampled during a temporary %s change",
    async (field) => {
      const busy = (revision: number) => {
        const next = makeSnapshot({ revision });
        next.conversation.isBusy = true;
        return next;
      };
      const { api, emitDreamSnapshot } = createMockHostApi("web", busy(1));
      const catalog = Promise.withResolvers<{ items: [] }>();
      const list = Promise.withResolvers<SessionListItem[]>();
      const current: SessionListItem = {
        sessionId: "session-1",
        displayName: "Thread 1",
        workspaceRoot: "/workspace/a",
        transcriptPath: "/sessions/1",
        modifiedAtUnixMs: 1,
        isBusy: true,
      };
      api.providerListCatalog.mockReturnValueOnce(catalog.promise);
      api.listSessions.mockReturnValueOnce(list.promise).mockResolvedValue([current]);
      mockHostApi = api;
      mockHostReady = true;
      const { result } = renderHook(() => useDesktopRuntime());
      await flushMicrotasks();
      await act(async () => emitDreamSnapshot(busy(2)));
      const temporary = busy(3);
      const stale = [{ ...current }];
      if (field === "approval") {
        temporary.conversation.pendingToolApproval = { toolName: "edit", prompt: "Confirm" };
        stale[0]!.isBlocked = true;
      } else {
        temporary.dreams.settings.debugMode = true;
        stale.push({ ...current, sessionId: "debug" });
      }
      await act(async () => emitDreamSnapshot(temporary));
      await act(async () => emitDreamSnapshot(busy(4)));
      await act(async () => catalog.resolve({ items: [] }));
      await act(async () => list.resolve(stale));
      expect(result.current.sessions).toEqual([current]);
    },
  );

  test("a newer provider revision wins while the bootstrap catalog is pending", async () => {
    const { api, emitDreamSnapshot } = createMockHostApi("web");
    const catalog = Promise.withResolvers<{ items: { providerId: string }[] }>();
    api.providerListCatalog
      .mockReturnValueOnce(catalog.promise)
      .mockResolvedValue({ items: [{ providerId: "new" }] });
    mockHostApi = api;
    mockHostReady = true;
    const { result } = renderHook(() => useDesktopRuntime());
    await flushMicrotasks();
    await act(async () => emitDreamSnapshot(makeSnapshot({ revision: 2, providerRevision: 2 })));
    expect(result.current.providerCatalog[0]?.providerId).toBe("new");
    await act(async () => catalog.resolve({ items: [{ providerId: "old" }] }));
    expect(result.current.providerCatalog[0]?.providerId).toBe("new");
  });

  test("recovers failed initial reads when the push and bootstrap overlap", async () => {
    const { api, emitDreamSnapshot } = createMockHostApi("web");
    const catalog = Promise.withResolvers<{ items: [] }>();
    const sessions = Promise.withResolvers<SessionListItem[]>();
    api.providerListCatalog
      .mockReturnValueOnce(catalog.promise)
      .mockResolvedValue({ items: [{ providerId: "sample" }] });
    api.listSessions
      .mockReturnValueOnce(sessions.promise)
      .mockResolvedValue([{ sessionId: "session-1" }]);
    mockHostApi = api;
    mockHostReady = true;
    const { result } = renderHook(() => useDesktopRuntime());
    await flushMicrotasks();
    await act(async () => emitDreamSnapshot(makeSnapshot({ revision: 2 })));
    await act(async () => catalog.reject(new Error("Unavailable")));
    await act(async () => sessions.reject(new Error("Unavailable")));
    expect(result.current.providerCatalog[0]?.providerId).toBe("sample");
    expect(result.current.sessions[0]?.sessionId).toBe("session-1");
    expect(result.current.sessionsLoadError).toBe(false);
  });

  test("a later explicit refresh supersedes a shared sidebar read even if it fails late", async () => {
    const { api, emitDreamSnapshot } = createMockHostApi("web");
    const catalog = Promise.withResolvers<{ items: [] }>();
    const sessions = Promise.withResolvers<SessionListItem[]>();
    api.providerListCatalog.mockReturnValueOnce(catalog.promise);
    api.listSessions.mockReturnValueOnce(sessions.promise);
    mockHostApi = api;
    mockHostReady = true;
    const { result } = renderHook(() => useDesktopRuntime());
    await flushMicrotasks();
    await act(async () => emitDreamSnapshot(makeSnapshot({ revision: 2 })));
    await act(async () => catalog.resolve({ items: [] }));
    api.listSessions.mockResolvedValueOnce([{ sessionId: "fresh" }]);
    await act(async () => result.current.refreshSessions());
    await act(async () => sessions.reject(new Error("Stale")));
    expect(result.current.sessions[0]?.sessionId).toBe("fresh");
    expect(result.current.sessionsLoadError).toBe(false);
  });

  test("does not flush pendingSettingsPatchRef when bootstrap fails or is cancelled by unmount", async () => {
    const failingApi = createMockHostApi("electron").api;
    failingApi.bootstrap.mockRejectedValueOnce(new Error("Host unavailable"));

    let latest!: DesktopRuntime;
    function Harness() {
      latest = useDesktopRuntime();
      return null;
    }

    const { rerender, unmount } = render(<Harness />);
    await act(async () => {
      await latest.saveSettingsPatch({ dreamEnabled: true });
    });

    mockHostApi = failingApi;
    mockHostReady = true;
    rerender(<Harness />);
    await flushMicrotasks();

    expect(failingApi.bootstrap).toHaveBeenCalledTimes(1);
    expect(failingApi.updateConfig).not.toHaveBeenCalled();
    expect(latest.runtimeError).toBe("Host unavailable");

    unmount();

    const slowDeferred = Promise.withResolvers<DesktopSnapshot>();
    const cancelledApi = createMockHostApi("electron").api;
    cancelledApi.bootstrap.mockReturnValueOnce(slowDeferred.promise);

    mockHostApi = null;
    mockHostReady = false;
    const second = render(<Harness />);
    await act(async () => {
      await latest.saveSettingsPatch({ lspEnabled: false });
    });

    mockHostApi = cancelledApi;
    mockHostReady = true;
    second.rerender(<Harness />);
    expect(cancelledApi.bootstrap).toHaveBeenCalledTimes(1);

    second.unmount();

    await act(async () => {
      slowDeferred.resolve(makeSnapshot());
    });
    await flushMicrotasks();

    expect(cancelledApi.updateConfig).not.toHaveBeenCalled();
  });

  test("emits desktop error toasts imperatively on consecutive identical errors without duplicating unchanged snapshot errors", async () => {
    const initial = makeSnapshot({ revision: 1 });
    const { api, emitDreamSnapshot } = createMockHostApi("electron", initial);
    api.updateConfig.mockRejectedValue(new Error("Save failed"));
    mockHostApi = api;
    mockHostReady = true;

    let latest!: DesktopRuntime;
    function Harness() {
      latest = useDesktopRuntime();
      return null;
    }

    render(<Harness />);
    await flushMicrotasks();
    showDesktopErrorToastMock.mockClear();

    await act(async () => {
      await latest.saveSettingsPatch({ dreamEnabled: true });
    });
    await act(async () => {
      await latest.saveSettingsPatch({ dreamEnabled: true });
    });
    expect(showDesktopErrorToastMock).toHaveBeenCalledTimes(2);
    expect(showDesktopErrorToastMock).toHaveBeenNthCalledWith(
      1,
      "Save failed",
      "desktop-runtime-error",
    );
    expect(showDesktopErrorToastMock).toHaveBeenNthCalledWith(
      2,
      "Save failed",
      "desktop-runtime-error",
    );

    showDesktopErrorToastMock.mockClear();

    act(() => {
      emitDreamSnapshot(makeSnapshot({ revision: 2, runtimeError: "Host warning" }));
    });
    act(() => {
      emitDreamSnapshot(makeSnapshot({ revision: 3, runtimeError: "Host warning" }));
    });
    expect(showDesktopErrorToastMock).toHaveBeenCalledTimes(1);
    expect(showDesktopErrorToastMock).toHaveBeenCalledWith("Host warning", "desktop-runtime-error");

    showDesktopErrorToastMock.mockClear();
    const questionSnapshot = makeSnapshot({
      revision: 4,
      pendingQuestions: {
        requestId: "req-1",
        toolCallId: "tc-1",
        toolName: "ask_questions",
        request: {
          questions: [
            {
              id: "q1",
              title: "Choose",
              allowMultiple: false,
              options: [{ id: "a", label: "A" }],
            },
          ],
        },
      },
    });
    act(() => {
      emitDreamSnapshot(questionSnapshot);
    });
    mockBuildAskQuestionsError = "Selection required";
    await act(async () => {
      await latest.submitQuestions();
    });
    await act(async () => {
      await latest.submitQuestions();
    });
    expect(showDesktopErrorToastMock).toHaveBeenCalledTimes(2);
    expect(showDesktopErrorToastMock).toHaveBeenNthCalledWith(
      1,
      "Selection required",
      "question-error",
    );
    expect(showDesktopErrorToastMock).toHaveBeenNthCalledWith(
      2,
      "Selection required",
      "question-error",
    );
  });

  test("does not duplicate provider refreshes after providerConnect updates providerRevision", async () => {
    const initial = makeSnapshot({ revision: 1, providerRevision: 1 });
    const afterConnect = makeSnapshot({ revision: 2, providerRevision: 2 });
    const { api } = createMockHostApi("electron", initial);
    api.poll.mockResolvedValueOnce(afterConnect);
    mockHostApi = api;
    mockHostReady = true;

    let latest!: DesktopRuntime;
    function Harness() {
      latest = useDesktopRuntime();
      return null;
    }

    render(<Harness />);
    await flushMicrotasks();

    // Bootstrap already refreshed providers once and marked snapshot revision 1 as synced.
    expect(api.providerListInstances).toHaveBeenCalledTimes(1);

    await act(async () => {
      await latest.providerConnect({
        extensionId: "test/provider",
        providerId: "prov-1",
        config: {},
      });
    });
    await flushMicrotasks();

    expect(api.providerListInstances).toHaveBeenCalledTimes(2);
  });

  test("persists composer edits made before and during transient session-mutation and fork busy states", async () => {
    vi.useFakeTimers();
    try {
      const initial = makeSnapshot({ sessionId: "session-1", revision: 1 });
      const { api } = createMockHostApi("electron", initial);
      const renameBeforeDeferred = Promise.withResolvers<DesktopSnapshot>();
      const renameDuringDeferred = Promise.withResolvers<DesktopSnapshot>();
      const forkDeferred = Promise.withResolvers<DesktopSnapshot>();
      api.renameSession
        .mockReturnValueOnce(renameBeforeDeferred.promise)
        .mockReturnValueOnce(renameDuringDeferred.promise);
      api.forkSession.mockReturnValueOnce(forkDeferred.promise);
      mockHostApi = api;
      mockHostReady = true;

      let latest!: DesktopRuntime;
      function Harness() {
        latest = useDesktopRuntime();
        return null;
      }

      render(<Harness />);
      await flushMicrotasks();

      // 1) Edit before transient session-mutation (within 400ms debounce window):
      // timer is cancelled when busyAction becomes "session-mutation" and must reschedule on clear.
      act(() => {
        latest.setComposerFromPlain("Draft before rename");
      });
      expect(readComposerDraft("session-1")).toBeUndefined();

      let renameBeforePromise!: Promise<void>;
      act(() => {
        renameBeforePromise = latest.renameSession("session-other", "Renamed Other 1");
      });
      expect(latest.busyAction).toBe("session-mutation");

      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(readComposerDraft("session-1")).toBeUndefined();

      await act(async () => {
        renameBeforeDeferred.resolve(makeSnapshot({ sessionId: "session-1", revision: 2 }));
        await renameBeforePromise;
      });
      expect(latest.busyAction).toBe("");

      act(() => {
        vi.advanceTimersByTime(450);
      });
      const persistedBeforeRename = readComposerDraft("session-1");
      expect(persistedBeforeRename).toBeDefined();
      expect(segmentsToPlainText(persistedBeforeRename!.segments)).toBe("Draft before rename");

      // 2) Edit composer and attachments DURING session-mutation busy window.
      let renameDuringPromise!: Promise<void>;
      act(() => {
        renameDuringPromise = latest.renameSession("session-other", "Renamed Other 2");
      });
      expect(latest.busyAction).toBe("session-mutation");

      act(() => {
        latest.setComposerFromPlain("Draft during rename");
        latest.setComposerLocalFileAttachments([
          composerAttachmentViewFromPath("/workspace/a/note.png"),
        ]);
      });

      await act(async () => {
        renameDuringDeferred.resolve(makeSnapshot({ sessionId: "session-1", revision: 3 }));
        await renameDuringPromise;
      });
      expect(latest.busyAction).toBe("");

      act(() => {
        vi.advanceTimersByTime(450);
      });
      const persistedAfterRename = readComposerDraft("session-1");
      expect(persistedAfterRename).toBeDefined();
      expect(segmentsToPlainText(persistedAfterRename!.segments)).toBe("Draft during rename");
      expect(persistedAfterRename!.localFilePaths).toEqual(["/workspace/a/note.png"]);

      // 3) Edit during a transient fork busy window that fails and returns to the same session.
      let forkPromise!: Promise<boolean>;
      act(() => {
        forkPromise = latest.forkSession({ messageId: 1 });
      });
      expect(latest.busyAction).toBe("fork");

      act(() => {
        latest.setComposerFromPlain("Draft during failed fork");
      });

      await act(async () => {
        forkDeferred.reject(new Error("Fork failed"));
        expect(await forkPromise).toBe(false);
      });
      expect(latest.busyAction).toBe("");

      act(() => {
        vi.advanceTimersByTime(450);
      });
      const persistedAfterFork = readComposerDraft("session-1");
      expect(persistedAfterFork).toBeDefined();
      expect(segmentsToPlainText(persistedAfterFork!.segments)).toBe("Draft during failed fork");
    } finally {
      vi.useRealTimers();
    }
  });
});
