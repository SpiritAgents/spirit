/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { act, fireEvent, render } from "@testing-library/react";
import { StrictMode, useRef } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/contexts/composer-chip-navigate-context", () => ({
  ComposerChipNavigateProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { emptySegments, type ComposerRichInputHandle } from "@spiritagent/ui/composer";
import type { ModelPickerModelProfile } from "@spiritagent/ui/model-picker";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

import type { ComposerDockSectionProps } from "@/components/conversation/conversation-view";
import { WorkspaceToolsFloatingComposer } from "@/components/workspace-tools-floating-composer";
import {
  FocusedPaneComposerProvider,
  type FocusedPaneComposerBinding,
} from "@/contexts/focused-pane-composer-context";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useWorkspaceToolsController } from "@/hooks/useWorkspaceToolsController";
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
  } as unknown as PendingQuestionsSnapshot;
}

function FloatingComposerHarness({
  pendingApproval = null,
  pendingQuestions = null,
}: {
  pendingApproval?: PendingToolApprovalSnapshot | null;
  pendingQuestions?: PendingQuestionsSnapshot | null;
}) {
  const richInputRef = useRef<ComposerRichInputHandle | null>(null);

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
    conversation: {
      messages: [{ id: 1, role: "user", text: "Hello" }],
      isBusy: true,
      loopEnabled: false,
      pendingToolApproval: pendingApproval ?? undefined,
      pendingQuestions: pendingQuestions ?? undefined,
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
    showPendingApprovalInComposer: pendingApproval !== null,
    pendingApproval,
    showPendingQuestionsInComposer: pendingQuestions !== null,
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

describe("WorkspaceToolsFloatingComposer auto-expand regression", () => {
  const originalGetBoundingClientRect = Range.prototype.getBoundingClientRect;

  beforeEach(() => {
    vi.useFakeTimers();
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

    // Collapse by clicking outside and let morph settle to collapsed.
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

    // Must already be expanding (not stuck collapsed due to a cancelled setTimeout(0)).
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

    // Collapse composer.
    fireEvent.pointerDown(getByTestId("outside-click-target"));
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(floatingHost.getAttribute("data-morph-phase")).toBe("collapsed");

    // New questions prompt arrives -> expands immediately without waiting on macrotask timers.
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

    // User manually collapses while the same questions-1 is still active; re-rendering must keep it collapsed.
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

    // A brand-new questions-2 arrives -> auto-expands again.
    rerender(
      <StrictMode>
        <FloatingComposerHarness pendingQuestions={makeQuestions("questions-2")} />
      </StrictMode>,
    );
    expect(["expanding", "expanded"]).toContain(floatingHost.getAttribute("data-morph-phase"));
  });
});
