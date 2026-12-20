/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { Profiler, StrictMode, useEffect, useLayoutEffect, useRef, useState } from "react";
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
import { useComposerDockFixture } from "./composer-dock-fixture";
import { WorkspaceToolsFloatingComposer } from "@/components/workspace-tools-floating-composer";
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

type ComposerRequests = {
  pendingApproval?: PendingToolApprovalSnapshot;
  pendingQuestions?: PendingQuestionsSnapshot;
  submitApproval?: DesktopRuntime["submitApproval"];
  submitQuestions?: DesktopRuntime["submitQuestions"];
  onPaneKeyDown?: FocusedPaneComposerBinding["onPaneKeyDown"];
};

function useBinding({
  pendingApproval,
  pendingQuestions,
  submitApproval = async () => {},
  submitQuestions = async () => {},
  onPaneKeyDown,
}: ComposerRequests): FocusedPaneComposerBinding {
  const [guidance, setGuidance] = useState("");
  const [drafts, setDrafts] = useState<Record<string, QuestionDraft>>({});
  const runtime = {
    hostKind: "electron",
    pickerModels: [modelAlpha],
    pickerProviders: [{ id: "test-provider", name: "Test Provider" }],
    pickerProviderCatalog: [],
    settings: { activeModel: modelAlpha.ref },
    busyAction: null,
    approvalGuidance: guidance,
    setApprovalGuidance: setGuidance,
    submitApproval,
    questionDrafts: drafts,
    updateQuestionDraft(questionId: string, updater: (draft: QuestionDraft) => QuestionDraft) {
      setDrafts((prev) => ({
        ...prev,
        [questionId]: updater(prev[questionId] ?? { selectedOptionIds: [], customText: "" }),
      }));
    },
    submitQuestions,
    skipQuestions: async () => {},
    setActiveModel: () => {},
    setModelEffort: async () => true,
    setModelMode: async () => true,
    setModelThinkingEnabled: async () => true,
    setModelServiceTier: async () => true,
    abortConversation: async () => {},
  } as unknown as DesktopRuntime;
  const snapshot = {
    workspaceRoot: "/workspace",
    activeSession: { sessionId: "session-1", readOnly: false },
    config: { activeModel: modelAlpha.ref },
    git: { isRepository: true, hasChanges: true, workingTreeLineDelta: { added: 5, removed: 1 } },
    conversation: {
      messages: [{ id: 1, role: "user", content: "Hello" }],
      isBusy: true,
      pendingToolApproval: pendingApproval,
      pendingQuestions,
      todos: { items: [{ title: "Run tests", status: "in_progress" }] },
    },
  } as unknown as DesktopSnapshot;
  const composerDock = useComposerDockFixture({
    composerBusy: true,
    conversationInterruptible: true,
    showPendingApprovalInComposer: Boolean(pendingApproval),
    pendingApproval,
    showPendingQuestionsInComposer: Boolean(pendingQuestions),
    pendingQuestions,
  });

  return {
    paneId: "pane-1",
    sessionId: "session-1",
    snapshot,
    baseSnapshot: snapshot,
    runtime,
    workspaceTools: {} as WorkspaceToolsController,
    activeSessionReadOnly: false,
    composerDock,
    onPaneKeyDown,
  };
}

