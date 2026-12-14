/** @vitest-environment jsdom */

import "./setup";

import { useRef } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { emptySegments, type ComposerRichInputHandle } from "@spiritagent/ui/composer";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type {
  DesktopSnapshot,
  PendingQuestionsSnapshot,
  PendingToolApprovalSnapshot,
} from "@spiritagent/api/types";

import { ComposerScrollToBottomButton } from "@/components/composer-scroll-to-bottom-button";
import { ComposerDock } from "@/components/conversation/composer-dock";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { FocusedPaneComposerProvider } from "@/contexts/focused-pane-composer-context";
import { UiTestProviders } from "./ui-test-providers";

const pendingApprovalFixture: PendingToolApprovalSnapshot = {
  requestId: "req-1",
  toolName: "shell",
  prompt: "Run command",
  shellCommand: "echo hi",
};

const pendingQuestionsFixture: PendingQuestionsSnapshot = {
  toolCallId: "q-1",
  toolName: "ask_questions",
  request: {
    questions: [
      {
        id: "q1",
        title: "Choose one",
        allowMultiple: false,
        options: [{ id: "opt1", label: "Option 1" }],
      },
    ],
  },
};

function createRuntime(): DesktopRuntime {
  return {
    settings: {
      agentMode: "agent",
      activeModel: { providerId: "test-provider", name: "Model" },
      theme: "system",
      uiLocale: "en-US",
      approvalLevel: "default",
    },
    pickerModels: [],
    pickerProviders: [],
    pickerProviderCatalog: [],
    providerInstancesLoaded: true,
    approvalGuidance: "",
    setApprovalGuidance: () => {},
    questionDrafts: {},
    updateQuestionDraft: () => {},
    busyAction: null,
    submitApproval: vi.fn(async () => {}),
    submitQuestions: vi.fn(async () => {}),
    skipQuestions: vi.fn(async () => {}),
    setActiveModel: () => {},
    setModelEffort: () => {},
    setModelMode: () => {},
    setModelThinkingEnabled: () => {},
    setModelServiceTier: () => {},
    setLoopEnabled: async () => {},
    setApprovalLevel: async () => {},
    abortConversation: async () => {},
    agentModeChipDismissed: false,
    setAgentModeChipDismissed: () => {},
    hostKind: "web",
    saveLocalImageAs: async () => {},
  } as unknown as DesktopRuntime;
}

function createSnapshot(
  gitOverride?: Partial<DesktopSnapshot["git"]>,
  workspaceBinding: DesktopSnapshot["workspaceBinding"] = "project",
): DesktopSnapshot {
  return {
    activeSession: { sessionId: "session-1" },
    workspaceRoot: workspaceBinding === "none" ? "" : "/workspace",
    workspaceBinding,
    availableWorkspaces: [{ path: "/workspace", label: "workspace" }],
    git: {
      isRepository: false,
      branches: [],
      workLocation: "local",
      ...gitOverride,
    },
    conversation: {
      messages: [],
      isBusy: false,
      loopEnabled: false,
      approvalLevel: "default",
      pendingToolApproval: undefined,
    },
    config: {
      activeModel: { providerId: "test-provider", name: "Model" },
      activeApiKeyConfigured: true,
      agentMode: "agent",
      models: [],
    },
    skills: [],
  } as unknown as DesktopSnapshot;
}

function DockHarness({
  pendingApproval,
  pendingQuestions,
  isEmptySession = false,
  showWorkspaceBindingControls = false,
  git,
  workspaceBinding = "project",
}: {
  pendingApproval?: PendingToolApprovalSnapshot;
  pendingQuestions?: PendingQuestionsSnapshot;
  isEmptySession?: boolean;
  showWorkspaceBindingControls?: boolean;
  git?: Partial<DesktopSnapshot["git"]>;
  workspaceBinding?: DesktopSnapshot["workspaceBinding"];
}) {
  const richInputRef = useRef<ComposerRichInputHandle | null>(null);
  const runtime = createRuntime();
  const snapshot = createSnapshot(git, workspaceBinding);

  return (
    <TooltipProvider>
      <UiTestProviders>
        <FocusedPaneComposerProvider>
          <ComposerDock
            isEmptySession={isEmptySession}
            doodleText=""
            showWorkspaceBindingControls={showWorkspaceBindingControls}
            composerSegments={emptySegments()}
            onComposerSegmentsChange={() => {}}
            composerLocalFileAttachments={[]}
            onComposerLocalFileAttachmentsChange={() => {}}
            snapshot={snapshot}
            runtime={runtime}
            commitBusy={false}
            activeSessionReadOnly={false}
            rewindWarnings={[]}
            showPendingApprovalInComposer={Boolean(pendingApproval)}
            pendingApproval={pendingApproval}
            showPendingQuestionsInComposer={Boolean(pendingQuestions)}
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
            composerBusy={false}
            conversationInterruptible={false}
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
            showScrollToBottom
            onScrollToBottom={() => {}}
            onOpenGitTab={() => {}}
          />
        </FocusedPaneComposerProvider>
      </UiTestProviders>
    </TooltipProvider>
  );
}

