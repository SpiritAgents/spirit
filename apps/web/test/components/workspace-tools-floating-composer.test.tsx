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
  type RichSegment,
} from "@spiritagent/ui/composer";
import type { ModelPickerModelProfile } from "@spiritagent/ui/model-picker";

import { ComposerDock } from "@/components/conversation/composer-dock";
import type { ComposerDockSectionProps } from "@/components/conversation/conversation-view";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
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
import type { DesktopRuntime, QuestionDraft } from "@/hooks/useDesktopRuntime";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
import type { WorkspaceToolTab } from "@/lib/workspace-tool-tabs";
import type {
  DesktopSnapshot,
  PendingQuestionsSnapshot,
  PendingToolApprovalSnapshot,
} from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

type WorkspaceToolsController = ReturnType<typeof useWorkspaceToolsController>;

const modelAlpha: ModelPickerModelProfile = {
  name: "Model Alpha",
  providerId: "test-provider",
  ref: { providerId: "test-provider", name: "Model Alpha" },
};

const noopListExplorerChildren = vi.fn(async () => ({ entries: [] }));
const noopReadTextFile = vi.fn(async () => ({ text: "" }));
const noopWriteTextFile = vi.fn(async () => {});
const noopReadGitWorkingTree = vi.fn(async () => ({
  isRepository: true,
  changes: [],
}));
const noopReadGitHistory = vi.fn(async () => ({
  isRepository: true,
  commits: [],
  rows: [],
  hasMore: false,
  logCommits: [],
}));
const noopReadGitCommitMessage = vi.fn(async () => ({
  isRepository: true,
  oid: "",
  subject: "",
  author: "",
  authoredAt: "",
  fullMessage: "",
}));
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

  test("renders a single frosted PendingApprovalCard above the floating Composer without duplicating hidden ComposerDock or double-triggering", () => {
    const submitApproval = vi.fn<DesktopRuntime["submitApproval"]>(async () => {});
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
        onInsertMentionTrigger: () => {},
        onPickLocalFileFromPalette: () => {},
        onInsertCommandTriggerFromPalette: () => {},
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
                      pendingQuestions={undefined}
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
                      onInsertMentionTrigger={() => {}}
                      onPickLocalFileFromPalette={() => {}}
                      onInsertCommandTriggerFromPalette={() => {}}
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
        onInsertMentionTrigger: () => {},
        onPickLocalFileFromPalette: () => {},
        onInsertCommandTriggerFromPalette: () => {},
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
                      pendingApproval={undefined}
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
                      onInsertMentionTrigger={() => {}}
                      onPickLocalFileFromPalette={() => {}}
                      onInsertCommandTriggerFromPalette={() => {}}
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
});