function SyncedDocks({
  useTranslucency = false,
  ...props
}: ComposerRequests & { useTranslucency?: boolean }) {
  const [tabs, setTabs] = useState<WorkspaceToolTab[]>([filesTab]);
  const [activeTabId, setActiveTabId] = useState(filesTab.id);
  const binding = useBinding(props);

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
                  {...binding.composerDock}
                  isEmptySession={false}
                  snapshot={binding.snapshot}
                  runtime={binding.runtime}
                  activeSessionReadOnly={false}
                  continueBusy={false}
                  useTranslucency={useTranslucency}
                />
              </div>
              <WorkspaceToolsDock
                useTranslucency={useTranslucency}
                workspaceRoot="/workspace"
                sessionKey="session-1"
                listExplorerChildren={noopListExplorerChildren}
                readWorkspaceTextFile={noopReadTextFile}
                writeWorkspaceTextFile={noopWriteTextFile}
                readHostTextFile={noopReadTextFile}
                writeHostTextFile={noopWriteTextFile}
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

describe("WorkspaceToolsFloatingComposer", () => {
  const originalGetBoundingClientRect = Range.prototype.getBoundingClientRect;

  beforeEach(() => {
    window.localStorage.clear();
    Range.prototype.getBoundingClientRect = () => new DOMRect();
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

  test("transfers approval controls between docks and forwards each action once", () => {
    const submitApproval = vi.fn<DesktopRuntime["submitApproval"]>(async () => {});
    const pendingApproval: PendingToolApprovalSnapshot = {
      requestId: "req-approve-1",
      toolName: "run_shell_command",
      prompt: "Execute workspace check",
      shellCommand: "pnpm test",
      rememberTarget: { kind: "command", value: "pnpm test" },
    } as unknown as PendingToolApprovalSnapshot;

    const onPaneKeyDown = vi.fn();
    const { container } = render(
      <SyncedDocks
        useTranslucency
        pendingApproval={pendingApproval}
        submitApproval={submitApproval}
        onPaneKeyDown={onPaneKeyDown}
      />,
    );

    const approvalCards = container.querySelectorAll(
      '[data-spirit-surface="pending-approval-card"]',
    );
    expect(approvalCards).toHaveLength(1);
    const floatingHost = container.querySelector(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    ) as HTMLElement;
    expect(floatingHost.contains(approvalCards[0]!)).toBe(true);

    expect(floatingHost.querySelector('[data-spirit-surface="composer-changes-card"]')).toBeNull();
    expect(floatingHost.querySelector('[data-spirit-surface="composer-todo-card"]')).toBeNull();

    const allowBtn = screen.getByRole("button", { name: /^allow/i });
    fireEvent.click(allowBtn);
    expect(submitApproval).toHaveBeenCalledTimes(1);
    expect(submitApproval).toHaveBeenLastCalledWith({ kind: "allow" }, undefined, "req-approve-1");

    fireEvent.keyDown(approvalCards[0]!, { key: "Enter" });
    expect(onPaneKeyDown).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ key: "Enter" }),
    );
    expect(submitApproval).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByTestId("toggle-fullscreen"));
    const afterExitCards = container.querySelectorAll(
      '[data-spirit-surface="pending-approval-card"]',
    );
    expect(afterExitCards).toHaveLength(1);
    expect(screen.getByTestId("conversation-dock-host").contains(afterExitCards[0]!)).toBe(true);
  });

  test("keeps the question step and draft when toggling fullscreen", () => {
    const submitQuestions = vi.fn(async () => {});
    const pendingQuestions: PendingQuestionsSnapshot = {
      toolName: "ask_questions",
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
    };

    const { container } = render(
      <SyncedDocks pendingQuestions={pendingQuestions} submitQuestions={submitQuestions} />,
    );

    const cards = container.querySelectorAll('[data-spirit-surface="pending-questions-card"]');
    expect(cards).toHaveLength(1);
    const floatingHost = container.querySelector(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    ) as HTMLElement;
    expect(floatingHost.contains(cards[0]!)).toBe(true);

    fireEvent.click(screen.getByText("Local preview"));
    expect(screen.getByText("Add release notes")).toBeTruthy();

    const customInput = container.querySelector("#q-2-custom") as HTMLInputElement;
    fireEvent.change(customInput, { target: { value: "Shipped floating cards" } });
    expect(customInput.value).toBe("Shipped floating cards");

    fireEvent.click(screen.getByTestId("toggle-fullscreen"));
    expect(
      container.querySelectorAll('[data-spirit-surface="pending-questions-card"]'),
    ).toHaveLength(1);
    expect(screen.getByText("Add release notes")).toBeTruthy();
    expect((container.querySelector("#q-2-custom") as HTMLInputElement).value).toBe(
      "Shipped floating cards",
    );

    fireEvent.click(screen.getByTestId("toggle-fullscreen"));
    const doneButton = screen.getByRole("button", { name: /done/i });
    fireEvent.click(doneButton);
    expect(submitQuestions).toHaveBeenCalledExactlyOnceWith(undefined, pendingQuestions);
  });
});

function makeApproval(requestId: string): PendingToolApprovalSnapshot {
  return {
    requestId,
    toolName: "run_shell_command",
    prompt: `Approve ${requestId}`,
    shellCommand: "pnpm test",
    rememberTarget: { kind: "command", value: "pnpm test" },
  } as unknown as PendingToolApprovalSnapshot;
}

function makeQuestions(toolCallId: string): PendingQuestionsSnapshot {
  return {
    toolName: "ask_questions",
    toolCallId,
    request: {
      questions: [
        {
          id: "q-1",
          title: `Question ${toolCallId}`,
          allowMultiple: false,
          options: [{ id: "opt-1", label: "Continue" }],
        },
      ],
    },
  };
}

