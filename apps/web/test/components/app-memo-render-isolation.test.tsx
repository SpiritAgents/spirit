/** @vitest-environment jsdom */

import "./setup";

import { act, render, renderHook, waitFor } from "@testing-library/react";
import { memo, useCallback, useEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useComposerDraftSegments } from "@/hooks/composer-draft-store";
import { useComposerDraftState } from "@/hooks/composer/use-composer-draft-state";
import { useAppSurfaceNavigation } from "@/hooks/useAppSurfaceNavigation";
import { useDesktopRuntime, type DesktopRuntime } from "@/hooks/useDesktopRuntime";
import {
  buildPaneComposerDraftKey,
  readComposerDraft,
  resolvePaneComposerDraft,
  writeComposerDraft,
} from "@/lib/composer-draft-store";
import { useFocusedPaneComposerInsertCallbacks } from "@/lib/focused-pane-composer-insert";
import type { DesktopLiveUpdate, DesktopSnapshot, SessionListItem } from "@spiritagent/api/types";

const liveListeners = new Set<(update: DesktopLiveUpdate) => void>();

function createBaseSnapshot(): DesktopSnapshot {
  return {
    sessionListRevision: 1,
    workspaceRoot: "/tmp/ws",
    userHomeDirectory: "/tmp",
    workspaceBinding: "project",
    availableWorkspaces: [{ path: "/tmp/ws", label: "ws" }],
    git: {
      isRepository: true,
      hasChanges: false,
      branch: "main",
      branches: ["main"],
      aheadCount: 0,
      behindCount: 0,
      needsPush: false,
      revision: 1,
      workLocation: "local",
    },
    dreams: {
      settings: { enabled: false, debugMode: false },
      collector: { status: "idle", updatedAt: 0 },
    },
    runtimeReady: true,
    config: {
      providers: [],
      models: [],
      activeModel: { providerId: "", name: "" },
      activeApiKeyConfigured: true,
      translucency: "off",
      systemNotifications: true,
      trayIcon: true,
      onboardingCompleted: true,
    },
    remoteControl: {
      config: { enabled: false, host: "127.0.0.1", port: 7788 },
      devices: [],
      running: false,
    },
    rules: { discovered: 0, enabled: 0 },
    skills: { discovered: 0, enabled: 0 },
    rulesList: [],
    skillsList: [],
    extensionSkills: [],
    extensionsList: [],
    marketplaceSources: [],
    marketplaceCatalogs: {},
    marketplaceCatalogAll: [],
    extensionCss: [],
    mcpStatus: { connectedCount: 0, totalCount: 0, servers: [] },
    mcpServers: [],
    hooksList: [],
    lsp: { userEnabled: true, servers: [] },
    attribution: { commitEnabled: true, prEnabled: true },
    webToolExposure: { providerToolsEnabled: true, webFetchEnabled: true },
    conversation: {
      revision: 1,
      isBusy: true,
      approvalLevel: "default",
      pendingImagePaths: [],
      pendingMcpResources: [],
      messages: [
        { id: 1, role: "user", content: "hello", pending: false },
        { id: 2, role: "assistant", content: "initial", pending: true },
      ],
    },
    activeSession: {
      sessionId: "sess-1",
      displayName: "Session 1",
      kind: "stored",
      readOnly: false,
    },
  } as unknown as DesktopSnapshot;
}

const initialSnapshot = createBaseSnapshot();
const initialSessions: SessionListItem[] = [
  {
    sessionId: "sess-1",
    workspaceRoot: "/tmp/ws",
    displayName: "Session 1",
    updatedAtUnixMs: 1000,
    createdAtUnixMs: 1000,
    kind: "default",
    isActive: true,
    isBusy: true,
  } as unknown as SessionListItem,
];