describe("ComposerScrollToBottomButton and ComposerDock overlay positioning", () => {
  test("scroll-to-bottom button provides a visible keyboard focus ring", () => {
    render(<ComposerScrollToBottomButton visible onClick={() => {}} />);

    const button = screen.getByRole("button", { hidden: true });
    expect(button.getAttribute("data-spirit-surface")).toBe("composer-scroll-to-bottom");
    expect(button.className).toContain("outline-none");
    expect(button.className).toContain("focus-visible:ring-2");
    expect(button.className).toContain("focus-visible:ring-ring/50");
  });

  test("anchors scroll-to-bottom overlay above PendingApprovalCard instead of inside composer chrome", () => {
    const { container } = render(<DockHarness pendingApproval={pendingApprovalFixture} />);

    const overlay = container.querySelector<HTMLElement>(
      '[data-spirit-layout="composer-scroll-to-bottom-overlay"]',
    );
    const approvalCard = container.querySelector<HTMLElement>(
      '[data-spirit-surface="pending-approval-card"]',
    );
    expect(overlay).toBeTruthy();
    expect(approvalCard).toBeTruthy();

    const anchorRoot = overlay?.parentElement;
    expect(anchorRoot?.className).toContain("relative");
    expect(anchorRoot?.contains(approvalCard!)).toBe(true);
    expect(overlay?.className).toContain("bottom-full");
    // Overlay is a direct sibling of the outer space-y-2 card stack, not nested beneath the card
    expect(overlay?.nextElementSibling?.contains(approvalCard!)).toBe(true);
  });

  test("anchors scroll-to-bottom overlay above PendingQuestionsCard instead of inside composer chrome", () => {
    const { container } = render(<DockHarness pendingQuestions={pendingQuestionsFixture} />);

    const overlay = container.querySelector<HTMLElement>(
      '[data-spirit-layout="composer-scroll-to-bottom-overlay"]',
    );
    const questionsCard = container.querySelector<HTMLElement>(
      '[data-spirit-surface="pending-questions-card"]',
    );
    expect(overlay).toBeTruthy();
    expect(questionsCard).toBeTruthy();

    const anchorRoot = overlay?.parentElement;
    expect(anchorRoot?.className).toContain("relative");
    expect(anchorRoot?.contains(questionsCard!)).toBe(true);
    expect(overlay?.nextElementSibling?.contains(questionsCard!)).toBe(true);
  });

  test("hides branch and work-location triggers when the workspace is not a Git repository and shows them for Git repositories", () => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    try {
      const { rerender } = render(
        <DockHarness
          isEmptySession
          showWorkspaceBindingControls
          workspaceBinding="none"
          git={{ isRepository: false }}
        />,
      );

      expect(screen.queryByRole("button", { name: "Select Branch" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Select Work Location" })).toBeNull();
      expect(screen.getByRole("button", { name: "Select Approval Level" })).toBeTruthy();

      rerender(
        <DockHarness
          isEmptySession
          showWorkspaceBindingControls
          workspaceBinding="project"
          git={{ isRepository: false }}
        />,
      );

      expect(screen.queryByRole("button", { name: "Select Branch" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Select Work Location" })).toBeNull();
      expect(screen.getByRole("button", { name: "Select Approval Level" })).toBeTruthy();

      rerender(
        <DockHarness
          isEmptySession
          showWorkspaceBindingControls
          workspaceBinding="project"
          git={{
            isRepository: true,
            branch: "main",
            branches: ["main", "feat/demo"],
            workLocation: "local",
          }}
        />,
      );

      const branchTrigger = screen.getByRole("button", { name: "Select Branch" });
      const workLocationTrigger = screen.getByRole("button", { name: "Select Work Location" });
      expect(branchTrigger.textContent).toContain("main");
      expect(workLocationTrigger.textContent).toContain("Local");
      expect(screen.getByRole("button", { name: "Select Approval Level" })).toBeTruthy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
