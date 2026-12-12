/** @vitest-environment jsdom */

import "./setup";

import { act, render, renderHook, waitFor } from "@testing-library/react";
import { memo, useCallback, useEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useComposerDraftSegments } from "@/hooks/composer-draft-store";
import { useAppSurfaceNavigation } from "@/hooks/useAppSurfaceNavigation";
import { useDesktopRuntime, type DesktopRuntime } from "@/hooks/useDesktopRuntime";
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
      agentMode: "agent",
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
    plan: { path: "", exists: false },
    mcpStatus: { connectedCount: 0, totalCount: 0, servers: [] },
    mcpServers: [],
    hooksList: [],
    lsp: { userEnabled: true, servers: [] },
    codeCompletion: { userEnabled: true },
    attribution: { commitEnabled: true, prEnabled: true },
    webToolExposure: { providerToolsEnabled: true, webFetchEnabled: true },
    conversation: {
      revision: 1,
      isBusy: true,
      loopEnabled: false,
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
    automationsList: [],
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
  listAutomations: vi.fn(async () => []),
  listTaskMenuItems: vi.fn(async () => []),
  consumeFolderOpenTaskTriggers: vi.fn(async () => []),
  subscribeDreamUpdates: vi.fn((cb: (update: DesktopLiveUpdate) => void) => {
    liveListeners.add(cb);
    return () => {
      liveListeners.delete(cb);
    };
  }),
  subscribeAutomationsUpdates: vi.fn(() => () => {}),
  subscribeTasksUpdates: vi.fn(() => () => {}),
  subscribeWorkspaceToolTabsUpdates: vi.fn(() => () => {}),
  subscribeExtensionTabEvents: vi.fn(() => () => {}),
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
const EMPTY_PLAN: DesktopSnapshot["plan"] = { path: "", exists: false };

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
    plan: DesktopSnapshot["plan"];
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
  const noopT = ((k: string) => k) as unknown as import("i18next").TFunction;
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
      newThreadBusy: runtime.busyAction === "reset",
      t: noopT,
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
          plan={snapshot?.plan ?? EMPTY_PLAN}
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

  // Reset baselines after initial bootstrap settles
  const baseSidebar = sidebarRenders;
  const baseDock = dockRenders;
  const settingsRefCountBeforeStream = observedSettingsRefs.size;

  // 1. Simulate 20 30Hz streaming ticks via append-only conversation-delta
  for (let i = 1; i <= 20; i += 1) {
    const delta: DesktopLiveUpdate = {
      kind: "conversation-delta",
      sessionId: "sess-1",
      baseRevision: i,
      revision: i + 1,
      conversationHead: {
        isBusy: true,
        loopEnabled: false,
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
  // Neither ThreadSidebar nor WorkspaceToolsDock may re-render on streaming deltas!
  expect(sidebarRenders - baseSidebar).toBe(0);
  expect(dockRenders - baseDock).toBe(0);
  // settings object identity stays stable across all 20 streaming ticks!
  expect(observedSettingsRefs.size).toBe(settingsRefCountBeforeStream);

  // 2. Simulate 20 composer keystrokes
  const preTypeApp = appRenders;
  const preTypeSidebar = sidebarRenders;
  const preTypeDock = dockRenders;
  const preTypeComposer = composerSubscriberRenders;

  for (let i = 1; i <= 20; i += 1) {
    await act(async () => {
      typeSegments?.("hello world ".slice(0, (i % 11) + 1) + i);
    });
  }

  // Composer subscriber updated 20 times, while Root App, ThreadSidebar, and WorkspaceToolsDock rendered 0 times!
  expect(composerSubscriberRenders - preTypeComposer).toBe(20);
  expect(appRenders - preTypeApp).toBe(0);
  expect(sidebarRenders - preTypeSidebar).toBe(0);
  expect(dockRenders - preTypeDock).toBe(0);

  unmount();
});