function FloatingComposerHarness(props: ComposerRequests) {
  const binding = useBinding(props);
  return (
    <TooltipProvider>
      <UiTestProviders>
        <FocusedPaneComposerProvider>
          <div data-testid="outside-click-target" />
          <WorkspaceToolsFloatingComposer
            visible
            useTranslucency={false}
            bindingOverride={binding}
          />
        </FocusedPaneComposerProvider>
      </UiTestProviders>
    </TooltipProvider>
  );
}

describe("Automatic composer expansion", () => {
  const originalGetBoundingClientRect = Range.prototype.getBoundingClientRect;

  beforeEach(() => {
    vi.useFakeTimers();
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  });

  afterEach(() => {
    vi.useRealTimers();
    Range.prototype.getBoundingClientRect = originalGetBoundingClientRect;
  });

  test("auto-expands immediately on new approval under StrictMode and is not swallowed by a same-tick reschedule", () => {
    const { container, getByTestId, rerender } = render(
      <StrictMode>
        <FloatingComposerHarness />
      </StrictMode>,
    );

    const floatingHost = container.querySelector(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    ) as HTMLElement;
    expect(floatingHost.getAttribute("data-morph-phase")).toBe("expanded");

    fireEvent.pointerDown(getByTestId("outside-click-target"));
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(floatingHost.getAttribute("data-morph-phase")).toBe("collapsed");

    // Deliver a new approval, then immediately re-render with another dependency change before any timer fires.
    const approval = makeApproval("req-approve-1");
    rerender(
      <StrictMode>
        <FloatingComposerHarness pendingApproval={approval} />
      </StrictMode>,
    );
    rerender(
      <StrictMode>
        <FloatingComposerHarness
          pendingApproval={approval}
          pendingQuestions={makeQuestions("q-follow-up")}
        />
      </StrictMode>,
    );

    expect(["expanding", "expanded"]).toContain(floatingHost.getAttribute("data-morph-phase"));
  });

  test("auto-expands on brand-new pendingQuestions while keeping manual collapse for the same id", () => {
    const { container, getByTestId, rerender } = render(
      <StrictMode>
        <FloatingComposerHarness />
      </StrictMode>,
    );

    const floatingHost = container.querySelector(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    ) as HTMLElement;

    fireEvent.pointerDown(getByTestId("outside-click-target"));
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(floatingHost.getAttribute("data-morph-phase")).toBe("collapsed");

    const q1 = makeQuestions("questions-1");
    rerender(
      <StrictMode>
        <FloatingComposerHarness pendingQuestions={q1} />
      </StrictMode>,
    );
    expect(["expanding", "expanded"]).toContain(floatingHost.getAttribute("data-morph-phase"));

    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(floatingHost.getAttribute("data-morph-phase")).toBe("expanded");

    fireEvent.pointerDown(getByTestId("outside-click-target"));
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(floatingHost.getAttribute("data-morph-phase")).toBe("collapsed");

    rerender(
      <StrictMode>
        <FloatingComposerHarness pendingQuestions={q1} />
      </StrictMode>,
    );
    expect(floatingHost.getAttribute("data-morph-phase")).toBe("collapsed");

    rerender(
      <StrictMode>
        <FloatingComposerHarness pendingQuestions={makeQuestions("questions-2")} />
      </StrictMode>,
    );
    expect(["expanding", "expanded"]).toContain(floatingHost.getAttribute("data-morph-phase"));
  });
});

