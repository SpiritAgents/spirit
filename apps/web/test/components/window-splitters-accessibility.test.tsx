/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, test, vi } from "vitest";

vi.mock("@/components/workspace-files-tab", () => ({
  WorkspaceFilesTab: () => <div data-testid="files-tab-body" />,
}));
vi.mock("@/components/workspace-terminal-tab", () => ({
  WorkspaceTerminalTab: () => <div data-testid="terminal-tab-body" />,
}));
vi.mock("@/components/workspace-task-terminal-tab", () => ({
  WorkspaceTaskTerminalTab: () => <div data-testid="task-tab-body" />,
}));
vi.mock("@/components/workspace-git-tab", async (importOriginal) => importOriginal());
vi.mock("@/components/extension-tab-host", () => ({
  ExtensionTabHost: () => <div data-testid="extension-tab-body" />,
}));
vi.mock("@/components/workspace-files-panel", () => ({
  WorkspaceFilesPanel: () => <div data-testid="files-panel" />,
}));

const mockSplitState = {
  layout: null as import("@/lib/conversation-split-layout").SplitLayoutNode | null,
  focusedPaneId: "pane-1" as string | null,
  anchorPaneId: "pane-1" as string | null,
  threadSidebarAnchorPaneId: "pane-1" as string | null,
  paneCount: 2,
  highlightedSplitIds: new Set<string>(),
  paneDragActive: false,
  paneDragSourcePaneId: null as string | null,
  sidebarSessionDragActive: false,
  focusPane: vi.fn(),
  beginSideChat: vi.fn(),
  splitPane: vi.fn(),
  closePaneById: vi.fn(),
  startPaneDrag: vi.fn(),
  clearPaneDrag: vi.fn(),
  completePaneDrop: vi.fn(),
  completeSidebarSessionDrop: vi.fn(),
  beginSplitLayoutResize: vi.fn(),
  endSplitLayoutResize: vi.fn(),
  updateRatio: vi.fn(),
  updateRatios: vi.fn(),
  persistLayoutBinding: vi.fn(),
  setSplitResizeHighlight: vi.fn(),
};

vi.mock("@/contexts/conversation-split-context", () => ({
  useConversationSplit: () => mockSplitState,
}));

import { TooltipProvider } from "@spiritagent/ui/tooltip";

import { ConversationSplitRoot } from "@/components/conversation/conversation-split-root";
import { WorkspaceFilesSidebarPane } from "@/components/workspace-files-tab/workspace-files-sidebar-pane";
import { useFileTreeResize } from "@/components/workspace-files-tab/use-file-tree-resize";
import { WorkspaceGitTab } from "@/components/workspace-git-tab";
import { WorkspaceToolsDock } from "@/components/workspace-tools-panel";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import {
  WorkspaceToolsChromeProvider,
  useWorkspaceToolsChromeActions,
} from "@/contexts/workspace-tools-chrome-context";
import {
  GIT_CHANGES_MIN_PX,
  WORKSPACE_FILES_TREE_DEFAULT_WIDTH_PX,
  WORKSPACE_FILES_TREE_MIN_WIDTH_PX,
  WORKSPACE_TOOLS_DEFAULT_WIDTH_RATIO,
  WORKSPACE_TOOLS_MIN_WIDTH_PX,
} from "@/lib/layout-prefs";
import { computeWindowSplitterNextValue } from "@/lib/window-splitter-keyboard";
import type { WorkspaceToolTab } from "@/lib/workspace-tool-tabs";
import { UiTestProviders } from "./ui-test-providers";

function expectHairlineFeedback(separator: HTMLElement) {
  const line = separator.firstElementChild!;
  const dimension = separator.getAttribute("aria-orientation") === "vertical" ? "w-px" : "h-px";
  expect(Array.from(line.classList)).toEqual(
    expect.arrayContaining([
      dimension,
      "group-hover:bg-border/55",
      "group-focus-visible:bg-border/55",
    ]),
  );
  expect(separator.outerHTML).not.toContain("focus-visible:ring");
}