const fakeApiBase = {
  kind: "electron" as const,
  bootstrap: vi.fn(async () => initialSnapshot),
  resetSession: vi.fn<() => Promise<DesktopSnapshot>>(),
  listSessions: vi.fn(async () => initialSessions),
  listDreamsOverview: vi.fn(async () => []),
  subscribeDreamUpdates: vi.fn((cb: (update: DesktopLiveUpdate) => void) => {
    liveListeners.add(cb);
    return () => {
      liveListeners.delete(cb);
    };
  }),
  subscribeWorkspaceToolTabsUpdates: vi.fn(() => () => {}),
  subscribeExtensionPageEvents: vi.fn(() => () => {}),
  syncLocale: vi.fn(async () => initialSnapshot),
  poll: vi.fn(async () => initialSnapshot),
};

const proxiedApi = new Proxy(fakeApiBase, {
  get(target, prop, receiver) {
    if (prop === "then") return undefined;
    if (prop in target) return Reflect.get(target, prop, receiver);
    if (typeof prop === "string" && prop.startsWith("subscribe")) {
      return () => () => {};
    }
    return async () => ({});
  },
});

vi.mock("@/host-api", () => ({
  createHostApi: async () => proxiedApi,
}));

const EMPTY_MESSAGES: DesktopSnapshot["conversation"]["messages"] = [];
const EMPTY_EXTENSIONS: DesktopSnapshot["extensionsList"] = [];

beforeEach(() => {
  liveListeners.clear();
});

afterEach(() => {
  vi.clearAllMocks();
});

test("a live push before React commits a new thread keeps the accepted draft in front", async () => {
  const completed = createBaseSnapshot();
  completed.conversation.isBusy = false;
  completed.conversation.messages[1]!.pending = false;
  fakeApiBase.bootstrap.mockResolvedValueOnce(completed);
  const draft = createBaseSnapshot();
  draft.activeSession = { ...draft.activeSession!, sessionId: "draft", draft: true };
  draft.conversation = { ...draft.conversation, revision: 0, isBusy: false, messages: [] };
  fakeApiBase.resetSession.mockResolvedValueOnce(draft);

  const { result } = renderHook(useDesktopRuntime);
  await waitFor(() => expect(result.current.snapshot).toBe(completed));
  expect(liveListeners.size).toBe(1);
  await act(async () => {
    expect(await result.current.resetSession()).toBe(true);
    for (const listener of liveListeners) {
      listener({ kind: "full", snapshot: draft });
    }
  });
  expect(result.current.snapshot?.activeSession?.sessionId).toBe("draft");
  expect(result.current.snapshot?.conversation.messages).toEqual([]);

  // A background update for the previous thread must still leave the draft in front.
  act(() => {
    for (const listener of liveListeners) {
      listener({ kind: "full", snapshot: completed });
    }
  });
  expect(result.current.snapshot?.activeSession?.sessionId).toBe("draft");
  expect(result.current.snapshot?.conversation.messages).toEqual([]);
});

test("a new thread never renders with the previous thread's approval level or prediction", async () => {
  const previous = createBaseSnapshot();
  previous.conversation = {
    ...previous.conversation,
    isBusy: false,
    approvalLevel: "bypass-approval",
    composerPrediction: { sourceTurnId: "turn-1", suggestion: "Run the tests" },
  };
  fakeApiBase.bootstrap.mockResolvedValueOnce(previous);
  const draft = createBaseSnapshot();
  draft.activeSession = { ...draft.activeSession!, sessionId: "draft", draft: true };
  draft.conversation = { ...draft.conversation, revision: 0, isBusy: false, messages: [] };
  const pending = Promise.withResolvers<DesktopSnapshot>();
  fakeApiBase.resetSession.mockReturnValueOnce(pending.promise);

  const pages: string[] = [];
  const { result } = renderHook(() => {
    const runtime = useDesktopRuntime();
    const { snapshot } = runtime;
    const navigation = useAppSurfaceNavigation({
      runtime,
      snapshot,
      sessionMessages: snapshot?.conversation.messages ?? EMPTY_MESSAGES,
      subagentViewActive: false,
      compactionDemoActive: false,
      longConversationListDemoActive: false,
      approvalPreviewDemoActive: false,
      toolCardPreviewDemoActive: false,
    });
    const page = [
      navigation.isEmptySession ? "new" : "thread",
      snapshot?.conversation.approvalLevel,
      snapshot?.conversation.composerPrediction?.suggestion ?? "no prediction",
    ].join(" / ");
    if (snapshot && pages.at(-1) !== page) pages.push(page);
    return { runtime, navigation };
  });
  await waitFor(() => expect(result.current.runtime.snapshot).toBe(previous));
  act(() => result.current.navigation.handleNewThread());
  expect(result.current.runtime.busyAction).toBe("reset");
  await act(async () => pending.resolve(draft));
  expect(pages).toEqual([
    "thread / bypass-approval / Run the tests",
    "new / default / no prediction",
  ]);
});

