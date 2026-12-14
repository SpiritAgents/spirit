/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ThreadSidebar } from "@/components/thread-sidebar";
import { installMacControlEnterActivationGuard } from "@spiritagent/ui/context-menu";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { SessionListItem } from "@spiritagent/api/types";

vi.mock("@/hooks/useHostApi", () => ({
  useHostApi: () => ({
    api: null,
    kind: "web",
    ready: false,
    error: "",
  }),
}));

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

beforeEach(() => {
  localStorage.clear();
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

const USER_HOME = "/home/demo";

async function flushRovingFocus() {
  await act(async () => {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

function createSessions(): SessionListItem[] {
  return [
    {
      sessionId: "pinned-1",
      displayName: "Pinned Alpha",
      modifiedAtUnixMs: 6000,
      workspaceRoot: "/workspace/alpha",
      pinnedAtUnixMs: 5500,
      transcriptPath: "/home/demo/.spirit/pinned-1.jsonl",
    },
    {
      sessionId: "pinned-2",
      displayName: "Pinned Beta",
      modifiedAtUnixMs: 5000,
      workspaceRoot: USER_HOME,
      pinnedAtUnixMs: 5000,
      transcriptPath: "/home/demo/.spirit/pinned-2.jsonl",
    },
    {
      sessionId: "ws-1",
      displayName: "Workspace Thread 1",
      modifiedAtUnixMs: 4000,
      workspaceRoot: "/workspace/alpha",
      transcriptPath: "/home/demo/.spirit/ws-1.jsonl",
    },
    {
      sessionId: "ws-2",
      displayName: "Workspace Thread 2",
      modifiedAtUnixMs: 3500,
      workspaceRoot: "/workspace/alpha",
      transcriptPath: "/home/demo/.spirit/ws-2.jsonl",
    },
    {
      sessionId: "unbound-1",
      displayName: "Unbound Alpha",
      modifiedAtUnixMs: 2000,
      workspaceRoot: USER_HOME,
      transcriptPath: "/home/demo/.spirit/unbound-1.jsonl",
    },
    {
      sessionId: "unbound-2",
      displayName: "Unbound Beta",
      modifiedAtUnixMs: 1000,
      workspaceRoot: USER_HOME,
      transcriptPath: "/home/demo/.spirit/unbound-2.jsonl",
    },
  ];
}

function renderSidebar(overrides: Partial<Parameters<typeof ThreadSidebar>[0]> = {}) {
  return render(
    <TooltipProvider delayDuration={0}>
      <ThreadSidebar
        narrow={false}
        userHomeDirectory={USER_HOME}
        sessions={createSessions()}
        activeSessionId="ws-1"
        onSelectSession={vi.fn()}
        onNewThread={vi.fn()}
        onOpenSettings={vi.fn()}
        onTogglePinSession={vi.fn()}
        onRenameSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onRemoveWorkspace={vi.fn()}
        {...overrides}
      />
    </TooltipProvider>,
  );
}

test("pinned and no-workspace lists sit inside collapsible content and accept roving focus entry", async () => {
  renderSidebar();

  const pinnedHeader = screen.getByRole("button", { name: "Pinned" });
  const pinnedNav = screen.getByRole("navigation", { name: "Pinned" });
  const pinnedAlpha = screen.getByRole("button", { name: "Pinned Alpha" });
  const pinnedBeta = screen.getByRole("button", { name: "Pinned Beta" });

  expect(pinnedHeader.tabIndex).toBe(0);
  expect(pinnedHeader.closest("nav")).toBeNull();
  expect(pinnedNav.closest('[data-slot="animated-collapse-content"]')).not.toBeNull();
  expect(pinnedNav.tabIndex).toBe(0);

  act(() => {
    pinnedNav.focus();
  });
  expect(document.activeElement).toBe(pinnedAlpha);

  fireEvent.keyDown(pinnedAlpha, { key: "ArrowDown" });
  await flushRovingFocus();
  expect(document.activeElement).toBe(pinnedBeta);

  fireEvent.keyDown(pinnedBeta, { key: "ArrowUp" });
  await flushRovingFocus();
  expect(document.activeElement).toBe(pinnedAlpha);

  const noWorkspaceHeader = screen.getByRole("button", { name: "No Workspace" });
  const unboundNav = screen.getByRole("navigation", { name: "No Workspace" });
  const unboundAlpha = screen.getByRole("button", { name: "Unbound Alpha" });
  const unboundBeta = screen.getByRole("button", { name: "Unbound Beta" });

  expect(noWorkspaceHeader.tabIndex).toBe(0);
  expect(noWorkspaceHeader.closest("nav")).toBeNull();
  expect(unboundNav.closest('[data-slot="animated-collapse-content"]')).not.toBeNull();
  expect(unboundNav.tabIndex).toBe(0);

  act(() => {
    unboundNav.focus();
  });
  expect(document.activeElement).toBe(unboundAlpha);

  fireEvent.keyDown(unboundAlpha, { key: "ArrowDown" });
  await flushRovingFocus();
  expect(document.activeElement).toBe(unboundBeta);

  fireEvent.keyDown(unboundBeta, { key: "Home" });
  await flushRovingFocus();
  expect(document.activeElement).toBe(unboundAlpha);
});

test("entering pinned or no-workspace lists focuses the active session when selected", () => {
  const { rerender } = renderSidebar({ activeSessionId: "pinned-2" });

  const pinnedNav = screen.getByRole("navigation", { name: "Pinned" });
  act(() => {
    pinnedNav.focus();
  });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pinned Beta" }));

  rerender(
    <TooltipProvider delayDuration={0}>
      <ThreadSidebar
        narrow={false}
        userHomeDirectory={USER_HOME}
        sessions={createSessions()}
        activeSessionId="unbound-2"
        onSelectSession={vi.fn()}
        onNewThread={vi.fn()}
        onOpenSettings={vi.fn()}
        onTogglePinSession={vi.fn()}
        onRenameSession={vi.fn()}
        onDeleteSession={vi.fn()}
        onRemoveWorkspace={vi.fn()}
      />
    </TooltipProvider>,
  );

  const unboundNav = screen.getByRole("navigation", { name: "No Workspace" });
  act(() => {
    unboundNav.focus();
  });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Unbound Beta" }));
});

test("collapsing pinned or no-workspace keeps the header tabbable and hides list focus until re-expanded", () => {
  renderSidebar();

  const pinnedHeader = screen.getByRole("button", { name: "Pinned" });
  fireEvent.click(pinnedHeader);
  expect(pinnedHeader.getAttribute("aria-expanded")).toBe("false");
  const pinnedContent = document.getElementById(pinnedHeader.getAttribute("aria-controls")!);
  expect(pinnedContent?.getAttribute("data-state")).toBe("closed");

  fireEvent.click(pinnedHeader);
  expect(pinnedHeader.getAttribute("aria-expanded")).toBe("true");
  const reopenedPinnedNav = screen.getByRole("navigation", { name: "Pinned" });
  expect(reopenedPinnedNav.tabIndex).toBe(0);
  act(() => {
    reopenedPinnedNav.focus();
  });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pinned Alpha" }));
});

test("right-clicking section headers does not trigger the thread row context menu", () => {
  renderSidebar();

  fireEvent.contextMenu(screen.getByRole("button", { name: "Pinned" }));
  expect(screen.queryByRole("menu")).toBeNull();
});

test("Shift+F10 and ContextMenu key open the row context menu on focused session and workspace rows", async () => {
  const onTogglePinSession = vi.fn();
  renderSidebar({ onTogglePinSession });

  const pinnedNav = screen.getByRole("navigation", { name: "Pinned" });
  const pinnedAlpha = screen.getByRole("button", { name: "Pinned Alpha" });

  act(() => {
    pinnedNav.focus();
  });
  expect(document.activeElement).toBe(pinnedAlpha);

  // Opening via Shift+F10 works without adding visible overflow buttons.
  fireEvent.keyDown(pinnedAlpha, { key: "F10", shiftKey: true });

  const unpinItem = await screen.findByRole("menuitem", { name: "Unpin" });
  expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Delete" })).toBeTruthy();

  fireEvent.click(unpinItem);
  expect(onTogglePinSession).toHaveBeenCalledWith("pinned-1", false);

  // ContextMenu key also opens the workspace group context menu.
  const workspaceRow = screen.getByRole("button", { name: "alpha" });
  act(() => {
    workspaceRow.focus();
  });
  fireEvent.keyDown(workspaceRow, { key: "ContextMenu" });

  const removeItem = await screen.findByRole("menuitem", { name: "Remove" });
  fireEvent.click(removeItem);
  expect(await screen.findByRole("alertdialog")).toBeTruthy();
});

test("macOS Control+Enter opens row context menus without activating session, workspace, or section header buttons", async () => {
  const platformSpy = vi.spyOn(window.navigator, "platform", "get").mockReturnValue("MacIntel");
  const disposeGuard = installMacControlEnterActivationGuard(document);
  try {
    const onSelectSession = vi.fn();
    renderSidebar({ onSelectSession });

    const pinnedNav = screen.getByRole("navigation", { name: "Pinned" });
    const pinnedAlpha = screen.getByRole("button", { name: "Pinned Alpha" });
    act(() => {
      pinnedNav.focus();
    });
    expect(document.activeElement).toBe(pinnedAlpha);

    const sessionKeyDown = new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      pinnedAlpha.dispatchEvent(sessionKeyDown);
    });
    expect(sessionKeyDown.defaultPrevented).toBe(true);
    expect(onSelectSession).not.toHaveBeenCalled();
    expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeTruthy();

    fireEvent.keyDown(document.activeElement ?? pinnedAlpha, { key: "Escape" });

    const workspaceRow = screen.getByRole("button", { name: "alpha" });
    const expandedBefore = workspaceRow.getAttribute("aria-expanded");
    act(() => {
      workspaceRow.focus();
    });
    const workspaceKeyDown = new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      workspaceRow.dispatchEvent(workspaceKeyDown);
    });
    expect(workspaceKeyDown.defaultPrevented).toBe(true);
    expect(workspaceRow.getAttribute("aria-expanded")).toBe(expandedBefore);
    expect(await screen.findByRole("menuitem", { name: "Remove" })).toBeTruthy();

    fireEvent.keyDown(document.activeElement ?? workspaceRow, { key: "Escape" });

    // Non-context-menu sidebar buttons (like Pinned section header) also prevent default on Control+Enter.
    const pinnedHeader = screen.getByRole("button", { name: "Pinned" });
    act(() => {
      pinnedHeader.focus();
    });
    const headerKeyDown = new KeyboardEvent("keydown", {
      key: "Enter",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      pinnedHeader.dispatchEvent(headerKeyDown);
    });
    expect(headerKeyDown.defaultPrevented).toBe(true);
    expect(screen.queryByRole("menu")).toBeNull();
  } finally {
    disposeGuard();
    platformSpy.mockRestore();
  }
});
