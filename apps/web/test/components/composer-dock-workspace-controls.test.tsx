/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { DesktopSnapshot } from "@spiritagent/api/types";

import { BranchCheckoutDialog } from "@/components/branch-checkout-dialog";
import { ComposerDock } from "@/components/conversation/composer-dock";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { FocusedPaneComposerProvider } from "@/contexts/focused-pane-composer-context";
import { useComposerDockFixture } from "./composer-dock-fixture";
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
  const dock = useComposerDockFixture({ showWorkspaceBindingControls: true });
  const runtime = createRuntime();
  const snapshot = createSnapshot(git, workspaceBinding);

  return (
    <TooltipProvider>
      <UiTestProviders>
        <FocusedPaneComposerProvider>
          <ComposerDock
            {...dock}
            isEmptySession
            snapshot={snapshot}
            runtime={runtime}
            activeSessionReadOnly={false}
            continueBusy={false}
            useTranslucency={false}
          />
        </FocusedPaneComposerProvider>
      </UiTestProviders>
    </TooltipProvider>
  );
}

describe("ComposerDock workspace controls", () => {
  test("shows branch and work-location controls only in Git workspaces", () => {
    const { rerender } = render(<DockHarness workspaceBinding="none" />);

    expect(screen.queryByRole("combobox", { name: "Select Branch" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Select Work Location" })).toBeNull();

    rerender(<DockHarness />);

    expect(screen.queryByRole("combobox", { name: "Select Branch" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Select Work Location" })).toBeNull();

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

    const branchTrigger = screen.getByRole("combobox", { name: "Select Branch" });
    screen.getByRole("button", { name: "Select Work Location" });
    expect(branchTrigger.textContent).toContain("main");
  });
});

test("checkout requires a separate discard action when changes block the switch", () => {
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    git: createSnapshot({ isRepository: true, branch: "main", selectedBranch: "feature/demo" }).git,
    commitBusy: false,
    onConfirmCheckout: vi.fn(),
    onDiscardAndCheckout: vi.fn(),
  };
  const { rerender } = render(
    <BranchCheckoutDialog {...props} branchCheckoutBlockedByChanges={false} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(props.onOpenChange).toHaveBeenCalledWith(false);
  expect(props.onConfirmCheckout).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Switch & Send" }));
  expect(props.onConfirmCheckout).toHaveBeenCalledOnce();
  expect(props.onDiscardAndCheckout).not.toHaveBeenCalled();

  rerender(<BranchCheckoutDialog {...props} branchCheckoutBlockedByChanges />);
  fireEvent.click(screen.getByRole("button", { name: "Discard Changes & Switch" }));
  expect(props.onDiscardAndCheckout).toHaveBeenCalledOnce();
  expect(props.onConfirmCheckout).toHaveBeenCalledOnce();
});