test.each(["existing-draft", "fresh-draft"])(
  "an extension's new-thread text reaches only the target pane when the host returns %s",
  async (targetId) => {
    const draft = createBaseSnapshot();
    draft.activeSession = { ...draft.activeSession!, sessionId: "existing-draft", draft: true };
    draft.conversation = { ...draft.conversation, revision: 0, isBusy: false, messages: [] };
    const page = { extensionId: "demo/notes", contributionId: "notes" };
    draft.extensionsList = [
      {
        id: page.extensionId,
        displayName: "Notes",
        enabled: true,
        version: "1.0.0",
        supportedHosts: ["desktop"],
        desktopPages: [
          {
            id: page.contributionId,
            name: "Notes",
            path: "notes.html",
            icon: { type: "spirit", name: "file" },
          },
        ],
      },
    ];
    fakeApiBase.bootstrap.mockResolvedValueOnce(draft);
    fakeApiBase.resetSession.mockResolvedValueOnce({
      ...draft,
      activeSession: { ...draft.activeSession, sessionId: targetId },
    });
    const { result, unmount } = renderHook(() => {
      const runtime = useDesktopRuntime();
      const { snapshot } = runtime;
      const activeSessionId = snapshot?.activeSession?.sessionId;
      const navigation = useAppSurfaceNavigation({
        runtime,
        snapshot,
        activeSessionId: activeSessionId ?? null,
        sessionMessages: snapshot?.conversation.messages ?? EMPTY_MESSAGES,
        subagentViewActive: false,
        compactionDemoActive: false,
        longConversationListDemoActive: false,
        approvalPreviewDemoActive: false,
        toolCardPreviewDemoActive: false,
      });
      const options = { runtime, pendingQuestions: null, subscribeComposerDraft: true };
      const pane = useComposerDraftState({ ...options, paneSessionId: activeSessionId });
      const other = useComposerDraftState({ ...options, paneSessionId: "other-draft" });
      return { navigation, pane, other, activeSessionId };
    });
    await waitFor(() => expect(result.current.activeSessionId).toBe("existing-draft"));
    act(() => {
      result.current.other.setComposerText("Keep this draft");
      result.current.navigation.handleOpenExtensionPage(page);
    });
    expect(result.current.navigation.activeSurface).toBe("extension-page");
    const text = "Summarize these notes. Requirements: ";
    await act(async () => result.current.navigation.handleNewThreadWithDraft(text));
    expect(result.current.navigation.activeSurface).toBe("conversation");
    expect(result.current.activeSessionId).toBe(targetId);
    expect(result.current.pane.composerText).toBe(text);
    expect(result.current.other.composerText).toBe("Keep this draft");
    act(() => result.current.pane.resetComposerAfterSend());
    unmount();
    expect(resolvePaneComposerDraft(buildPaneComposerDraftKey(targetId), targetId)).toBeUndefined();
    localStorage.clear();
  },
);

