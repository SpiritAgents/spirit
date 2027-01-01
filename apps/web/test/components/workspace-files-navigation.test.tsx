/** @vitest-environment jsdom */

import "./setup";

import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import type { WorkspaceFilesEditorPaneProps } from "@/components/workspace-files-tab/workspace-files-editor-pane";
import { WorkspaceMarkdownLinkProvider } from "@/components/workspace-markdown-link-context";
import {
  WorkspaceToolsDock,
  type WorkspaceToolsDockProps,
} from "@/components/workspace-tools-panel";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import { WorkspaceToolsChromeProvider } from "@/contexts/workspace-tools-chrome-context";
import { UiTestProviders } from "./ui-test-providers";

const statHostTextFile = vi.fn(async () => ({ exists: true, isFile: true }));
vi.mock("@/hooks/useHostApi", () => ({ useHostApi: () => ({ api: { statHostTextFile } }) }));
vi.mock("@/hooks/useAppearance", () => ({ useAppearance: () => ({ resolvedDark: false }) }));
vi.mock("@/components/workspace-file-selection-menu", () => ({ FileDomSelectionMenu: () => null }));
vi.mock("@/components/workspace-files-tab/workspace-files-sidebar-pane", () => ({
  WorkspaceFilesSidebarPane: () => null,
}));
vi.mock("@/components/workspace-files-tab/workspace-files-editor-pane", () => ({
  WorkspaceFilesEditorPane: ({
    selectedPath,
    revealLocation,
    onRevealConsumed,
  }: WorkspaceFilesEditorPaneProps) => (
    <button data-testid={selectedPath} onClick={onRevealConsumed}>
      {revealLocation && `${revealLocation.line}-${revealLocation.endLine}`}
    </button>
  ),
}));

const firstTab = { id: "first", kind: "built-in", builtInKind: "files" } as const;
function dock(props: Partial<WorkspaceToolsDockProps>) {
  return (
    <UiTestProviders>
      <TooltipProvider>
        <ThreadSidebarChromeProvider>
          <WorkspaceToolsChromeProvider>
            <WorkspaceToolsDock
              workspaceRoot="/repo"
              tabs={[firstTab]}
              activeTabId="first"
              fileRevealTabId="first"
              autoRevealFileNonce={1}
              onTabsChange={vi.fn()}
              onActiveTabIdChange={vi.fn()}
              widthRatio={0.4}
              onWidthRatioChange={vi.fn()}
              listExplorerChildren={vi.fn()}
              readWorkspaceTextFile={async () => ({ text: "" })}
              writeWorkspaceTextFile={vi.fn()}
              readHostTextFile={vi.fn()}
              writeHostTextFile={vi.fn()}
              readGitWorkingTree={vi.fn()}
              readGitHistory={vi.fn()}
              readGitCommitMessage={vi.fn()}
              submitGitChip={vi.fn()}
              {...props}
            />
          </WorkspaceToolsChromeProvider>
        </ThreadSidebarChromeProvider>
      </TooltipProvider>
    </UiTestProviders>
  );
}

test("an external Markdown preview resolves links only inside the workspace and media relative to the document", async () => {
  const parent = vi.fn(() => true);
  const open = vi.fn();
  const readImage = vi.fn(async () => null);
  render(
    <WorkspaceMarkdownLinkProvider onLinkClick={parent}>
      {dock({
        fileRevealScope: "external",
        fileRevealAbsolutePath: "/outside/doc.md",
        fileRevealViewMode: "preview",
        readHostTextFile: async () => ({
          text: "[Outside](file:///outside/a.ts) [Sibling](a.ts) [Inside](file:///repo/a.ts#L2) ![Image](pic.png) ![Second](../shared/pic%202.png)",
        }),
        readLocalImagePreviewDataUrl: readImage,
        onOpenWorkspaceFileInNewTab: open,
      })}
    </WorkspaceMarkdownLinkProvider>,
  );
  fireEvent.click(await screen.findByText("Outside"));
  fireEvent.click(screen.getByText("Sibling"));
  expect(parent).not.toHaveBeenCalled();
  expect(statHostTextFile).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Inside"));
  await waitFor(() =>
    expect(open).toHaveBeenCalledWith("a.ts", {
      viewMode: "edit",
      reveal: { line: 2, endLine: 2 },
    }),
  );
  expect(open).toHaveBeenCalledOnce();
  expect(statHostTextFile).toHaveBeenCalledWith("/repo/a.ts");
  expect(readImage).toHaveBeenCalledWith("/outside/pic.png");
  expect(readImage).toHaveBeenCalledWith("/shared/pic 2.png");
});