describe("Deferred mounting and exit transition lifecycle", () => {
  const originalGetBoundingClientRect = Range.prototype.getBoundingClientRect;

  beforeEach(() => {
    vi.useFakeTimers();
    Range.prototype.getBoundingClientRect = () => new DOMRect();
  });

  afterEach(() => {
    vi.useRealTimers();
    Range.prototype.getBoundingClientRect = originalGetBoundingClientRect;
  });

  test("does not mount Lexical editor or subscribe to focused binding updates while hidden", () => {
    let floatingCommits = 0;

    function LiveBindingPublisher() {
      const store = useFocusedPaneComposerStore();
      const [tick, setTick] = useState(0);
      const binding = useBinding({});
      useLayoutEffect(() => {
        store?.publishFocusedBinding({
          ...binding,
          composerDock: {
            ...binding.composerDock,
            composerSegments: [{ kind: "text", value: `draft-${tick}` }],
          },
        });
      }, [binding, store, tick]);
      return (
        <button
          type="button"
          data-testid="publish-tick"
          onClick={() => setTick((value) => value + 1)}
        >
          Tick
        </button>
      );
    }

    const { container, getByTestId } = render(
      <TooltipProvider>
        <UiTestProviders>
          <FocusedPaneComposerProvider>
            <LiveBindingPublisher />
            <Profiler
              id="hidden-floating"
              onRender={() => {
                floatingCommits += 1;
              }}
            >
              <WorkspaceToolsFloatingComposer visible={false} useTranslucency={false} />
            </Profiler>
          </FocusedPaneComposerProvider>
        </UiTestProviders>
      </TooltipProvider>,
    );

    expect(
      container.querySelector('[data-spirit-surface="workspace-tools-floating-composer"]'),
    ).toBeNull();
    expect(container.querySelectorAll('[contenteditable="true"]')).toHaveLength(0);

    floatingCommits = 0;
    const tickButton = getByTestId("publish-tick");
    for (let i = 1; i <= 10; i += 1) {
      fireEvent.click(tickButton);
    }
    expect(floatingCommits).toBe(0);
  });

  test("stays mounted for slide-down exit transition and unmounts after timer or transitionend", () => {
    function ToggleHarness({ visible }: { visible: boolean }) {
      const binding = useBinding({});
      return (
        <TooltipProvider>
          <UiTestProviders>
            <FocusedPaneComposerProvider>
              <StaticBindingPublisher binding={binding} />
              <WorkspaceToolsFloatingComposer visible={visible} useTranslucency={false} />
            </FocusedPaneComposerProvider>
          </UiTestProviders>
        </TooltipProvider>
      );
    }

    const { container, rerender } = render(<ToggleHarness visible={false} />);
    expect(
      container.querySelector('[data-spirit-surface="workspace-tools-floating-composer"]'),
    ).toBeNull();

    // Enter fullscreen -> mounts immediately as visible.
    rerender(<ToggleHarness visible={true} />);
    const overlay = container.querySelector<HTMLElement>(
      '[data-spirit-surface="workspace-tools-floating-composer"]',
    );
    expect(overlay).not.toBeNull();
    expect(overlay!.getAttribute("data-visible")).toBe("true");

    // Exit fullscreen -> flips data-visible="false" while remaining mounted for slide-down transition.
    rerender(<ToggleHarness visible={false} />);
    expect(
      container.querySelector('[data-spirit-surface="workspace-tools-floating-composer"]'),
    ).not.toBeNull();
    expect(overlay!.getAttribute("data-visible")).toBe("false");

    // Re-entering before exit settles cancels unmount cleanly.
    act(() => {
      vi.advanceTimersByTime(150);
    });
    rerender(<ToggleHarness visible={true} />);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(
      container.querySelector('[data-spirit-surface="workspace-tools-floating-composer"]'),
    ).not.toBeNull();

    // Exiting again and letting the fallback timer settle unmounts completely.
    rerender(<ToggleHarness visible={false} />);
    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(
      container.querySelector('[data-spirit-surface="workspace-tools-floating-composer"]'),
    ).toBeNull();
  });

  test("does not resurrect a cleared binding when exiting fullscreen", () => {
    function ClearedBindingHarness({
      visible,
      publishBinding,
    }: {
      visible: boolean;
      publishBinding: boolean;
    }) {
      const store = useFocusedPaneComposerStore();
      const binding = useBinding({});
      useLayoutEffect(() => {
        if (publishBinding) {
          store?.publishFocusedBinding(binding);
        } else {
          store?.clearFocusedBinding(binding.paneId);
        }
      }, [binding, publishBinding, store]);
      return <WorkspaceToolsFloatingComposer visible={visible} useTranslucency={false} />;
    }

    const wrap = (visible: boolean, publishBinding: boolean) => (
      <TooltipProvider>
        <UiTestProviders>
          <FocusedPaneComposerProvider>
            <ClearedBindingHarness visible={visible} publishBinding={publishBinding} />
          </FocusedPaneComposerProvider>
        </UiTestProviders>
      </TooltipProvider>
    );

    const { container, rerender } = render(wrap(true, true));
    expect(
      container.querySelector('[data-spirit-surface="workspace-tools-floating-composer"]'),
    ).not.toBeNull();

    // Clearing the focused pane binding while visible hides the surface.
    rerender(wrap(true, false));
    expect(
      container.querySelector('[data-spirit-surface="workspace-tools-floating-composer"]'),
    ).toBeNull();

    // Flipping visible to false afterward must not remount the stale cleared binding.
    rerender(wrap(false, false));
    expect(
      container.querySelector('[data-spirit-surface="workspace-tools-floating-composer"]'),
    ).toBeNull();
  });
});