test.each(["shared text", "pane attachment", "unsaved pane skill"])(
  "a seeded reset preserves %s when the workspace reuses a draft",
  async (source) => {
    const draft = createBaseSnapshot();
    const sessionId = "reused-draft";
    const paneKey = buildPaneComposerDraftKey(sessionId);
    draft.activeSession = { ...draft.activeSession!, sessionId, draft: true };
    draft.conversation = { ...draft.conversation, revision: 0, isBusy: false, messages: [] };
    if (source === "shared text") {
      writeComposerDraft(sessionId, {
        segments: [{ kind: "text", value: "My draft" }],
        localFilePaths: [],
      });
    } else if (source === "pane attachment") {
      writeComposerDraft(paneKey, { segments: [], localFilePaths: ["/repo/notes.txt"] });
    }
    fakeApiBase.bootstrap.mockResolvedValueOnce(draft);
    fakeApiBase.resetSession.mockResolvedValueOnce(draft);
    const { result, unmount } = renderHook(() => {
      const runtime = useDesktopRuntime();
      const pane = useComposerDraftState({
        runtime,
        pendingQuestions: null,
        paneSessionId: runtime.snapshot?.activeSession?.sessionId,
        subscribeComposerDraft: true,
      });
      return { runtime, pane };
    });
    try {
      await waitFor(() => expect(result.current.runtime.snapshot).toBe(draft));
      if (source === "unsaved pane skill") {
        act(() => result.current.pane.setComposerSegments([{ kind: "skill", alias: "notes" }]));
        expect(readComposerDraft(paneKey)).toBeUndefined();
      }
      const { composerSegments, composerLocalFileAttachments } = result.current.pane;
      await act(async () => {
        await result.current.runtime.resetSession({ composerSeed: "Extension draft" });
      });
      expect(result.current.runtime.runtimeError).toBeTruthy();
      expect(result.current.pane.composerSegments).toEqual(composerSegments);
      expect(result.current.pane.composerLocalFileAttachments).toEqual(
        composerLocalFileAttachments,
      );
      if (source === "shared text") {
        act(() => result.current.pane.setComposerText(""));
        fakeApiBase.resetSession.mockResolvedValueOnce(draft);
        await act(async () => {
          await result.current.runtime.resetSession({ composerSeed: "Extension draft" });
        });
        expect(result.current.pane.composerText).toBe("Extension draft");
        unmount();
        return;
      }
      unmount();
      const saved = resolvePaneComposerDraft(paneKey, sessionId);
      expect(saved?.segments).toEqual(composerSegments);
      expect(saved?.localFilePaths).toEqual(composerLocalFileAttachments.map((item) => item.path));
    } finally {
      localStorage.clear();
    }
  },
);

test.each([
  { independentEdit: false, expected: "Extension draft" },
  { independentEdit: true, expected: "Separate work" },
])(
  "clearing an inherited draft after a page visit leaves $expected in the composer",
  async ({ independentEdit, expected }) => {
    const draft = createBaseSnapshot();
    const sessionId = "inherited-draft";
    draft.activeSession = { ...draft.activeSession!, sessionId, draft: true };
    draft.conversation = { ...draft.conversation, revision: 0, isBusy: false, messages: [] };
    writeComposerDraft(sessionId, {
      segments: [{ kind: "text", value: "Original" }],
      localFilePaths: [],
    });
    fakeApiBase.bootstrap.mockResolvedValueOnce(draft);
    const { result: host, unmount } = renderHook(() => useDesktopRuntime());
    const mount = (paneSessionId: string) =>
      renderHook(() =>
        useComposerDraftState({
          runtime: host.current,
          pendingQuestions: null,
          paneSessionId,
          subscribeComposerDraft: true,
        }),
      );
    try {
      await waitFor(() => expect(host.current.snapshot).toBe(draft));
      const other = mount("other-draft");
      expect(other.result.current.composerText).toBe("");
      other.unmount();
      const pane = mount(sessionId);
      expect(pane.result.current.composerText).toBe("Original");
      if (independentEdit) act(() => host.current.setComposerFromPlain("Separate work"));
      act(() => pane.result.current.setComposerText("Revised"));
      pane.unmount();
      const restored = mount(sessionId);
      expect(restored.result.current.composerText).toBe("Revised");
      act(() => restored.result.current.setComposerText(""));
      restored.unmount();

      fakeApiBase.resetSession.mockResolvedValueOnce(draft);
      await act(async () => {
        await host.current.resetSession({ composerSeed: "Extension draft" });
      });
      const reopened = mount(sessionId);
      expect(reopened.result.current.composerText).toBe(expected);
      reopened.unmount();
    } finally {
      unmount();
      localStorage.clear();
    }
  },
);

