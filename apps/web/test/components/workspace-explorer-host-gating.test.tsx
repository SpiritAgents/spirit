/**
 * @vitest-environment jsdom
 */
import "./setup";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

import { WorkspaceFilesPanel } from "@/components/workspace-files-panel";
import { WORKSPACE_ENTRY_DRAG_MIME } from "@/components/workspace-files-panel/helpers";
import i18n from "@/lib/i18n";

const hostApiState = vi.hoisted(() => ({
  kind: "web" as "web" | "electron",
  api: {
    renameWorkspaceEntry: vi.fn(async () => {
      throw new Error(
        "Workspace file shell actions are only available in the Electron desktop app.",
      );
    }),
    moveWorkspaceEntry: vi.fn(async () => ({ relativePath: "src/readme.md" })),
    createWorkspaceEntry: vi.fn(async () => ({ relativePath: "untitled.txt" })),
    trashWorkspaceEntry: vi.fn(async () => {}),
    forceDeleteWorkspaceEntry: vi.fn(async () => {}),
    revealWorkspacePath: vi.fn(async () => {}),
  },
}));

vi.mock("@/hooks/useHostApi", () => ({
  useHostApi: () => ({
    api: hostApiState.api,
    kind: hostApiState.kind,
    error: "",
    ready: true,
  }),
}));

const listExplorerChildren = vi.fn(async (relativePath: string) => {
  if (relativePath === "") {
    return {
      entries: [
        { name: "src", kind: "dir" as const },
        { name: "readme.md", kind: "file" as const },
      ],
    };
  }
  return { entries: [] };
});

describe("WorkspaceFilesPanel host gating and rename accessibility", () => {
  beforeEach(() => {
    if (typeof globalThis.ResizeObserver === "undefined") {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    hostApiState.kind = "web";
    vi.clearAllMocks();
  });

  it("disables Rename in context menu and disables drag-to-move on Web Host", async () => {
    render(
      <TooltipProvider>
        <WorkspaceFilesPanel
          workspaceRoot="/workspace"
          plan={{ path: "", exists: false }}
          listExplorerChildren={listExplorerChildren}
        />
      </TooltipProvider>,
    );

    const fileRow = await screen.findByRole("treeitem", { name: "readme.md" });
    const dirRow = await screen.findByRole("treeitem", { name: "src" });

    expect(fileRow.getAttribute("draggable")).toBeNull();
    expect(dirRow.getAttribute("draggable")).toBeNull();
    expect(dirRow.getAttribute("data-explorer-folder-drop")).toBeNull();

    // Dropping a dragged workspace entry on Web Host must not open a move confirmation dialog.
    fireEvent.drop(dirRow, {
      dataTransfer: {
        getData: (mime: string) =>
          mime === WORKSPACE_ENTRY_DRAG_MIME
            ? JSON.stringify({ relativePath: "readme.md", kind: "file" })
            : "",
      },
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();

    // Opening the context menu on Web Host disables Rename with the desktop-only tooltip.
    fireEvent.contextMenu(fileRow);
    const renameItem = await screen.findByRole("menuitem", { name: i18n.t("workspace.rename") });
    expect(renameItem.getAttribute("aria-disabled")).toBe("true");
    expect(renameItem.getAttribute("data-disabled")).not.toBeNull();
    expect(renameItem.getAttribute("title")).toBe(i18n.t("workspace.electronDesktopOnly"));
  });

  it("enables drag-to-move and accessible inline rename with alert error semantics on Electron", async () => {
    hostApiState.kind = "electron";
    hostApiState.api.renameWorkspaceEntry.mockRejectedValueOnce(new Error("Target already exists"));

    render(
      <TooltipProvider>
        <WorkspaceFilesPanel
          workspaceRoot="/workspace"
          plan={{ path: "", exists: false }}
          listExplorerChildren={listExplorerChildren}
        />
      </TooltipProvider>,
    );

    const fileRow = await screen.findByRole("treeitem", { name: "readme.md" });
    const dirRow = await screen.findByRole("treeitem", { name: "src" });

    expect(fileRow.getAttribute("draggable")).toBe("true");
    expect(dirRow.getAttribute("draggable")).toBe("true");
    expect(dirRow.getAttribute("data-explorer-folder-drop")).toBe("src");

    fireEvent.contextMenu(fileRow);
    const renameItem = await screen.findByRole("menuitem", { name: i18n.t("workspace.rename") });
    expect(renameItem.getAttribute("aria-disabled")).not.toBe("true");
    expect(renameItem.getAttribute("title")).toBeNull();

    fireEvent.click(renameItem);

    const input = await screen.findByRole("textbox", { name: i18n.t("workspace.rename") });
    expect(input.getAttribute("aria-label")).toBe(i18n.t("workspace.rename"));

    fireEvent.change(input, { target: { value: "renamed.md" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      const alert = screen.getByRole("alert");
      expect(alert.textContent).toBe("Target already exists");
      expect(input.getAttribute("aria-invalid")).toBe("true");
      expect(input.getAttribute("aria-describedby")).toBe(alert.id);
    });
  });
});
