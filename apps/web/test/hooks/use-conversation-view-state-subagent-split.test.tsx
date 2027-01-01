/** @vitest-environment jsdom */

import "../components/setup";

import { render } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import {
  useConversationControls,
  useConversationViewState,
} from "@/hooks/useConversationViewState";
import type { ConversationAbortShortcutTargetRef } from "@/lib/conversation-abort-shortcut";
import type { ConversationMessageSnapshot, DesktopSnapshot } from "@spiritagent/api/types";

function createBaseHarness() {
  const noopDemo = {
    active: false,
    messages: [],
    pendingAuxState: undefined,
    stop: vi.fn(),
  };
  const runtime = {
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
    activeSession: { sessionId },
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
          back: async () => {},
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
          back: async () => {},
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

  test("the shell leaves a focused split target alone and reclaims shortcuts in a single pane", () => {
    const { runtime } = createBaseHarness();
    const targetRef: ConversationAbortShortcutTargetRef = { current: { eligible: false } };
    const main = createSnapshot({ sessionId: "session-1" });
    const peer = createSnapshot({ sessionId: "session-2" });
    const split = {
      ...main,
      paneSessions: {
        "session-2": {
          conversation: peer.conversation,
          activeSession: peer.activeSession,
          isForegroundActive: false,
        },
      },
    };

    function Host({ snapshot }: { snapshot: DesktopSnapshot }) {
      useConversationControls({
        runtime,
        snapshot,
        subagentViewActive: false,
        subagentViewer: {
          back: vi.fn(),
          active: false,
          toolCallId: null,
          open: vi.fn(),
          close: vi.fn(),
        },
        conversationAbortShortcutTargetRef: targetRef,
      });
      return null;
    }

    const { rerender, unmount } = render(<Host snapshot={main} />);
    expect(targetRef.current).toEqual({ eligible: true });

    targetRef.current = { sessionId: "session-2", eligible: false };
    rerender(<Host snapshot={split} />);
    expect(targetRef.current).toEqual({ sessionId: "session-2", eligible: false });

    rerender(<Host snapshot={main} />);
    expect(targetRef.current).toEqual({ eligible: true });
    unmount();
    expect(targetRef.current).toEqual({ eligible: false });
  });
});
