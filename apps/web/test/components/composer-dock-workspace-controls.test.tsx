/** @vitest-environment jsdom */

import "./setup";

import { useRef } from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { emptySegments, type ComposerRichInputHandle } from "@spiritagent/ui/composer";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { DesktopSnapshot } from "@spiritagent/api/types";

import { ComposerDock } from "@/components/conversation/composer-dock";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { FocusedPaneComposerProvider } from "@/contexts/focused-pane-composer-context";
import { UiTestProviders } from "./ui-test-providers";

function createRuntime(): DesktopRuntime {
  return {
    settings: {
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
    setApprovalLevel: async () => {},
    abortConversation: async () => {},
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
      approvalLevel: "default",
      pendingToolApproval: undefined,
    },
    config: {
      activeModel: { providerId: "test-provider", name: "Model" },
      activeApiKeyConfigured: true,
      models: [],
    },
    skills: [],
  } as unknown as DesktopSnapshot;
}

function DockHarness({
  git,
  workspaceBinding = "project",
}: {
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
            isEmptySession
            doodleText=""
            showWorkspaceBindingControls
            composerSegments={emptySegments()}
            onComposerSegmentsChange={() => {}}
            composerLocalFileAttachments={[]}
            onComposerLocalFileAttachmentsChange={() => {}}
            snapshot={snapshot}
            runtime={runtime}
            commitBusy={false}
            activeSessionReadOnly={false}
            rewindWarnings={[]}
            showPendingApprovalInComposer={false}
            pendingApproval={undefined}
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
            composerBusy={false}
            conversationInterruptible={false}
            continueBusy={false}
            composerBrowserElementAttachments={[]}
            onComposerBrowserElementAttachmentsChange={() => {}}
            onSubmitComposerMessage={() => {}}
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
        </FocusedPaneComposerProvider>
      </UiTestProviders>
    </TooltipProvider>
  );
}

describe("ComposerDock workspace controls", () => {
  test("shows branch and work-location controls only in Git workspaces", () => {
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
        <DockHarness workspaceBinding="none" git={{ isRepository: false }} />,
      );

      expect(screen.queryByRole("button", { name: "Select Branch" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Select Work Location" })).toBeNull();
      expect(screen.getByRole("button", { name: "Select Approval Level" })).toBeTruthy();

      rerender(<DockHarness workspaceBinding="project" git={{ isRepository: false }} />);

      expect(screen.queryByRole("button", { name: "Select Branch" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Select Work Location" })).toBeNull();
      expect(screen.getByRole("button", { name: "Select Approval Level" })).toBeTruthy();

      rerender(
        <DockHarness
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
