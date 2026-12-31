/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
  function renderWorktrees() {
    const switchWorkspaceRoot = vi.fn(async () => true);
    const setWorkLocation = vi.fn(async () => true);
    render(
      <DockHarness
        runtime={{ ...createRuntime(), switchWorkspaceRoot, setWorkLocation }}
        git={{
          isRepository: true,
          worktrees: [{ path: "/trees/feature", isMain: false, isCurrent: false }],
        }}
      />,
    );
    return {
      location: screen.getByRole("button", { name: "Select Work Location" }),
      switchWorkspaceRoot,
      setWorkLocation,
    };
  }

  test.each(["New Worktree", "feature"])(
    "keeps Enter on %s when crossing the open submenu trigger",
    async (label) => {
      const { location, switchWorkspaceRoot, setWorkLocation } = renderWorktrees();
      fireEvent.click(location);
      const trigger = await screen.findByRole("menuitem", { name: "Worktrees" });
      fireEvent.pointerMove(trigger, { pointerType: "mouse", clientX: 10 });
      const input = await screen.findByPlaceholderText("Search worktrees");
      await waitFor(() => expect(document.activeElement).toBe(input));
      fireEvent.pointerMove(trigger, { pointerType: "mouse", clientX: 23 });
      fireEvent.pointerMove(screen.getByText(label), { pointerType: "mouse", clientX: 90 });
      expect(document.activeElement).toBe(input);
      fireEvent.keyDown(input, { key: "Enter" });
      if (label === "feature")
        expect(switchWorkspaceRoot).toHaveBeenCalledExactlyOnceWith("/trees/feature");
      else expect(setWorkLocation).toHaveBeenCalledExactlyOnceWith("worktree");
    },
  );

  test.each(["New Worktree", "feature", "cancel", "short", "another pointer"])(
    "handles a held opening press released over a worktree: %s",
    async (scenario) => {
      const { location, switchWorkspaceRoot, setWorkLocation } = renderWorktrees();
      const pointer = {
        pointerType: "mouse",
        pointerId: 7,
        button: 0,
        isPrimary: true,
        bubbles: true,
      };
      const down = new PointerEvent("pointerdown", pointer);
      fireEvent(location, down);
      const trigger = await screen.findByRole("menuitem", { name: "Worktrees" });
      fireEvent.pointerMove(trigger, { ...pointer, clientX: 20, buttons: 1 });
      const row = await screen.findByText(
        scenario === "New Worktree" ? scenario : "/trees/feature",
      );
      fireEvent.pointerMove(row, { ...pointer, clientX: 90, buttons: 1 });
      if (scenario === "cancel") fireEvent.pointerCancel(row, pointer);
      const up = new PointerEvent("pointerup", {
        ...pointer,
        pointerId: scenario === "another pointer" ? 8 : 7,
      });
      Object.defineProperty(up, "timeStamp", {
        value: down.timeStamp + (scenario === "short" ? 199 : 200),
      });
      fireEvent(row, up);
      if (scenario === "feature")
        expect(switchWorkspaceRoot).toHaveBeenCalledExactlyOnceWith("/trees/feature");
      else if (scenario === "New Worktree")
        expect(setWorkLocation).toHaveBeenCalledExactlyOnceWith("worktree");
      else {
        expect(switchWorkspaceRoot).not.toHaveBeenCalled();
        expect(setWorkLocation).not.toHaveBeenCalled();
        fireEvent.click(row);
        expect(switchWorkspaceRoot).toHaveBeenCalledExactlyOnceWith("/trees/feature");
      }
    },
  );

  test("keeps clipped rows still on hover without suppressing wheel or keyboard scrolling", async () => {
    const { location } = renderWorktrees();
    fireEvent.click(location);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Worktrees" }));
    const input = await screen.findByPlaceholderText("Search worktrees");
    const row = screen.getByRole("option", { name: /feature/ });
    const list = row.closest<HTMLElement>("[data-slot=scroll-area-viewport]")!;
    list.style.overflowY = "auto";
    Object.defineProperties(list, { scrollHeight: { value: 1000 }, clientHeight: { value: 200 } });
    Object.defineProperty(row, "offsetHeight", { value: 48 });
    vi.spyOn(row, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 483 - list.scrollTop, 100, 48),
    );
    list.scrollTop = 518;
    fireEvent.pointerMove(row, { pointerType: "mouse", clientX: 20 });
    expect(input.getAttribute("aria-activedescendant")).toBe(row.id);
    expect(list.scrollTop).toBe(518);
    list.scrollTop = 522;
    fireEvent.scroll(list);
    await act(async () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    expect(list.scrollTop).toBe(522);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(list.scrollTop).toBe(483);
  });

  test("accepts input immediately and preserves keyboard navigation through submenu entry", async () => {
    const { location, switchWorkspaceRoot, setWorkLocation } = renderWorktrees();
    fireEvent.click(location);
    const trigger = await screen.findByRole("menuitem", { name: "Worktrees" });
    vi.useFakeTimers();
    try {
      const open = async () => {
        fireEvent.keyDown(trigger, { key: "ArrowRight" });
        await act(async () => vi.advanceTimersByTimeAsync(0));
        const input = screen.getByRole<HTMLInputElement>("combobox", { name: "Search worktrees" });
        expect(document.activeElement).toBe(input);
        return input;
      };
      act(() => trigger.focus());
      const search = await open();
      fireEvent.input(search, { target: { value: "feat" } });
      fireEvent.keyDown(search, { key: "Enter", isComposing: true });
      expect(switchWorkspaceRoot).not.toHaveBeenCalled();
      fireEvent.keyDown(search, { key: "Escape" });
      await act(async () => vi.advanceTimersByTimeAsync(300));
      expect(document.activeElement).toBe(trigger);

      const input = await open();
      expect(input.value).toBe("");
      const tree = screen.getByRole("option", { name: /feature/ });
      const create = screen.getByRole("option", { name: "New Worktree" });
      const active = () => document.getElementById(input.getAttribute("aria-activedescendant")!);
      expect(active()).toBe(create);
      fireEvent.keyDown(input, { key: "ArrowDown" });
      expect(active()).toBe(tree);
      expect(document.activeElement).toBe(input);
      await act(async () => vi.advanceTimersByTimeAsync(300));
      fireEvent.keyDown(input, { key: "ArrowUp" });
      expect(active()).toBe(create);
      expect(document.activeElement).toBe(input);
      fireEvent.input(input, { target: { value: "unmatched" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(setWorkLocation).not.toHaveBeenCalled();
      expect(switchWorkspaceRoot).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(input);
      fireEvent.input(input, { target: { value: "feat" } });
      expect(active()).toBe(screen.getByRole("option", { name: /feature/ }));
      fireEvent.keyDown(input, { key: "Enter" });
      expect(switchWorkspaceRoot).toHaveBeenCalledExactlyOnceWith("/trees/feature");
    } finally {
      vi.useRealTimers();
    }
  });

  test("reveals the first matching worktree after scrolling deep into a long list", async () => {
    const switchWorkspaceRoot = vi.fn(async () => true);
    const worktrees = Array.from({ length: 60 }, (_, index) => ({
      path: `/trees/project-${index}`,
      isMain: false,
      isCurrent: false,
    }));
    render(
      <DockHarness
        runtime={{ ...createRuntime(), switchWorkspaceRoot }}
        git={{ isRepository: true, worktrees }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Select Work Location" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Worktrees" }), { detail: 1 });
    const input = await screen.findByPlaceholderText("Search worktrees");
    await waitFor(() => expect(document.activeElement).toBe(input));
    const list = screen
      .getByRole("option", { name: /project-0/ })
      .closest<HTMLElement>("[data-slot=scroll-area-viewport]")!;
    list.scrollTop = 1400;
    fireEvent.scroll(list);
    fireEvent.input(input, { target: { value: "/trees/" } });
    expect(list.scrollTop).toBe(0);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(switchWorkspaceRoot).toHaveBeenCalledExactlyOnceWith("/trees/project-0");
  });

  test.each([undefined, "session-1"])(
    "targets the matching checkout by full path in %s",
    async (paneSessionId) => {
      const switchRoot = vi.fn(async () => true);
      const runtime = {
        ...createRuntime(),
        switchWorkspaceRoot: switchRoot,
        switchPaneWorkspace: switchRoot,
      };
      const git = {
        isRepository: true,
        branch: "main",
        branches: ["main", "one", "two"],
        worktrees: [
          { path: "/workspace", isMain: true, isCurrent: true, branch: "main" },
          { path: "/one/project", isMain: false, isCurrent: false, branch: "one" },
          { path: "/two/project", isMain: false, isCurrent: false, branch: "two" },
        ],
      };
      const { rerender } = render(
        <DockHarness runtime={runtime} git={git} paneSessionId={paneSessionId} />,
      );
      const location = screen.getByRole("button", { name: "Select Work Location" });
      fireEvent.click(location);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Worktrees" }));
      const input = await screen.findByPlaceholderText("Search worktrees");
      expect(screen.getAllByText("project")).toHaveLength(2);
      fireEvent.input(input, { target: { value: "TWO/" } });
      expect(screen.queryByText("/one/project")).toBeNull();
      fireEvent.keyDown(input, { key: "Enter" });
      expect(switchRoot).toHaveBeenCalledWith(
        ...(paneSessionId ? [paneSessionId] : []),
        "/two/project",
      );
      const linked = {
        ...git,
        branch: "two",
        worktrees: git.worktrees.map((tree) => ({ ...tree, isCurrent: tree.branch === "two" })),
      };
      rerender(<DockHarness runtime={runtime} git={linked} paneSessionId={paneSessionId} />);
      await waitFor(() => expect(location.textContent).toBe("project"));
      const branch = screen.getByRole("combobox", { name: "Select Branch" });
      expect(branch.textContent).toBe("two");
      fireEvent.keyDown(branch, { key: "ArrowDown" });
      const occupied = await screen.findByRole("option", {
        name: /main.*Checked out in .*workspace/,
      });
      expect(occupied.getAttribute("aria-disabled")).toBe("true");
      expect(screen.getByRole("option", { name: "two" }).getAttribute("aria-disabled")).not.toBe(
        "true",
      );
      rerender(
        <DockHarness
          runtime={runtime}
          git={{ ...linked, workLocation: "worktree" }}
          paneSessionId={paneSessionId}
        />,
      );
      expect(location.textContent).toBe("New Worktree");
      expect(
        (await screen.findByRole("option", { name: "main" })).getAttribute("aria-disabled"),
      ).not.toBe("true");
    },
  );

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
