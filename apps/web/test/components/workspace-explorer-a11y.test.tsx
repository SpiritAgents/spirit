/** @vitest-environment jsdom */

import "./setup";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ExplorerRow } from "@/components/workspace-files-panel/explorer-row";
import { WorkspaceFilesExplorerToolbar } from "@/components/workspace-files-tab/workspace-files-explorer-toolbar";
import { RovingFocusGroup } from "@spiritagent/ui/roving-focus-group";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

afterEach(() => {
  cleanup();
});

describe("WorkspaceFilesExplorerToolbar accessibility", () => {
  test("labels the Markdown view-mode radiogroup and applies a focus ring to Start Implementing", () => {
    render(
      <UiTestProviders>
        <TooltipProvider>
          <WorkspaceFilesExplorerToolbar
            fileTreeOpen
            onToggleFileTree={vi.fn()}
            fileSearchOpen={false}
            onToggleFileSearch={vi.fn()}
            fileOpen
            headerTitle="ACCESSIBILITY.md"
            headerSubtitle="ACCESSIBILITY.md"
            isMarkdownDocument
            markdownViewMode="preview"
            onToggleMarkdownViewMode={vi.fn()}
            docReady
            docReadOnly={false}
            showStartImplementing
            startImplementingDisabled={false}
            onStartImplementing={vi.fn()}
          />
        </TooltipProvider>
      </UiTestProviders>,
    );

    const radioGroup = screen.getByRole("radiogroup", { name: "Markdown View Mode" });
    expect(radioGroup).toBeTruthy();

    const startButton = screen.getByRole("button", { name: "Start Implementing" });
    expect(startButton.className).toContain("focus-visible:ring-2");
  });
});

describe("ExplorerRow treeitem selection semantics", () => {
  test("sets aria-selected on treeitems instead of aria-current", () => {
    render(
      <UiTestProviders>
        <RovingFocusGroup asChild orientation="vertical">
          <ul role="tree">
            <ExplorerRow
              target={{ kind: "file", relativePath: "README.md", name: "README.md" }}
              depth={0}
              selected
              renaming={false}
              renameValue=""
              renameError=""
              onRenameValueChange={vi.fn()}
              onRenameCommit={vi.fn()}
              onRenameCancel={vi.fn()}
              onClick={vi.fn()}
              leading={null}
              icon={null}
              onFocusRoot={vi.fn()}
            />
            <ExplorerRow
              target={{ kind: "file", relativePath: "package.json", name: "package.json" }}
              depth={0}
              selected={false}
              renaming={false}
              renameValue=""
              renameError=""
              onRenameValueChange={vi.fn()}
              onRenameCommit={vi.fn()}
              onRenameCancel={vi.fn()}
              onClick={vi.fn()}
              leading={null}
              icon={null}
              onFocusRoot={vi.fn()}
            />
          </ul>
        </RovingFocusGroup>
      </UiTestProviders>,
    );

    const selectedItem = screen.getByRole("treeitem", { name: "README.md" });
    const unselectedItem = screen.getByRole("treeitem", { name: "package.json" });

    expect(selectedItem.getAttribute("aria-selected")).toBe("true");
    expect(selectedItem.getAttribute("aria-current")).toBeNull();
    expect(unselectedItem.getAttribute("aria-selected")).toBe("false");
    expect(unselectedItem.getAttribute("aria-current")).toBeNull();
  });
});