const noopListExplorerChildren = vi.fn(async () => ({ entries: [] }));
const noopReadTextFile = vi.fn(async () => ({ text: "" }));
const noopWriteTextFile = vi.fn(async () => {});
const noopReadGitWorkingTree = vi.fn(async () => ({
  isRepository: true,
  changes: [],
}));
const noopReadGitHistory = vi.fn(async () => ({
  isRepository: true,
  commits: [],
  rows: [],
  hasMore: false,
  logCommits: [],
}));
const noopReadGitCommitMessage = vi.fn(async () => ({
  isRepository: true,
  oid: "",
  subject: "",
  author: "",
  authoredAt: "",
  fullMessage: "",
}));
const noopSubmitGitChip = vi.fn(async () => true);

describe("computeWindowSplitterNextValue", () => {
  test("computes arrow, Shift+arrow, Home, End, and Enter steps for vertical and horizontal orientations", () => {
    expect(
      computeWindowSplitterNextValue("ArrowRight", false, {
        orientation: "vertical",
        value: 200,
        min: 120,
        max: 400,
        step: 16,
        defaultValue: 208,
      }),
    ).toBe(216);

    expect(
      computeWindowSplitterNextValue("ArrowLeft", true, {
        orientation: "vertical",
        value: 200,
        min: 120,
        max: 400,
        step: 16,
        largeStep: 48,
        defaultValue: 208,
        invert: true,
      }),
    ).toBe(248);

    expect(
      computeWindowSplitterNextValue("ArrowDown", false, {
        orientation: "horizontal",
        value: 150,
        min: 88,
        max: 300,
        step: 16,
        defaultValue: 180,
      }),
    ).toBe(166);

    expect(
      computeWindowSplitterNextValue("Home", false, {
        orientation: "vertical",
        value: 250,
        min: 120,
        max: 400,
        step: 16,
        defaultValue: 208,
      }),
    ).toBe(120);

    expect(
      computeWindowSplitterNextValue("End", false, {
        orientation: "vertical",
        value: 250,
        min: 120,
        max: 400,
        step: 16,
        defaultValue: 208,
      }),
    ).toBe(400);

    expect(
      computeWindowSplitterNextValue("Enter", false, {
        orientation: "vertical",
        value: 350,
        min: 120,
        max: 400,
        step: 16,
        defaultValue: 208,
      }),
    ).toBe(208);

    expect(
      computeWindowSplitterNextValue("ArrowUp", false, {
        orientation: "vertical",
        value: 200,
        min: 120,
        max: 400,
        step: 16,
        defaultValue: 208,
      }),
    ).toBeNull();
  });
});

