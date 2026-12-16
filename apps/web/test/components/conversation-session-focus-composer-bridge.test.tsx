/** @vitest-environment jsdom */

import "./setup";

import { cleanup, render } from "@testing-library/react";
import { createRef, useLayoutEffect } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ConversationSessionFocusComposerBridge } from "@/components/conversation/conversation-session-focus-composer-bridge";
import {
  ConversationSplitProvider,
  useConversationSplit,
} from "@/contexts/conversation-split-context";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { FocusedPaneComposerControls } from "@/lib/focused-pane-composer-controls";
import type { DesktopSnapshot } from "@spiritagent/api/types";

function createMockRuntime(): DesktopRuntime {
  return {
    apiReady: true,
    layoutNavigationPending: false,
    setVisiblePaneSessions: vi.fn(async () => {}),
    setLayoutNavigationPending: vi.fn(),
    focusPaneSession: vi.fn(async () => {}),
    syncSplitPaneSessions: vi.fn(async () => {}),
    beginSplitPaneSession: vi.fn(async () => ({ sessionId: "session-new" })),
    switchWorkspaceRoot: vi.fn(async () => ({ status: "skipped" })),
    beginSideChatPaneSession: vi.fn(async () => ({ sessionId: "session-side" })),
    forkSessionIntoSideChat: vi.fn(async () => true),
    deleteSession: vi.fn(async () => {}),
    closeSplitPaneSession: vi.fn(async () => {}),
    openSession: vi.fn(async () => {}),
  } as unknown as DesktopRuntime;
}

function createSnapshot(sessionId: string): DesktopSnapshot {
  return {
    activeSession: { sessionId },
    conversation: { messages: [] },
  } as unknown as DesktopSnapshot;
}

function FocusedPaneControlsRegistrar({ controls }: { controls: FocusedPaneComposerControls }) {
  const { focusedPaneId, registerPaneComposerControls } = useConversationSplit();
  useLayoutEffect(() => {
    if (!focusedPaneId) {
      return;
    }
    registerPaneComposerControls(focusedPaneId, controls);
    return () => {
      registerPaneComposerControls(focusedPaneId, null);
    };
  }, [controls, focusedPaneId, registerPaneComposerControls]);
  return null;
}

afterEach(() => {
  cleanup();
});

describe("ConversationSessionFocusComposerBridge", () => {
  test("populates composerAutomationApiRef on mount and clears it to null on unmount", () => {
    const controls: FocusedPaneComposerControls = {
      focusComposer: vi.fn(() => true),
      setComposerText: vi.fn(),
      setSlashSelectedIndex: vi.fn(),
      prefillSkillChip: vi.fn(),
    };
    const apiRef = createRef<FocusedPaneComposerControls | null>();
    const runtime = createMockRuntime();
    const snapshot = createSnapshot("session-1");

    const { unmount } = render(
      <ConversationSplitProvider runtime={runtime} snapshot={snapshot}>
        <FocusedPaneControlsRegistrar controls={controls} />
        <ConversationSessionFocusComposerBridge
          sessionId="session-1"
          surfaceActive
          ready
          composerAutomationApiRef={apiRef}
        />
      </ConversationSplitProvider>,
    );

    expect(apiRef.current).not.toBeNull();
    expect(apiRef.current!.focusComposer()).toBe(true);
    apiRef.current!.setComposerText("draft text");
    apiRef.current!.setSlashSelectedIndex(2);
    apiRef.current!.prefillSkillChip("review");
    expect(controls.focusComposer).toHaveBeenCalled();
    expect(controls.setComposerText).toHaveBeenCalledWith("draft text");
    expect(controls.setSlashSelectedIndex).toHaveBeenCalledWith(2);
    expect(controls.prefillSkillChip).toHaveBeenCalledWith("review");

    unmount();

    expect(apiRef.current).toBeNull();
  });

  test("clears the previous ref when composerAutomationApiRef changes", () => {
    const firstRef = createRef<FocusedPaneComposerControls | null>();
    const secondRef = createRef<FocusedPaneComposerControls | null>();
    const runtime = createMockRuntime();
    const snapshot = createSnapshot("session-1");

    const { rerender, unmount } = render(
      <ConversationSplitProvider runtime={runtime} snapshot={snapshot}>
        <ConversationSessionFocusComposerBridge
          sessionId="session-1"
          surfaceActive
          ready
          composerAutomationApiRef={firstRef}
        />
      </ConversationSplitProvider>,
    );

    expect(firstRef.current).not.toBeNull();
    expect(secondRef.current).toBeNull();

    rerender(
      <ConversationSplitProvider runtime={runtime} snapshot={snapshot}>
        <ConversationSessionFocusComposerBridge
          sessionId="session-1"
          surfaceActive
          ready
          composerAutomationApiRef={secondRef}
        />
      </ConversationSplitProvider>,
    );

    expect(firstRef.current).toBeNull();
    expect(secondRef.current).not.toBeNull();

    unmount();

    expect(secondRef.current).toBeNull();
  });
});
