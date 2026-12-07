/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/components/workspace-files-tab", () => ({
  WorkspaceFilesTab: () => <div data-testid="files-tab-body" />,
}));
vi.mock("@/components/workspace-terminal-tab", () => ({
  WorkspaceTerminalTab: () => <div data-testid="terminal-tab-body" />,
}));
vi.mock("@/components/workspace-task-terminal-tab", () => ({
  WorkspaceTaskTerminalTab: () => <div data-testid="task-tab-body" />,
}));
vi.mock("@/components/workspace-git-tab", () => ({
  WorkspaceGitTab: () => <div data-testid="git-tab-body" />,
}));
vi.mock("@/components/extension-tab-host", () => ({
  ExtensionTabHost: () => <div data-testid="extension-tab-body" />,
}));
vi.mock("@/contexts/composer-chip-navigate-context", () => ({
  ComposerChipNavigateProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import {
  ComposerRichInput,
  emptySegments,
  type ComposerRichInputHandle,
  type ModelPickerModelProfile,
  type RichSegment,
} from "@spiritagent/ui/composer";

import { ComposerDock } from "@/components/conversation/composer-dock";
import type { ComposerDockSectionProps } from "@/components/conversation/conversation-view";
import { DesktopLayoutChromeBar } from "@/components/layout/desktop-layout-chrome-bar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkspaceToolsDock } from "@/components/workspace-tools-panel";
import {
  FocusedPaneComposerProvider,
  useFocusedPaneComposerStore,
  type FocusedPaneComposerBinding,
} from "@/contexts/focused-pane-composer-context";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import {
  WorkspaceToolsChromeProvider,
  useWorkspaceToolsChromeActions,
} from "@/contexts/workspace-tools-chrome-context";
import type { QuestionDraft, useDesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import type { WorkspaceToolTab } from "@/lib/workspace-tool-tabs";
import type {
  DesktopSnapshot,
  PendingQuestionsSnapshot,
  PendingToolApprovalSnapshot,
} from "@/types";
import { UiTestProviders } from "./ui-test-providers";

type DesktopRuntime = ReturnType<typeof useDesktopRuntime>;
type WorkspaceToolsController = ReturnType<typeof useWorkspaceToolsController>;

const modelAlpha: ModelPickerModelProfile = {
  name: "Model Alpha",
  providerId: "test-provider",
  ref: { providerId: "test-provider", name: "Model Alpha" },
};

const modelBeta: ModelPickerModelProfile = {
  name: "Model Beta",
  providerId: "test-provider",
  ref: { providerId: "test-provider", name: "Model Beta" },
};

const noopListExplorerChildren = vi.fn(async () => ({ entries: [] }));
const noopReadTextFile = vi.fn(async () => ({ content: "", sizeBytes: 0 }));
const noopWriteTextFile = vi.fn(async () => {});
const noopReadGitWorkingTree = vi.fn(async () => ({
  branch: "main",
  staged: [],
  unstaged: [],
  untracked: [],
  conflicted: [],
  truncated: false,
}));
const noopReadGitHistory = vi.fn(async () => ({ commits: [], hasMore: false }));
const noopReadGitCommitMessage = vi.fn(async () => ({ subject: "", body: "" }));
const noopSubmitGitChip = vi.fn(async () => true);

function StaticBindingPublisher({ binding }: { binding: FocusedPaneComposerBinding }) {
  const store = useFocusedPaneComposerStore();
  useLayoutEffect(() => {
    store?.publishFocusedBinding(binding);
  }, [binding, store]);
  return null;
}

function ChromeControls({
  initialOpen = true,
  initialFullScreen = false,
}: {
  initialOpen?: boolean;
  initialFullScreen?: boolean;
}) {
  const { setOpen, enterFullScreen, toggleFullScreen } = useWorkspaceToolsChromeActions();
  useEffect(() => {
    if (initialFullScreen) {
      enterFullScreen();
    } else if (initialOpen) {
      setOpen(true);
    }
  }, [enterFullScreen, initialFullScreen, initialOpen, setOpen]);

  return (
    <button type="button" data-testid="toggle-fullscreen" onClick={toggleFullScreen}>
      Toggle Fullscreen
    </button>
  );
}

function FocusedPanePublisher({
  segments,
  onSegmentsChange,
  activeModel,
  onModelSelect,
  onSubmit,
  onOpenGitTab,
  withChanges = true,
  withTodos = true,
}: {
  segments: RichSegment[];
  onSegmentsChange: (next: RichSegment[]) => void;
  activeModel: ModelPickerModelProfile["ref"];
  onModelSelect: (ref: ModelPickerModelProfile["ref"]) => void;
  onSubmit: () => void;
  onOpenGitTab: () => void;
  withChanges?: boolean;
  withTodos?: boolean;
}) {
  const store = useFocusedPaneComposerStore();
  const richInputRef = useRef<ComposerRichInputHandle | null>(null);

  useLayoutEffect(() => {
    if (!store) {
      return;
    }
    const runtime = {
      hostKind: "electron",
      pickerModels: [modelAlpha, modelBeta],
      pickerCatalogHints: [],
      pickerProviders: [{ id: "test-provider", name: "Test Provider" }],
      pickerProviderCatalog: [],
      settings: {
        activeModel,
        agentMode: "agent",
      },
      agentModeChipDismissed: false,
      setAgentModeChipDismissed: () => {},
      setActiveModel: onModelSelect,
      setModelEffort: async () => true,
      setModelMode: async () => true,
      setModelThinkingEnabled: async () => true,
      setModelServiceTier: async () => true,
      setLoopEnabled: async () => {},
      abortConversation: async () => {},
    } as unknown as DesktopRuntime;

    const snapshot = {
      workspaceRoot: "/workspace",
      activeSession: { sessionId: "session-1", readOnly: false },
      config: { activeModel },
      git: {
        isRepository: true,
        hasChanges: withChanges,
        workingTreeLineDelta: withChanges ? { added: 14, removed: 3 } : undefined,
      },
      conversation: {
        messages: [{ id: 1, role: "user", text: "Hello" }],
        isBusy: false,
        loopEnabled: false,
        todos: withTodos
          ? {
              items: [
                { title: "Inspect right panel layout", status: "completed" as const },
                { title: "Verify docked TODOs", status: "in_progress" as const },
              ],
            }
          : undefined,
      },
    } as unknown as DesktopSnapshot;

    const composerDock = {
      composerDockRef: () => {},
      doodleText: "",
      showWorkspaceBindingControls: false,
      composerSegments: segments,
      onComposerSegmentsChange: onSegmentsChange,
      composerLocalFileAttachments: [],
      onComposerLocalFileAttachmentsChange: () => {},
      commitBusy: false,
      rewindWarnings: [],
      showPendingApprovalInComposer: false,
      pendingApproval: null,
      showPendingQuestionsInComposer: false,
      pendingQuestions: null,
      fileReferenceSelectedIndex: -1,
      onFileReferenceSelectedIndexChange: () => {},
      fileReferenceMenuView: "root",
      atReferenceMenuItems: [],
      onApplyFileReferenceSuggestion: () => {},
      onApplySessionReferenceSuggestion: () => {},
      onOpenAtReferenceSessions: () => {},
      onBackAtReferenceMenu: () => {},
      onDismissFileReferenceSuggestions: () => {},
      activeFileReferenceQuery: undefined,
      slashQuery: undefined,
      slashSuggestions: [],
      slashSelectedIndex: -1,
      onSlashSelectedIndexChange: () => {},
      onApplySlashSuggestionItem: () => {},
      onDismissSlashSuggestions: () => {},
      composerCursorCodeUnits: 0,
      composerPlaceholder: "Ask anything",
      composerCanSend: segments.some((seg) => seg.kind === "text" && seg.value.trim().length > 0),
      composerHasPayload: segments.some(
        (seg) => seg.kind === "text" && seg.value.trim().length > 0,
      ),
      composerBusy: false,
      conversationInterruptible: false,
      composerBrowserElementAttachments: [],
      onComposerBrowserElementAttachmentsChange: () => {},
      onSubmitComposerMessage: onSubmit,
      onComposerAgentModeChange: () => {},
      composerRichInputRef: richInputRef,
      onMessageQuoteAddToThread: () => {},
      onComposerKeyDown: () => {},
      onComposerCursorCodeUnitsChange: () => {},
      onInsertFileReferenceTrigger: () => {},
      onPickLocalFileFromPalette: () => {},
      onInsertSkillTriggerFromPalette: () => {},
      onRemoveLocalFileAttachment: () => {},
      onComposerPaste: () => {},
      onComposerDragOver: () => {},
      onComposerDrop: () => {},
      onOpenGitTab,
    } as unknown as ComposerDockSectionProps;

    store.publishFocusedBinding({
      paneId: "pane-1",
      sessionId: "session-1",
      snapshot,
      baseSnapshot: snapshot,
      runtime,
      workspaceTools: {} as WorkspaceToolsController,
      activeSessionReadOnly: false,
      composerDock,
    });
  }, [
    activeModel,
    onModelSelect,
    onOpenGitTab,
    onSegmentsChange,
    onSubmit,
    segments,
    store,
    withChanges,
    withTodos,
  ]);

  return null;
}

function Harness({
  initialTabs,
  initialActiveTabId,
  initialFullScreen = false,
  useTranslucency = false,
  initialSegments = emptySegments(),
  onSubmit = () => {},
  onModelSelect = () => {},
  onOpenGitTab = () => {},
  withChanges = true,
  withTodos = true,
}: {
  initialTabs: WorkspaceToolTab[];
  initialActiveTabId: string;
  initialFullScreen?: boolean;
  useTranslucency?: boolean;
  initialSegments?: RichSegment[];
  onSubmit?: () => void;
  onModelSelect?: (ref: ModelPickerModelProfile["ref"]) => void;
  onOpenGitTab?: () => void;
  withChanges?: boolean;
  withTodos?: boolean;
}) {
  const [tabs, setTabs] = useState<WorkspaceToolTab[]>(initialTabs);
  const [activeTabId, setActiveTabId] = useState(initialActiveTabId);
  const [segments, setSegments] = useState<RichSegment[]>(initialSegments);
  const [activeModel, setActiveModel] = useState(modelAlpha.ref);

  return (
    <TooltipProvider>
      <UiTestProviders>
        <ThreadSidebarChromeProvider>
          <WorkspaceToolsChromeProvider>
            <FocusedPaneComposerProvider>
              <ChromeControls initialFullScreen={initialFullScreen} />
              <button
                type="button"
                data-testid="set-multiline-draft"
                onClick={() => setSegments([{ kind: "text", value: "first line\nsecond line" }])}
              >
                Set Multiline
              </button>
              <button
                type="button"
                data-testid="clear-draft"
                onClick={() => setSegments(emptySegments())}
              >
                Clear Draft
              </button>
              <FocusedPanePublisher
                segments={segments}
                onSegmentsChange={setSegments}
                activeModel={activeModel}
                onModelSelect={(ref) => {
                  setActiveModel(ref);
                  onModelSelect(ref);
                }}
                onSubmit={onSubmit}
                onOpenGitTab={onOpenGitTab}
                withChanges={withChanges}
                withTodos={withTodos}
              />
              <WorkspaceToolsDock
                useTranslucency={useTranslucency}
                workspaceRoot="/workspace"
                sessionKey="session-1"
                listExplorerChildren={noopListExplorerChildren}
                readWorkspaceTextFile={noopReadTextFile}
                writeWorkspaceTextFile={noopWriteTextFile}
                readHostTextFile={noopReadTextFile}
                writeHostTextFile={noopWriteTextFile}
                plan={{ path: "", exists: false }}
                tabs={tabs}
                activeTabId={activeTabId}
                onTabsChange={setTabs}
                onActiveTabIdChange={setActiveTabId}
                widthRatio={0.4}
                onWidthRatioChange={() => {}}
                readGitWorkingTree={noopReadGitWorkingTree}
                readGitHistory={noopReadGitHistory}
                readGitCommitMessage={noopReadGitCommitMessage}
                submitGitChip={noopSubmitGitChip}
              />
            </FocusedPaneComposerProvider>
          </WorkspaceToolsChromeProvider>
        </ThreadSidebarChromeProvider>
      </UiTestProviders>
    </TooltipProvider>
  );
}

const filesTab: WorkspaceToolTab = {
  id: "files-1",
  kind: "built-in",
  builtInKind: "files",
};

describe("WorkspaceToolsFloatingComposer", () => {
  const originalGetBoundingClientRect = Range.prototype.getBoundingClientRect;

  beforeEach(() => {
    window.localStorage.clear();
    Range.prototype.getBoundingClientRect = () =>
      ({
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        width: 0,
        height: 0,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect;
  });

  afterEach(() => {
    Range.prototype.getBoundingClientRect = originalGetBoundingClientRect;
  });

  test("stays hidden in docked mode, appears in fullscreen with a content tab, and hides when exiting fullscreen", () => {
    const { container } = render(
      <Harness initialTabs={[filesTab]} initialActiveTabId={filesTab.id} />,
    );

    const floating = container.querySelector(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    );
    expect(floating).toBeTruthy();
    expect(floating?.getAttribute("data-visible")).toBe("false");
    expect(floating?.getAttribute("aria-hidden")).toBe("true");

    fireEvent.click(screen.getByTestId("toggle-fullscreen"));
    expect(floating?.getAttribute("data-visible")).toBe("true");
    expect(floating?.getAttribute("aria-hidden")).toBe("false");

    fireEvent.click(screen.getByTestId("toggle-fullscreen"));
    expect(floating?.getAttribute("data-visible")).toBe("false");
  });

  test("stays hidden on the empty tab onboarding page even in fullscreen", () => {
    const { container } = render(
      <Harness initialTabs={[]} initialActiveTabId="" initialFullScreen />,
    );

    expect(container.querySelector('[data-spirit-surface="workspace-tools-empty"]')).toBeTruthy();
    const floating = container.querySelector(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    );
    expect(floating?.getAttribute("data-visible")).toBe("false");

    // Opening a tab from the empty state immediately reveals the floating composer.
    const filesLauncher = container.querySelector(
      '[data-workspace-empty-open-tab="files"]',
    ) as HTMLButtonElement;
    fireEvent.click(filesLauncher);
    expect(floating?.getAttribute("data-visible")).toBe("true");
  });

  test("switches instantly between single-line pill and multiline rounded-2xl, docks TODOs, keeps Changes, and omits approval controls", async () => {
    const onSubmit = vi.fn();
    const onOpenGitTab = vi.fn();
    const { container } = render(
      <Harness
        initialTabs={[filesTab]}
        initialActiveTabId={filesTab.id}
        initialFullScreen
        initialSegments={[{ kind: "text", value: "single line prompt" }]}
        onSubmit={onSubmit}
        onOpenGitTab={onOpenGitTab}
      />,
    );

    const surface = container.querySelector('[data-spirit-surface="composer-surface"]');
    expect(surface?.getAttribute("data-composer-shape")).toBe("pill");
    expect(surface?.className).toContain("rounded-[20px]");
    expect(surface?.className).toContain("backdrop-blur-xl");

    // Approval selector is omitted; model picker and send button are present.
    expect(container.querySelector('[data-spirit-surface="approval-level-menu"]')).toBeNull();
    expect(container.querySelector("[data-model-picker-root]")).toBeTruthy();

    // Changes pill sits above and triggers onOpenGitTab.
    const changesButton = container.querySelector(
      '[data-spirit-surface="composer-changes-card"]',
    ) as HTMLButtonElement;
    expect(changesButton).toBeTruthy();
    expect(changesButton.className).toContain("backdrop-blur-xl");
    fireEvent.click(changesButton);
    expect(onOpenGitTab).toHaveBeenCalledTimes(1);

    // TODOs card docks flush above the pill using pill shoulder inset (mx-5).
    const todoDock = container.querySelector('[data-spirit-layout="floating-composer-todo-dock"]');
    expect(todoDock?.className).toContain("mx-5");
    const todoCard = container.querySelector('[data-spirit-surface="composer-todo-card"]');
    expect(todoCard?.className).toContain("backdrop-blur-xl");

    // Submitting sends to the active thread handler.
    const sendButton = screen.getByRole("button", { name: "Send" });
    fireEvent.click(sendButton);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    // Switching to >1 line snaps to multiline rounded-2xl and updates docked TODO inset to mx-4.
    await act(async () => {
      fireEvent.click(screen.getByTestId("set-multiline-draft"));
      await Promise.resolve();
    });
    expect(surface?.getAttribute("data-composer-shape")).toBe("multiline");
    expect(surface?.className).toContain("rounded-2xl");
    expect(todoDock?.className).toContain("mx-4");

    // Clearing text snaps back to single-line pill and mx-5 TODO inset.
    await act(async () => {
      fireEvent.click(screen.getByTestId("clear-draft"));
      await Promise.resolve();
    });
    expect(surface?.getAttribute("data-composer-shape")).toBe("pill");
    expect(surface?.className).toContain("rounded-[20px]");
    expect(todoDock?.className).toContain("mx-5");
  });

  test("switches active model from the floating pill model picker and syncs with the shared thread state", async () => {
    const onModelSelect = vi.fn();
    render(
      <Harness
        initialTabs={[filesTab]}
        initialActiveTabId={filesTab.id}
        initialFullScreen
        onModelSelect={onModelSelect}
      />,
    );

    const modelTrigger = screen.getByRole("button", { name: /select model/i });
    expect(modelTrigger.textContent).toContain("Model Alpha");
    await act(async () => {
      fireEvent.pointerDown(modelTrigger, { button: 0, ctrlKey: false });
      fireEvent.click(modelTrigger);
      await Promise.resolve();
    });

    const betaOption = await screen.findByText("Model Beta");
    await act(async () => {
      fireEvent.click(betaOption);
      await Promise.resolve();
    });

    expect(onModelSelect).toHaveBeenCalledWith(modelBeta.ref);
    expect(screen.getByRole("button", { name: /select model/i }).textContent).toContain(
      "Model Beta",
    );
  });

  test("preserves frosted backdrop blur even when All-mode translucency is enabled", () => {
    const { container } = render(
      <Harness
        initialTabs={[filesTab]}
        initialActiveTabId={filesTab.id}
        initialFullScreen
        useTranslucency
      />,
    );

    const surface = container.querySelector('[data-spirit-surface="composer-surface"]');
    const changes = container.querySelector('[data-spirit-surface="composer-changes-card"]');
    const todo = container.querySelector('[data-spirit-surface="composer-todo-card"]');

    expect(surface?.className).toContain("backdrop-blur-xl");
    expect(surface?.className).toContain("bg-background/");
    expect(changes?.className).toContain("backdrop-blur-xl");
    expect(todo?.className).toContain("backdrop-blur-xl");
  });

  test("keeps focus and DOM selection on the active floating Composer across consecutive typing and IME commits while a hidden Composer shares segments", async () => {
    const hiddenOnSelectionChange = vi.fn();
    let floatingHandle: ComposerRichInputHandle | null = null;

    function DualComposerSyncHarness() {
      const [segments, setSegments] = useState<RichSegment[]>(() => emptySegments());
      const floatingRef = useRef<ComposerRichInputHandle | null>(null);
      const hiddenRef = useRef<ComposerRichInputHandle | null>(null);

      useEffect(() => {
        floatingHandle = floatingRef.current;
      });

      return (
        <TooltipProvider>
          <UiTestProviders>
            <div data-testid="hidden-conversation-host" inert>
              <ComposerRichInput
                ref={hiddenRef}
                segments={segments}
                onSegmentsChange={setSegments}
                onElementAttachmentsChange={() => {}}
                onSelectionChange={hiddenOnSelectionChange}
                placeholder="Hidden conversation"
              />
            </div>
            <div data-testid="floating-composer-host">
              <ComposerRichInput
                ref={floatingRef}
                segments={segments}
                onSegmentsChange={setSegments}
                onElementAttachmentsChange={() => {}}
                placeholder="Floating composer"
              />
            </div>
          </UiTestProviders>
        </TooltipProvider>
      );
    }

    const { getByTestId } = render(<DualComposerSyncHarness />);
    await act(async () => {
      await Promise.resolve();
    });

    const hiddenEditable = getByTestId("hidden-conversation-host").querySelector(
      '[contenteditable="true"]',
    ) as HTMLElement;
    const floatingEditable = getByTestId("floating-composer-host").querySelector(
      '[contenteditable="true"]',
    ) as HTMLElement;
    expect(hiddenEditable).toBeTruthy();
    expect(floatingEditable).toBeTruthy();

    await act(async () => {
      floatingEditable.focus();
      floatingHandle?.focusAtEnd();
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(floatingEditable);

    const selection = window.getSelection();
    const setBaseAndExtentSpy =
      selection && typeof selection.setBaseAndExtent === "function"
        ? vi.spyOn(selection, "setBaseAndExtent")
        : null;
    const addRangeSpy =
      selection && typeof selection.addRange === "function"
        ? vi.spyOn(selection, "addRange")
        : null;

    try {
      hiddenOnSelectionChange.mockClear();

      for (const ch of ["1", "2", "3"]) {
        await act(async () => {
          floatingHandle?.insertPlainTextAtCaret(ch);
          await Promise.resolve();
        });
        expect(document.activeElement).toBe(floatingEditable);
        expect(hiddenEditable.contains(window.getSelection()?.anchorNode ?? null)).toBe(false);
      }

      // Simulate an IME composition lifecycle in the floating composer.
      await act(async () => {
        fireEvent.compositionStart(floatingEditable);
        floatingHandle?.insertPlainTextAtCaret("你好");
        fireEvent.compositionEnd(floatingEditable);
        await Promise.resolve();
      });

      expect(document.activeElement).toBe(floatingEditable);
      expect(hiddenEditable.contains(window.getSelection()?.anchorNode ?? null)).toBe(false);
      expect(floatingEditable.textContent).toBe("123你好");
      expect(hiddenEditable.textContent).toBe("123你好");
      expect(hiddenOnSelectionChange).not.toHaveBeenCalled();

      if (setBaseAndExtentSpy) {
        for (const call of setBaseAndExtentSpy.mock.calls) {
          const anchorNode = call[0] as Node | null;
          expect(hiddenEditable.contains(anchorNode)).toBe(false);
        }
      }
      if (addRangeSpy) {
        for (const call of addRangeSpy.mock.calls) {
          const range = call[0] as Range | undefined;
          expect(hiddenEditable.contains(range?.startContainer ?? null)).toBe(false);
        }
      }
    } finally {
      setBaseAndExtentSpy?.mockRestore();
      addRangeSpy?.mockRestore();
    }
  });

  test("marks hidden DesktopLayoutChromeBar breadcrumb and trailing actions inert in fullscreen while preserving pinned sidebar controls", () => {
    const { container } = render(
      <TooltipProvider>
        <UiTestProviders>
          <ThreadSidebarChromeProvider>
            <WorkspaceToolsChromeProvider>
              <ChromeControls />
              <DesktopLayoutChromeBar
                useTranslucency={false}
                showThreadSidebarToggle
                showWorkspaceToggle
                showSplitMenu
                sessionTitle="Active Thread"
                onNewThread={() => {}}
              />
            </WorkspaceToolsChromeProvider>
          </ThreadSidebarChromeProvider>
        </UiTestProviders>
      </TooltipProvider>,
    );

    const breadcrumbText = screen.getByText("Active Thread");
    const paneMenuButton = container.querySelector(
      'button[aria-label*="Pane"], button[aria-label*="pane"], button[aria-label*="menu"], button[aria-label*="Menu"]',
    );
    expect(breadcrumbText.closest("[inert]")).toBeNull();
    expect(paneMenuButton?.closest("[inert]")).toBeNull();

    // Enter fullscreen: covered breadcrumb and trailing controls become inert; pinned sidebar toggle stays reachable.
    fireEvent.click(screen.getByTestId("toggle-fullscreen"));
    expect(breadcrumbText.closest("[inert]")).toBeTruthy();
    expect(paneMenuButton?.closest("[inert]")).toBeTruthy();
    const pinnedSidebarWrapper = container.querySelector(
      "[data-workspace-tools-pinned-sidebar-toggle], [data-darwin-pinned-sidebar-toggle]",
    );
    expect(pinnedSidebarWrapper).toBeTruthy();
    expect(pinnedSidebarWrapper?.closest("[inert]")).toBeNull();

    // Exit fullscreen: breadcrumb and trailing controls become focusable again.
    fireEvent.click(screen.getByTestId("toggle-fullscreen"));
    expect(breadcrumbText.closest("[inert]")).toBeNull();
    expect(paneMenuButton?.closest("[inert]")).toBeNull();
  });

  test("renders a single frosted PendingApprovalCard above the floating Composer without duplicating hidden ComposerDock or double-triggering", () => {
    const submitApproval = vi.fn(async () => {});
    const pendingApproval: PendingToolApprovalSnapshot = {
      requestId: "req-approve-1",
      toolName: "run_shell_command",
      prompt: "Execute workspace check",
      shellCommand: "pnpm test",
      rememberTarget: { kind: "command", value: "pnpm test" },
    } as unknown as PendingToolApprovalSnapshot;

    function ApprovalSyncHarness() {
      const [tabs, setTabs] = useState<WorkspaceToolTab[]>([filesTab]);
      const [activeTabId, setActiveTabId] = useState(filesTab.id);
      const [guidance, setGuidance] = useState("");
      const richInputRef = useRef<ComposerRichInputHandle | null>(null);

      const runtime = {
        hostKind: "electron",
        pickerModels: [modelAlpha],
        pickerCatalogHints: [],
        pickerProviders: [{ id: "test-provider", name: "Test Provider" }],
        pickerProviderCatalog: [],
        settings: { activeModel: modelAlpha.ref, agentMode: "agent" },
        busyAction: null,
        approvalGuidance: guidance,
        setApprovalGuidance: setGuidance,
        submitApproval,
        questionDrafts: {},
        updateQuestionDraft: () => {},
        submitQuestions: async () => {},
        skipQuestions: async () => {},
        agentModeChipDismissed: false,
        setAgentModeChipDismissed: () => {},
        setActiveModel: () => {},
        setModelEffort: async () => true,
        setModelMode: async () => true,
        setModelThinkingEnabled: async () => true,
        setModelServiceTier: async () => true,
        setLoopEnabled: async () => {},
        abortConversation: async () => {},
      } as unknown as DesktopRuntime;

      const snapshot = {
        workspaceRoot: "/workspace",
        activeSession: { sessionId: "session-1", readOnly: false },
        config: { activeModel: modelAlpha.ref },
        git: {
          isRepository: true,
          hasChanges: true,
          workingTreeLineDelta: { added: 5, removed: 1 },
        },
        conversation: {
          messages: [{ id: 1, role: "user", text: "Hello" }],
          isBusy: true,
          loopEnabled: false,
          pendingToolApproval: pendingApproval,
          todos: {
            items: [{ title: "Run tests", status: "in_progress" as const }],
          },
        },
      } as unknown as DesktopSnapshot;

      const composerDock = {
        composerDockRef: () => {},
        doodleText: "",
        showWorkspaceBindingControls: false,
        composerSegments: emptySegments(),
        onComposerSegmentsChange: () => {},
        composerLocalFileAttachments: [],
        onComposerLocalFileAttachmentsChange: () => {},
        commitBusy: false,
        rewindWarnings: [],
        showPendingApprovalInComposer: true,
        pendingApproval,
        showPendingQuestionsInComposer: false,
        pendingQuestions: null,
        fileReferenceSelectedIndex: -1,
        onFileReferenceSelectedIndexChange: () => {},
        fileReferenceMenuView: "root",
        atReferenceMenuItems: [],
        onApplyFileReferenceSuggestion: () => {},
        onApplySessionReferenceSuggestion: () => {},
        onOpenAtReferenceSessions: () => {},
        onBackAtReferenceMenu: () => {},
        onDismissFileReferenceSuggestions: () => {},
        activeFileReferenceQuery: undefined,
        slashQuery: undefined,
        slashSuggestions: [],
        slashSelectedIndex: -1,
        onSlashSelectedIndexChange: () => {},
        onApplySlashSuggestionItem: () => {},
        onDismissSlashSuggestions: () => {},
        composerCursorCodeUnits: 0,
        composerPlaceholder: "Ask anything",
        composerCanSend: false,
        composerHasPayload: false,
        composerBusy: true,
        conversationInterruptible: true,
        composerBrowserElementAttachments: [],
        onComposerBrowserElementAttachmentsChange: () => {},
        onSubmitComposerMessage: () => {},
        onComposerAgentModeChange: () => {},
        composerRichInputRef: richInputRef,
        onMessageQuoteAddToThread: () => {},
        onComposerKeyDown: () => {},
        onComposerCursorCodeUnitsChange: () => {},
        onInsertFileReferenceTrigger: () => {},
        onPickLocalFileFromPalette: () => {},
        onInsertSkillTriggerFromPalette: () => {},
        onRemoveLocalFileAttachment: () => {},
        onComposerPaste: () => {},
        onComposerDragOver: () => {},
        onComposerDrop: () => {},
        onOpenGitTab: () => {},
      } as unknown as ComposerDockSectionProps;

      const handlePaneKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
        if (event.defaultPrevented || event.key !== "Enter") {
          return;
        }
        if (
          event.target instanceof HTMLElement &&
          event.target.closest('button, a, input, textarea, select, [contenteditable="true"]')
        ) {
          return;
        }
        event.preventDefault();
        void submitApproval({ kind: "allow" }, undefined, pendingApproval.requestId);
      };

      const noopSegmentsChange = () => {};

      const binding: FocusedPaneComposerBinding = {
        paneId: "pane-1",
        sessionId: "session-1",
        snapshot,
        baseSnapshot: snapshot,
        runtime,
        workspaceTools: {} as WorkspaceToolsController,
        activeSessionReadOnly: false,
        composerDock,
        onPaneKeyDown: handlePaneKeyDown,
      };

      return (
        <TooltipProvider>
          <UiTestProviders>
            <ThreadSidebarChromeProvider>
              <WorkspaceToolsChromeProvider>
                <FocusedPaneComposerProvider>
                  <ChromeControls initialFullScreen />
                  <StaticBindingPublisher binding={binding} />
                  <div data-testid="conversation-dock-host">
                    <ComposerDock
                      isEmptySession={false}
                      doodleText=""
                      showWorkspaceBindingControls={false}
                      composerSegments={emptySegments()}
                      onComposerSegmentsChange={noopSegmentsChange}
                      composerLocalFileAttachments={[]}
                      onComposerLocalFileAttachmentsChange={() => {}}
                      snapshot={snapshot}
                      runtime={runtime}
                      commitBusy={false}
                      activeSessionReadOnly={false}
                      rewindWarnings={[]}
                      showPendingApprovalInComposer
                      pendingApproval={pendingApproval}
                      showPendingQuestionsInComposer={false}
                      pendingQuestions={null}
                      fileReferenceSelectedIndex={-1}
                      onFileReferenceSelectedIndexChange={() => {}}
                      fileReferenceMenuView="root"
                      atReferenceMenuItems={[]}
                      onApplyFileReferenceSuggestion={() => {}}
                      onApplySessionReferenceSuggestion={() => {}}
                      onOpenAtReferenceSessions={() => {}}
                      onBackAtReferenceMenu={() => {}}
                      onDismissFileReferenceSuggestions={() => {}}
                      activeFileReferenceQuery={undefined}
                      slashQuery={undefined}
                      slashSuggestions={[]}
                      slashSelectedIndex={-1}
                      onSlashSelectedIndexChange={() => {}}
                      onApplySlashSuggestionItem={() => {}}
                      onDismissSlashSuggestions={() => {}}
                      composerCursorCodeUnits={0}
                      composerPlaceholder="Ask anything"
                      composerCanSend={false}
                      composerHasPayload={false}
                      composerBusy
                      conversationInterruptible
                      continueBusy={false}
                      composerBrowserElementAttachments={[]}
                      onComposerBrowserElementAttachmentsChange={() => {}}
                      onSubmitComposerMessage={() => {}}
                      onComposerAgentModeChange={() => {}}
                      composerRichInputRef={richInputRef}
                      onComposerKeyDown={() => {}}
                      onComposerCursorCodeUnitsChange={() => {}}
                      onInsertFileReferenceTrigger={() => {}}
                      onPickLocalFileFromPalette={() => {}}
                      onInsertSkillTriggerFromPalette={() => {}}
                      onRemoveLocalFileAttachment={() => {}}
                      onComposerPaste={() => {}}
                      onComposerDragOver={() => {}}
                      onComposerDrop={() => {}}
                      useTranslucency
                      onOpenGitTab={() => {}}
                    />
                  </div>
                  <WorkspaceToolsDock
                    useTranslucency
                    workspaceRoot="/workspace"
                    sessionKey="session-1"
                    listExplorerChildren={noopListExplorerChildren}
                    readWorkspaceTextFile={noopReadTextFile}
                    writeWorkspaceTextFile={noopWriteTextFile}
                    readHostTextFile={noopReadTextFile}
                    writeHostTextFile={noopWriteTextFile}
                    plan={{ path: "", exists: false }}
                    tabs={tabs}
                    activeTabId={activeTabId}
                    onTabsChange={setTabs}
                    onActiveTabIdChange={setActiveTabId}
                    widthRatio={0.4}
                    onWidthRatioChange={() => {}}
                    readGitWorkingTree={noopReadGitWorkingTree}
                    readGitHistory={noopReadGitHistory}
                    readGitCommitMessage={noopReadGitCommitMessage}
                    submitGitChip={noopSubmitGitChip}
                  />
                </FocusedPaneComposerProvider>
              </WorkspaceToolsChromeProvider>
            </ThreadSidebarChromeProvider>
          </UiTestProviders>
        </TooltipProvider>
      );
    }

    const { container } = render(<ApprovalSyncHarness />);

    // Strictly one approval card mounted: inside the floating composer, not in hidden ComposerDock.
    const approvalCards = container.querySelectorAll(
      '[data-spirit-surface="pending-approval-card"]',
    );
    expect(approvalCards).toHaveLength(1);
    const floatingHost = container.querySelector(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    ) as HTMLElement;
    expect(floatingHost.contains(approvalCards[0]!)).toBe(true);
    expect(approvalCards[0]!.className).toContain("backdrop-blur-xl");
    expect(approvalCards[0]!.className).toContain("rounded-2xl");

    // Blocking card takes priority over Changes and TODOs in the floating stack.
    expect(floatingHost.querySelector('[data-spirit-surface="composer-changes-card"]')).toBeNull();
    expect(floatingHost.querySelector('[data-spirit-surface="composer-todo-card"]')).toBeNull();

    // Clicking Allow submits once with requestId.
    const allowBtn = screen.getByRole("button", { name: /^allow/i });
    fireEvent.click(allowBtn);
    expect(submitApproval).toHaveBeenCalledTimes(1);
    expect(submitApproval).toHaveBeenLastCalledWith({ kind: "allow" }, undefined, "req-approve-1");

    // Pressing Enter on non-interactive area of floating card triggers pane-level Allow once.
    fireEvent.keyDown(approvalCards[0]!, { key: "Enter" });
    expect(submitApproval).toHaveBeenCalledTimes(2);

    // Exiting fullscreen moves the single approval card back to ComposerDock cleanly.
    fireEvent.click(screen.getByTestId("toggle-fullscreen"));
    const afterExitCards = container.querySelectorAll(
      '[data-spirit-surface="pending-approval-card"]',
    );
    expect(afterExitCards).toHaveLength(1);
    expect(screen.getByTestId("conversation-dock-host").contains(afterExitCards[0]!)).toBe(true);
  });

  test("renders frosted PendingQuestionsCard above floating Composer and preserves step and draft across fullscreen toggle", () => {
    const submitQuestions = vi.fn(async () => {});
    const skipQuestions = vi.fn(async () => {});
    const pendingQuestions: PendingQuestionsSnapshot = {
      toolCallId: "ask-questions-tool-1",
      request: {
        questions: [
          {
            id: "q-1",
            title: "Choose deployment target",
            allowMultiple: false,
            options: [
              { id: "opt-local", label: "Local preview" },
              { id: "opt-prod", label: "Production" },
            ],
          },
          {
            id: "q-2",
            title: "Add release notes",
            allowMultiple: false,
            options: [{ id: "opt-auto", label: "Auto generate" }],
          },
        ],
      },
    } as unknown as PendingQuestionsSnapshot;

    function QuestionsSyncHarness() {
      const [tabs, setTabs] = useState<WorkspaceToolTab[]>([filesTab]);
      const [activeTabId, setActiveTabId] = useState(filesTab.id);
      const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({});
      const richInputRef = useRef<ComposerRichInputHandle | null>(null);

      const updateDraft = (
        questionId: string,
        updater: (draft: QuestionDraft) => QuestionDraft,
      ) => {
        setDrafts((prev) => ({
          ...prev,
          [questionId]: updater(prev[questionId] ?? { selectedOptionIds: [], customText: "" }),
        }));
      };

      const runtime = {
        hostKind: "electron",
        pickerModels: [modelAlpha],
        pickerCatalogHints: [],
        pickerProviders: [{ id: "test-provider", name: "Test Provider" }],
        pickerProviderCatalog: [],
        settings: { activeModel: modelAlpha.ref, agentMode: "agent" },
        busyAction: null,
        approvalGuidance: "",
        setApprovalGuidance: () => {},
        submitApproval: async () => {},
        questionDrafts: drafts,
        updateQuestionDraft: updateDraft,
        submitQuestions,
        skipQuestions,
        agentModeChipDismissed: false,
        setAgentModeChipDismissed: () => {},
        setActiveModel: () => {},
        setModelEffort: async () => true,
        setModelMode: async () => true,
        setModelThinkingEnabled: async () => true,
        setModelServiceTier: async () => true,
        setLoopEnabled: async () => {},
        abortConversation: async () => {},
      } as unknown as DesktopRuntime;

      const snapshot = {
        workspaceRoot: "/workspace",
        activeSession: { sessionId: "session-1", readOnly: false },
        config: { activeModel: modelAlpha.ref },
        git: { isRepository: true, hasChanges: false },
        conversation: {
          messages: [{ id: 1, role: "user", text: "Hello" }],
          isBusy: true,
          loopEnabled: false,
          pendingQuestions,
        },
      } as unknown as DesktopSnapshot;

      const composerDock = {
        composerDockRef: () => {},
        doodleText: "",
        showWorkspaceBindingControls: false,
        composerSegments: emptySegments(),
        onComposerSegmentsChange: () => {},
        composerLocalFileAttachments: [],
        onComposerLocalFileAttachmentsChange: () => {},
        commitBusy: false,
        rewindWarnings: [],
        showPendingApprovalInComposer: false,
        pendingApproval: null,
        showPendingQuestionsInComposer: true,
        pendingQuestions,
        fileReferenceSelectedIndex: -1,
        onFileReferenceSelectedIndexChange: () => {},
        fileReferenceMenuView: "root",
        atReferenceMenuItems: [],
        onApplyFileReferenceSuggestion: () => {},
        onApplySessionReferenceSuggestion: () => {},
        onOpenAtReferenceSessions: () => {},
        onBackAtReferenceMenu: () => {},
        onDismissFileReferenceSuggestions: () => {},
        activeFileReferenceQuery: undefined,
        slashQuery: undefined,
        slashSuggestions: [],
        slashSelectedIndex: -1,
        onSlashSelectedIndexChange: () => {},
        onApplySlashSuggestionItem: () => {},
        onDismissSlashSuggestions: () => {},
        composerCursorCodeUnits: 0,
        composerPlaceholder: "Ask anything",
        composerCanSend: false,
        composerHasPayload: false,
        composerBusy: true,
        conversationInterruptible: true,
        composerBrowserElementAttachments: [],
        onComposerBrowserElementAttachmentsChange: () => {},
        onSubmitComposerMessage: () => {},
        onComposerAgentModeChange: () => {},
        composerRichInputRef: richInputRef,
        onMessageQuoteAddToThread: () => {},
        onComposerKeyDown: () => {},
        onComposerCursorCodeUnitsChange: () => {},
        onInsertFileReferenceTrigger: () => {},
        onPickLocalFileFromPalette: () => {},
        onInsertSkillTriggerFromPalette: () => {},
        onRemoveLocalFileAttachment: () => {},
        onComposerPaste: () => {},
        onComposerDragOver: () => {},
        onComposerDrop: () => {},
        onOpenGitTab: () => {},
      } as unknown as ComposerDockSectionProps;

      const noopSegmentsChange = () => {};

      const binding: FocusedPaneComposerBinding = {
        paneId: "pane-1",
        sessionId: "session-1",
        snapshot,
        baseSnapshot: snapshot,
        runtime,
        workspaceTools: {} as WorkspaceToolsController,
        activeSessionReadOnly: false,
        composerDock,
      };

      return (
        <TooltipProvider>
          <UiTestProviders>
            <ThreadSidebarChromeProvider>
              <WorkspaceToolsChromeProvider>
                <FocusedPaneComposerProvider>
                  <ChromeControls initialFullScreen />
                  <StaticBindingPublisher binding={binding} />
                  <div data-testid="conversation-dock-host">
                    <ComposerDock
                      isEmptySession={false}
                      doodleText=""
                      showWorkspaceBindingControls={false}
                      composerSegments={emptySegments()}
                      onComposerSegmentsChange={noopSegmentsChange}
                      composerLocalFileAttachments={[]}
                      onComposerLocalFileAttachmentsChange={() => {}}
                      snapshot={snapshot}
                      runtime={runtime}
                      commitBusy={false}
                      activeSessionReadOnly={false}
                      rewindWarnings={[]}
                      showPendingApprovalInComposer={false}
                      pendingApproval={null}
                      showPendingQuestionsInComposer
                      pendingQuestions={pendingQuestions}
                      fileReferenceSelectedIndex={-1}
                      onFileReferenceSelectedIndexChange={() => {}}
                      fileReferenceMenuView="root"
                      atReferenceMenuItems={[]}
                      onApplyFileReferenceSuggestion={() => {}}
                      onApplySessionReferenceSuggestion={() => {}}
                      onOpenAtReferenceSessions={() => {}}
                      onBackAtReferenceMenu={() => {}}
                      onDismissFileReferenceSuggestions={() => {}}
                      activeFileReferenceQuery={undefined}
                      slashQuery={undefined}
                      slashSuggestions={[]}
                      slashSelectedIndex={-1}
                      onSlashSelectedIndexChange={() => {}}
                      onApplySlashSuggestionItem={() => {}}
                      onDismissSlashSuggestions={() => {}}
                      composerCursorCodeUnits={0}
                      composerPlaceholder="Ask anything"
                      composerCanSend={false}
                      composerHasPayload={false}
                      composerBusy
                      conversationInterruptible
                      continueBusy={false}
                      composerBrowserElementAttachments={[]}
                      onComposerBrowserElementAttachmentsChange={() => {}}
                      onSubmitComposerMessage={() => {}}
                      onComposerAgentModeChange={() => {}}
                      composerRichInputRef={richInputRef}
                      onComposerKeyDown={() => {}}
                      onComposerCursorCodeUnitsChange={() => {}}
                      onInsertFileReferenceTrigger={() => {}}
                      onPickLocalFileFromPalette={() => {}}
                      onInsertSkillTriggerFromPalette={() => {}}
                      onRemoveLocalFileAttachment={() => {}}
                      onComposerPaste={() => {}}
                      onComposerDragOver={() => {}}
                      onComposerDrop={() => {}}
                      useTranslucency={false}
                      onOpenGitTab={() => {}}
                    />
                  </div>
                  <WorkspaceToolsDock
                    useTranslucency={false}
                    workspaceRoot="/workspace"
                    sessionKey="session-1"
                    listExplorerChildren={noopListExplorerChildren}
                    readWorkspaceTextFile={noopReadTextFile}
                    writeWorkspaceTextFile={noopWriteTextFile}
                    readHostTextFile={noopReadTextFile}
                    writeHostTextFile={noopWriteTextFile}
                    plan={{ path: "", exists: false }}
                    tabs={tabs}
                    activeTabId={activeTabId}
                    onTabsChange={setTabs}
                    onActiveTabIdChange={setActiveTabId}
                    widthRatio={0.4}
                    onWidthRatioChange={() => {}}
                    readGitWorkingTree={noopReadGitWorkingTree}
                    readGitHistory={noopReadGitHistory}
                    readGitCommitMessage={noopReadGitCommitMessage}
                    submitGitChip={noopSubmitGitChip}
                  />
                </FocusedPaneComposerProvider>
              </WorkspaceToolsChromeProvider>
            </ThreadSidebarChromeProvider>
          </UiTestProviders>
        </TooltipProvider>
      );
    }

    const { container } = render(<QuestionsSyncHarness />);

    // Strictly one PendingQuestionsCard mounted inside floating composer with frosted glass styling.
    const cards = container.querySelectorAll('[data-spirit-surface="pending-questions-card"]');
    expect(cards).toHaveLength(1);
    const floatingHost = container.querySelector(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    ) as HTMLElement;
    expect(floatingHost.contains(cards[0]!)).toBe(true);
    expect(cards[0]!.className).toContain("backdrop-blur-xl");
    expect(cards[0]!.className).toContain("rounded-2xl");

    // Select option on Question 1 -> advances to Question 2.
    fireEvent.click(screen.getByText("Local preview"));
    expect(screen.getByText("Add release notes")).toBeTruthy();

    // Type custom answer on Question 2.
    const customInput = container.querySelector("#q-2-custom") as HTMLInputElement;
    fireEvent.change(customInput, { target: { value: "Shipped floating cards" } });
    expect(customInput.value).toBe("Shipped floating cards");

    // Exit fullscreen -> ComposerDock preserves Question 2 step & typed draft.
    fireEvent.click(screen.getByTestId("toggle-fullscreen"));
    expect(
      container.querySelectorAll('[data-spirit-surface="pending-questions-card"]'),
    ).toHaveLength(1);
    expect(screen.getByText("Add release notes")).toBeTruthy();
    expect((container.querySelector("#q-2-custom") as HTMLInputElement).value).toBe(
      "Shipped floating cards",
    );

    // Re-enter fullscreen and click Done -> submits once.
    fireEvent.click(screen.getByTestId("toggle-fullscreen"));
    const doneButton = screen.getByRole("button", { name: /done/i });
    fireEvent.click(doneButton);
    expect(submitQuestions).toHaveBeenCalledTimes(1);
  });

  test("aligns native DOM/Tab focus order with visual layout in pill and multiline modes without moving or blurring ComposerRichInput", async () => {
    const { container } = render(
      <Harness
        initialTabs={[filesTab]}
        initialActiveTabId={filesTab.id}
        initialFullScreen
        initialSegments={[{ kind: "text", value: "hello" }]}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });

    const surface = container.querySelector(
      '[data-spirit-surface="composer-surface"]',
    ) as HTMLElement;
    expect(surface.getAttribute("data-composer-shape")).toBe("pill");

    const collectInteractiveOrder = () => {
      const elements = Array.from(
        surface.querySelectorAll<HTMLElement>('button, [contenteditable="true"]'),
      );
      for (const el of elements) {
        // Never rely on positive tabIndex anti-pattern.
        expect(el.tabIndex).toBeLessThanOrEqual(0);
      }
      return elements.map((el) => {
        if (el.getAttribute("contenteditable") === "true") {
          return "input";
        }
        const label = (el.getAttribute("aria-label") ?? "").toLowerCase();
        if (label.includes("context")) return "add-context";
        if (label.includes("model")) return "model-picker";
        if (label.includes("send")) return "send";
        return label;
      });
    };

    // Single-line pill: Add Context (+) -> Input -> Model Picker -> Send.
    expect(collectInteractiveOrder()).toEqual(["add-context", "input", "model-picker", "send"]);

    const editable = surface.querySelector('[contenteditable="true"]') as HTMLElement;
    const inputSlot = editable.closest("div.min-w-0") as HTMLElement;
    const gridContainer = inputSlot.parentElement as HTMLElement;
    expect(editable).toBeTruthy();
    expect(gridContainer).toBeTruthy();

    // Focus the input and establish a live DOM selection inside it.
    await act(async () => {
      editable.focus();
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editable);
      range.collapse(false);
      sel?.removeAllRanges();
      sel?.addRange(range);
      await Promise.resolve();
    });
    expect(document.activeElement).toBe(editable);
    expect(editable.contains(window.getSelection()?.anchorNode ?? null)).toBe(true);

    const movedNodes: Node[] = [];
    const removedNodes: Node[] = [];
    const origInsertBefore = gridContainer.insertBefore.bind(gridContainer);
    const origRemoveChild = gridContainer.removeChild.bind(gridContainer);
    const insertSpy = vi
      .spyOn(gridContainer, "insertBefore")
      .mockImplementation(<T extends Node>(node: T, child: Node | null): T => {
        movedNodes.push(node);
        return origInsertBefore(node, child);
      });
    const removeSpy = vi
      .spyOn(gridContainer, "removeChild")
      .mockImplementation(<T extends Node>(child: T): T => {
        removedNodes.push(child);
        return origRemoveChild(child);
      });

    try {
      // Transition 1: pill -> multiline.
      await act(async () => {
        fireEvent.click(screen.getByTestId("set-multiline-draft"));
        await Promise.resolve();
      });
      expect(surface.getAttribute("data-composer-shape")).toBe("multiline");
      expect(collectInteractiveOrder()).toEqual(["input", "add-context", "model-picker", "send"]);
      expect(surface.querySelector('[contenteditable="true"]')).toBe(editable);
      expect(document.activeElement).toBe(editable);
      expect(editable.contains(window.getSelection()?.anchorNode ?? null)).toBe(true);
      expect(movedNodes).not.toContain(inputSlot);
      expect(removedNodes).not.toContain(inputSlot);

      // Transition 2: multiline -> pill (clear draft while keeping focus on input).
      movedNodes.length = 0;
      removedNodes.length = 0;
      await act(async () => {
        // Trigger state change without clicking a button that steals focus.
        const clearBtn = screen.getByTestId("clear-draft");
        // Keep activeElement on editable during the transition to simulate Backspace back to 1 line.
        clearBtn.addEventListener("focus", () => editable.focus(), { once: true });
        fireEvent.click(clearBtn);
        await Promise.resolve();
      });
      expect(surface.getAttribute("data-composer-shape")).toBe("pill");
      expect(collectInteractiveOrder()).toEqual(["add-context", "input", "model-picker", "send"]);
      expect(surface.querySelector('[contenteditable="true"]')).toBe(editable);
      expect(document.activeElement).toBe(editable);
      expect(editable.contains(window.getSelection()?.anchorNode ?? null)).toBe(true);
      expect(movedNodes).not.toContain(inputSlot);
      expect(removedNodes).not.toContain(inputSlot);
    } finally {
      insertSpy.mockRestore();
      removeSpy.mockRestore();
    }
  });

  test("morphs into a 76x10 indicator bar with inert internals on outside click/Escape and reverses on click with focus", async () => {
    vi.useFakeTimers();
    try {
      const { container } = render(
        <Harness
          initialTabs={[filesTab]}
          initialActiveTabId={filesTab.id}
          initialFullScreen
          withChanges
          withTodos
        />,
      );

      const floating = container.querySelector(
        '[data-spirit-surface="workspace-tools-floating-composer"]',
      ) as HTMLElement;
      const surface = floating.querySelector(
        '[data-spirit-surface="composer-surface"]',
      ) as HTMLElement;
      const contentLayer = surface.querySelector("[data-composer-content-layer]") as HTMLElement;
      const editable = surface.querySelector('[contenteditable="true"]') as HTMLElement;
      const changesShell = floating.querySelector("[data-floating-changes-shell]") as HTMLElement;
      const todoDock = floating.querySelector(
        '[data-spirit-layout="floating-composer-todo-dock"]',
      ) as HTMLElement;

      expect(floating.getAttribute("data-morph-phase")).toBe("expanded");
      expect(contentLayer.hasAttribute("inert")).toBe(false);
      expect(floating.querySelector('[data-spirit-action="expand-floating-composer"]')).toBeNull();

      // Click outside on the workspace files tab body -> starts collapsing into indicator bar.
      fireEvent.pointerDown(screen.getByTestId("files-tab-body"));
      expect(floating.getAttribute("data-morph-phase")).toBe("collapsing");
      expect(surface.getAttribute("data-morph-phase")).toBe("collapsing");
      expect(contentLayer.hasAttribute("inert")).toBe(true);
      expect(changesShell.getAttribute("data-morph-collapsed")).toBe("true");
      expect(todoDock.getAttribute("data-morph-collapsed")).toBe("true");
      expect(todoDock.firstElementChild?.hasAttribute("inert")).toBe(true);

      // Settle timer completes -> collapsed indicator bar (76px x 10px) on the exact same glass shell DOM node.
      await act(async () => {
        vi.advanceTimersByTime(400);
      });
      expect(floating.getAttribute("data-morph-phase")).toBe("collapsed");
      expect(floating.querySelector('[data-spirit-surface="composer-surface"]')).toBe(surface);
      expect(surface.style.width).toBe("76px");
      expect(surface.style.height).toBe("10px");

      // Only the indicator button is interactive; clicking it expands and focuses the input.
      const expandButton = floating.querySelector(
        '[data-spirit-action="expand-floating-composer"]',
      ) as HTMLButtonElement;
      expect(expandButton).toBeTruthy();
      expect(expandButton.getAttribute("aria-expanded")).toBe("false");

      fireEvent.click(expandButton);
      expect(floating.getAttribute("data-morph-phase")).toBe("expanding");
      expect(contentLayer.hasAttribute("inert")).toBe(false);
      expect(todoDock.firstElementChild?.hasAttribute("inert")).toBe(false);
      expect(document.activeElement).toBe(editable);

      await act(async () => {
        vi.advanceTimersByTime(400);
      });
      expect(floating.getAttribute("data-morph-phase")).toBe("expanded");
      expect(surface.style.width).toBe("");
      expect(surface.style.height).toBe("");

      // Pressing Escape while focused in the input collapses cleanly.
      editable.focus();
      fireEvent.keyDown(editable, { key: "Escape" });
      expect(floating.getAttribute("data-morph-phase")).toBe("collapsing");
    } finally {
      vi.useRealTimers();
    }
  });

  test("never mis-collapses when interacting with Portal menus or when the app window loses focus", async () => {
    const onModelSelect = vi.fn();
    const { container } = render(
      <Harness
        initialTabs={[filesTab]}
        initialActiveTabId={filesTab.id}
        initialFullScreen
        onModelSelect={onModelSelect}
      />,
    );

    const floating = container.querySelector(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    ) as HTMLElement;
    const modelTrigger = screen.getByRole("button", { name: /select model/i });

    // Open Model Picker Portal and click an option inside document.body Portal -> stays expanded.
    await act(async () => {
      fireEvent.pointerDown(modelTrigger, { button: 0, ctrlKey: false });
      fireEvent.click(modelTrigger);
      await Promise.resolve();
    });
    expect(floating.getAttribute("data-morph-phase")).toBe("expanded");

    const betaOption = await screen.findByText("Model Beta");
    await act(async () => {
      fireEvent.pointerDown(betaOption, { button: 0, ctrlKey: false });
      fireEvent.click(betaOption);
      await Promise.resolve();
    });
    expect(onModelSelect).toHaveBeenCalledWith(modelBeta.ref);
    expect(floating.getAttribute("data-morph-phase")).toBe("expanded");

    // Switching to another macOS app (!document.hasFocus()) during blur must NOT collapse.
    const hasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      const editable = floating.querySelector('[contenteditable="true"]') as HTMLElement;
      editable.focus();
      fireEvent.blur(editable, { relatedTarget: null });
      expect(floating.getAttribute("data-morph-phase")).toBe("expanded");
    } finally {
      hasFocusSpy.mockRestore();
    }
  });

  test("auto-expands when external composerRichInputRef focus or chip insert is invoked while collapsed", async () => {
    const sharedRef: { current: ComposerRichInputHandle | null } = { current: null };

    function AutoExpandHarness() {
      const [tabs, setTabs] = useState<WorkspaceToolTab[]>([filesTab]);
      const [activeTabId, setActiveTabId] = useState(filesTab.id);
      const [segments, setSegments] = useState<RichSegment[]>(emptySegments);

      const runtime = {
        hostKind: "electron",
        pickerModels: [modelAlpha],
        pickerCatalogHints: [],
        pickerProviders: [{ id: "test-provider", name: "Test Provider" }],
        pickerProviderCatalog: [],
        settings: { activeModel: modelAlpha.ref, agentMode: "agent" },
        busyAction: null,
        approvalGuidance: "",
        setApprovalGuidance: () => {},
        submitApproval: async () => {},
        questionDrafts: {},
        updateQuestionDraft: () => {},
        submitQuestions: async () => {},
        skipQuestions: async () => {},
        agentModeChipDismissed: false,
        setAgentModeChipDismissed: () => {},
        setActiveModel: () => {},
        setModelEffort: async () => true,
        setModelMode: async () => true,
        setModelThinkingEnabled: async () => true,
        setModelServiceTier: async () => true,
        setLoopEnabled: async () => {},
        abortConversation: async () => {},
      } as unknown as DesktopRuntime;

      const snapshot = {
        workspaceRoot: "/workspace",
        activeSession: { sessionId: "session-1", readOnly: false },
        config: { activeModel: modelAlpha.ref },
        git: { isRepository: true, hasChanges: false },
        conversation: { messages: [], isBusy: false, loopEnabled: false },
      } as unknown as DesktopSnapshot;

      const composerDock = {
        composerDockRef: () => {},
        doodleText: "",
        showWorkspaceBindingControls: false,
        composerSegments: segments,
        onComposerSegmentsChange: setSegments,
        composerLocalFileAttachments: [],
        onComposerLocalFileAttachmentsChange: () => {},
        commitBusy: false,
        rewindWarnings: [],
        showPendingApprovalInComposer: false,
        pendingApproval: null,
        showPendingQuestionsInComposer: false,
        pendingQuestions: null,
        fileReferenceSelectedIndex: -1,
        onFileReferenceSelectedIndexChange: () => {},
        fileReferenceMenuView: "root",
        atReferenceMenuItems: [],
        onApplyFileReferenceSuggestion: () => {},
        onApplySessionReferenceSuggestion: () => {},
        onOpenAtReferenceSessions: () => {},
        onBackAtReferenceMenu: () => {},
        onDismissFileReferenceSuggestions: () => {},
        activeFileReferenceQuery: undefined,
        slashQuery: undefined,
        slashSuggestions: [],
        slashSelectedIndex: -1,
        onSlashSelectedIndexChange: () => {},
        onApplySlashSuggestionItem: () => {},
        onDismissSlashSuggestions: () => {},
        composerCursorCodeUnits: 0,
        composerPlaceholder: "Ask anything",
        composerCanSend: false,
        composerHasPayload: false,
        composerBusy: false,
        conversationInterruptible: false,
        composerBrowserElementAttachments: [],
        onComposerBrowserElementAttachmentsChange: () => {},
        onSubmitComposerMessage: () => {},
        onComposerAgentModeChange: () => {},
        composerRichInputRef: sharedRef,
        onMessageQuoteAddToThread: () => {},
        onComposerKeyDown: () => {},
        onComposerCursorCodeUnitsChange: () => {},
        onInsertFileReferenceTrigger: () => {},
        onPickLocalFileFromPalette: () => {},
        onInsertSkillTriggerFromPalette: () => {},
        onRemoveLocalFileAttachment: () => {},
        onComposerPaste: () => {},
        onComposerDragOver: () => {},
        onComposerDrop: () => {},
        onOpenGitTab: () => {},
      } as unknown as ComposerDockSectionProps;

      const binding: FocusedPaneComposerBinding = {
        paneId: "pane-1",
        sessionId: "session-1",
        snapshot,
        baseSnapshot: snapshot,
        runtime,
        workspaceTools: {} as WorkspaceToolsController,
        activeSessionReadOnly: false,
        composerDock,
      };

      return (
        <TooltipProvider>
          <UiTestProviders>
            <ThreadSidebarChromeProvider>
              <WorkspaceToolsChromeProvider>
                <FocusedPaneComposerProvider>
                  <ChromeControls initialFullScreen />
                  <StaticBindingPublisher binding={binding} />
                  <WorkspaceToolsDock
                    useTranslucency={false}
                    workspaceRoot="/workspace"
                    sessionKey="session-1"
                    listExplorerChildren={noopListExplorerChildren}
                    readWorkspaceTextFile={noopReadTextFile}
                    writeWorkspaceTextFile={noopWriteTextFile}
                    readHostTextFile={noopReadTextFile}
                    writeHostTextFile={noopWriteTextFile}
                    plan={{ path: "", exists: false }}
                    tabs={tabs}
                    activeTabId={activeTabId}
                    onTabsChange={setTabs}
                    onActiveTabIdChange={setActiveTabId}
                    widthRatio={0.4}
                    onWidthRatioChange={() => {}}
                    readGitWorkingTree={noopReadGitWorkingTree}
                    readGitHistory={noopReadGitHistory}
                    readGitCommitMessage={noopReadGitCommitMessage}
                    submitGitChip={noopSubmitGitChip}
                  />
                </FocusedPaneComposerProvider>
              </WorkspaceToolsChromeProvider>
            </ThreadSidebarChromeProvider>
          </UiTestProviders>
        </TooltipProvider>
      );
    }

    const { container } = render(<AutoExpandHarness />);
    const floating = container.querySelector(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    ) as HTMLElement;
    const editable = floating.querySelector('[contenteditable="true"]') as HTMLElement;

    // Collapse by clicking outside.
    fireEvent.pointerDown(screen.getByTestId("files-tab-body"));
    expect(floating.getAttribute("data-morph-phase")).toBe("collapsing");

    // External focus (e.g. Add to Thread / typing redirect) auto-expands and focuses the input.
    await act(async () => {
      sharedRef.current?.focus();
      await Promise.resolve();
    });
    expect(floating.getAttribute("data-morph-phase")).toBe("expanding");
    expect(document.activeElement).toBe(editable);
  });

  test("resets collapsed morphPhase and inert state cleanly when exiting and re-entering fullscreen", () => {
    vi.useFakeTimers();
    try {
      const { container } = render(
        <Harness initialTabs={[filesTab]} initialActiveTabId={filesTab.id} initialFullScreen />,
      );
      const floating = container.querySelector(
        '[data-spirit-surface="workspace-tools-floating-composer"]',
      ) as HTMLElement;
      const composerSurface = floating.querySelector(
        '[data-spirit-surface="composer-surface"]',
      ) as HTMLElement;
      const contentLayer = floating.querySelector("[data-composer-content-layer]") as HTMLElement;

      // Collapse and let the morph settle into collapsed state.
      fireEvent.pointerDown(screen.getByTestId("files-tab-body"));
      expect(floating.getAttribute("data-morph-phase")).toBe("collapsing");
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(floating.getAttribute("data-morph-phase")).toBe("collapsed");
      expect(contentLayer.hasAttribute("inert")).toBe(true);
      expect(
        floating.querySelector('[data-spirit-action="expand-floating-composer"]'),
      ).toBeTruthy();

      // Leave fullscreen while collapsed: React state and DOM styles must both reset to expanded.
      fireEvent.click(screen.getByTestId("toggle-fullscreen"));
      expect(floating.getAttribute("data-visible")).toBe("false");
      expect(floating.getAttribute("data-morph-phase")).toBe("expanded");
      expect(contentLayer.hasAttribute("inert")).toBe(false);
      expect(floating.querySelector('[data-spirit-action="expand-floating-composer"]')).toBeNull();
      expect(composerSurface.style.width).toBe("");
      expect(composerSurface.style.height).toBe("");

      // Re-enter fullscreen: composer returns expanded and interactive (never stuck inert).
      fireEvent.click(screen.getByTestId("toggle-fullscreen"));
      expect(floating.getAttribute("data-visible")).toBe("true");
      expect(floating.getAttribute("data-morph-phase")).toBe("expanded");
      expect(contentLayer.hasAttribute("inert")).toBe(false);
      expect(floating.querySelector('[data-spirit-action="expand-floating-composer"]')).toBeNull();
      expect(composerSurface.style.width).toBe("");
      expect(composerSurface.style.height).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  test("does not let unrelated global poppers or tooltips block Escape or outside-click collapse", () => {
    const { container } = render(
      <Harness initialTabs={[filesTab]} initialActiveTabId={filesTab.id} initialFullScreen />,
    );
    const floating = container.querySelector(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    ) as HTMLElement;
    const editable = floating.querySelector('[contenteditable="true"]') as HTMLElement;

    // Simulate an unrelated workspace Radix popper/tooltip mounted in document.body.
    const foreignPopper = document.createElement("div");
    foreignPopper.setAttribute("data-radix-popper-content-wrapper", "");
    const foreignMenu = document.createElement("div");
    foreignMenu.setAttribute("data-slot", "dropdown-menu-content");
    foreignMenu.setAttribute("data-state", "open");
    foreignMenu.setAttribute("role", "menu");
    foreignMenu.textContent = "Workspace Action";
    foreignPopper.appendChild(foreignMenu);
    document.body.appendChild(foreignPopper);

    try {
      // Pressing Escape inside the floating composer must still collapse despite the unrelated popper.
      editable.focus();
      fireEvent.keyDown(editable, { key: "Escape" });
      expect(floating.getAttribute("data-morph-phase")).toBe("collapsing");

      // Expand again, then verify clicking inside the unrelated workspace menu collapses the composer.
      const expandBtn = floating.querySelector(
        '[data-spirit-action="expand-floating-composer"]',
      ) as HTMLElement;
      fireEvent.click(expandBtn);
      expect(floating.getAttribute("data-morph-phase")).toBe("expanding");

      fireEvent.pointerDown(foreignMenu);
      expect(floating.getAttribute("data-morph-phase")).toBe("collapsing");
    } finally {
      foreignPopper.remove();
    }
  });

  test("keeps collapsing glass shell and fading cards non-click-through and lets clicking the collapsing shell re-expand", () => {
    vi.useFakeTimers();
    try {
      const { container } = render(
        <Harness initialTabs={[filesTab]} initialActiveTabId={filesTab.id} initialFullScreen />,
      );
      const floating = container.querySelector(
        '[data-spirit-surface="workspace-tools-floating-composer"]',
      ) as HTMLElement;
      const composerSurface = floating.querySelector(
        '[data-spirit-surface="composer-surface"]',
      ) as HTMLElement;
      const changesShell = floating.querySelector("[data-floating-changes-shell]") as HTMLElement;
      const todoDock = floating.querySelector(
        '[data-spirit-layout="floating-composer-todo-dock"]',
      ) as HTMLElement;
      const editable = floating.querySelector('[contenteditable="true"]') as HTMLElement;

      // Start collapsing: fading auxiliary card wrappers stay non-inert + pointer-events-auto so
      // hit-testing never passes through to workspace controls, while inner cards stay inert.
      fireEvent.pointerDown(screen.getByTestId("files-tab-body"));
      expect(floating.getAttribute("data-morph-phase")).toBe("collapsing");
      expect(changesShell.className).toContain("pointer-events-auto");
      expect(changesShell.hasAttribute("inert")).toBe(false);
      expect(changesShell.closest("[inert]")).toBeNull();
      expect(changesShell.firstElementChild?.hasAttribute("inert")).toBe(true);
      expect(todoDock.className).toContain("pointer-events-auto");
      expect(todoDock.hasAttribute("inert")).toBe(false);
      expect(todoDock.firstElementChild?.hasAttribute("inert")).toBe(true);

      // Clicking the shrinking glass shell mid-collapse reverses immediately into expand + focus.
      fireEvent.click(composerSurface);
      expect(floating.getAttribute("data-morph-phase")).toBe("expanding");
      expect(document.activeElement).toBe(editable);

      // Clicking a collapsing card wrapper also reverses cleanly into expand.
      fireEvent.pointerDown(screen.getByTestId("files-tab-body"));
      expect(floating.getAttribute("data-morph-phase")).toBe("collapsing");
      fireEvent.click(todoDock);
      expect(floating.getAttribute("data-morph-phase")).toBe("expanding");

      // Once settled in collapsed, auxiliary cards switch to pointer-events-none.
      fireEvent.pointerDown(screen.getByTestId("files-tab-body"));
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(floating.getAttribute("data-morph-phase")).toBe("collapsed");
      expect(changesShell.className).toContain("pointer-events-none");
      expect(todoDock.className).toContain("pointer-events-none");
    } finally {
      vi.useRealTimers();
    }
  });

  test("cancels deferred focus-out RAF when exiting fullscreen so returning stays expanded", () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    let nextRafId = 1;
    const cancelled = new Set<number>();
    const rafSpy = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.push((ts) => {
        if (!cancelled.has(id)) {
          cb(ts);
        }
      });
      return id;
    });
    const cancelRafSpy = vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      cancelled.add(id);
    });

    try {
      const { container } = render(
        <Harness initialTabs={[filesTab]} initialActiveTabId={filesTab.id} initialFullScreen />,
      );
      const floating = container.querySelector(
        '[data-spirit-surface="workspace-tools-floating-composer"]',
      ) as HTMLElement;
      const editable = floating.querySelector('[contenteditable="true"]') as HTMLElement;
      const outsideButton = screen.getByTestId("toggle-fullscreen");

      // Trigger blur with relatedTarget === null to queue a deferred focus-out RAF, then exit fullscreen.
      editable.focus();
      fireEvent.blur(editable, { relatedTarget: null });
      outsideButton.focus();
      fireEvent.click(outsideButton);
      expect(floating.getAttribute("data-visible")).toBe("false");

      // Flushing any queued RAF callbacks must NOT collapse the hidden composer.
      act(() => {
        for (const cb of rafCallbacks) {
          cb(16);
        }
      });
      expect(floating.getAttribute("data-morph-phase")).toBe("expanded");

      // Re-entering fullscreen keeps the composer expanded and interactive.
      fireEvent.click(outsideButton);
      expect(floating.getAttribute("data-visible")).toBe("true");
      expect(floating.getAttribute("data-morph-phase")).toBe("expanded");
    } finally {
      rafSpy.mockRestore();
      cancelRafSpy.mockRestore();
    }
  });
});
