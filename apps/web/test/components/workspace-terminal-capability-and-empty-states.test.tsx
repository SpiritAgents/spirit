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
import { afterEach, describe, expect, test, vi } from "vitest";

const { mockGetElectronShellBridge } = vi.hoisted(() => ({
  mockGetElectronShellBridge: vi.fn<() => unknown>(() => null),
}));

vi.mock("@/adapters/electron", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/adapters/electron")>();
  return {
    ...actual,
    getElectronShellBridge: () => mockGetElectronShellBridge(),
  };
});

vi.mock("@/components/workspace-files-tab", () => ({
  WorkspaceFilesTab: () => <div data-testid="files-tab-body" />,
}));
vi.mock("@/components/workspace-git-tab", () => ({
  WorkspaceGitTab: () => <div data-testid="git-tab-body" />,
}));
vi.mock("@/components/extension-tab-host", () => ({
  ExtensionTabHost: () => <div data-testid="extension-tab-body" />,
}));
vi.mock("@/hooks/useHostApi", () => ({
  useHostApi: () => ({ api: null, ready: true, error: "", kind: "web" }),
}));

import { TooltipProvider } from "@spiritagent/ui/tooltip";

import { WorkspaceFilesPanel } from "@/components/workspace-files-panel";
import { WorkspaceTaskTerminalTab } from "@/components/workspace-task-terminal-tab";
import { WorkspaceTerminalTab } from "@/components/workspace-terminal-tab";
import { WorkspaceToolsDock } from "@/components/workspace-tools-panel";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import { WorkspaceToolsChromeProvider } from "@/contexts/workspace-tools-chrome-context";
import { UiTestProviders } from "./ui-test-providers";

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

afterEach(() => {
  mockGetElectronShellBridge.mockReset();
  mockGetElectronShellBridge.mockReturnValue(null);
});

describe("Workspace Terminal capability gating and padded empty states", () => {
  test("disables Terminal tab creation in empty state and + menu on Web Host", () => {
    const onTabsChange = vi.fn();
    const { container } = render(
      <UiTestProviders>
        <TooltipProvider>
          <ThreadSidebarChromeProvider>
            <WorkspaceToolsChromeProvider>
              <WorkspaceToolsDock
                workspaceRoot="/workspace"
                sessionKey="session-1"
                plan={{ path: "", exists: false }}
                tabs={[]}
                activeTabId=""
                onTabsChange={onTabsChange}
                onActiveTabIdChange={() => {}}
                widthRatio={0.4}
                onWidthRatioChange={() => {}}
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
            </WorkspaceToolsChromeProvider>
          </ThreadSidebarChromeProvider>
        </TooltipProvider>
      </UiTestProviders>,
    );

    const terminalEmptyButton = container.querySelector<HTMLButtonElement>(
      '[data-workspace-empty-open-tab="terminal"]',
    )!;
    const filesEmptyButton = container.querySelector<HTMLButtonElement>(
      '[data-workspace-empty-open-tab="files"]',
    )!;
    const gitEmptyButton = container.querySelector<HTMLButtonElement>(
      '[data-workspace-empty-open-tab="git"]',
    )!;

    expect(terminalEmptyButton.disabled).toBe(true);
    expect(filesEmptyButton.disabled).toBe(false);
    expect(gitEmptyButton.disabled).toBe(false);

    fireEvent.click(terminalEmptyButton);
    expect(onTabsChange).not.toHaveBeenCalled();

    // Open the + dropdown menu and verify Terminal item is disabled
    const addButton = container.querySelector<HTMLButtonElement>("[data-workspace-new-tool-tab]")!;
    fireEvent.pointerDown(addButton);
    fireEvent.click(addButton);

    const terminalMenuItem = screen.getByRole("menuitem", { name: "Terminal" });
    expect(terminalMenuItem.getAttribute("aria-disabled")).toBe("true");
    const filesMenuItem = screen.getByRole("menuitem", { name: "Files" });
    expect(filesMenuItem.getAttribute("aria-disabled")).toBeNull();
  });

  test("enables Terminal tab creation when Electron shell bridge is present", () => {
    mockGetElectronShellBridge.mockReturnValue({});
    const onTabsChange = vi.fn();
    const { container } = render(
      <UiTestProviders>
        <TooltipProvider>
          <ThreadSidebarChromeProvider>
            <WorkspaceToolsChromeProvider>
              <WorkspaceToolsDock
                workspaceRoot="/workspace"
                sessionKey="session-1"
                plan={{ path: "", exists: false }}
                tabs={[]}
                activeTabId=""
                onTabsChange={onTabsChange}
                onActiveTabIdChange={() => {}}
                widthRatio={0.4}
                onWidthRatioChange={() => {}}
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
            </WorkspaceToolsChromeProvider>
          </ThreadSidebarChromeProvider>
        </TooltipProvider>
      </UiTestProviders>,
    );

    const terminalEmptyButton = container.querySelector<HTMLButtonElement>(
      '[data-workspace-empty-open-tab="terminal"]',
    )!;
    expect(terminalEmptyButton.disabled).toBe(false);
    fireEvent.click(terminalEmptyButton);
    expect(onTabsChange).toHaveBeenCalledTimes(1);
  });

  test("renders centered EmptyCard fallbacks with title and Desktop copy for Terminal, Task Terminal, and Files panel", () => {
    const { unmount: unmountNoWs } = render(
      <UiTestProviders>
        <WorkspaceTerminalTab workspaceRoot="" />
      </UiTestProviders>,
    );
    const noWsStatus = screen.getByRole("status");
    expect(noWsStatus.className).toContain("px-4");
    expect(noWsStatus.className).toContain("text-center");
    expect(noWsStatus.textContent).toContain("No Workspace");
    expect(noWsStatus.textContent).toContain("Open a workspace to use.");
    unmountNoWs();

    const { unmount: unmountWebHost } = render(
      <UiTestProviders>
        <WorkspaceTerminalTab workspaceRoot="/workspace" />
      </UiTestProviders>,
    );
    const webHostStatus = screen.getByRole("status");
    expect(webHostStatus.textContent).toContain("Desktop Only");
    expect(webHostStatus.textContent).toContain("Desktop");
    expect(webHostStatus.textContent).not.toContain("Electron");
    unmountWebHost();

    const { unmount: unmountTask } = render(
      <UiTestProviders>
        <WorkspaceTaskTerminalTab tabId="task-1" taskKey="build" />
      </UiTestProviders>,
    );
    const taskStatus = screen.getByRole("status");
    expect(taskStatus.textContent).toContain("Desktop Only");
    expect(taskStatus.textContent).toContain("Desktop");
    expect(taskStatus.textContent).not.toContain("Electron");
    unmountTask();

    render(
      <UiTestProviders>
        <WorkspaceFilesPanel
          workspaceRoot=""
          plan={{ path: "", exists: false }}
          listExplorerChildren={noopListExplorerChildren}
        />
      </UiTestProviders>,
    );
    const filesStatus = screen.getByRole("status");
    expect(filesStatus.className).toContain("px-4");
    expect(filesStatus.textContent).toContain("No Workspace");
    expect(filesStatus.textContent).toContain("Connect to a workspace to show the file tree");
  });
});
