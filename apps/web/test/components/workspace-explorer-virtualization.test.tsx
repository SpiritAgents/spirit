/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

import { WorkspaceFilesPanel } from "@/components/workspace-files-panel";
import { flattenExplorerTree } from "@/components/workspace-files-panel/flatten-explorer-tree";
import { WORKSPACE_ENTRY_DRAG_MIME } from "@/components/workspace-files-panel/helpers";
import type { DirCacheEntry } from "@/components/workspace-files-panel/types";

const hostApiState = vi.hoisted(() => ({
  kind: "electron" as "web" | "electron",
  api: {
    renameWorkspaceEntry: vi.fn(async () => ({ relativePath: "renamed.ts" })),
    moveWorkspaceEntry: vi.fn(async () => ({ relativePath: "src/moved.ts" })),
    createWorkspaceEntry: vi.fn(async () => ({ relativePath: "new.ts" })),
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

beforeEach(() => {
  hostApiState.kind = "electron";
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("flattenExplorerTree", () => {
  test("preserves directory chain collapse, inline create placement, parent/first-child links, and ARIA metadata", () => {
    const cache: Record<string, DirCacheEntry> = {
      "": {
        status: "ready",
        entries: [
          { name: "src", kind: "dir" },
          { name: "README.md", kind: "file" },
        ],
      },
      src: {
        status: "ready",
        entries: [{ name: "nested", kind: "dir" }],
      },
      "src/nested": {
        status: "ready",
        entries: [
          { name: "a.ts", kind: "file" },
          { name: "b.ts", kind: "file" },
        ],
      },
    };

    const rows = flattenExplorerTree({
      rootRel: "",
      rootDepth: 0,
      cache,
      expanded: { "src/nested": true },
      creatingParentRel: "src/nested",
      creatingKind: "file",
    });

    expect(rows.map((row) => row.key)).toEqual([
      "entry:src",
      "create:src/nested:file",
      "entry:src/nested/a.ts",
      "entry:src/nested/b.ts",
      "entry:README.md",
    ]);

    const collapsedDir = rows[0]!;
    expect(collapsedDir.kind).toBe("entry");
    if (collapsedDir.kind === "entry") {
      expect(collapsedDir.displayName).toBe("src/nested");
      expect(collapsedDir.dirRel).toBe("src/nested");
      expect(collapsedDir.firstChildTabStopId).toBe("entry:src/nested/a.ts");
      expect(collapsedDir.parentTabStopId).toBeNull();
      expect(collapsedDir.ariaPosInSet).toBe(1);
      expect(collapsedDir.ariaSetSize).toBe(2);
    }

    const childA = rows[2]!;
    expect(childA.kind).toBe("entry");
    if (childA.kind === "entry") {
      expect(childA.depth).toBe(1);
      expect(childA.parentDirRel).toBe("src/nested");
      expect(childA.parentTabStopId).toBe("entry:src/nested");
      expect(childA.ariaPosInSet).toBe(1);
      expect(childA.ariaSetSize).toBe(2);
    }
  });
});

describe("WorkspaceFilesPanel virtualization and keyboard/a11y parity", () => {
  test("virtualizes a 1,500-entry directory into a bounded window of treeitem DOM nodes", async () => {
    const entries = Array.from({ length: 1500 }, (_, i) => ({
      name: `file-${String(i).padStart(4, "0")}.ts`,
      kind: "file" as const,
    }));
    const listExplorerChildren = vi.fn(async (rel: string) => ({
      entries: rel === "" ? entries : [],
    }));

    const rendered = render(
      <TooltipProvider>
        <WorkspaceFilesPanel
          workspaceRoot="/workspace"
          selectedEntryKey="workspace:file-0000.ts"
          listExplorerChildren={listExplorerChildren}
        />
      </TooltipProvider>,
    );

    const firstRow = await screen.findByRole("treeitem", {
      name: "file-0000.ts",
      selected: true,
    });
    expect(firstRow.getAttribute("aria-level")).toBe("1");
    expect(firstRow.getAttribute("aria-posinset")).toBe("1");
    expect(firstRow.getAttribute("aria-setsize")).toBe("1500");

    const mountedItems = rendered.container.querySelectorAll('[role="treeitem"]');
    expect(mountedItems.length).toBeGreaterThan(0);
    expect(mountedItems.length).toBeLessThan(100);
  });

  test("preserves ArrowRight/ArrowLeft expand, first-child, parent, collapse, and root focus navigation", async () => {
    const listExplorerChildren = vi.fn(async (rel: string) => {
      if (rel === "") {
        return {
          entries: [
            { name: "src", kind: "dir" as const },
            { name: "readme.md", kind: "file" as const },
          ],
        };
      }
      if (rel === "src") {
        return {
          entries: [{ name: "index.ts", kind: "file" as const }],
        };
      }
      return { entries: [] };
    });

    render(
      <TooltipProvider>
        <WorkspaceFilesPanel
          workspaceRoot="/workspace"
          listExplorerChildren={listExplorerChildren}
        />
      </TooltipProvider>,
    );

    const srcRow = await screen.findByRole("treeitem", { name: "src" });
    expect(srcRow.getAttribute("aria-expanded")).toBe("false");

    // ArrowRight expands collapsed directory
    act(() => {
      srcRow.focus();
      fireEvent.keyDown(srcRow, { key: "ArrowRight" });
    });
    const indexRow = await screen.findByRole("treeitem", { name: "index.ts" });
    expect(srcRow.getAttribute("aria-expanded")).toBe("true");
    expect(indexRow.getAttribute("aria-level")).toBe("2");

    // ArrowRight on expanded directory focuses its first child
    fireEvent.keyDown(srcRow, { key: "ArrowRight" });
    expect(document.activeElement).toBe(indexRow);

    // ArrowLeft on child focuses its parent directory
    fireEvent.keyDown(indexRow, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(srcRow);

    // ArrowLeft on expanded directory collapses it
    fireEvent.keyDown(srcRow, { key: "ArrowLeft" });
    expect(srcRow.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: "index.ts" })).toBeNull();

    // ArrowLeft on collapsed top-level directory moves focus to the root header trigger
    fireEvent.keyDown(srcRow, { key: "ArrowLeft" });
    expect(document.activeElement?.getAttribute("data-explorer-context-path")).toBe("");
  });

  test("drops onto a file row targeting its parent directory", async () => {
    const listExplorerChildren = vi.fn(async (rel: string) => {
      if (rel === "") {
        return {
          entries: [
            { name: "src", kind: "dir" as const },
            { name: "root.ts", kind: "file" as const },
          ],
        };
      }
      if (rel === "src") {
        return {
          entries: [{ name: "child.ts", kind: "file" as const }],
        };
      }
      return { entries: [] };
    });

    render(
      <TooltipProvider>
        <WorkspaceFilesPanel
          workspaceRoot="/workspace"
          listExplorerChildren={listExplorerChildren}
        />
      </TooltipProvider>,
    );

    const srcRow = await screen.findByRole("treeitem", { name: "src" });
    fireEvent.click(srcRow);
    const childRow = await screen.findByRole("treeitem", { name: "child.ts" });

    // Drag root.ts onto src/child.ts -> should open move confirmation targeting "src"
    act(() => {
      fireEvent.drop(childRow, {
        dataTransfer: {
          getData: (mime: string) =>
            mime === WORKSPACE_ENTRY_DRAG_MIME
              ? JSON.stringify({ relativePath: "root.ts", kind: "file" })
              : "",
        },
      });
    });

    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("src");
  });

  test("clears subdirectory drag-over highlight when drag leaves the explorer", async () => {
    const listExplorerChildren = vi.fn(async (rel: string) => {
      if (rel === "") {
        return {
          entries: [
            { name: "src", kind: "dir" as const },
            { name: "root.ts", kind: "file" as const },
          ],
        };
      }
      return { entries: [] };
    });

    render(
      <TooltipProvider>
        <WorkspaceFilesPanel
          workspaceRoot="/workspace"
          listExplorerChildren={listExplorerChildren}
        />
      </TooltipProvider>,
    );

    const srcRow = await screen.findByRole("treeitem", { name: "src" });
    fireEvent.dragOver(srcRow, { dataTransfer: { dropEffect: "none" } });
    expect(srcRow.className).toContain("before:bg-primary/15");

    // Dragging straight off the subdirectory row out of the explorer clears the highlight.
    fireEvent.dragLeave(srcRow, { relatedTarget: document.body });
    expect(srcRow.className).not.toContain("before:bg-primary/15");
  });
});
