/** @vitest-environment jsdom */

import "../components/setup";

import { cleanup, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { useConversationViewState } from "@/hooks/useConversationViewState";
import type { ConversationAbortShortcutTarget } from "@/lib/conversation-abort-shortcut";
import type { ConversationMessageSnapshot, DesktopSnapshot } from "@spiritagent/api/types";

function createBaseHarness() {
  const noopDemo = {
    active: false,
    messages: [],
    pendingAuxState: undefined,
    stop: vi.fn(),
  };
  const runtime = {
    navigationDoodleVariant: null,
    busyAction: "",
    paneSendBusySessionId: null,
    summary: { canInterrupt: true },
    pendingQuestions: null,
  } as unknown as Parameters<typeof useConversationViewState>[0]["runtime"];
  const t = ((key: string) => key) as unknown as Parameters<
    typeof useConversationViewState
  >[0]["t"];

  return { noopDemo, runtime, t };
}

function createSnapshot({
  sessionId,
  messages = [],
  subagentViewer,
}: {
  sessionId: string;
  messages?: ConversationMessageSnapshot[];
  subagentViewer?: DesktopSnapshot["subagentViewer"];
}): DesktopSnapshot {
  return {
    runtimeReady: true,
    workspaceRoot: "/workspace",
    workspaceBinding: "project",
    availableWorkspaces: [],
    activeSession: { sessionId, readOnly: false },
    config: { models: [] },
    conversation: {
      isBusy: false,
      messages,
      pendingAuxState: undefined,
      rewindWarnings: [],
      pendingToolApproval: null,
      pendingQuestions: null,
    },
    ...(subagentViewer ? { subagentViewer } : {}),
  } as unknown as DesktopSnapshot;
}

afterEach(() => {
  cleanup();
});

describe("useConversationViewState split-pane subagent viewer scoping", () => {
  test("non-focused pane session switch does not close focused pane's active subagentViewer", () => {
    const { noopDemo, runtime, t } = createBaseHarness();
    const close = vi.fn(async () => {});
    const open = vi.fn(async () => {});

    function Pane({
      snapshot,
      subagentViewActive,
    }: {
      snapshot: DesktopSnapshot;
      subagentViewActive: boolean;
    }) {
      // Pass a fresh subagentViewer wrapper each render, matching useSubagentViewer().
      useConversationViewState({
        runtime,
        snapshot,
        subagentViewActive,
        subagentViewer: {
          active: true,
          toolCallId: "tc-subagent-1",
          open,
          close,
        } as never,
        compactionDemo: noopDemo as never,
        longConversationListDemo: noopDemo as never,
        approvalPreviewDemo: noopDemo as never,
        toolCardPreviewDemo: noopDemo as never,
        t,
        language: "en-US",
      });
      return null;
    }

    const focusedSnapshot = createSnapshot({
      sessionId: "session-focused",
      subagentViewer: {
        sessionId: "subagent-session-1",
        messages: [],
      } as unknown as DesktopSnapshot["subagentViewer"],
    });

    const { rerender } = render(
      <>
        <Pane snapshot={focusedSnapshot} subagentViewActive />
        <Pane
          snapshot={createSnapshot({ sessionId: "session-other-1" })}
          subagentViewActive={false}
        />
      </>,
    );

    expect(close).not.toHaveBeenCalled();

    // Non-focused pane switches from session-other-1 to session-other-2.
    rerender(
      <>
        <Pane snapshot={focusedSnapshot} subagentViewActive />
        <Pane
          snapshot={createSnapshot({ sessionId: "session-other-2" })}
          subagentViewActive={false}
        />
      </>,
    );

    expect(close).not.toHaveBeenCalled();

    // Switching the focused pane's own session DOES close the subagent viewer.
    rerender(
      <>
        <Pane snapshot={createSnapshot({ sessionId: "session-focused-next" })} subagentViewActive />
        <Pane
          snapshot={createSnapshot({ sessionId: "session-other-2" })}
          subagentViewActive={false}
        />
      </>,
    );

    expect(close).toHaveBeenCalledTimes(1);
  });

  test("non-focused pane snapshot without subagentViewer does not close focused pane's pending subagentViewer", () => {
    const { noopDemo, runtime, t } = createBaseHarness();
    const close = vi.fn(async () => {});
    const open = vi.fn(async () => {});

    const pendingSubagentMessage: ConversationMessageSnapshot = {
      id: 10,
      role: "tool",
      content: "",
      pending: true,
      tool: {
        toolCallId: "tc-pending-1",
        toolName: "agent",
        phase: "running",
      },
    } as unknown as ConversationMessageSnapshot;

    function Pane({
      snapshot,
      subagentViewActive,
    }: {
      snapshot: DesktopSnapshot;
      subagentViewActive: boolean;
    }) {
      useConversationViewState({
        runtime,
        snapshot,
        subagentViewActive,
        subagentViewer: {
          active: true,
          toolCallId: "tc-pending-1",
          open,
          close,
        } as never,
        compactionDemo: noopDemo as never,
        longConversationListDemo: noopDemo as never,
        approvalPreviewDemo: noopDemo as never,
        toolCardPreviewDemo: noopDemo as never,
        t,
        language: "en-US",
      });
      return null;
    }

    // Focused pane opened a pending subagent (no snapshot.subagentViewer yet, tool call still pending).
    // Non-focused pane has its own messages without that tool call and no snapshot.subagentViewer.
    const focusedPendingSnapshot = createSnapshot({
      sessionId: "session-focused",
      messages: [pendingSubagentMessage],
    });
    const nonFocusedSnapshot = createSnapshot({
      sessionId: "session-unfocused",
      messages: [{ id: 1, role: "user", content: "Other pane message", pending: false }],
    });

    const { rerender } = render(
      <>
        <Pane snapshot={focusedPendingSnapshot} subagentViewActive />
        <Pane snapshot={nonFocusedSnapshot} subagentViewActive={false} />
      </>,
    );

    expect(close).not.toHaveBeenCalled();

    // Once the focused pane's tool call is no longer pending and snapshot.subagentViewer is still absent,
    // the focused pane closes the viewer once.
    const focusedCompletedWithoutViewerSnapshot = createSnapshot({
      sessionId: "session-focused",
      messages: [
        {
          ...pendingSubagentMessage,
          pending: false,
          tool: {
            toolCallId: "tc-pending-1",
            toolName: "agent",
            phase: "completed",
          },
        } as unknown as ConversationMessageSnapshot,
      ],
    });

    rerender(
      <>
        <Pane snapshot={focusedCompletedWithoutViewerSnapshot} subagentViewActive />
        <Pane snapshot={nonFocusedSnapshot} subagentViewActive={false} />
      </>,
    );

    expect(close).toHaveBeenCalledTimes(1);
  });

  test("resets conversationAbortShortcutTargetRef.current on unmount in single-pane mode", () => {
    const { noopDemo, runtime, t } = createBaseHarness();
    const targetRef = createRef<ConversationAbortShortcutTarget>();
    targetRef.current = { eligible: false };

    function Host() {
      useConversationViewState({
        runtime,
        snapshot: createSnapshot({ sessionId: "session-1" }),
        subagentViewActive: false,
        subagentViewer: {
          active: false,
          toolCallId: null,
          open: vi.fn(),
          close: vi.fn(),
        } as never,
        compactionDemo: noopDemo as never,
        longConversationListDemo: noopDemo as never,
        approvalPreviewDemo: noopDemo as never,
        toolCardPreviewDemo: noopDemo as never,
        t,
        language: "en-US",
        conversationAbortShortcutTargetRef: targetRef as never,
      });
      return null;
    }

    const { unmount } = render(<Host />);
    expect(targetRef.current).toEqual({ eligible: true });

    unmount();
    expect(targetRef.current).toEqual({ eligible: false });
  });
});
