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

describe("Workspace Terminal capability gating", () => {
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
});
