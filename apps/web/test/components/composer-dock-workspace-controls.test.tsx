/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";

import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { DesktopSnapshot } from "@spiritagent/api/types";

import { BranchCheckoutDialog } from "@/components/branch-checkout-dialog";
import { ComposerDock } from "@/components/conversation/composer-dock";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { FocusedPaneComposerProvider } from "@/contexts/focused-pane-composer-context";
import i18n from "@/lib/i18n";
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
  runtime = createRuntime(),
  paneSessionId,
}: {
  git?: Partial<DesktopSnapshot["git"]>;
  workspaceBinding?: DesktopSnapshot["workspaceBinding"];
  runtime?: DesktopRuntime;
  paneSessionId?: string;
}) {
  const dock = useComposerDockFixture({ showWorkspaceBindingControls: true });
  const snapshot = createSnapshot(git, workspaceBinding);

  return (
    <TooltipProvider>
      <UiTestProviders>
        <FocusedPaneComposerProvider>
          <ComposerDock
            {...dock}
            isEmptySession
            useIsolatedPaneWorkspace={!!paneSessionId}
            paneSessionId={paneSessionId}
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
  test.each([undefined, "session-1"])(
    "restores keyboard focus and allows reselecting the original workspace while switching in %s",
    async (paneSessionId) => {
      const selectOriginal = vi.fn(async () => true);
      function Harness() {
        const [pending, setPending] = useState<DesktopRuntime["pendingWorkspaceSwitches"]>(
          new Map(),
        );
        const selectNone = async () => {
          setPending(new Map([[paneSessionId, { workspaceBinding: "none", selectGit: vi.fn() }]]));
          return true;
        };
        const runtime = {
          ...createRuntime(),
          pendingWorkspaceSwitches: pending,
          switchWorkspaceRoot: selectOriginal,
          switchPaneWorkspace: selectOriginal,
          switchToNoWorkspaceBinding: selectNone,
          switchPaneToNoWorkspaceBinding: selectNone,
        };
        return <DockHarness runtime={runtime} paneSessionId={paneSessionId} />;
      }
      render(<Harness />);
      const trigger = screen.getByRole("combobox", { name: "Select Workspace" });
      const openMenu = async () => {
        fireEvent.keyDown(trigger, { key: "ArrowDown" });
        return screen.findByRole("combobox", { name: i18n.t("app.searchWorkspace") });
      };
      trigger.focus();
      const input = await openMenu();
      fireEvent.keyDown(input, { key: "ArrowDown" });
      fireEvent.keyDown(input, { key: "Enter" });
      await waitFor(() => expect(trigger.textContent).toContain("No Workspace"));
      await waitFor(() => expect(document.activeElement).toBe(trigger));
      const reopened = await openMenu();
      fireEvent.keyDown(reopened, { key: "ArrowUp" });
      fireEvent.keyDown(reopened, { key: "Enter" });
      expect(selectOriginal).toHaveBeenCalledWith(
        ...(paneSessionId ? [paneSessionId] : []),
        "/workspace",
      );
    },
  );

  test("keeps Git controls interactive and fills an open branch picker from the target repository", async () => {
    const runtime = createRuntime();
    runtime.pendingWorkspaceSwitches = new Map([
      [
        undefined,
        {
          workspaceBinding: "project",
          workspaceRoot: "/next",
          selectGit: vi.fn(),
        },
      ],
    ]);
    const { rerender } = render(
      <DockHarness
        runtime={runtime}
        git={{ isRepository: true, branch: "old", branches: ["old"] }}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Select Branch" });
    const location = screen.getByRole("button", { name: "Select Work Location" });
    location.focus();
    expect(document.activeElement).toBe(location);
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    await waitFor(() => expect(trigger.getAttribute("aria-expanded")).toBe("true"));
    expect(screen.queryByRole("option", { name: "old" })).toBeNull();
    rerender(<DockHarness git={{ isRepository: true, branch: "next", branches: ["next"] }} />);
    expect(await screen.findByRole("option", { name: "next" })).toBeTruthy();
  });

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