test("opening another tab before the first editor mounts preserves its pending range until consumed", async () => {
  const pending = Promise.withResolvers<{ text: string }>();
  const readWorkspaceTextFile = vi.fn((path: string) =>
    path === "a.ts" ? pending.promise : Promise.resolve({ text: "" }),
  );
  const { rerender } = render(
    dock({
      fileRevealPath: "a.ts",
      fileRevealLocation: { line: 3, endLine: 5 },
      readWorkspaceTextFile,
    }),
  );
  await waitFor(() => expect(readWorkspaceTextFile).toHaveBeenCalledWith("a.ts"));

  const second: Partial<WorkspaceToolsDockProps> = {
    tabs: [
      { ...firstTab, filesWorkspacePath: "a.ts" },
      { ...firstTab, id: "second" },
    ],
    activeTabId: "second",
    fileRevealTabId: "second",
    autoRevealFileNonce: 2,
    fileRevealPath: "b.ts",
    readWorkspaceTextFile,
  };
  rerender(dock(second));
  await screen.findByTestId("b.ts");
  pending.resolve({ text: "a" });
  const first = await screen.findByTestId("a.ts");
  expect(first.textContent).toBe("3-5");
  fireEvent.click(first);
  rerender(dock({ ...second, activeTabId: "first" }));
  expect(first.textContent).toBe("");
  expect(readWorkspaceTextFile).toHaveBeenCalledTimes(2);
});

test("a restored Markdown preview accepts only navigation addressed to its own tab", async () => {
  const readWorkspaceTextFile = vi.fn(async () => ({ text: "Restored document" }));
  const props: Partial<WorkspaceToolsDockProps> = {
    tabs: [
      { ...firstTab, filesWorkspacePath: "guide.md", filesViewMode: "preview" },
      { ...firstTab, id: "second" },
    ],
    fileRevealTabId: "second",
    fileRevealScope: "external",
    fileRevealAbsolutePath: "/outside/example.ts",
    readHostTextFile: async () => ({ text: "" }),
    readWorkspaceTextFile,
  };
  const { rerender } = render(dock(props));
  await screen.findByText("Restored document");
  expect(readWorkspaceTextFile).toHaveBeenCalledWith("guide.md");
  rerender(
    dock({
      ...props,
      fileRevealTabId: "first",
      fileRevealScope: "workspace",
      fileRevealPath: "guide.md",
      fileRevealLocation: { line: 1, endLine: 1 },
      autoRevealFileNonce: 2,
    }),
  );
  expect((await screen.findByTestId("guide.md")).textContent).toBe("1-1");
  expect(readWorkspaceTextFile).toHaveBeenCalledOnce();
});

test("an overwritten workspace image reloads even while its old preview is pending", async () => {
  const pending = Promise.withResolvers<string | null>();
  const read = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce("data:image/png;base64,NEW");
  const props: Partial<WorkspaceToolsDockProps> = {
    fileRevealPath: "image.png",
    readWorkspaceTextFile: async () => ({ text: "", image: { mimeType: "image/png" } }),
    readLocalImagePreviewDataUrl: read,
  };
  const { container, rerender } = render(dock(props));
  await waitFor(() => expect(read).toHaveBeenCalledExactlyOnceWith("/repo/image.png"));
  rerender(
    dock({
      ...props,
      workspaceContentInvalidation: {
        revision: 1,
        paths: ["image.png"],
        reason: "agent-file-change",
      },
    }),
  );
  await waitFor(() =>
    expect(container.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,NEW"),
  );
  await act(async () => pending.resolve("data:image/png;base64,OLD"));
  expect(container.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,NEW");
});
