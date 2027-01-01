/** @vitest-environment jsdom */

import "../components/setup";

import { act, render, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { useComposerSend } from "@/hooks/composer/use-composer-send";
import type { HostApi } from "@/host-api";
import { COMPOSER_DRAFT_STORAGE_KEY, writeComposerDraft } from "@/lib/composer-draft-store";
import { changeLanguage } from "@/lib/i18n";
import type { DesktopSnapshot, SessionListItem } from "@spiritagent/api/types";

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

import { useDesktopRuntime, type DesktopRuntime } from "@/hooks/useDesktopRuntime";

function makeSnapshot(overrides?: {
  sessionId?: string;
  workspaceRoot?: string;
  displayName?: string;
  revision?: number;
  snapshotEpoch?: string;
  snapshotRevision?: number;
  sessionListRevision?: number;
  activeModel?: { providerId: string; name: string };
  dreamEnabled?: boolean;
  lspEnabled?: boolean;
  extensionsList?: DesktopSnapshot["extensionsList"];
  marketplaceCatalogAll?: DesktopSnapshot["marketplaceCatalogAll"];
  paneSessions?: DesktopSnapshot["paneSessions"];
  pendingQuestions?: DesktopSnapshot["conversation"]["pendingQuestions"];
}): DesktopSnapshot {
  const sessionId = overrides?.sessionId ?? "session-1";
  const activeModel = overrides?.activeModel ?? { providerId: "prov-1", name: "model-a" };
  return {
    ...(overrides?.snapshotEpoch !== undefined ? { snapshotEpoch: overrides.snapshotEpoch } : {}),
    ...(overrides?.snapshotRevision !== undefined
      ? { snapshotRevision: overrides.snapshotRevision }
      : {}),
    runtimeReady: true,
    workspaceRoot: overrides?.workspaceRoot ?? "/workspace",
    workspaceBinding: "project",
    availableWorkspaces: [],
    sessionListRevision: overrides?.sessionListRevision ?? 1,
    activeSession: {
      sessionId,
      displayName: overrides?.displayName ?? "Initial Title",
    },
    ...(overrides?.extensionsList ? { extensionsList: overrides.extensionsList } : {}),
    ...(overrides?.marketplaceCatalogAll
      ? { marketplaceCatalogAll: overrides.marketplaceCatalogAll }
      : {}),
    ...(overrides?.paneSessions ? { paneSessions: overrides.paneSessions } : {}),
    config: {
      activeModel,
      models: [
        { ref: { providerId: "prov-1", name: "model-a" }, apiBase: "" },
        { ref: { providerId: "prov-1", name: "model-b" }, apiBase: "" },
      ],
      providers: [],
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
      settings: { enabled: overrides?.dreamEnabled ?? false, debugMode: false },
      collector: { state: "idle", processedCount: 0 },
    },
    lsp: { userEnabled: overrides?.lspEnabled ?? true },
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
    providerListCatalog: vi.fn(async () => ({ providers: [] })),
    providerListInstances: vi.fn(async () => ({ instances: [] })),
    updateConfig: vi.fn(async () => initialSnapshot),
    openSession: vi.fn(async () => initialSnapshot),
    deleteSession: vi.fn(async () => initialSnapshot),
    renameSession: vi.fn(async () => initialSnapshot),
    setSessionPinned: vi.fn(async () => initialSnapshot),
    forkSession: vi.fn(async () => initialSnapshot),
    rewindAndSubmitMessage: vi.fn(async () => initialSnapshot),
    setVisiblePaneSessions: vi.fn(async () => initialSnapshot),
    forgetWorkspace: vi.fn(async () => initialSnapshot),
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
    updateConfig: ReturnType<typeof vi.fn>;
    openSession: ReturnType<typeof vi.fn>;
    deleteSession: ReturnType<typeof vi.fn>;
    renameSession: ReturnType<typeof vi.fn>;
    setSessionPinned: ReturnType<typeof vi.fn>;
    forkSession: ReturnType<typeof vi.fn>;
    rewindAndSubmitMessage: ReturnType<typeof vi.fn>;
    setVisiblePaneSessions: ReturnType<typeof vi.fn>;
    forgetWorkspace: ReturnType<typeof vi.fn>;
  };

  return {
    api,
    emitDreamSnapshot: (snapshot: DesktopSnapshot) => {
      dreamListener?.({ kind: "snapshot", snapshot });
    },
  };
}

function sessionItem(sessionId: string): SessionListItem {
  return {
    sessionId,
    displayName: sessionId,
    modifiedAtUnixMs: 1,
    workspaceRoot: "/workspace",
    transcriptPath: `/sessions/${sessionId}/transcript.jsonl`,
  };
}

function failComposerDraftWrites() {
  const setItem = Storage.prototype.setItem;
  const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
    this: Storage,
    key,
    value,
  ) {
    if (key === COMPOSER_DRAFT_STORAGE_KEY) {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    }
    setItem.call(this, key, value);
  });
  onTestFinished(() => storage.mockRestore());
}

function mountRuntime() {
  let latest!: DesktopRuntime;
  function Harness() {
    latest = useDesktopRuntime();
    return null;
  }
  const rendered = render(<Harness />);
  return {
    get runtime() {
      return latest;
    },
    unmount: rendered.unmount,
  };
}

async function flushMicrotasks(rounds = 4) {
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
});