test("ThreadSidebar and WorkspaceToolsDock do not re-render during 30Hz streaming or composer typing", async () => {
  let appRenders = 0;
  let sidebarRenders = 0;
  let dockRenders = 0;
  let composerSubscriberRenders = 0;
  const observedSettingsRefs = new Set<object>();

  const ThreadSidebarSpy = memo(function ThreadSidebarSpy(_props: {
    sessions: SessionListItem[];
    activeSessionId: string | null;
    userHomeDirectory: string | null;
    onNewThread: () => void;
    onNewThreadInWorkspace: (root: string) => void;
    onSelectSession: (id: string) => void;
    onDeleteSession: (id: string) => Promise<void>;
    onRenameSession: (id: string, name: string) => Promise<void>;
    onTogglePinSession: (id: string, pinned: boolean) => Promise<void>;
    onRemoveWorkspace: (path: string) => Promise<void>;
    extensionSettingsItems: ReadonlyArray<{ id: string; label: string }>;
  }) {
    sidebarRenders += 1;
    return <div data-testid="sidebar-spy" />;
  });

  const WorkspaceToolsDockSpy = memo(function WorkspaceToolsDockSpy(_props: {
    workspaceRoot: string;
    sessionKey: string;
    extensionsList: DesktopSnapshot["extensionsList"];
    gitSnapshot: DesktopSnapshot["git"] | undefined;
    onBrowserElementPicked: (attachment: never) => void | Promise<void>;
    onWorkspaceFileAddToThread: (relativePath: string, sourceTabId?: string) => void;
    readGitWorkingTree: () => Promise<unknown>;
  }) {
    dockRenders += 1;
    return <div data-testid="dock-spy" />;
  });

  const ComposerDraftSubscriber = memo(function ComposerDraftSubscriber({
    store,
  }: {
    store: DesktopRuntime["composerDraftStore"];
  }) {
    composerSubscriberRenders += 1;
    const segments = useComposerDraftSegments(store, true);
    return <div data-testid="composer-count">{segments.length}</div>;
  });

  let typeSegments: ((text: string) => void) | null = null;
  const noopGetFocused = () => null;

  function RootHarness() {
    appRenders += 1;
    const runtime = useDesktopRuntime();
    const snapshot = runtime.snapshot;
    observedSettingsRefs.add(runtime.settings);

    const surfaceNav = useAppSurfaceNavigation({
      runtime,
      snapshot,
      sessionMessages: snapshot?.conversation.messages ?? EMPTY_MESSAGES,
      subagentViewActive: false,
      compactionDemoActive: false,
      longConversationListDemoActive: false,
      approvalPreviewDemoActive: false,
      toolCardPreviewDemoActive: false,
    });

    const handleSelectSession = useCallback(
      (id: string) => surfaceNav.beginSessionNavigation(id),
      [surfaceNav.beginSessionNavigation],
    );

    const composerInsert = useFocusedPaneComposerInsertCallbacks(noopGetFocused, {
      handleBrowserElementPicked: () => {},
      handlePrDiffAddToThread: () => {},
      handleGitCommitAddToThread: () => {},
      handleTerminalAddToThread: () => {},
      handleFileSnippetAddToThread: () => {},
      handleWorkspaceFileAddToThread: () => {},
      handleMessageQuoteAddToThread: () => {},
    });

    useEffect(() => {
      typeSegments = (text: string) => runtime.setComposerFromPlain(text);
    }, [runtime.setComposerFromPlain]);

    return (
      <div>
        <ThreadSidebarSpy
          sessions={runtime.sessions}
          activeSessionId={snapshot?.activeSession?.sessionId ?? null}
          userHomeDirectory={snapshot?.userHomeDirectory ?? null}
          onNewThread={surfaceNav.handleNewThread}
          onNewThreadInWorkspace={surfaceNav.handleNewThreadInWorkspace}
          onSelectSession={handleSelectSession}
          onDeleteSession={runtime.deleteSession}
          onRenameSession={runtime.renameSession}
          onTogglePinSession={runtime.setSessionPinned}
          onRemoveWorkspace={runtime.removeWorkspace}
          extensionSettingsItems={surfaceNav.extensionSettingsItems}
        />
        <WorkspaceToolsDockSpy
          workspaceRoot={snapshot?.workspaceRoot ?? ""}
          sessionKey={snapshot?.activeSession?.sessionId ?? ""}
          extensionsList={snapshot?.extensionsList ?? EMPTY_EXTENSIONS}
          gitSnapshot={snapshot?.git}
          onBrowserElementPicked={composerInsert.handleBrowserElementPicked}
          onWorkspaceFileAddToThread={composerInsert.handleWorkspaceFileAddToThread}
          readGitWorkingTree={runtime.readGitWorkingTree}
        />
        <ComposerDraftSubscriber store={runtime.composerDraftStore} />
        <div data-testid="tail-content">
          {snapshot?.conversation.messages.at(-1)?.content ?? ""}
        </div>
        <div data-testid="sessions-ready">
          {runtime.sessions.length}:{runtime.busyAction}
        </div>
      </div>
    );
  }

  const { unmount, getByTestId } = render(<RootHarness />);
  await waitFor(() => expect(liveListeners.size).toBe(1), { timeout: 5000 });
  await waitFor(() => expect(getByTestId("tail-content").textContent).toBe("initial"), {
    timeout: 5000,
  });
  await waitFor(() => expect(getByTestId("sessions-ready").textContent).toBe("1:"), {
    timeout: 5000,
  });

  const baseSidebar = sidebarRenders;
  const baseDock = dockRenders;
  const settingsRefCountBeforeStream = observedSettingsRefs.size;

  for (let i = 1; i <= 20; i += 1) {
    const delta: DesktopLiveUpdate = {
      kind: "conversation-delta",
      sessionId: "sess-1",
      baseRevision: i,
      revision: i + 1,
      conversationHead: {
        isBusy: true,
        approvalLevel: "default",
        pendingImagePaths: [],
        pendingMcpResources: [],
      },
      fromIndex: 1,
      tailMessages: [],
      tailAppend: {
        index: 1,
        messageId: 2,
        contentDelta: ` tok_${i}`,
      },
      totalCount: 2,
    };
    await act(async () => {
      for (const listener of liveListeners) {
        listener(delta);
      }
    });
  }

  expect(getByTestId("tail-content").textContent).toContain("tok_20");
  expect(sidebarRenders - baseSidebar).toBe(0);
  expect(dockRenders - baseDock).toBe(0);
  expect(observedSettingsRefs.size).toBe(settingsRefCountBeforeStream);

  const preTypeApp = appRenders;
  const preTypeSidebar = sidebarRenders;
  const preTypeDock = dockRenders;
  const preTypeComposer = composerSubscriberRenders;

  for (let i = 1; i <= 20; i += 1) {
    await act(async () => {
      typeSegments?.("hello world ".slice(0, (i % 11) + 1) + i);
    });
  }

  expect(composerSubscriberRenders - preTypeComposer).toBe(20);
  expect(appRenders - preTypeApp).toBe(0);
  expect(sidebarRenders - preTypeSidebar).toBe(0);
  expect(dockRenders - preTypeDock).toBe(0);

  unmount();
});
