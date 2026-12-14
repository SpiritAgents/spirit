/** @vitest-environment jsdom */

if (typeof globalThis.ResizeObserver === "undefined") {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

import "./setup";

import { render, screen } from "@testing-library/react";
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

import { TooltipProvider } from "@spiritagent/ui/tooltip";

import { WorkspaceToolsDock } from "@/components/workspace-tools-panel";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import { WorkspaceToolsChromeProvider } from "@/contexts/workspace-tools-chrome-context";
import type { WorkspaceToolTab } from "@/lib/workspace-tool-tabs";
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

describe("WorkspaceToolsDock accessibility", () => {
  test("does not wrap tabpanels in an aria-live region", async () => {
    const tabs: WorkspaceToolTab[] = [
      { id: "files-1", kind: "built-in", builtInKind: "files" },
      { id: "git-1", kind: "built-in", builtInKind: "git" },
      { id: "terminal-1", kind: "built-in", builtInKind: "terminal" },
    ];

    const { container } = render(
      <UiTestProviders>
        <TooltipProvider>
          <ThreadSidebarChromeProvider>
            <WorkspaceToolsChromeProvider>
              <WorkspaceToolsDock
                workspaceRoot="/workspace"
                sessionKey="session-1"
                plan={{ path: "", exists: false }}
                tabs={tabs}
                activeTabId="files-1"
                onTabsChange={() => {}}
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

    await screen.findByTestId("files-tab-body");

    const panels = container.querySelectorAll<HTMLElement>('[role="tabpanel"]');
    expect(panels.length).toBe(3);
    for (const panel of panels) {
      expect(panel.closest("[aria-live]")).toBeNull();
    }
    expect(container.querySelector("#workspace-tools-panel [aria-live]")).toBeNull();
  });
});