describe("Window splitter accessibility", () => {
  test("WorkspaceToolsDock separator exposes ARIA value semantics and supports keyboard & double-click resizing", async () => {
    Object.defineProperty(window, "innerWidth", { value: 1200, configurable: true });
    const tabs: WorkspaceToolTab[] = [{ id: "files-1", kind: "built-in", builtInKind: "files" }];

    function ToolsHarness() {
      const [widthRatio, setWidthRatio] = useState(400 / 1200);
      const { openTools, enterFullScreen } = useWorkspaceToolsChromeActions();
      return (
        <>
          <button type="button" onClick={() => openTools()}>
            open
          </button>
          <button type="button" onClick={() => enterFullScreen()}>
            fullscreen
          </button>
          <WorkspaceToolsDock
            workspaceRoot="/workspace"
            sessionKey="session-1"
            plan={{ path: "", exists: false }}
            tabs={tabs}
            activeTabId="files-1"
            onTabsChange={() => {}}
            onActiveTabIdChange={() => {}}
            widthRatio={widthRatio}
            onWidthRatioChange={setWidthRatio}
            listExplorerChildren={noopListExplorerChildren}
            readWorkspaceTextFile={noopReadTextFile}
            writeWorkspaceTextFile={noopWriteTextFile}
            readHostTextFile={noopReadTextFile}
            writeHostTextFile={noopWriteTextFile}
            readGitWorkingTree={noopReadGitWorkingTree}
            readGitHistory={noopReadGitHistory}
            readGitCommitMessage={noopReadGitCommitMessage}
            submitGitChip={noopSubmitGitChip}
          />
        </>
      );
    }

    render(
      <UiTestProviders>
        <TooltipProvider>
          <ThreadSidebarChromeProvider>
            <WorkspaceToolsChromeProvider>
              <ToolsHarness />
            </WorkspaceToolsChromeProvider>
          </ThreadSidebarChromeProvider>
        </TooltipProvider>
      </UiTestProviders>,
    );

    fireEvent.click(screen.getByRole("button", { name: "open" }));
    await screen.findByTestId("files-tab-body");

    const separator = screen.getByRole("separator", { name: /resize tools width/i });
    expectHairlineFeedback(separator);
    expect(separator.getAttribute("tabindex")).toBe("0");
    expect(separator.getAttribute("aria-orientation")).toBe("vertical");
    expect(separator.getAttribute("aria-valuemin")).toBe(String(WORKSPACE_TOOLS_MIN_WIDTH_PX));
    expect(separator.getAttribute("aria-valuenow")).toBe("400");

    // ArrowLeft widens the right-docked tools panel by 16px
    fireEvent.keyDown(separator, { key: "ArrowLeft" });
    expect(separator.getAttribute("aria-valuenow")).toBe("416");

    // ArrowRight narrows by 16px
    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(separator.getAttribute("aria-valuenow")).toBe("400");

    // Home jumps to minimum
    fireEvent.keyDown(separator, { key: "Home" });
    expect(separator.getAttribute("aria-valuenow")).toBe(String(WORKSPACE_TOOLS_MIN_WIDTH_PX));

    // Double-click resets to default width
    fireEvent.doubleClick(separator);
    expect(separator.getAttribute("aria-valuenow")).toBe(
      String(Math.round(1200 * WORKSPACE_TOOLS_DEFAULT_WIDTH_RATIO)),
    );

    // Entering fullscreen removes separator from tab order
    fireEvent.click(screen.getByRole("button", { name: "fullscreen" }));
    expect(separator.getAttribute("tabindex")).toBe("-1");
  });

  test("ConversationSplitRoot divider and junction support keyboard resizing with ARIA labels and values", () => {
    mockSplitState.updateRatio.mockClear();
    mockSplitState.updateRatios.mockClear();
    mockSplitState.persistLayoutBinding.mockClear();
    mockSplitState.beginSplitLayoutResize.mockClear();
    mockSplitState.endSplitLayoutResize.mockClear();
    mockSplitState.setSplitResizeHighlight.mockClear();

    // 2x2 grid so both SplitDivider and SplitJunctionHandle render
    mockSplitState.layout = {
      kind: "split",
      splitId: "root-h",
      direction: "horizontal",
      ratio: 0.5,
      first: {
        kind: "split",
        splitId: "left-v",
        direction: "vertical",
        ratio: 0.5,
        first: { kind: "leaf", paneId: "p1", sessionId: "s1" },
        second: { kind: "leaf", paneId: "p2", sessionId: "s2" },
      },
      second: {
        kind: "split",
        splitId: "right-v",
        direction: "vertical",
        ratio: 0.5,
        first: { kind: "leaf", paneId: "p3", sessionId: "s3" },
        second: { kind: "leaf", paneId: "p4", sessionId: "s4" },
      },
    };
    mockSplitState.paneCount = 4;

    const { container } = render(
      <UiTestProviders>
        <ConversationSplitRoot
          useTranslucency={false}
          renderPane={({ paneId }) => <div data-testid={`pane-${paneId}`}>{paneId}</div>}
        />
      </UiTestProviders>,
    );

    const splitDividers = screen.getAllByRole("separator", { name: /resize split panes/i });
    expect(splitDividers).toHaveLength(3);
    for (const divider of splitDividers) {
      // The shell already paints the active line for both hover and focus.
      expect(divider.childElementCount).toBe(0);
    }

    const rootDivider = container.querySelector<HTMLElement>(
      '[data-split-id="root-h"] [role="separator"]',
    )!;
    expect(rootDivider).not.toBeNull();
    expect(rootDivider.getAttribute("tabindex")).toBe("0");
    expect(rootDivider.getAttribute("aria-orientation")).toBe("vertical");
    expect(rootDivider.getAttribute("aria-valuenow")).toBe("50");
    expect(rootDivider.getAttribute("aria-valuemin")).toBeTruthy();
    expect(rootDivider.getAttribute("aria-valuemax")).toBeTruthy();

    const leftDivider = container.querySelector<HTMLElement>(
      '[data-split-id="left-v"] [role="separator"]',
    )!;
    expect(leftDivider.getAttribute("aria-orientation")).toBe("horizontal");

    fireEvent.keyDown(rootDivider, { key: "ArrowRight" });
    expect(mockSplitState.updateRatio).toHaveBeenCalledWith("root-h", 0.55, { persist: false });
    expect(mockSplitState.persistLayoutBinding).toHaveBeenCalled();

    const junction = screen.getByRole("separator", { name: /resize split intersection/i });
    expect(junction.getAttribute("tabindex")).toBe("0");
    expect(junction.getAttribute("aria-valuenow")).toBe("50");
    expect(junction.getAttribute("aria-valuetext")).toBe("50%, 50%");

    act(() => junction.focus());
    expect(mockSplitState.setSplitResizeHighlight).toHaveBeenCalledWith(
      expect.arrayContaining(["root-h", "left-v", "right-v"]),
    );
    fireEvent.pointerLeave(junction);
    expect(mockSplitState.setSplitResizeHighlight).not.toHaveBeenCalledWith(null);
    expect(junction.className).not.toContain("focus-visible:ring");

    fireEvent.keyDown(junction, { key: "ArrowDown" });
    expect(mockSplitState.updateRatios).toHaveBeenCalledWith(
      [
        { splitId: "root-h", ratio: 0.5 },
        { splitId: "left-v", ratio: 0.55 },
        { splitId: "right-v", ratio: 0.55 },
      ],
      { persist: false },
    );
    act(() => junction.blur());
    expect(mockSplitState.setSplitResizeHighlight).toHaveBeenLastCalledWith(null);
  });

  test("WorkspaceFilesSidebarPane separator exposes ARIA semantics and resizes via keyboard and double-click", () => {
    function FileTreeHarness() {
      const {
        fileTreeWidthPx,
        maxFileTreeWidthPx,
        isResizingFileTree,
        handleSplitContainerRef,
        onFileTreeResizePointerDown,
        onFileTreeResizePointerMove,
        endFileTreeResize,
        onFileTreeResizeKeyDown,
        onFileTreeResizeDoubleClick,
      } = useFileTreeResize();

      return (
        <div ref={handleSplitContainerRef}>
          <WorkspaceFilesSidebarPane
            workspaceRoot="/workspace"
            plan={{ path: "", exists: false }}
            listExplorerChildren={noopListExplorerChildren}
            selectedEntryKey="file:src/index.ts"
            hasSelectedEntry
            fileTreeOpen
            fileSearchOpen={false}
            fileTreeWidthPx={fileTreeWidthPx}
            maxFileTreeWidthPx={maxFileTreeWidthPx}
            isResizingFileTree={isResizingFileTree}
            directoryRevealPath=""
            directoryRevealNonce={0}
            onOpenFile={() => {}}
            onOpenPlan={() => {}}
            onWorkspaceEntryRemapped={() => {}}
            onWorkspaceEntryDeleted={() => {}}
            onOpenSearchMatch={() => {}}
            onSearchSessionChange={() => {}}
            onFileTreeResizePointerDown={onFileTreeResizePointerDown}
            onFileTreeResizePointerMove={onFileTreeResizePointerMove}
            endFileTreeResize={endFileTreeResize}
            onFileTreeResizeKeyDown={onFileTreeResizeKeyDown}
            onFileTreeResizeDoubleClick={onFileTreeResizeDoubleClick}
          />
        </div>
      );
    }

    render(
      <UiTestProviders>
        <FileTreeHarness />
      </UiTestProviders>,
    );

    const separator = screen.getByRole("separator", { name: /resize file tree width/i });
    expectHairlineFeedback(separator);
    expect(separator.getAttribute("tabindex")).toBe("0");
    expect(separator.getAttribute("aria-orientation")).toBe("vertical");
    expect(separator.getAttribute("aria-valuemin")).toBe(String(WORKSPACE_FILES_TREE_MIN_WIDTH_PX));
    const initial = Number(separator.getAttribute("aria-valuenow"));

    fireEvent.keyDown(separator, { key: "ArrowRight" });
    expect(Number(separator.getAttribute("aria-valuenow"))).toBe(initial + 16);

    fireEvent.keyDown(separator, { key: "Home" });
    expect(Number(separator.getAttribute("aria-valuenow"))).toBe(WORKSPACE_FILES_TREE_MIN_WIDTH_PX);

    fireEvent.doubleClick(separator);
    expect(Number(separator.getAttribute("aria-valuenow"))).toBe(
      WORKSPACE_FILES_TREE_DEFAULT_WIDTH_PX,
    );
  });

  test("WorkspaceGitTab separator exposes ARIA semantics and supports keyboard resizing", async () => {
    const observers: ResizeObserverCallback[] = [];
    const OriginalResizeObserver = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      private cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe() {
        observers.push(this.cb);
      }
      unobserve() {}
      disconnect() {}
    };

    try {
      const { container } = render(
        <UiTestProviders>
          <TooltipProvider>
            <WorkspaceGitTab
              isActive
              gitChipBusy={false}
              readGitWorkingTree={noopReadGitWorkingTree}
              readGitHistory={noopReadGitHistory}
              readGitCommitMessage={noopReadGitCommitMessage}
              submitGitChip={noopSubmitGitChip}
            />
          </TooltipProvider>
        </UiTestProviders>,
      );

      await act(async () => {
        await Promise.resolve();
      });

      const splitRoot = container.firstElementChild as HTMLElement;
      Object.defineProperty(splitRoot, "clientHeight", { value: 600, configurable: true });
      act(() => {
        for (const cb of observers) {
          cb([], {} as ResizeObserver);
        }
      });

      const separator = screen.getByRole("separator", {
        name: /resize changes and history height/i,
      });
      expectHairlineFeedback(separator);
      expect(separator.getAttribute("tabindex")).toBe("0");
      expect(separator.getAttribute("aria-orientation")).toBe("horizontal");
      expect(separator.getAttribute("aria-valuemin")).toBe(String(GIT_CHANGES_MIN_PX));
      const initial = Number(separator.getAttribute("aria-valuenow"));
      expect(initial).toBeGreaterThan(GIT_CHANGES_MIN_PX);

      fireEvent.keyDown(separator, { key: "ArrowDown" });
      expect(Number(separator.getAttribute("aria-valuenow"))).toBe(initial + 16);

      fireEvent.keyDown(separator, { key: "ArrowUp" });
      expect(Number(separator.getAttribute("aria-valuenow"))).toBe(initial);

      fireEvent.keyDown(separator, { key: "Home" });
      expect(Number(separator.getAttribute("aria-valuenow"))).toBe(GIT_CHANGES_MIN_PX);
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
    }
  });
});
