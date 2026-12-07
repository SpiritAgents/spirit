/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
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
vi.mock("@/components/workspace-git-tab", () => ({
  WorkspaceGitTab: () => <div data-testid="git-tab-body" />,
}));
vi.mock("@/components/extension-tab-host", () => ({
  ExtensionTabHost: () => <div data-testid="extension-tab-body" />,
}));

import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkspaceToolsDock } from "@/components/workspace-tools-panel";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import {
  WorkspaceToolsChromeProvider,
  useWorkspaceToolsChromeActions,
  useWorkspaceToolsChromeOpen,
} from "@/contexts/workspace-tools-chrome-context";
import { WORKSPACE_TOOL_TABS_SHELL_DIVIDER_ATTR } from "@/lib/workspace-tools-panel-edge";
import type { WorkspaceToolTab } from "@/lib/workspace-tool-tabs";
import type { DesktopExtensionListItem } from "@/types";

const noopListExplorerChildren = vi.fn(async () => ({ entries: [] }));
const noopReadTextFile = vi.fn(async () => ({ content: "", sizeBytes: 0 }));
const noopWriteTextFile = vi.fn(async () => {});
const noopReadGitWorkingTree = vi.fn(async () => ({
  branch: "main",
  staged: [],
  unstaged: [],
  untracked: [],
  conflicted: [],
  truncated: false,
}));
const noopReadGitHistory = vi.fn(async () => ({ commits: [], hasMore: false }));
const noopReadGitCommitMessage = vi.fn(async () => ({ subject: "", body: "" }));
const noopSubmitGitChip = vi.fn(async () => true);

function ChromeControls() {
  const open = useWorkspaceToolsChromeOpen();
  const { setOpen } = useWorkspaceToolsChromeActions();
  useEffect(() => {
    setOpen(true);
  }, [setOpen]);
  return (
    <>
      <output data-testid="tools-open">{String(open)}</output>
      <button type="button" data-testid="reopen-tools" onClick={() => setOpen(true)}>
        Reopen
      </button>
    </>
  );
}

function Harness({
  initialTabs = [],
  initialActiveTabId = "",
  extensionsList = [],
  browserTabEnabled = true,
}: {
  initialTabs?: WorkspaceToolTab[];
  initialActiveTabId?: string;
  extensionsList?: DesktopExtensionListItem[];
  browserTabEnabled?: boolean;
}) {
  const [tabs, setTabs] = useState<WorkspaceToolTab[]>(initialTabs);
  const [activeTabId, setActiveTabId] = useState(initialActiveTabId);
  return (
    <TooltipProvider>
      <ThreadSidebarChromeProvider>
        <WorkspaceToolsChromeProvider>
          <ChromeControls />
          <WorkspaceToolsDock
            workspaceRoot="/workspace"
            sessionKey="session-1"
            extensionsList={extensionsList}
            browserTabEnabled={browserTabEnabled}
            listExplorerChildren={noopListExplorerChildren}
            readWorkspaceTextFile={noopReadTextFile}
            writeWorkspaceTextFile={noopWriteTextFile}
            readHostTextFile={noopReadTextFile}
            writeHostTextFile={noopWriteTextFile}
            plan={{ path: "", exists: false }}
            tabs={tabs}
            activeTabId={activeTabId}
            onTabsChange={setTabs}
            onActiveTabIdChange={setActiveTabId}
            widthRatio={0.4}
            onWidthRatioChange={() => {}}
            readGitWorkingTree={noopReadGitWorkingTree}
            readGitHistory={noopReadGitHistory}
            readGitCommitMessage={noopReadGitCommitMessage}
            submitGitChip={noopSubmitGitChip}
          />
        </WorkspaceToolsChromeProvider>
      </ThreadSidebarChromeProvider>
    </TooltipProvider>
  );
}

