/** @vitest-environment jsdom */

import "../components/setup";

import { render } from "@testing-library/react";
import { memo, useRef } from "react";
import { describe, expect, test, vi } from "vitest";
import type { TFunction } from "i18next";

import {
  EMPTY_EXECUTE_CHILD_TOOLS,
  stabilizeExecuteChildTools,
} from "@/components/tool-call/execute-child-tools-context";
import {
  ComposerChipNavigateProvider,
  NavigableChipShell,
} from "@/contexts/composer-chip-navigate-context";
import { useConversationPaneController } from "@/hooks/useConversationPaneController";
import { useComposerChipNavigate } from "@spiritagent/ui/composer";
import type {
  ConversationMessageSnapshot,
  DesktopSnapshot,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";

const mockSplitState = {
  layout: null as ReturnType<
    typeof import("@/contexts/conversation-split-context").useConversationSplit
  >["layout"],
  focusPane: vi.fn(),
  requestQuoteScroll: vi.fn(),
  openStoredSessionInSplitPane: vi.fn(),
};

vi.mock("@/contexts/conversation-split-context", () => ({
  useConversationSplit: () => ({ ...mockSplitState }),
}));

vi.mock("@/hooks/useComposerController", () => ({
  useComposerController: () => ({
    composerSegments: [],
    setComposerSegments: vi.fn(),
    composerLocalFileAttachments: [],
    setComposerLocalFileAttachments: vi.fn(),
    commitBusy: false,
    paneQuestionControls: null,
    fileReferenceSelectedIndex: 0,
    setFileReferenceSelectedIndex: vi.fn(),
    fileReferenceMenuView: "files",
    atReferenceMenuItems: [],
    applyFileReferenceSuggestion: vi.fn(),
    applySessionReferenceSuggestion: vi.fn(),
    openAtReferenceSessions: vi.fn(),
    backAtReferenceMenu: vi.fn(),
    dismissFileReferenceSuggestions: vi.fn(),
    activeFileReferenceQuery: "",
    slashQuery: undefined,
    slashSuggestions: [],
    slashSelectedIndex: 0,
    setSlashSelectedIndex: vi.fn(),
    applySlashSuggestionItem: vi.fn(),
    dismissSlashSuggestions: vi.fn(),
    composerCursorCodeUnits: 0,
    composerPlaceholder: "",
    composerCanSend: true,
    composerHasPayload: false,
    composerBusy: false,
    composerBrowserElementAttachments: [],
    setComposerBrowserElementAttachments: vi.fn(),
    submitComposerMessage: vi.fn(),
    composerRichInputRef: { current: null },
    handleMessageQuoteAddToThread: vi.fn(),
    handleComposerKeyDown: vi.fn(),
    setComposerCursorCodeUnits: vi.fn(),
    insertMentionTrigger: vi.fn(),
    pickLocalFileFromPalette: vi.fn(),
    insertCommandTriggerFromPalette: vi.fn(),
    removeLocalFileAttachment: vi.fn(),
    handleComposerPaste: vi.fn(),
    handleComposerDragOver: vi.fn(),
    handleComposerDrop: vi.fn(),
    handleBrowserElementPicked: vi.fn(),
    handlePrDiffAddToThread: vi.fn(),
    handleGitCommitAddToThread: vi.fn(),
    handleTerminalAddToThread: vi.fn(),
    handleFileSnippetAddToThread: vi.fn(),
    handleWorkspaceFileAddToThread: vi.fn(),
    focusComposer: vi.fn(),
    setComposerText: vi.fn(),
    prefillSkillChip: vi.fn(),
    branchCheckoutDialogOpen: false,
    handleBranchCheckoutDialogOpenChange: vi.fn(),
    branchCheckoutBlockedByChanges: false,
    confirmBranchCheckoutAndSend: vi.fn(),
    discardBranchChangesAndCheckoutSend: vi.fn(),
    handlePaneKeyDown: vi.fn(),
    messageRewindComposerEnabled: true,
  }),
}));

const stableRewind = {
  rewindDraft: null,
  setRewindDraft: vi.fn(),
  rewindRichInputRef: { current: null },
  startMessageRewind: vi.fn(),
  submitMessageRewind: vi.fn(),
  cancelMessageRewind: vi.fn(),
  removeRewindLocalFileAttachment: vi.fn(),
  pickRewindLocalFileFromPalette: vi.fn(),
  handleRewindComposerPaste: vi.fn(),
  handleRewindComposerDragOver: vi.fn(),
  handleRewindComposerDrop: vi.fn(),
};

vi.mock("@/hooks/useMessageRewind", () => ({
  useMessageRewind: () => stableRewind,
}));

function makeSnapshot(messages: ConversationMessageSnapshot[]): DesktopSnapshot {
  return {
    workspaceRoot: "/workspace",
    workspaceBinding: "project",
    availableWorkspaces: [],
    activeSession: { sessionId: "sess-1", displayName: "Thread", readOnly: false },
    config: { models: [], activeModel: { providerId: "p", name: "m" } },
    conversation: {
      isBusy: true,
      messages,
      pendingAuxState: undefined,
      rewindWarnings: [],
    },
    skillsList: [{ name: "review", path: "/skills/review/SKILL.md" }],
    extensionSkills: [],
    paneSessions: {},
  } as unknown as DesktopSnapshot;
}

describe("streaming callback and context stability", () => {
  test("useConversationPaneController keeps onOpenSubagentViewer and executeChildTools stable across deltas", () => {
    const compactionStop = vi.fn();
    const longListStop = vi.fn();
    const approvalStop = vi.fn();
    const toolCardStop = vi.fn();
    const subagentOpen = vi.fn();
    const subagentClose = vi.fn();
    const subagentBack = vi.fn();
    const openEditorFile = vi.fn();
    const forkSession = vi.fn();
    const openGitTab = vi.fn();
    const t = ((k: string) => k) as unknown as TFunction;

    const captured: Array<{
      onOpenSubagentViewer: ((toolCallId: string) => void) | undefined;
      executeChildTools: ReadonlyMap<string, readonly ToolBlockSnapshot[]>;
      paneIsEmptySession: boolean;
    }> = [];

    function Harness({
      snapshot,
      isFocused,
      compactionActive,
    }: {
      snapshot: DesktopSnapshot;
      isFocused: boolean;
      compactionActive: boolean;
    }) {
      const pane = useConversationPaneController({
        runtime: {
          busyAction: "",
          navigationDoodleVariant: null,
          pendingQuestions: null,
          paneSendBusySessionId: null,
          summary: { canInterrupt: true },
          forkSession,
        } as never,
        baseSnapshot: snapshot,
        sessionId: "sess-1",
        isFocused,
        isAnchorPane: true,
        useIsolatedPane: false,
        subagentViewActive: false,
        subagentViewer: {
          active: false,
          toolCallId: null,
          open: subagentOpen,
          close: subagentClose,
          back: subagentBack,
        },
        compactionDemo: {
          active: compactionActive,
          phase: "idle",
          messages: [],
          pendingAuxState: undefined,
          start: vi.fn(),
          stop: compactionStop,
        },
        longConversationListDemo: {
          active: false,
          messages: [],
          stats: null,
          start: vi.fn(),
          stop: longListStop,
        },
        approvalPreviewDemo: {
          active: false,
          approvals: [],
          start: vi.fn(),
          stop: approvalStop,
        },
        toolCardPreviewDemo: {
          active: false,
          tools: [],
          start: vi.fn(),
          stop: toolCardStop,
        },
        newThreadBusy: false,
        splitPaneCount: 1,
        workspaceTools: { openEditorFile, openGitTab } as never,
        t,
        language: "en-US",
      });

      captured.push({
        onOpenSubagentViewer: pane.list.onOpenSubagentViewer,
        executeChildTools: pane.list.executeChildTools,
        paneIsEmptySession: pane.paneIsEmptySession,
      });
      return null;
    }

    const baseMessages: ConversationMessageSnapshot[] = [
      { id: 1, role: "user", content: "Hello", pending: false },
      { id: 2, role: "assistant", content: "Delta 0", pending: true },
    ];

    const { rerender } = render(
      <Harness snapshot={makeSnapshot(baseMessages)} isFocused compactionActive={false} />,
    );

    for (let delta = 1; delta <= 5; delta += 1) {
      rerender(
        <Harness
          snapshot={makeSnapshot([
            { ...baseMessages[0]! },
            { ...baseMessages[1]!, content: `Delta ${delta}` },
          ])}
          isFocused
          compactionActive={false}
        />,
      );
    }

    expect(captured.length).toBe(6);
    const first = captured[0]!;
    for (const entry of captured.slice(1)) {
      expect(entry.onOpenSubagentViewer).toBe(first.onOpenSubagentViewer);
      expect(entry.executeChildTools).toBe(EMPTY_EXECUTE_CHILD_TOOLS);
      expect(entry.executeChildTools).toBe(first.executeChildTools);
    }

    // Invoking onOpenSubagentViewer stops all demos and opens the target subagent.
    first.onOpenSubagentViewer?.("subagent-42");
    expect(compactionStop).toHaveBeenCalledTimes(1);
    expect(longListStop).toHaveBeenCalledTimes(1);
    expect(approvalStop).toHaveBeenCalledTimes(1);
    expect(toolCardStop).toHaveBeenCalledTimes(1);
    expect(subagentOpen).toHaveBeenCalledWith("subagent-42");

    // Demo active flag respects isFocused override cleanly.
    rerender(<Harness snapshot={makeSnapshot([])} isFocused={false} compactionActive={true} />);
    expect(captured.at(-1)?.paneIsEmptySession).toBe(true);
    rerender(<Harness snapshot={makeSnapshot([])} isFocused={true} compactionActive={true} />);
    expect(captured.at(-1)?.paneIsEmptySession).toBe(false);
  });

  test("stabilizeExecuteChildTools reuses empty map, unchanged maps, and unchanged per-key lists", () => {
    const emptyA = stabilizeExecuteChildTools(EMPTY_EXECUTE_CHILD_TOOLS, new Map());
    expect(emptyA).toBe(EMPTY_EXECUTE_CHILD_TOOLS);

    const toolA: ToolBlockSnapshot = {
      toolName: "read_file",
      toolCallId: "exec-1#1",
      parentToolCallId: "exec-1",
      phase: "succeeded",
      headline: "Read",
      detailLines: [],
    };
    const toolB: ToolBlockSnapshot = {
      toolName: "grep",
      toolCallId: "exec-2#1",
      parentToolCallId: "exec-2",
      phase: "running",
      headline: "Grep",
      detailLines: [],
    };
    const toolB2: ToolBlockSnapshot = { ...toolB, phase: "succeeded" };

    const map1 = stabilizeExecuteChildTools(
      EMPTY_EXECUTE_CHILD_TOOLS,
      new Map([
        ["exec-1", [toolA]],
        ["exec-2", [toolB]],
      ]),
    );
    const map2 = stabilizeExecuteChildTools(
      map1,
      new Map([
        ["exec-1", [toolA]],
        ["exec-2", [toolB]],
      ]),
    );
    expect(map2).toBe(map1);

    // When exec-2 updates, exec-1 still reuses its previous array reference.
    const map3 = stabilizeExecuteChildTools(
      map1,
      new Map([
        ["exec-1", [toolA]],
        ["exec-2", [toolB2]],
      ]),
    );
    expect(map3).not.toBe(map1);
    expect(map3.get("exec-1")).toBe(map1.get("exec-1"));
    expect(map3.get("exec-2")).toEqual([toolB2]);

    // Returning to empty converges back to the shared EMPTY_EXECUTE_CHILD_TOOLS singleton.
    expect(stabilizeExecuteChildTools(map3, new Map())).toBe(EMPTY_EXECUTE_CHILD_TOOLS);
  });

  test("ComposerChipNavigateProvider avoids context churn on token deltas and updates on real target changes without stale closures", () => {
    let chipRenders = 0;
    const latestContext = {
      current: null as ReturnType<typeof useComposerChipNavigate> | null,
    };

    const MemoChipConsumer = memo(function MemoChipConsumer() {
      const ctx = useComposerChipNavigate();
      const mounted = useRef(false);
      if (mounted.current) {
        chipRenders += 1;
      } else {
        mounted.current = true;
      }
      latestContext.current = ctx;
      return (
        <NavigableChipShell
          target={{ kind: "messageQuote", quoteSessionId: "sess-1", quoteMessageId: 1 }}
        >
          <span>quote</span>
        </NavigableChipShell>
      );
    });

    const openWorkspaceFileV1 = vi.fn();
    const openWorkspaceFileV2 = vi.fn();
    const stableTabs: never[] = [];

    function makeWorkspaceTools(openWorkspaceFile: ReturnType<typeof vi.fn>) {
      return {
        workspaceToolTabs: stableTabs,
        browserTabEnabled: true,
        focusWorkspaceToolTab: vi.fn(),
        revealWorkspaceDirectoryOnTab: vi.fn(),
        revealWorkspaceDirectory: vi.fn(),
        openWorkspaceFileOnTab: vi.fn(),
        openWorkspaceFile,
        openEditorFile: vi.fn(),
        openGitTab: vi.fn(),
        openWorkspaceUrl: vi.fn(),
      } as never;
    }

    function makeRuntime() {
      return {
        sessions: [{ sessionId: "sess-1", transcriptPath: "/t/s1.jsonl" }],
        openSession: vi.fn(),
      } as never;
    }

    const baseMessages: ConversationMessageSnapshot[] = [
      { id: 1, role: "user", content: "Hello", pending: false },
      { id: 2, role: "assistant", content: "Stream 0", pending: true },
    ];

    const { rerender } = render(
      <ComposerChipNavigateProvider
        runtime={makeRuntime()}
        snapshot={makeSnapshot(baseMessages)}
        workspaceTools={makeWorkspaceTools(openWorkspaceFileV1)}
        paneId="pane-1"
        paneSessionId="sess-1"
      >
        <MemoChipConsumer />
      </ComposerChipNavigateProvider>,
    );

    const initialValue = latestContext.current!;
    expect(
      initialValue.isNavigable({
        kind: "messageQuote",
        quoteSessionId: "sess-1",
        quoteMessageId: 1,
      }),
    ).toBe(true);
    expect(
      initialValue.isNavigable({
        kind: "messageQuote",
        quoteSessionId: "sess-1",
        quoteMessageId: 99,
      }),
    ).toBe(false);

    // 10 streaming token deltas + fresh runtime/workspaceTools wrapper objects: 0 context re-renders.
    for (let delta = 1; delta <= 10; delta += 1) {
      rerender(
        <ComposerChipNavigateProvider
          runtime={makeRuntime()}
          snapshot={makeSnapshot([
            { ...baseMessages[0]! },
            { ...baseMessages[1]!, content: `Stream ${delta}` },
          ])}
          workspaceTools={makeWorkspaceTools(openWorkspaceFileV2)}
          paneId="pane-1"
          paneSessionId="sess-1"
        >
          <MemoChipConsumer />
        </ComposerChipNavigateProvider>,
      );
    }

    expect(chipRenders).toBe(0);
    expect(latestContext.current).toBe(initialValue);

    // Even though `navigate` kept its identity, calling it invokes the latest workspaceTools handler (no stale closure).
    latestContext.current!.navigate({ kind: "workspaceFile", path: "src/index.ts" });
    expect(openWorkspaceFileV1).not.toHaveBeenCalled();
    expect(openWorkspaceFileV2).toHaveBeenCalledWith("src/index.ts", {
      viewMode: "edit",
      reveal: undefined,
    });

    // Adding a new message ID updates `env` and `isNavigable` so newly loaded quote targets become navigable.
    rerender(
      <ComposerChipNavigateProvider
        runtime={makeRuntime()}
        snapshot={makeSnapshot([
          ...baseMessages,
          { id: 99, role: "assistant", content: "New message", pending: false },
        ])}
        workspaceTools={makeWorkspaceTools(openWorkspaceFileV2)}
        paneId="pane-1"
        paneSessionId="sess-1"
      >
        <MemoChipConsumer />
      </ComposerChipNavigateProvider>,
    );

    expect(chipRenders).toBe(1);
    expect(
      latestContext.current!.isNavigable({
        kind: "messageQuote",
        quoteSessionId: "sess-1",
        quoteMessageId: 99,
      }),
    ).toBe(true);
  });
});
