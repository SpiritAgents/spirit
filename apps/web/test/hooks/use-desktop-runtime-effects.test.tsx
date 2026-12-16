/** @vitest-environment jsdom */

import "../components/setup";

import { act, cleanup, render } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { setWebClientViewingSessionId } from "@/adapters/web";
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

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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
      readOnly: false,
    },
    config: {
      activeModel: { providerId: "prov-1", name: "model-a" },
      models: [],
      providers: [],
      providerRevision: overrides?.providerRevision ?? 1,
      agentMode: "agent",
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
    codeCompletion: { userEnabled: true },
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
    listTaskMenuItems: vi.fn(async () => []),
    consumeFolderOpenTaskTriggers: vi.fn(async () => []),
    subscribeTasksUpdates: vi.fn(() => () => {}),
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
    subscribeAutomationsUpdates: vi.fn(() => () => {}),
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
  setWebClientViewingSessionId("");
  mockHostApi = null;
  mockHostReady = false;
  mockBuildAskQuestionsError = null;
  showDesktopErrorToastMock.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("useDesktopRuntime effect regressions", () => {
  test("gates concurrent snapshots synchronously before paint during switchPaneWorkspace and accepts snapshots immediately after release", async () => {
    const initial = makeSnapshot({
      sessionId: "session-1",
      workspaceRoot: "/workspace/a",
      displayName: "Initial",
      revision: 1,
    });
    const { api, emitDreamSnapshot } = createMockHostApi("electron", initial);
    const switchDeferred = createDeferred<DesktopSnapshot>();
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
    // (before React commits/paints the paneWorkspaceBusySessionId state update).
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
    const bootstrapDeferred = createDeferred<DesktopSnapshot>();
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

    // Queue a settings patch while api is still null.
    await act(async () => {
      await latest.saveSettingsPatch({ dreamEnabled: true });
    });
    expect(api.updateConfig).not.toHaveBeenCalled();

    // Host API becomes ready under StrictMode double-mount.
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

  test("deduplicates bootstrap in remote Web Host mode when syncWebViewingSessionId triggers a mid-bootstrap re-render", async () => {
    const webSnap = makeSnapshot({ sessionId: "session-web", revision: 1 });
    const catalogDeferred = createDeferred<{ items: [] }>();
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

    // syncWebViewingSessionId has already updated state while snapshot is still null.
    expect(latest.viewingSessionId).toBe("session-web");
    expect(latest.snapshot).toBeNull();
    expect(api.bootstrap).toHaveBeenCalledTimes(1);

    await act(async () => {
      catalogDeferred.resolve({ items: [] });
    });
    await flushMicrotasks();

    expect(api.bootstrap).toHaveBeenCalledTimes(1);
    expect(latest.snapshot?.activeSession?.sessionId).toBe("session-web");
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

    // Now test unmount cancellation while bootstrap is in flight.
    const slowDeferred = createDeferred<DesktopSnapshot>();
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

    // Two consecutive identical errors must both emit a toast.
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

    // Snapshot runtimeError emits only on transition, not repeatedly across polls with the same message.
    act(() => {
      emitDreamSnapshot(makeSnapshot({ revision: 2, runtimeError: "Host warning" }));
    });
    act(() => {
      emitDreamSnapshot(makeSnapshot({ revision: 3, runtimeError: "Host warning" }));
    });
    expect(showDesktopErrorToastMock).toHaveBeenCalledTimes(1);
    expect(showDesktopErrorToastMock).toHaveBeenCalledWith("Host warning", "desktop-runtime-error");

    // Two consecutive identical question validation errors both emit question-error toasts.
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

    // syncAfterProviderMutation refreshed once and marked revision 2 synced; no extra effect refetch.
    expect(api.providerListInstances).toHaveBeenCalledTimes(2);
  });

  test("persists composer edits made before and during transient session-mutation and fork busy states", async () => {
    vi.useFakeTimers();
    try {
      const initial = makeSnapshot({ sessionId: "session-1", revision: 1 });
      const { api } = createMockHostApi("electron", initial);
      const renameBeforeDeferred = createDeferred<DesktopSnapshot>();
      const renameDuringDeferred = createDeferred<DesktopSnapshot>();
      const forkDeferred = createDeferred<DesktopSnapshot>();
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

      // Advance past debounce while busy: must not persist while blocked.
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

      // Once busyAction clears, the dirty draft must be scheduled and persisted after debounce.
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