describe("useDesktopRuntime and useSessionRuntime state integrity", () => {
  test.each(["electron", "web"] as const)(
    "restores unseen completions on %s until the thread is opened",
    async (kind) => {
      const { api } = createMockHostApi(kind);
      mockHostApi = api;
      mockHostReady = true;
      const background = sessionItem("session-2");
      const idle = sessionItem("session-3");
      api.listSessions.mockResolvedValueOnce([{ ...background, isBusy: true }, idle]);
      api.listSessions.mockResolvedValue([background, idle]);

      const first = mountRuntime();
      await flushMicrotasks();
      await act(() => first.runtime.refreshSessions());
      expect(first.runtime.unseenCompletedSessionIds).toEqual(new Set(["session-2"]));
      first.unmount();

      api.listSessions.mockRejectedValueOnce(new Error("Session list unavailable"));
      const restarted = mountRuntime();
      await flushMicrotasks();
      expect(restarted.runtime.sessionsLoadError).toBe(true);
      await act(() => restarted.runtime.refreshSessions());
      expect(restarted.runtime.unseenCompletedSessionIds).toEqual(new Set(["session-2"]));

      api.openSession.mockRejectedValueOnce(new Error("Thread unavailable"));
      await act(async () => {
        expect(await restarted.runtime.openSession("session-2")).toBe(false);
      });
      expect(restarted.runtime.unseenCompletedSessionIds).toEqual(new Set(["session-2"]));

      api.openSession.mockResolvedValueOnce(makeSnapshot({ sessionId: "session-2" }));
      await act(async () => {
        await restarted.runtime.openSession("session-2");
      });
      expect(restarted.runtime.unseenCompletedSessionIds.size).toBe(0);
      restarted.unmount();

      const afterRead = mountRuntime();
      await flushMicrotasks();
      expect(afterRead.runtime.unseenCompletedSessionIds.size).toBe(0);
    },
  );

  test("merges independent reads and completions from Web tabs before storage events arrive", async () => {
    const { api } = createMockHostApi("web");
    mockHostApi = api;
    mockHostReady = true;
    const sessions = ["alpha", "beta", "gamma"].map(sessionItem);
    api.listSessions.mockResolvedValueOnce(sessions.map((item) => ({ ...item, isBusy: true })));
    api.listSessions.mockResolvedValue(sessions);
    const first = mountRuntime();
    await flushMicrotasks();
    await act(() => first.runtime.refreshSessions());
    const second = mountRuntime();
    await flushMicrotasks();

    const delta = sessionItem("delta");
    api.listSessions.mockResolvedValueOnce([...sessions, { ...delta, isBusy: true }]);
    api.listSessions.mockResolvedValue([...sessions, delta]);
    await act(() => first.runtime.refreshSessions());
    api.openSession.mockResolvedValueOnce(makeSnapshot({ sessionId: "alpha" }));
    await act(async () => {
      await first.runtime.openSession("alpha");
    });
    api.openSession.mockResolvedValueOnce(makeSnapshot({ sessionId: "beta" }));
    await act(async () => {
      await second.runtime.openSession("beta");
    });

    const expected = new Set(["gamma", "delta"]);
    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", { key: "spirit-desktop-unseen-completed-session-ids" }),
      );
    });
    expect(first.runtime.unseenCompletedSessionIds).toEqual(expected);
    expect(second.runtime.unseenCompletedSessionIds).toEqual(expected);
    first.unmount();
    second.unmount();
    const restarted = mountRuntime();
    await flushMicrotasks();
    expect(restarted.runtime.unseenCompletedSessionIds).toEqual(expected);
  });

  test("does not recreate a completion read in another tab before the idle list arrives", async () => {
    const { api } = createMockHostApi("web");
    mockHostApi = api;
    mockHostReady = true;
    const background = sessionItem("background");
    const busy = [{ ...background, isBusy: true }];
    api.listSessions.mockResolvedValue(busy);
    const first = mountRuntime();
    const delayed = mountRuntime();
    await flushMicrotasks();

    api.listSessions.mockResolvedValue([background]);
    await act(() => first.runtime.refreshSessions());
    const key = "spirit-desktop-unseen-completed-session-ids";
    const unread = localStorage.getItem(key);
    api.openSession.mockResolvedValueOnce(makeSnapshot({ sessionId: "background" }));
    await act(async () => {
      await first.runtime.openSession("background");
    });
    // Both events can be queued while the second tab is suspended.
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key, newValue: unread }));
      window.dispatchEvent(new StorageEvent("storage", { key, oldValue: unread }));
    });
    await act(() => delayed.runtime.refreshSessions());
    expect(delayed.runtime.unseenCompletedSessionIds.size).toBe(0);

    api.listSessions.mockResolvedValueOnce(busy);
    await act(() => delayed.runtime.refreshSessions());
    await act(() => delayed.runtime.refreshSessions());
    expect(delayed.runtime.unseenCompletedSessionIds).toEqual(new Set(["background"]));
  });

  test("acknowledges confirmed split focus even when the session list revision stays unchanged", async () => {
    const { api } = createMockHostApi("web");
    mockHostApi = api;
    mockHostReady = true;
    const background = sessionItem("session-2");
    api.listSessions.mockResolvedValueOnce([{ ...background, isBusy: true }]);
    api.listSessions.mockResolvedValue([background]);
    const harness = mountRuntime();
    await flushMicrotasks();
    await act(() => harness.runtime.refreshSessions());

    const ids = ["session-1", "session-2"];
    api.syncSplitPaneSessions = vi.fn(async () => makeSnapshot());
    await act(() => harness.runtime.syncSplitPaneSessions(ids, "session-2"));
    expect(harness.runtime.unseenCompletedSessionIds).toEqual(new Set(["session-2"]));

    api.syncSplitPaneSessions = vi.fn(async () => makeSnapshot({ sessionId: "session-2" }));
    await act(() => harness.runtime.syncSplitPaneSessions(ids, "session-2"));
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-2");
    expect(harness.runtime.unseenCompletedSessionIds.size).toBe(0);
    api.focusPaneSession = vi.fn(async () => makeSnapshot());
    await act(() => harness.runtime.focusPaneSession("session-1"));
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-1");
    harness.unmount();
    const restarted = mountRuntime();
    await flushMicrotasks();
    expect(restarted.runtime.unseenCompletedSessionIds.size).toBe(0);
  });

  test("ignores a fallback poll list that predates a newer Web session refresh", async () => {
    const { api } = createMockHostApi("web");
    mockHostApi = api;
    mockHostReady = true;
    api.subscribeEventStreamHealth = vi.fn(() => () => {});
    const pollList = Promise.withResolvers<SessionListItem[]>();
    const background = sessionItem("session-2");
    const other = { ...sessionItem("session-3"), isBusy: true };
    const bothBusy = [{ ...background, isBusy: true }, other];
    api.listSessions.mockResolvedValueOnce(bothBusy).mockReturnValueOnce(pollList.promise);
    api.listSessions.mockResolvedValue([background, other]);
    const harness = mountRuntime();
    await flushMicrotasks();
    expect(api.listSessions).toHaveBeenCalledTimes(2);
    await act(() => harness.runtime.refreshSessions());
    expect(harness.runtime.unseenCompletedSessionIds).toEqual(new Set(["session-2"]));
    await act(async () => {
      pollList.resolve(bothBusy);
    });
    expect(harness.runtime.unseenCompletedSessionIds).toEqual(new Set(["session-2"]));
    harness.unmount();
    const restarted = mountRuntime();
    await flushMicrotasks();
    expect(restarted.runtime.unseenCompletedSessionIds).toEqual(new Set(["session-2"]));
  });

  test("keeps an in-flight session refresh when Web reconnects during a fallback poll", async () => {
    const { api } = createMockHostApi("web");
    mockHostApi = api;
    mockHostReady = true;
    let setHealthy!: (healthy: boolean) => void;
    api.subscribeEventStreamHealth = (listener) => {
      setHealthy = listener;
      listener(true);
      return () => {};
    };
    const background = sessionItem("session-2");
    const busy = [{ ...background, isBusy: true }];
    const refreshList = Promise.withResolvers<SessionListItem[]>();
    const pollList = Promise.withResolvers<SessionListItem[]>();
    api.listSessions
      .mockResolvedValueOnce(busy)
      .mockReturnValueOnce(refreshList.promise)
      .mockReturnValueOnce(pollList.promise);
    const harness = mountRuntime();
    await flushMicrotasks();
    const refresh = harness.runtime.refreshSessions();
    await act(async () => setHealthy(false));
    expect(api.listSessions).toHaveBeenCalledTimes(3);
    act(() => setHealthy(true));
    await act(async () => {
      refreshList.resolve([background]);
      await refresh;
      pollList.resolve(busy);
    });
    expect(harness.runtime.unseenCompletedSessionIds).toEqual(new Set(["session-2"]));
  });

  test("retires restored badges for missing, foreground and running threads", async () => {
    const { api } = createMockHostApi();
    mockHostApi = api;
    mockHostReady = true;
    const sessions = ["gone", "foreground", "blocked", "unread"].map(sessionItem);
    api.listSessions.mockResolvedValueOnce(sessions.map((item) => ({ ...item, isBusy: true })));
    api.listSessions.mockResolvedValue(sessions);
    const first = mountRuntime();
    await flushMicrotasks();
    await act(() => first.runtime.refreshSessions());
    expect(first.runtime.unseenCompletedSessionIds.size).toBe(4);
    first.unmount();

    api.bootstrap.mockResolvedValueOnce(makeSnapshot({ sessionId: "foreground" }));
    api.listSessions.mockResolvedValueOnce([
      { ...sessionItem("foreground"), isActive: true },
      { ...sessionItem("blocked"), isBusy: true, isBlocked: true },
      sessionItem("unread"),
    ]);
    const restarted = mountRuntime();
    await flushMicrotasks();
    expect(restarted.runtime.unseenCompletedSessionIds).toEqual(new Set(["unread"]));
    restarted.unmount();

    const later = mountRuntime();
    await flushMicrotasks();
    expect(later.runtime.unseenCompletedSessionIds).toEqual(new Set(["unread"]));
  });

  test("preserves pending question validation error until question identity changes", async () => {
    const initial = makeSnapshot({
      revision: 1,
      pendingQuestions: {
        requestId: "req-1",
        toolCallId: "tc-1",
        toolName: "ask_questions",
        request: {
          questions: [
            {
              id: "q1",
              title: "Pick one",
              allowMultiple: false,
              options: [{ id: "a", label: "A" }],
            },
          ],
        },
      },
    });
    const { api, emitDreamSnapshot } = createMockHostApi("electron", initial);
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    mockBuildAskQuestionsError = "Please select an option";
    await act(async () => {
      await harness.runtime.submitQuestions();
    });
    expect(harness.runtime.questionError).toBe("Please select an option");

    act(() => {
      emitDreamSnapshot(
        makeSnapshot({
          revision: 2,
          pendingQuestions: initial.conversation.pendingQuestions,
        }),
      );
    });
    expect(harness.runtime.questionError).toBe("Please select an option");

    act(() => {
      emitDreamSnapshot(
        makeSnapshot({
          revision: 3,
          pendingQuestions: {
            requestId: "req-2",
            toolCallId: "tc-2",
            toolName: "ask_questions",
            request: {
              questions: [
                {
                  id: "q2",
                  title: "Another",
                  allowMultiple: false,
                  options: [{ id: "b", label: "B" }],
                },
              ],
            },
          },
        }),
      );
    });
    expect(harness.runtime.questionError).toBe("");
  });

  test("ignores stale out-of-order refreshSessions responses and rejections", async () => {
    const { api } = createMockHostApi("electron", makeSnapshot());
    const first = Promise.withResolvers<SessionListItem[]>();
    const second = Promise.withResolvers<SessionListItem[]>();
    api.listSessions.mockResolvedValueOnce([]);
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    api.listSessions.mockReturnValueOnce(first.promise);
    api.listSessions.mockReturnValueOnce(second.promise);

    let p1!: Promise<void>;
    let p2!: Promise<void>;
    act(() => {
      p1 = harness.runtime.refreshSessions();
      p2 = harness.runtime.refreshSessions();
    });

    const newerSessions = [
      { sessionId: "session-new", displayName: "Newer", isBusy: false, isActive: true },
    ] as SessionListItem[];
    await act(async () => {
      second.resolve(newerSessions);
      await p2;
    });
    expect(harness.runtime.sessions.map((s) => s.sessionId)).toEqual(["session-new"]);

    const staleSessions = [
      { sessionId: "session-old", displayName: "Stale", isBusy: false, isActive: false },
    ] as SessionListItem[];
    await act(async () => {
      first.resolve(staleSessions);
      await p1;
    });
    expect(harness.runtime.sessions.map((s) => s.sessionId)).toEqual(["session-new"]);

    const slowFail = Promise.withResolvers<SessionListItem[]>();
    const fastOk = Promise.withResolvers<SessionListItem[]>();
    api.listSessions.mockReturnValueOnce(slowFail.promise);
    api.listSessions.mockReturnValueOnce(fastOk.promise);

    let pFail!: Promise<void>;
    let pOk!: Promise<void>;
    act(() => {
      pFail = harness.runtime.refreshSessions();
      pOk = harness.runtime.refreshSessions();
    });

    const latestSessions = [
      { sessionId: "session-latest", displayName: "Latest", isBusy: false, isActive: true },
    ] as SessionListItem[];
    await act(async () => {
      fastOk.resolve(latestSessions);
      await pOk;
    });
    expect(harness.runtime.sessions.map((s) => s.sessionId)).toEqual(["session-latest"]);

    await act(async () => {
      slowFail.reject(new Error("stale timeout"));
      await pFail;
    });
    expect(harness.runtime.sessions.map((s) => s.sessionId)).toEqual(["session-latest"]);
  });

  test("an immediate Web turn waits for the last model selected in its pane", async () => {
    const draft = makeSnapshot({ sessionId: "draft" });
    const first = Promise.withResolvers<DesktopSnapshot>();
    const last = Promise.withResolvers<DesktopSnapshot>();
    const secondModel = { providerId: "prov-1", name: "model-b" };
    const lastModel = { providerId: "prov-1", name: "model-c" };
    const selected = makeSnapshot({ sessionId: "draft", activeModel: lastModel });
    const { api } = createMockHostApi("web", draft);
    api.switchPaneModel = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(last.promise);
    api.submitUserTurn = vi.fn(async () => selected);
    mockHostApi = api;
    mockHostReady = true;
    const harness = mountRuntime();
    await flushMicrotasks();

    let sent!: Promise<boolean>;
    act(() => {
      void harness.runtime.switchPaneModel("draft", secondModel);
      void harness.runtime.switchPaneModel("draft", lastModel);
      sent = harness.runtime.sendMessage({ sessionId: "draft", text: "Create" });
    });
    expect(api.submitUserTurn).not.toHaveBeenCalled();
    expect(api.switchPaneModel).toHaveBeenCalledTimes(1);
    await act(async () =>
      first.resolve(makeSnapshot({ sessionId: "draft", activeModel: secondModel })),
    );
    expect(api.switchPaneModel).toHaveBeenLastCalledWith({
      sessionId: "draft",
      modelRef: lastModel,
    });
    expect(api.submitUserTurn).not.toHaveBeenCalled();
    await act(async () => {
      last.resolve(selected);
      expect(await sent).toBe(true);
    });
    expect(api.submitUserTurn).toHaveBeenCalledExactlyOnceWith({
      sessionId: "draft",
      text: "Create",
    });
    expect(harness.runtime.snapshot?.config.activeModel).toEqual(lastModel);
  });

  test("waiting for one Web pane's model neither blocks nor refocuses another pane", async () => {
    const initial = makeSnapshot({ sessionId: "first" });
    const sibling = makeSnapshot({ sessionId: "second" });
    const modelRef = { providerId: "prov-1", name: "model-b" };
    const { api } = createMockHostApi("web", initial);
    const selection = Promise.withResolvers<DesktopSnapshot>();
    api.switchPaneModel = vi.fn(() => selection.promise);
    api.focusPaneSession = vi.fn(async () => sibling);
    api.submitUserTurn = vi.fn(async () => sibling);
    mockHostApi = api;
    mockHostReady = true;
    const harness = mountRuntime();
    await flushMicrotasks();

    let first!: Promise<boolean>;
    await act(async () => {
      void harness.runtime.switchPaneModel("first", modelRef);
      first = harness.runtime.sendMessage({ sessionId: "first", text: "One" });
      await harness.runtime.focusPaneSession("second");
      await harness.runtime.sendMessage({ sessionId: "second", text: "Two" });
    });
    expect(api.submitUserTurn).toHaveBeenCalledExactlyOnceWith({
      sessionId: "second",
      text: "Two",
    });
    await act(async () => {
      selection.resolve(sibling);
      expect(await first).toBe(true);
    });
    expect(api.submitUserTurn).toHaveBeenLastCalledWith({ sessionId: "first", text: "One" });
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("second");
    expect(harness.runtime.snapshot?.config.activeModel).toEqual(sibling.config.activeModel);
  });

  test("a rejected Web model switch keeps the pending message in the composer", async () => {
    const draft = makeSnapshot({ sessionId: "draft" });
    const { api } = createMockHostApi("web", draft);
    const selection = Promise.withResolvers<DesktopSnapshot>();
    api.switchPaneModel = vi.fn(() => selection.promise);
    api.submitUserTurn = vi.fn(async () => draft);
    mockHostApi = api;
    mockHostReady = true;
    const harness = mountRuntime();
    await flushMicrotasks();
    act(() => harness.runtime.setComposerFromPlain("Create"));
    const composer = renderHook(() =>
      useComposerSend({
        runtime: harness.runtime,
        snapshot: draft,
        isEmptySession: true,
        isPaneIsolated: true,
        paneSessionId: "draft",
        pendingApproval: undefined,
        composerLocalFileAttachments: [],
        getLiveComposerSegments: harness.runtime.getComposerSegments,
        resetComposerAfterSend: harness.runtime.clearSharedComposerDraft,
        applyForkSlash: vi.fn(),
      }),
    );

    await act(async () => {
      void harness.runtime.switchPaneModel("draft", { providerId: "prov-1", name: "model-b" });
      composer.result.current.submitComposerMessage();
      selection.reject(new Error("Model unavailable"));
    });
    expect(api.submitUserTurn).not.toHaveBeenCalled();
    expect(harness.runtime.composer).toBe("Create");
    expect(harness.runtime.runtimeError).toBe("Model unavailable");
  });

  test("only submits a model selection when explicitly edited", async () => {
    const thread = makeSnapshot({ activeModel: { providerId: "remote", name: "shared" } });
    const { api } = createMockHostApi("web", thread);
    mockHostApi = api;
    mockHostReady = true;
    const harness = mountRuntime();
    await flushMicrotasks();
    await act(async () => {
      expect(await harness.runtime.saveSettingsPatch({ composerPredictions: false })).toBe(true);
    });
    expect(api.updateConfig.mock.calls[0]![0]).toMatchObject({ composerPredictions: false });
    expect(api.updateConfig.mock.calls[0]![0]).not.toHaveProperty("activeModel");
    const clear = { providerId: "", name: "" };
    act(() => harness.runtime.setActiveModel(clear));
    await flushMicrotasks();
    expect(api.updateConfig.mock.calls[1]![0]).toMatchObject({ activeModel: clear });
  });

  test("serializes overlapping saveSettingsPatch calls, preserves in-flight fields including uiLocale, and rolls back to host-confirmed values", async () => {
    const initial = makeSnapshot({ dreamEnabled: false, lspEnabled: true, revision: 1 });
    const { api, emitDreamSnapshot } = createMockHostApi("electron", initial);
    const firstSave = Promise.withResolvers<DesktopSnapshot>();
    const secondSave = Promise.withResolvers<DesktopSnapshot>();
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    api.updateConfig.mockReturnValueOnce(firstSave.promise);
    api.updateConfig.mockReturnValueOnce(secondSave.promise);

    let save1!: Promise<boolean>;
    let save2!: Promise<boolean>;
    act(() => {
      save1 = harness.runtime.saveSettingsPatch({ dreamEnabled: true, uiLocale: "ja-JP" });
      save2 = harness.runtime.saveSettingsPatch({ lspEnabled: false });
    });
    await flushMicrotasks();

    // Only the first save is on the wire while in flight; S2 waits so S1 can never clobber S2 on the host.
    expect(api.updateConfig).toHaveBeenCalledTimes(1);
    expect(api.updateConfig.mock.calls[0]![0]).toMatchObject({
      dreams: { enabled: true },
      agents: { lsp: { enabled: true } },
      uiLocale: "ja-JP",
    });

    // Mid-flight dream snapshot carrying old settings (including old uiLocale) must not overwrite optimistic in-flight fields.
    act(() => {
      emitDreamSnapshot(makeSnapshot({ dreamEnabled: false, lspEnabled: true, revision: 2 }));
    });
    expect(harness.runtime.settings.dreamEnabled).toBe(true);
    expect(harness.runtime.settings.lspEnabled).toBe(false);
    expect(harness.runtime.settings.uiLocale).toBe("ja-JP");

    await act(async () => {
      firstSave.resolve(makeSnapshot({ dreamEnabled: true, lspEnabled: true, revision: 3 }));
      expect(await save1).toBe(true);
    });
    await flushMicrotasks();

    // S2 now runs after S1 settled and includes S1's confirmed dreamEnabled=true along with S2's lspEnabled=false.
    expect(api.updateConfig).toHaveBeenCalledTimes(2);
    expect(api.updateConfig.mock.calls[1]![0]).toMatchObject({
      dreams: { enabled: true },
      agents: { lsp: { enabled: false } },
    });

    await act(async () => {
      secondSave.resolve(makeSnapshot({ dreamEnabled: true, lspEnabled: false, revision: 4 }));
      expect(await save2).toBe(true);
    });
    expect(harness.runtime.settings.dreamEnabled).toBe(true);
    expect(harness.runtime.settings.lspEnabled).toBe(false);

    // Two disjoint concurrent failing saves must roll back BOTH fields cleanly.
    const disjointFail1 = Promise.withResolvers<DesktopSnapshot>();
    const disjointFail2 = Promise.withResolvers<DesktopSnapshot>();
    api.updateConfig.mockReturnValueOnce(disjointFail1.promise);
    api.updateConfig.mockReturnValueOnce(disjointFail2.promise);

    let d1!: Promise<boolean>;
    let d2!: Promise<boolean>;
    act(() => {
      d1 = harness.runtime.saveSettingsPatch({ dreamEnabled: false });
      d2 = harness.runtime.saveSettingsPatch({ lspEnabled: true });
    });
    await act(async () => {
      disjointFail1.reject(new Error("Invalid dream setting"));
      expect(await d1).toBe(false);
      await Promise.resolve();
      disjointFail2.reject(new Error("Invalid lsp setting"));
      expect(await d2).toBe(false);
    });
    expect(harness.runtime.settings.dreamEnabled).toBe(true);
    expect(harness.runtime.settings.lspEnabled).toBe(false);

    // Rapid same-field double-toggle failures must roll back to the host-confirmed value (true), not S1's unconfirmed false.
    const toggleFail1 = Promise.withResolvers<DesktopSnapshot>();
    const toggleFail2 = Promise.withResolvers<DesktopSnapshot>();
    api.updateConfig.mockReturnValueOnce(toggleFail1.promise);
    api.updateConfig.mockReturnValueOnce(toggleFail2.promise);

    let t1!: Promise<boolean>;
    let t2!: Promise<boolean>;
    act(() => {
      t1 = harness.runtime.saveSettingsPatch({ dreamEnabled: false });
      t2 = harness.runtime.saveSettingsPatch({ dreamEnabled: true });
    });
    await act(async () => {
      toggleFail1.reject(new Error("fail 1"));
      expect(await t1).toBe(false);
      await Promise.resolve();
      toggleFail2.reject(new Error("fail 2"));
      expect(await t2).toBe(false);
    });
    expect(harness.runtime.settings.dreamEnabled).toBe(true);

    api.updateConfig.mockRejectedValueOnce(new Error("Model unavailable"));
    await act(async () => {
      harness.runtime.setActiveModel({ providerId: "prov-1", name: "model-b" });
    });
    await flushMicrotasks();
    expect(harness.runtime.settings.activeModel.name).toBe("model-a");
    expect(harness.runtime.runtimeError).toBe("Model unavailable");
  });

  test.each(["electron", "web"] as const)(
    "refreshes the sidebar once per mutation and tracks later list revisions on %s",
    async (kind) => {
      const { api, emitDreamSnapshot } = createMockHostApi(kind);
      mockHostApi = api;
      mockHostReady = true;
      const harness = mountRuntime();
      await flushMicrotasks();
      api.listSessions.mockClear();

      const renamed = { ...sessionItem("session-2"), displayName: "Renamed" };
      api.renameSession.mockResolvedValueOnce(
        makeSnapshot({ revision: 2, sessionListRevision: 2 }),
      );
      api.listSessions.mockResolvedValueOnce([renamed]);
      await act(() => harness.runtime.renameSession("session-2", "Renamed"));
      expect(api.listSessions).toHaveBeenCalledTimes(1);
      expect(harness.runtime.sessions).toEqual([renamed]);

      await act(async () => {
        emitDreamSnapshot(makeSnapshot({ revision: 3, sessionListRevision: 2 }));
      });
      expect(api.listSessions).toHaveBeenCalledTimes(1);

      // A command must still refresh the list when its revision is already known.
      const pinned = { ...renamed, pinnedAtUnixMs: 10 };
      api.setSessionPinned.mockResolvedValueOnce(
        makeSnapshot({ revision: 4, sessionListRevision: 2 }),
      );
      api.listSessions.mockResolvedValueOnce([pinned]);
      await act(() => harness.runtime.setSessionPinned("session-2", true));
      expect(api.listSessions).toHaveBeenCalledTimes(2);
      expect(harness.runtime.sessions).toEqual([pinned]);

      api.listSessions.mockResolvedValueOnce([renamed]);
      await act(async () => {
        emitDreamSnapshot(makeSnapshot({ revision: 5, sessionListRevision: 3 }));
      });
      expect(api.listSessions).toHaveBeenCalledTimes(3);
      expect(harness.runtime.sessions).toEqual([renamed]);
    },
  );

  test("applies renameSession and setSessionPinned snapshots while busyAction is session-mutation", async () => {
    const { api } = createMockHostApi(
      "electron",
      makeSnapshot({ displayName: "Old", revision: 1 }),
    );
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    api.renameSession.mockResolvedValueOnce(
      makeSnapshot({ displayName: "Renamed Thread", revision: 2 }),
    );
    await act(async () => {
      await harness.runtime.renameSession("session-1", "Renamed Thread");
    });
    expect(harness.runtime.snapshot?.activeSession?.displayName).toBe("Renamed Thread");

    api.setSessionPinned.mockResolvedValueOnce(
      makeSnapshot({ displayName: "Pinned Thread", revision: 3 }),
    );
    await act(async () => {
      await harness.runtime.setSessionPinned("session-1", true);
    });
    expect(harness.runtime.snapshot?.activeSession?.displayName).toBe("Pinned Thread");
    expect(harness.runtime.snapshot?.conversation.revision).toBe(3);
  });

  test("drops stale setVisiblePaneSessions response when navigation advances during await", async () => {
    const { api } = createMockHostApi("electron", makeSnapshot({ sessionId: "session-1" }));
    const paneDeferred = Promise.withResolvers<DesktopSnapshot>();
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    api.setVisiblePaneSessions.mockReturnValueOnce(paneDeferred.promise);
    api.openSession.mockResolvedValueOnce(makeSnapshot({ sessionId: "session-2", revision: 2 }));

    let paneSyncPromise!: Promise<void>;
    act(() => {
      paneSyncPromise = harness.runtime.setVisiblePaneSessions(["session-1"]);
    });

    await act(async () => {
      await harness.runtime.openSession("session-2");
    });
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-2");

    await act(async () => {
      paneDeferred.resolve(makeSnapshot({ sessionId: "session-1", revision: 99 }));
      await paneSyncPromise;
    });
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-2");
  });

  test("keeps a newly opened Web Host session active when an earlier submit completes", async () => {
    const { api } = createMockHostApi("web", makeSnapshot({ sessionId: "session-a" }));
    const first = Promise.withResolvers<DesktopSnapshot>();
    const second = Promise.withResolvers<DesktopSnapshot>();
    api.submitUserTurn = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    api.openSession.mockResolvedValueOnce(makeSnapshot({ sessionId: "session-b" }));
    mockHostApi = api;
    mockHostReady = true;
    const harness = mountRuntime();
    await flushMicrotasks();

    let sendA!: Promise<boolean>;
    let sendB!: Promise<boolean>;
    act(() => {
      sendA = harness.runtime.sendMessage({ text: "First" });
    });
    await act(async () => {
      await harness.runtime.openSession("session-b");
    });
    act(() => {
      sendB = harness.runtime.sendMessage({ text: "Second" });
      harness.runtime.setComposerFromPlain("Follow-up");
    });
    api.listSessions.mockClear();
    await act(async () => {
      first.resolve(makeSnapshot({ sessionId: "session-a", revision: 99 }));
      expect(await sendA).toBe(true);
    });

    expect(api.listSessions).toHaveBeenCalledTimes(1);
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-b");
    expect(harness.runtime.paneSendBusySessionId).toBe("session-b");
    expect(harness.runtime.composer).toBe("Follow-up");

    await act(async () => {
      second.resolve(makeSnapshot({ sessionId: "session-b", revision: 2 }));
      expect(await sendB).toBe(true);
    });
    expect(harness.runtime.paneSendBusySessionId).toBeNull();
    expect(harness.runtime.snapshot?.conversation.revision).toBe(2);
  });

  test.each(["send", "rewind"] as const)(
    "refreshes a changed list when clearing the saved draft after %s fails",
    async (action) => {
      writeComposerDraft("session-1", {
        segments: [{ kind: "text", value: "Inspect changes" }],
        localFilePaths: [],
      });
      const { api } = createMockHostApi("electron");
      const next = makeSnapshot({ revision: 2, sessionListRevision: 2 });
      api.submitUserTurn = vi.fn(async () => next);
      api.rewindAndSubmitMessage.mockResolvedValueOnce(next);
      mockHostApi = api;
      mockHostReady = true;
      const harness = mountRuntime();
      await flushMicrotasks();
      const sessions = [sessionItem("session-1")];
      api.listSessions.mockClear().mockResolvedValue(sessions);
      failComposerDraftWrites();

      await act(async () => {
        const ok =
          action === "send"
            ? await harness.runtime.sendMessage()
            : await harness.runtime.rewindAndSubmitMessage({ messageId: 1, text: "Edited" });
        expect(ok).toBe(false);
      });
      expect(harness.runtime.runtimeError).toContain("Quota exceeded");
      expect(harness.runtime.snapshot?.conversation.revision).toBe(2);
      expect(api.listSessions).toHaveBeenCalledTimes(1);
      expect(harness.runtime.sessions).toEqual(sessions);
    },
  );

  test.each([
    { sessionListRevision: 2, quotaExceeded: true, reads: 1 },
    { sessionListRevision: 1, quotaExceeded: true, reads: 0 },
    { sessionListRevision: 2, quotaExceeded: false, reads: 1 },
    { sessionListRevision: 1, quotaExceeded: false, reads: 1 },
  ])(
    "refreshes after a seeded reset (list revision $sessionListRevision, quota exceeded $quotaExceeded)",
    async ({ sessionListRevision, quotaExceeded, reads }) => {
      const { api } = createMockHostApi("web");
      const next = makeSnapshot({ sessionId: "session-2", revision: 2, sessionListRevision });
      api.resetSession = vi.fn(async () => next);
      mockHostApi = api;
      mockHostReady = true;
      const harness = mountRuntime();
      await flushMicrotasks();

      const sessions = [sessionItem("session-2")];
      api.listSessions.mockClear().mockResolvedValue(sessions);
      if (quotaExceeded) failComposerDraftWrites();

      await act(async () => {
        expect(await harness.runtime.resetSession({ composerSeed: "Inspect changes" })).toBe(
          !quotaExceeded,
        );
      });
      if (quotaExceeded) {
        expect(harness.runtime.runtimeError).toContain("Quota exceeded");
      } else {
        expect(harness.runtime.runtimeError).toBe("");
      }
      expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-2");
      expect(api.listSessions).toHaveBeenCalledTimes(reads);
      expect(harness.runtime.sessions).toEqual(reads ? sessions : []);
    },
  );

  test("forkSession and deleteSession show the session the host answers with", async () => {
    const { api } = createMockHostApi("web", makeSnapshot({ sessionId: "session-parent" }));
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-parent");
    api.listSessions.mockClear();

    api.forkSession.mockResolvedValueOnce(
      makeSnapshot({ sessionId: "session-forked", revision: 2, sessionListRevision: 2 }),
    );
    await act(async () => {
      expect(await harness.runtime.forkSession({ messageId: 1 })).toBe(true);
    });
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-forked");
    expect(api.listSessions).toHaveBeenCalledTimes(1);

    api.deleteSession.mockResolvedValueOnce(
      makeSnapshot({ sessionId: "session-fallback", revision: 3, sessionListRevision: 3 }),
    );
    await act(async () => {
      await harness.runtime.deleteSession("session-forked");
    });
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-fallback");
    expect(api.listSessions).toHaveBeenCalledTimes(2);
  });

  test("guards setActiveModel against out-of-order responses and drops stale rewindAndSubmitMessage after navigation", async () => {
    const initial = makeSnapshot({
      sessionId: "session-1",
      activeModel: { providerId: "prov-1", name: "model-a" },
      revision: 1,
    });
    const { api } = createMockHostApi("electron", initial);
    const firstModelSave = Promise.withResolvers<DesktopSnapshot>();
    const secondModelSave = Promise.withResolvers<DesktopSnapshot>();
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    api.updateConfig.mockReturnValueOnce(firstModelSave.promise);
    api.updateConfig.mockReturnValueOnce(secondModelSave.promise);

    act(() => {
      harness.runtime.setActiveModel({ providerId: "prov-1", name: "model-b" });
      harness.runtime.setActiveModel({ providerId: "prov-1", name: "model-a" });
    });
    await flushMicrotasks();

    // First model switch runs first; second stays queued behind it.
    expect(api.updateConfig).toHaveBeenCalledTimes(1);
    await act(async () => {
      firstModelSave.resolve(
        makeSnapshot({
          sessionId: "session-1",
          activeModel: { providerId: "prov-1", name: "model-b" },
          revision: 2,
        }),
      );
    });
    await flushMicrotasks();
    expect(harness.runtime.settings.activeModel.name).toBe("model-a");
    expect(api.updateConfig).toHaveBeenCalledTimes(2);

    await act(async () => {
      secondModelSave.resolve(
        makeSnapshot({
          sessionId: "session-1",
          activeModel: { providerId: "prov-1", name: "model-a" },
          revision: 3,
        }),
      );
    });
    await flushMicrotasks();
    expect(harness.runtime.settings.activeModel.name).toBe("model-a");

    // Stale rewindAndSubmitMessage must not overwrite a session opened while rewind was in flight.
    const rewindDeferred = Promise.withResolvers<DesktopSnapshot>();
    api.rewindAndSubmitMessage.mockReturnValueOnce(rewindDeferred.promise);
    api.openSession.mockResolvedValueOnce(makeSnapshot({ sessionId: "session-2", revision: 4 }));

    let rewindPromise!: Promise<boolean>;
    act(() => {
      rewindPromise = harness.runtime.rewindAndSubmitMessage({
        messageId: 1,
        text: "edited",
      });
    });

    await act(async () => {
      await harness.runtime.openSession("session-2");
    });
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-2");

    api.listSessions.mockClear();
    await act(async () => {
      rewindDeferred.resolve(makeSnapshot({ sessionId: "session-1", revision: 50 }));
      expect(await rewindPromise).toBe(false);
    });
    expect(api.listSessions).not.toHaveBeenCalled();
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-2");
  });

  test("applies removeWorkspace snapshot while busyAction is session-mutation", async () => {
    const initial = makeSnapshot({ sessionId: "session-1", displayName: "Before", revision: 1 });
    const { api } = createMockHostApi("electron", initial);
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    api.forgetWorkspace.mockResolvedValueOnce(
      makeSnapshot({ sessionId: "session-next", displayName: "After Remove", revision: 2 }),
    );
    await act(async () => {
      await harness.runtime.removeWorkspace("/workspace");
    });
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-next");
    expect(harness.runtime.snapshot?.activeSession?.displayName).toBe("After Remove");
  });

  test("aborts rewindAndSubmitMessage immediately while navigation is pending and queues pin behind navigation", async () => {
    const { api } = createMockHostApi(
      "electron",
      makeSnapshot({ sessionId: "session-1", revision: 1 }),
    );
    const openDeferred = Promise.withResolvers<DesktopSnapshot>();
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    api.openSession.mockReturnValueOnce(openDeferred.promise);
    api.setSessionPinned.mockResolvedValueOnce(
      makeSnapshot({ sessionId: "session-2", displayName: "Pinned Session 2", revision: 3 }),
    );

    let openPromise!: Promise<boolean>;
    let pinPromise!: Promise<void>;
    act(() => {
      openPromise = harness.runtime.openSession("session-2");
    });

    let rewindResult = true;
    await act(async () => {
      rewindResult = await harness.runtime.rewindAndSubmitMessage({
        messageId: 1,
        text: "should abort",
      });
    });
    expect(rewindResult).toBe(false);
    expect(api.rewindAndSubmitMessage).not.toHaveBeenCalled();

    act(() => {
      pinPromise = harness.runtime.setSessionPinned("session-2", true);
    });
    expect(api.setSessionPinned).not.toHaveBeenCalled();
    expect(harness.runtime.busyAction).toBe("session");

    await act(async () => {
      openDeferred.resolve(makeSnapshot({ sessionId: "session-2", revision: 2 }));
      await openPromise;
      await pinPromise;
    });
    expect(api.setSessionPinned).toHaveBeenCalledTimes(1);
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-2");
    expect(harness.runtime.snapshot?.activeSession?.displayName).toBe("Pinned Session 2");
    expect(harness.runtime.snapshot?.conversation.revision).toBe(3);
  });

  test("suppresses un-tagged live pushes mid-fork and refreshes sessions on revision changes under StrictMode", async () => {
    const initial = makeSnapshot({ sessionId: "session-1", revision: 1, sessionListRevision: 1 });
    const { api, emitDreamSnapshot } = createMockHostApi("electron", initial);
    mockHostApi = api;
    mockHostReady = true;

    let latest!: DesktopRuntime;
    function StrictHarness() {
      latest = useDesktopRuntime();
      return null;
    }
    render(
      <StrictMode>
        <StrictHarness />
      </StrictMode>,
    );
    await flushMicrotasks();

    const listCallsBefore = api.listSessions.mock.calls.length;
    act(() => {
      emitDreamSnapshot(
        makeSnapshot({ sessionId: "session-1", revision: 2, sessionListRevision: 2 }),
      );
    });
    await flushMicrotasks();
    expect(api.listSessions.mock.calls.length).toBeGreaterThan(listCallsBefore);

    // While forkSession is in flight, un-tagged dream pushes must be suppressed.
    const forkDeferred = Promise.withResolvers<DesktopSnapshot>();
    api.forkSession.mockReturnValueOnce(forkDeferred.promise);

    let forkPromise!: Promise<boolean>;
    act(() => {
      forkPromise = latest.forkSession({ messageId: 1 });
    });
    act(() => {
      emitDreamSnapshot(
        makeSnapshot({ sessionId: "session-1", displayName: "Stale Live Push", revision: 50 }),
      );
    });
    expect(latest.snapshot?.activeSession?.displayName).not.toBe("Stale Live Push");

    await act(async () => {
      forkDeferred.resolve(
        makeSnapshot({ sessionId: "session-forked", displayName: "Forked Thread", revision: 3 }),
      );
      expect(await forkPromise).toBe(true);
    });
    expect(latest.snapshot?.activeSession?.sessionId).toBe("session-forked");
    expect(latest.snapshot?.activeSession?.displayName).toBe("Forked Thread");
  });

  test("keeps a completed extension warmup that overtakes the open-session response", async () => {
    const { api, emitDreamSnapshot } = createMockHostApi();
    mockHostApi = api;
    mockHostReady = true;
    const harness = mountRuntime();
    await flushMicrotasks();
    const opened = {
      ...makeSnapshot({ sessionId: "target", snapshotEpoch: "host", snapshotRevision: 2 }),
      extensionsLoading: true,
    };
    const warmed = makeSnapshot({
      sessionId: "target",
      snapshotEpoch: "host",
      snapshotRevision: 3,
      extensionsList: [{ id: "ready" }] as DesktopSnapshot["extensionsList"],
    });
    const pending = Promise.withResolvers<DesktopSnapshot>();
    api.openSession.mockReturnValueOnce(pending.promise);
    let opening!: Promise<boolean>;
    act(() => {
      opening = harness.runtime.openSession("target");
      emitDreamSnapshot(warmed);
      emitDreamSnapshot(opened);
    });
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("session-1");
    await act(async () => {
      pending.resolve(opened);
      await opening;
    });
    expect(harness.runtime.snapshot?.activeSession?.sessionId).toBe("target");
    expect(harness.runtime.snapshot?.extensionsLoading).toBeFalsy();
    expect(harness.runtime.snapshot?.extensionsList).toEqual(warmed.extensionsList);
  });

  test.each([
    { sessionId: "other", snapshotEpoch: "host", snapshotRevision: 4 },
    { sessionId: "target", snapshotEpoch: "old", snapshotRevision: 4 },
    { sessionId: "target", snapshotEpoch: "host", snapshotRevision: 1 },
  ])(
    "discards an unrelated push during navigation to target ($sessionId, $snapshotEpoch, $snapshotRevision)",
    async (push) => {
      const { api, emitDreamSnapshot } = createMockHostApi();
      mockHostApi = api;
      mockHostReady = true;
      const harness = mountRuntime();
      await flushMicrotasks();
      const opened = makeSnapshot({
        sessionId: "target",
        snapshotEpoch: "host",
        snapshotRevision: 2,
      });
      api.openSession.mockImplementationOnce(async () => {
        emitDreamSnapshot(makeSnapshot({ ...push, displayName: "Other Session" }));
        return opened;
      });
      await act(async () => {
        await harness.runtime.openSession("target");
      });
      expect(harness.runtime.snapshot).toEqual(opened);
    },
  );

  test("preserves warmed snapshot pushed during bootstrap refreshProviders and resets ordering across host epochs", async () => {
    const metadataOnlyExtension = {
      id: "built-in/demo-ext",
      displayName: "Demo Extension",
      version: "1.0.0",
      enabled: true,
      supportedHosts: ["desktop"],
      authorizations: [{ id: "oauth", displayName: "OAuth", action: "authorize" }],
    };
    const warmedExtension = {
      ...metadataOnlyExtension,
      authorizations: [
        { id: "oauth", displayName: "OAuth", action: "authorize", configured: true },
      ],
    };
    const bootstrapSnapshot = makeSnapshot({
      snapshotEpoch: "epoch-1",
      snapshotRevision: 1,
      revision: 5,
      extensionsList: [metadataOnlyExtension] as DesktopSnapshot["extensionsList"],
    });
    const warmedPushSnapshot = makeSnapshot({
      snapshotEpoch: "epoch-1",
      snapshotRevision: 2,
      revision: 5,
      extensionsList: [warmedExtension] as DesktopSnapshot["extensionsList"],
    });

    const { api, emitDreamSnapshot } = createMockHostApi("electron", bootstrapSnapshot);
    const catalogDeferred = Promise.withResolvers<{ items: [] }>();
    api.providerListCatalog = vi.fn(
      () => catalogDeferred.promise,
    ) as unknown as HostApi["providerListCatalog"];
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    // Bootstrap IPC resolved, and bootstrap() is now suspended awaiting refreshProviders(locale).
    // Extension warmup completes and pushes a newer snapshot with configured: true (same conversation.revision).
    act(() => {
      emitDreamSnapshot(warmedPushSnapshot);
    });
    expect(harness.runtime.snapshot?.extensionsList?.[0]?.authorizations?.[0]?.configured).toBe(
      true,
    );

    await act(async () => {
      catalogDeferred.resolve({ items: [] });
      await Promise.resolve();
    });
    await flushMicrotasks();

    expect(harness.runtime.snapshot?.snapshotRevision).toBe(2);
    expect(harness.runtime.snapshot?.extensionsList?.[0]?.authorizations?.[0]?.configured).toBe(
      true,
    );

    // After a host restart (new snapshotEpoch), both revisions restart and must be accepted.
    const restartedSnapshot = makeSnapshot({
      snapshotEpoch: "epoch-2",
      snapshotRevision: 1,
      revision: 1,
      displayName: "Restarted Host",
    });
    act(() => {
      emitDreamSnapshot(restartedSnapshot);
    });
    expect(harness.runtime.snapshot?.snapshotEpoch).toBe("epoch-2");
    expect(harness.runtime.snapshot?.snapshotRevision).toBe(1);
    expect(harness.runtime.snapshot?.activeSession?.displayName).toBe("Restarted Host");
  });

  test.each(["session-1", "session-2"])(
    "a language change that finishes late keeps the newer snapshot of %s",
    async (sessionId) => {
      const { api, emitDreamSnapshot } = createMockHostApi(
        "web",
        makeSnapshot({ snapshotEpoch: "host", snapshotRevision: 1 }),
      );
      const localized = Promise.withResolvers<DesktopSnapshot>();
      api.syncLocale = vi.fn(() => localized.promise);
      mockHostApi = api;
      mockHostReady = true;
      const harness = mountRuntime();
      await flushMicrotasks();
      onTestFinished(async () => {
        await changeLanguage("en-US");
      });
      const switching = changeLanguage("ja");
      await vi.waitFor(() => expect(api.syncLocale).toHaveBeenCalled());
      act(() => {
        emitDreamSnapshot(
          makeSnapshot({ sessionId, snapshotEpoch: "host", snapshotRevision: 3, revision: 20 }),
        );
      });
      const extensionsList = [{ id: "ja" }] as DesktopSnapshot["extensionsList"];
      await act(async () => {
        localized.resolve(
          makeSnapshot({
            snapshotEpoch: "host",
            snapshotRevision: 2,
            revision: 5,
            extensionsList,
          }),
        );
        await switching;
      });
      const { snapshot } = harness.runtime;
      expect(snapshot?.activeSession?.sessionId).toBe(sessionId);
      expect(snapshot?.conversation.revision).toBe(20);
      expect(snapshot?.extensionsList).toEqual(extensionsList);
    },
  );

  test("evicts cached session UI state and persisted draft on deleteSession", async () => {
    const pendingQuestions = {
      requestId: "req-q1",
      toolCallId: "tc-q1",
      request: {
        questions: [
          {
            id: "q1",
            question: "Pick one",
            options: [{ id: "opt-a", label: "Option A" }],
          },
        ],
      },
    } as unknown as DesktopSnapshot["conversation"]["pendingQuestions"];

    const s1 = makeSnapshot({ sessionId: "session-del-1", pendingQuestions });
    const s2 = makeSnapshot({ sessionId: "session-del-2", pendingQuestions });
    const { api } = createMockHostApi("electron", s1);
    api.openSession.mockImplementation(async (sessionId: string) =>
      sessionId === "session-del-2" ? s2 : s1,
    );
    api.deleteSession.mockResolvedValue(s2);
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    act(() => {
      harness.runtime.setComposerFromPlain("Draft before delete");
      harness.runtime.updateQuestionDraft("q1", () => ({
        selectedOptionIds: ["opt-a"],
        customText: "Remembered answer",
      }));
    });

    await act(async () => {
      await harness.runtime.openSession("session-del-2");
    });
    expect(harness.runtime.composer).toBe("");

    await act(async () => {
      await harness.runtime.deleteSession("session-del-1");
    });

    // Reopening the deleted ID must not restore stale composer or question drafts.
    await act(async () => {
      await harness.runtime.openSession("session-del-1");
    });
    expect(harness.runtime.composer).toBe("");
    expect(harness.runtime.questionDrafts.q1?.customText ?? "").toBe("");
  });

  test("bounds sessionUiCacheRef across 65 sessions while protecting visible split-pane sessions", async () => {
    const pendingQuestions = {
      requestId: "req-lru",
      toolCallId: "tc-lru",
      request: {
        questions: [
          {
            id: "q1",
            question: "Notes",
            options: [{ id: "opt-a", label: "A" }],
          },
        ],
      },
    } as unknown as DesktopSnapshot["conversation"]["pendingQuestions"];

    const pinnedPaneEntry = {
      activeSession: {
        sessionId: "session-pinned",
        displayName: "Pinned Split",
      },
      conversation: {
        revision: 1,
        isBusy: false,
        messages: [],
        pendingQuestions,
      },
      isForegroundActive: false,
    };

    const makeWithPinnedSplit = (sessionId: string) =>
      makeSnapshot({
        sessionId,
        pendingQuestions,
        paneSessions: {
          "session-pinned": pinnedPaneEntry,
        } as unknown as DesktopSnapshot["paneSessions"],
      });

    const { api } = createMockHostApi("electron", makeWithPinnedSplit("session-pinned"));
    api.openSession.mockImplementation(async (sessionId: string) => makeWithPinnedSplit(sessionId));
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    act(() => {
      harness.runtime.updateQuestionDraft("q1", () => ({
        selectedOptionIds: ["opt-a"],
        customText: "Pinned split answer",
      }));
    });

    // Visit 65 distinct sessions (> 50 LRU cap), writing a question draft in each.
    for (let i = 0; i < 65; i += 1) {
      await act(async () => {
        await harness.runtime.openSession(`session-lru-${i}`);
      });
      act(() => {
        harness.runtime.updateQuestionDraft("q1", () => ({
          selectedOptionIds: ["opt-a"],
          customText: `Draft ${i}`,
        }));
      });
    }

    // Oldest unprotected session (`session-lru-0`) was evicted from sessionUiCacheRef.
    await act(async () => {
      await harness.runtime.openSession("session-lru-0");
    });
    expect(harness.runtime.questionDrafts.q1?.customText ?? "").toBe("");

    // Recent session (`session-lru-64`) is still cached.
    await act(async () => {
      await harness.runtime.openSession("session-lru-64");
    });
    expect(harness.runtime.questionDrafts.q1?.customText).toBe("Draft 64");

    // Pinned visible split-pane session was never evicted despite > 50 later sessions.
    await act(async () => {
      await harness.runtime.openSession("session-pinned");
    });
    expect(harness.runtime.questionDrafts.q1?.customText).toBe("Pinned split answer");
  });

  test("cancels pending draft debounce timer on clearSharedComposerDraft and evicts sessions on removeWorkspace", async () => {
    const sWorkspace = makeSnapshot({
      sessionId: "session-ws-1",
      workspaceRoot: "/workspace/remove-me",
    });
    const sFallback = makeSnapshot({
      sessionId: "session-ws-keep",
      workspaceRoot: "/workspace/keep-me",
    });
    const { api } = createMockHostApi("electron", sWorkspace);
    api.listSessions.mockResolvedValue([
      {
        ...sessionItem("session-ws-1"),
        workspaceRoot: "/workspace/remove-me",
      },
      {
        ...sessionItem("session-ws-keep"),
        workspaceRoot: "/workspace/keep-me",
      },
    ]);
    api.openSession.mockImplementation(async (sessionId: string) =>
      sessionId === "session-ws-keep" ? sFallback : sWorkspace,
    );
    api.deleteSession.mockResolvedValue(sFallback);
    api.forgetWorkspace.mockResolvedValue(sFallback);
    mockHostApi = api;
    mockHostReady = true;

    const harness = mountRuntime();
    await flushMicrotasks();

    // Typing arms the 400ms debounce; clearSharedComposerDraft must cancel it so
    // the timer never re-inserts a cleared draft after 400ms.
    vi.useFakeTimers();
    try {
      act(() => {
        harness.runtime.setComposerFromPlain("Ephemeral draft");
      });
      act(() => {
        harness.runtime.clearSharedComposerDraft();
      });
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(harness.runtime.composer).toBe("");
    } finally {
      vi.useRealTimers();
    }

    // Re-stash a draft in session-ws-1, switch away, then remove the workspace:
    // removeWorkspace must evict session-ws-1's cached UI state and persisted draft.
    act(() => {
      harness.runtime.setComposerFromPlain("Draft in removed workspace");
    });
    await act(async () => {
      await harness.runtime.openSession("session-ws-keep");
    });
    await act(async () => {
      await harness.runtime.removeWorkspace("/workspace/remove-me");
    });
    await act(async () => {
      await harness.runtime.openSession("session-ws-1");
    });
    expect(harness.runtime.composer).toBe("");
  });
});
