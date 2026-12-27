/** @vitest-environment jsdom */

import "./setup";

import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

let gitTabMounts = 0;

vi.mock("@/components/workspace-files-tab", () => ({
  WorkspaceFilesTab: () => <div data-testid="files-tab-body" />,
}));
vi.mock("@/components/workspace-terminal-tab", () => ({
  WorkspaceTerminalTab: () => <div data-testid="terminal-tab-body" />,
}));
vi.mock("@/components/workspace-git-tab", () => ({
  WorkspaceGitTab: () => {
    const [mount] = useState(() => ++gitTabMounts);
    return <div data-testid="git-tab-body">{mount}</div>;
  },
}));
vi.mock("@/components/extension-tab-host", () => ({
  ExtensionTabHost: () => <div data-testid="extension-tab-body" />,
}));

import { TooltipProvider } from "@spiritagent/ui/tooltip";

import { WorkspaceToolsDock } from "@/components/workspace-tools-panel";
import { ThreadSidebarChromeProvider } from "@/contexts/thread-sidebar-chrome-context";
import {
  useWorkspaceToolsChromeActions,
  WorkspaceToolsChromeProvider,
} from "@/contexts/workspace-tools-chrome-context";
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

test("the Git tab starts over in another workspace", async () => {
  const renderDock = (workspaceRoot: string) => (
    <UiTestProviders>
      <TooltipProvider>
        <ThreadSidebarChromeProvider>
          <WorkspaceToolsChromeProvider>
            <WorkspaceToolsDock
              workspaceRoot={workspaceRoot}
              sessionKey="session-1"
              tabs={[{ id: "git-1", kind: "built-in", builtInKind: "git" }]}
              activeTabId="git-1"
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
    </UiTestProviders>
  );
  const { rerender } = render(renderDock("/first"));
  const first = (await screen.findByTestId("git-tab-body")).textContent;
  rerender(renderDock("/first"));
  expect(screen.getByTestId("git-tab-body").textContent).toBe(first);
  rerender(renderDock("/second"));
  expect(screen.getByTestId("git-tab-body").textContent).not.toBe(first);
});

describe("WorkspaceToolsDock focus request nonce", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
  });

  test("focuses panel on toggle, isolates focus requests per provider, and does not steal focus when exiting full screen", async () => {
    const tabs: WorkspaceToolTab[] = [{ id: "files-1", kind: "built-in", builtInKind: "files" }];

    let actionsA: ReturnType<typeof useWorkspaceToolsChromeActions> | null = null;
    let actionsB: ReturnType<typeof useWorkspaceToolsChromeActions> | null = null;

    function CaptureActions({
      onCapture,
    }: {
      onCapture: (actions: ReturnType<typeof useWorkspaceToolsChromeActions>) => void;
    }) {
      onCapture(useWorkspaceToolsChromeActions());
      return null;
    }

    const renderDock = (
      onCapture: (actions: ReturnType<typeof useWorkspaceToolsChromeActions>) => void,
    ) => (
      <UiTestProviders>
        <TooltipProvider>
          <ThreadSidebarChromeProvider>
            <WorkspaceToolsChromeProvider>
              <CaptureActions onCapture={onCapture} />
              <WorkspaceToolsDock
                workspaceRoot="/workspace"
                sessionKey="session-1"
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
      </UiTestProviders>
    );

    const first = render(renderDock((actions) => (actionsA = actions)));
    const second = render(renderDock((actions) => (actionsB = actions)));
    await screen.findAllByTestId("files-tab-body");

    const panelA = first.container.querySelector<HTMLElement>("#workspace-tools-panel")!;
    const panelB = second.container.querySelector<HTMLElement>("#workspace-tools-panel")!;

    const externalButton = document.createElement("button");
    document.body.appendChild(externalButton);
    externalButton.focus();
    expect(document.activeElement).toBe(externalButton);

    act(() => {
      actionsA!.toggle();
    });
    expect(document.activeElement).toBe(panelA);

    externalButton.focus();
    act(() => {
      actionsB!.openTools();
    });
    expect(document.activeElement).toBe(externalButton);
    expect(document.activeElement).not.toBe(panelB);

    act(() => {
      actionsA!.enterFullScreen();
    });
    expect(document.activeElement).toBe(panelA);

    externalButton.focus();
    act(() => {
      actionsA!.toggleFullScreen();
    });
    expect(document.activeElement).toBe(externalButton);

    externalButton.remove();
  });
});
