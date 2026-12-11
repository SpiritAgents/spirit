/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { ThreadSidebar } from "@/components/thread-sidebar";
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

function createSessions(): SessionListItem[] {
  return [
    {
      sessionId: "pinned-1",
      displayName: "Pinned Thread",
      modifiedAtUnixMs: 3000,
      workspaceRoot: "/workspace/alpha",
      pinnedAtUnixMs: 2500,
      transcriptPath: "/home/demo/.spirit/pinned-1.jsonl",
    },
    {
      sessionId: "ws-1",
      displayName: "Workspace Thread",
      modifiedAtUnixMs: 2000,
      workspaceRoot: "/workspace/alpha",
      transcriptPath: "/home/demo/.spirit/ws-1.jsonl",
    },
    {
      sessionId: "unbound-1",
      displayName: "Unbound Thread",
      modifiedAtUnixMs: 1000,
      workspaceRoot: USER_HOME,
      transcriptPath: "/home/demo/.spirit/unbound-1.jsonl",
    },
  ];
}

function renderSidebar(overrides: Partial<Parameters<typeof ThreadSidebar>[0]> = {}) {
  const onSelectSession = vi.fn();
  const onTogglePinSession = vi.fn();
  const onRenameSession = vi.fn();
  const onDeleteSession = vi.fn();

  const view = render(
    <TooltipProvider>
      <ThreadSidebar
        narrow={false}
        userHomeDirectory={USER_HOME}
        sessions={createSessions()}
        activeSessionId="pinned-1"
        onSelectSession={onSelectSession}
        onNewThread={vi.fn()}
        onOpenSettings={vi.fn()}
        onTogglePinSession={onTogglePinSession}
        onRenameSession={onRenameSession}
        onDeleteSession={onDeleteSession}
        {...overrides}
      />
    </TooltipProvider>,
  );

  return { view, onSelectSession, onTogglePinSession, onRenameSession, onDeleteSession };
}

test("thread rows do not render inline pin or unpin buttons on hover or focus", () => {
  const { onSelectSession } = renderSidebar();

  const pinnedRow = screen.getByRole("button", { name: "Pinned Thread" });
  const workspaceRow = screen.getByRole("button", { name: "Workspace Thread" });
  const unboundRow = screen.getByRole("button", { name: "Unbound Thread" });

  expect(pinnedRow.getAttribute("data-session-id")).toBe("pinned-1");
  expect(workspaceRow.getAttribute("data-session-id")).toBe("ws-1");
  expect(unboundRow.getAttribute("data-session-id")).toBe("unbound-1");

  for (const row of [pinnedRow, workspaceRow, unboundRow]) {
    fireEvent.mouseEnter(row);
    fireEvent.focus(row);
  }

  expect(screen.queryByRole("button", { name: "Pin" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Unpin" })).toBeNull();

  fireEvent.click(workspaceRow);
  expect(onSelectSession).toHaveBeenCalledWith("ws-1");
});

test("right-clicking thread rows toggles pin via context menu in all sections", async () => {
  const { onTogglePinSession } = renderSidebar();

  fireEvent.contextMenu(screen.getByRole("button", { name: "Pinned Thread" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Unpin" }));
  expect(onTogglePinSession).toHaveBeenLastCalledWith("pinned-1", false);

  fireEvent.contextMenu(screen.getByRole("button", { name: "Workspace Thread" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
  expect(onTogglePinSession).toHaveBeenLastCalledWith("ws-1", true);

  fireEvent.contextMenu(screen.getByRole("button", { name: "Unbound Thread" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
  expect(onTogglePinSession).toHaveBeenLastCalledWith("unbound-1", true);
});

test("context menu pin item is gated by onTogglePinSession independently of onRenameSession", async () => {
  const { onTogglePinSession, view } = renderSidebar({
    onRenameSession: undefined,
    onDeleteSession: undefined,
  });

  fireEvent.contextMenu(screen.getByRole("button", { name: "alpha" }));
  expect(screen.queryByRole("menu")).toBeNull();

  fireEvent.contextMenu(screen.getByRole("button", { name: "Workspace Thread" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Pin" }));
  expect(onTogglePinSession).toHaveBeenCalledWith("ws-1", true);

  view.unmount();

  const removeOnly = renderSidebar({
    onTogglePinSession: undefined,
    onRenameSession: undefined,
    onDeleteSession: undefined,
    onRemoveWorkspace: vi.fn(),
  });
  fireEvent.contextMenu(screen.getByRole("button", { name: "Workspace Thread" }));
  expect(screen.queryByRole("menu")).toBeNull();
  removeOnly.view.unmount();

  renderSidebar({
    onTogglePinSession: undefined,
  });
  fireEvent.contextMenu(screen.getByRole("button", { name: "Workspace Thread" }));
  await screen.findByRole("menuitem", { name: "Rename" });
  expect(screen.queryByRole("menuitem", { name: "Pin" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Unpin" })).toBeNull();
});
