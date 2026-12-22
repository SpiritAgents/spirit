/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import i18n from "@/lib/i18n";
import { ThreadSidebar } from "@/components/thread-sidebar";
import {
  buildWorkspaceGroups,
  partitionSessionsForSidebar,
} from "@/components/thread-sidebar/session-grouping";
import { ConversationSplitProvider } from "@/contexts/conversation-split-context";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { installMacControlEnterActivationGuard } from "@spiritagent/ui/context-menu";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { DesktopSnapshot, SessionListItem } from "@spiritagent/api/types";

vi.mock("@/hooks/useHostApi", () => ({
  useHostApi: () => ({
    api: null,
    kind: "web",
    ready: false,
    error: "",
  }),
}));

beforeEach(() => {
  localStorage.clear();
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

function sidebar(overrides: Partial<Parameters<typeof ThreadSidebar>[0]> = {}) {
  return (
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
    </TooltipProvider>
  );
}

function renderSidebar(overrides: Partial<Parameters<typeof ThreadSidebar>[0]> = {}) {
  return render(sidebar(overrides));
}

test("sidebar page contributions update in place and select their owner in both rail modes", () => {
  const onOpenExtensionPage = vi.fn();
  const page = {
    name: "Notes",
    extensionId: "personal/demo",
    contributionId: "notes",
    icon: { type: "spirit", name: "globe" } as const,
    version: "1.0.0",
    path: "notes.html",
    capabilities: ["ui"],
  };
  const { rerender } = renderSidebar({ onOpenExtensionPage });
  const button = { name: page.name };
  expect(screen.queryByRole("button", button)).toBeNull();
  rerender(sidebar({ extensionPages: [page], onOpenExtensionPage }));
  fireEvent.click(screen.getByRole("button", button));
  expect(onOpenExtensionPage).toHaveBeenCalledWith(page);
  rerender(
    sidebar({
      narrow: true,
      extensionPages: [page],
      activeExtensionPage: { ...page },
      onOpenExtensionPage,
    }),
  );
  expect(screen.getByRole("button", button).getAttribute("aria-current")).toBe("page");
  rerender(sidebar({ narrow: true, onOpenExtensionPage }));
  expect(screen.queryByRole("button", button)).toBeNull();
});

test.each([
  { section: "Pinned", first: "Pinned Alpha", second: "Pinned Beta", back: "ArrowUp" },
  { section: "No Workspace", first: "Unbound Alpha", second: "Unbound Beta", back: "Home" },
])(
  "$section supports roving focus independently of its header",
  async ({ section, first, second, back }) => {
    renderSidebar();
    const header = screen.getByRole("button", { name: section });
    const nav = screen.getByRole("navigation", { name: section });
    const alpha = within(nav).getByRole("button", { name: first });
    const beta = within(nav).getByRole("button", { name: second });

    expect(header.tabIndex).toBe(0);
    expect(nav.tabIndex).toBe(0);
    act(() => nav.focus());
    expect(document.activeElement).toBe(alpha);

    fireEvent.keyDown(alpha, { key: "ArrowDown" });
    await flushRovingFocus();
    expect(document.activeElement).toBe(beta);

    fireEvent.keyDown(beta, { key: back });
    await flushRovingFocus();
    expect(document.activeElement).toBe(alpha);
  },
);

test("entering pinned or no-workspace lists focuses the active session when selected", () => {
  const { rerender } = renderSidebar({ activeSessionId: "pinned-2" });

  const pinnedNav = screen.getByRole("navigation", { name: "Pinned" });
  act(() => {
    pinnedNav.focus();
  });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Pinned Beta" }));

  rerender(sidebar({ activeSessionId: "unbound-2" }));

  const unboundNav = screen.getByRole("navigation", { name: "No Workspace" });
  act(() => {
    unboundNav.focus();
  });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Unbound Beta" }));
});

test("collapsing Pinned keeps its header tabbable and hides navigation until re-expanded", () => {
  renderSidebar();

  const pinnedHeader = screen.getByRole("button", { name: "Pinned" });
  fireEvent.click(pinnedHeader);
  expect(pinnedHeader.getAttribute("aria-expanded")).toBe("false");
  expect(pinnedHeader.tabIndex).toBe(0);
  expect(screen.queryByRole("navigation", { name: "Pinned" })).toBeNull();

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

  fireEvent.keyDown(pinnedAlpha, { key: "F10", shiftKey: true });

  const unpinItem = await screen.findByRole("menuitem", { name: "Unpin" });
  expect(screen.getByRole("menuitem", { name: "Rename" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Delete" })).toBeTruthy();

  fireEvent.click(unpinItem);
  expect(onTogglePinSession).toHaveBeenCalledWith("pinned-1", false);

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

    expect(fireEvent.keyDown(pinnedAlpha, { key: "Enter", ctrlKey: true })).toBe(false);
    expect(onSelectSession).not.toHaveBeenCalled();
    expect(await screen.findByRole("menuitem", { name: "Unpin" })).toBeTruthy();

    fireEvent.keyDown(document.activeElement ?? pinnedAlpha, { key: "Escape" });

    const workspaceRow = screen.getByRole("button", { name: "alpha" });
    const expandedBefore = workspaceRow.getAttribute("aria-expanded");
    act(() => {
      workspaceRow.focus();
    });
    expect(fireEvent.keyDown(workspaceRow, { key: "Enter", ctrlKey: true })).toBe(false);
    expect(workspaceRow.getAttribute("aria-expanded")).toBe(expandedBefore);
    expect(await screen.findByRole("menuitem", { name: "Remove" })).toBeTruthy();

    fireEvent.keyDown(document.activeElement ?? workspaceRow, { key: "Escape" });

    const pinnedHeader = screen.getByRole("button", { name: "Pinned" });
    act(() => {
      pinnedHeader.focus();
    });
    expect(fireEvent.keyDown(pinnedHeader, { key: "Enter", ctrlKey: true })).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
  } finally {
    disposeGuard();
    platformSpy.mockRestore();
  }
});

test("the active session suppresses blocked and completed announcements while background rows expose their status", () => {
  const sessions = createSessions().map((session) => ({
    ...session,
    isBusy: session.sessionId === "pinned-1",
    isBlocked: session.sessionId === "ws-1" || session.sessionId === "ws-2",
  }));
  renderSidebar({ sessions, unseenCompletedSessionIds: new Set(["ws-1", "unbound-1"]) });
  const active = screen.getByRole("button", { name: "Workspace Thread 1" });
  expect(within(active).queryByRole("status")).toBeNull();
  for (const [title, label] of [
    ["Pinned Alpha", "common.running"],
    ["Workspace Thread 2", "threadSidebar.threadBlocked"],
    ["Unbound Alpha", "threadSidebar.threadCompleted"],
  ] as const) {
    const name = i18n.t(label);
    const button = screen.getByRole("button", { name: `${title}, ${name}` });
    within(button).getByRole("status", { name });
  }
});

test("right-clicking session rows toggles pin across sections without rename or delete access", async () => {
  const onTogglePinSession = vi.fn();
  renderSidebar({
    onTogglePinSession,
    onRenameSession: undefined,
    onDeleteSession: undefined,
    onRemoveWorkspace: undefined,
  });
  fireEvent.contextMenu(screen.getByRole("button", { name: "alpha" }));
  expect(screen.queryByRole("menu")).toBeNull();
  for (const [name, sessionId, pinned] of [
    ["Pinned Alpha", "pinned-1", false],
    ["Workspace Thread 1", "ws-1", true],
    ["Unbound Alpha", "unbound-1", true],
  ] as const) {
    fireEvent.contextMenu(screen.getByRole("button", { name }), { button: 2 });
    const item = await screen.findByRole("menuitem", { name: pinned ? "Pin" : "Unpin" });
    await act(async () => {
      fireEvent.click(item);
    });
    expect(onTogglePinSession).toHaveBeenLastCalledWith(sessionId, pinned);
  }
});

test("workspace actions alone cannot open session menus or enable pinning", async () => {
  const { rerender } = renderSidebar({
    onTogglePinSession: undefined,
    onRenameSession: undefined,
    onDeleteSession: undefined,
  });
  fireEvent.contextMenu(screen.getByRole("button", { name: "Workspace Thread 1" }));
  expect(screen.queryByRole("menu")).toBeNull();

  rerender(sidebar({ onTogglePinSession: undefined }));
  fireEvent.contextMenu(screen.getByRole("button", { name: "Workspace Thread 1" }));
  await screen.findByRole("menuitem", { name: "Rename" });
  expect(screen.queryByRole("menuitem", { name: /^(Un)?Pin$/i })).toBeNull();
});

test("inline double-click rename, session drag, and git tooltip title suppression preserve parity", async () => {
  const onRenameSession = vi.fn(async () => {});
  const sessions = createSessions().map((session) =>
    session.sessionId === "ws-1" ? { ...session, gitBranch: "feat/sidebar-perf" } : session,
  );
  const splitRuntime = {
    apiReady: true,
    sessions,
    setVisiblePaneSessions: vi.fn(async () => {}),
    setLayoutNavigationPending: vi.fn(async () => {}),
    focusPaneSession: vi.fn(async () => {}),
    syncSplitPaneSessions: vi.fn(async () => {}),
    beginSplitPaneSession: vi.fn(async () => ({ sessionId: "session-new" })),
    switchWorkspaceRoot: vi.fn(async () => ({ status: "skipped" })),
    beginSideChatPaneSession: vi.fn(async () => ({ sessionId: "session-side" })),
    forkSessionIntoSideChat: vi.fn(async () => true),
    deleteSession: vi.fn(async () => {}),
    closeSplitPaneSession: vi.fn(async () => {}),
    openSession: vi.fn(async () => {}),
  } as unknown as DesktopRuntime;
  const splitSnapshot = {
    activeSession: { sessionId: "ws-1" },
    conversation: { messages: [] },
  } as unknown as DesktopSnapshot;

  render(
    <TooltipProvider delayDuration={0}>
      <ConversationSplitProvider runtime={splitRuntime} snapshot={splitSnapshot}>
        <ThreadSidebar
          narrow={false}
          userHomeDirectory={USER_HOME}
          sessions={sessions}
          activeSessionId="ws-1"
          onSelectSession={vi.fn()}
          onNewThread={vi.fn()}
          onOpenSettings={vi.fn()}
          onTogglePinSession={vi.fn()}
          onRenameSession={onRenameSession}
          onDeleteSession={vi.fn()}
          onRemoveWorkspace={vi.fn()}
        />
      </ConversationSplitProvider>
    </TooltipProvider>,
  );

  const ws1Button = screen.getByRole("button", { name: "Workspace Thread 1" });
  expect(ws1Button.draggable).toBe(true);
  // Rows with gitBranch inside SessionListGitTooltip suppress native title in favor of rich tooltip.
  const ws1Label = within(ws1Button).getByText("Workspace Thread 1");
  expect(ws1Label.getAttribute("title")).toBeNull();

  const ws2Button = screen.getByRole("button", { name: "Workspace Thread 2" });
  expect(within(ws2Button).getByText("Workspace Thread 2").getAttribute("title")).toBe(
    "Workspace Thread 2",
  );

  // Drag start populates drag transfer data cleanly.
  const setData = vi.fn();
  fireEvent.dragStart(ws1Button, { dataTransfer: { setData, effectAllowed: "" } });
  expect(setData).toHaveBeenCalled();
  fireEvent.dragEnd(ws1Button);

  // Double-click enters inline rename and commits on Enter.
  fireEvent.doubleClick(ws1Button);
  const renameInput = screen.getByRole("textbox", { name: /rename/i });
  fireEvent.change(renameInput, { target: { value: "Renamed Thread 1" } });
  await act(async () => {
    fireEvent.keyDown(renameInput, { key: "Enter" });
  });
  expect(onRenameSession).toHaveBeenCalledWith("ws-1", "Renamed Thread 1");
  expect(renameInput.isConnected).toBe(false);
});

test("partitionSessionsForSidebar and buildWorkspaceGroups normalize case and trailing separators consistently", () => {
  const sessions: SessionListItem[] = [
    {
      sessionId: "home-win",
      displayName: "Home Windows",
      modifiedAtUnixMs: 1000,
      workspaceRoot: "C:\\Users\\Demo",
      transcriptPath: "/t/1.jsonl",
    },
    {
      sessionId: "proj-a",
      displayName: "Proj A",
      modifiedAtUnixMs: 2000,
      workspaceRoot: "C:\\Work\\Repo\\",
      transcriptPath: "/t/2.jsonl",
    },
    {
      sessionId: "proj-b",
      displayName: "Proj B",
      modifiedAtUnixMs: 3000,
      workspaceRoot: "c:/work/repo///",
      transcriptPath: "/t/3.jsonl",
    },
  ];
  const { bound, unbound } = partitionSessionsForSidebar(sessions, "c:/users/demo");
  expect(unbound.map((s) => s.sessionId)).toEqual(["home-win"]);
  expect(bound.map((s) => s.sessionId)).toEqual(["proj-a", "proj-b"]);

  const groups = buildWorkspaceGroups(bound, undefined);
  expect(groups).toHaveLength(1);
  expect(groups[0]?.id).toBe("c:/work/repo");
  expect(groups[0]?.sessions.map((s) => s.sessionId)).toEqual(["proj-a", "proj-b"]);
});