describe("WorkspaceToolsDock empty state", () => {
  test("renders borderless ghost openable tabs in the empty state and opens a tab on click", () => {
    const extensionsList: DesktopExtensionListItem[] = [
      {
        id: "personal/demo",
        displayName: "Demo",
        version: "1.0.0",
        enabled: true,
        supportedHosts: ["desktop"],
        desktopTabs: [
          {
            id: "notes",
            name: "Notes",
            path: "notes.html",
            icon: { type: "spirit", name: "globe" },
            defaultScope: "workspace",
          },
        ],
      },
    ];

    const { container } = render(<Harness extensionsList={extensionsList} />);

    // Empty state is not a tab or tabpanel, and omits the tab bar bottom divider.
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.queryAllByRole("tabpanel")).toHaveLength(0);
    expect(container.querySelector(`[${WORKSPACE_TOOL_TABS_SHELL_DIVIDER_ATTR}]`)).toBeNull();

    const emptySurface = container.querySelector('[data-spirit-surface="workspace-tools-empty"]');
    expect(emptySurface).toBeTruthy();

    const filesLauncher = container.querySelector(
      '[data-workspace-empty-open-tab="files"]',
    ) as HTMLButtonElement | null;
    const terminalLauncher = container.querySelector(
      '[data-workspace-empty-open-tab="terminal"]',
    ) as HTMLButtonElement | null;
    const gitLauncher = container.querySelector(
      '[data-workspace-empty-open-tab="git"]',
    ) as HTMLButtonElement | null;
    const notesLauncher = container.querySelector(
      '[data-workspace-empty-open-extension-tab="personal/demo:notes"]',
    ) as HTMLButtonElement | null;

    expect(filesLauncher?.textContent).toBe("Files");
    expect(terminalLauncher?.textContent).toBe("Terminal");
    expect(gitLauncher?.textContent).toBe("Git");
    expect(notesLauncher?.textContent).toBe("Notes");

    const group = screen.getByRole("group", { name: "New Tool Tab" });
    expect(group.className.split(/\s+/)).toEqual(
      expect.arrayContaining(["flex-col", "w-full", "max-w-xs"]),
    );

    const launcherClasses = filesLauncher?.className.split(/\s+/) ?? [];
    expect(launcherClasses).toEqual(
      expect.arrayContaining([
        "w-full",
        "justify-start",
        "border-0",
        "font-normal",
        "text-foreground",
        "hover:bg-canvas-hover",
        "!transition-none",
      ]),
    );
    expect(filesLauncher?.getAttribute("data-variant")).toBe("ghost");

    // Clicking opens the tab, leaves the empty state, and enables the tab bar divider.
    fireEvent.click(gitLauncher!);
    expect(container.querySelector('[data-spirit-surface="workspace-tools-empty"]')).toBeNull();
    expect(container.querySelector(`[${WORKSPACE_TOOL_TABS_SHELL_DIVIDER_ATTR}]`)).toBeTruthy();
    const openTab = screen.getByRole("tab", { name: "Git" });
    expect(openTab.getAttribute("aria-selected")).toBe("true");

    // Closing the last tab closes the right panel and hides the tab bar divider.
    fireEvent.click(screen.getByRole("button", { name: "Close Git tab" }));
    expect(screen.getByTestId("tools-open").textContent).toBe("false");
    const dividerAfterClose = container.querySelector<HTMLElement>(
      `[${WORKSPACE_TOOL_TABS_SHELL_DIVIDER_ATTR}]`,
    );
    expect(dividerAfterClose?.style.display).toBe("none");

    // Reopening the right panel shows the empty-state launcher again.
    fireEvent.click(screen.getByTestId("reopen-tools"));
    expect(screen.getByTestId("tools-open").textContent).toBe("true");
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(container.querySelector('[data-spirit-surface="workspace-tools-empty"]')).toBeTruthy();

    // Clicking an extension item from the empty state opens and focuses that extension tab.
    fireEvent.click(
      container.querySelector('[data-workspace-empty-open-extension-tab="personal/demo:notes"]')!,
    );
    expect(container.querySelector('[data-spirit-surface="workspace-tools-empty"]')).toBeNull();
    const notesTab = screen.getByRole("tab", { name: "Notes" });
    expect(notesTab.getAttribute("aria-selected")).toBe("true");
  });
});
