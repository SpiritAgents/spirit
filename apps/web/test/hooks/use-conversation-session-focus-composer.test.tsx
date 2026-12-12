/** @vitest-environment jsdom */

import "../components/setup";

import { act, render } from "@testing-library/react";
import { StrictMode, useLayoutEffect, useRef } from "react";
import { describe, expect, test, vi } from "vitest";

import { ConversationSessionFocusComposerBridge } from "@/components/conversation/conversation-session-focus-composer-bridge";
import {
  ConversationSplitProvider,
  useConversationSplit,
} from "@/contexts/conversation-split-context";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import {
  useConversationSessionFocusComposer,
  type UseConversationSessionFocusComposerOptions,
} from "@/hooks/useConversationSessionFocusComposer";
import type { DesktopSnapshot } from "@spiritagent/api/types";

async function flushScheduledFocus(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => {
      queueMicrotask(() => resolve());
    });
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  });
}

function FocusProbe(props: UseConversationSessionFocusComposerOptions) {
  useConversationSessionFocusComposer(props);
  return null;
}

describe("useConversationSessionFocusComposer", () => {
  test("focuses when the conversation surface is entered and when the session changes", async () => {
    const focusComposer = vi.fn(() => true);
    const props: UseConversationSessionFocusComposerOptions = {
      sessionId: "session-a",
      focusComposer,
      surfaceActive: true,
      ready: true,
      focusRequestId: 0,
    };
    const { rerender } = render(
      <StrictMode>
        <FocusProbe {...props} />
      </StrictMode>,
    );

    await flushScheduledFocus();
    expect(focusComposer).toHaveBeenCalled();
    focusComposer.mockClear();

    rerender(
      <StrictMode>
        <FocusProbe {...props} sessionId="session-b" />
      </StrictMode>,
    );
    await flushScheduledFocus();
    expect(focusComposer).toHaveBeenCalled();
  });

  test("does not refocus when ready toggles on the same session without a new request", async () => {
    const focusComposer = vi.fn(() => true);
    const props: UseConversationSessionFocusComposerOptions = {
      sessionId: "session-a",
      focusComposer,
      surfaceActive: true,
      ready: true,
      focusRequestId: 0,
    };
    const { rerender } = render(
      <StrictMode>
        <FocusProbe {...props} />
      </StrictMode>,
    );
    await flushScheduledFocus();
    focusComposer.mockClear();

    rerender(
      <StrictMode>
        <FocusProbe {...props} ready={false} />
      </StrictMode>,
    );
    await flushScheduledFocus();
    rerender(
      <StrictMode>
        <FocusProbe {...props} ready />
      </StrictMode>,
    );
    await flushScheduledFocus();

    expect(focusComposer).not.toHaveBeenCalled();
  });

  test("refocuses when focusRequestId increments even if the draft session ID is reused", async () => {
    const focusComposer = vi.fn(() => true);
    const props: UseConversationSessionFocusComposerOptions = {
      sessionId: "draft-1",
      focusComposer,
      surfaceActive: true,
      ready: true,
      focusRequestId: 0,
    };
    const { rerender } = render(
      <StrictMode>
        <FocusProbe {...props} />
      </StrictMode>,
    );
    await flushScheduledFocus();
    focusComposer.mockClear();

    // New Thread (Cmd+N / sidebar click) starts a reset -> ready becomes false, then true
    // on the same reused draft session ID.
    rerender(
      <StrictMode>
        <FocusProbe {...props} ready={false} focusRequestId={1} />
      </StrictMode>,
    );
    await flushScheduledFocus();
    expect(focusComposer).not.toHaveBeenCalled();

    rerender(
      <StrictMode>
        <FocusProbe {...props} ready focusRequestId={1} />
      </StrictMode>,
    );
    await flushScheduledFocus();
    expect(focusComposer).toHaveBeenCalled();
  });

  test("retries on animation frame when the microtask pass finds no mounted composer yet", async () => {
    const mountedRef = { current: false };
    const focusComposer = vi.fn(() => {
      if (!mountedRef.current) {
        return false;
      }
      return true;
    });

    const props: UseConversationSessionFocusComposerOptions = {
      sessionId: "draft-1",
      focusComposer,
      surfaceActive: true,
      ready: true,
      focusRequestId: 1,
    };
    const { rerender } = render(
      <StrictMode>
        <FocusProbe {...props} />
      </StrictMode>,
    );

    // Flush only microtasks while the composer is still unmounted.
    await act(async () => {
      await new Promise<void>((resolve) => queueMicrotask(() => resolve()));
    });
    expect(focusComposer).toHaveBeenCalledTimes(1);

    // Now the pane mounts and an unrelated rerender occurs before rAF.
    mountedRef.current = true;
    const nextFocusComposer = vi.fn(() => true);
    rerender(
      <StrictMode>
        <FocusProbe {...props} focusComposer={nextFocusComposer} />
      </StrictMode>,
    );
    await flushScheduledFocus();

    expect(nextFocusComposer).toHaveBeenCalled();
  });

  test("focuses again when returning from another surface to the same session", async () => {
    const left = vi.fn(() => true);
    const right = vi.fn(() => true);
    function SplitProbe({
      surfaceActive,
      focusedPane,
    }: {
      surfaceActive: boolean;
      focusedPane: "left" | "right";
    }) {
      const focusedPaneRef = useRef(focusedPane);
      useLayoutEffect(() => {
        focusedPaneRef.current = focusedPane;
      }, [focusedPane]);
      useConversationSessionFocusComposer({
        sessionId: "session-a",
        surfaceActive,
        ready: true,
        focusComposer: () => (focusedPaneRef.current === "left" ? left() : right()),
      });
      return null;
    }

    const { rerender } = render(
      <StrictMode>
        <SplitProbe surfaceActive focusedPane="left" />
      </StrictMode>,
    );
    await flushScheduledFocus();
    expect(left).toHaveBeenCalled();
    left.mockClear();

    rerender(
      <StrictMode>
        <SplitProbe surfaceActive={false} focusedPane="right" />
      </StrictMode>,
    );
    await flushScheduledFocus();
    rerender(
      <StrictMode>
        <SplitProbe surfaceActive focusedPane="right" />
      </StrictMode>,
    );
    await flushScheduledFocus();

    expect(right).toHaveBeenCalled();
    expect(left).not.toHaveBeenCalled();
  });
});

describe("ConversationSessionFocusComposerBridge", () => {
  function mockSplitRuntime(): DesktopRuntime {
    return {
      apiReady: true,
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

  function snapshotFor(sessionId: string): DesktopSnapshot {
    return {
      activeSession: { sessionId, draft: sessionId.startsWith("draft") },
      conversation: { messages: [] },
    } as unknown as DesktopSnapshot;
  }

  function PaneControlsRegistrar({ focusComposer }: { focusComposer: () => boolean }) {
    const split = useConversationSplit();
    const paneId = split.focusedPaneId;
    useLayoutEffect(() => {
      if (!paneId) {
        return;
      }
      split.registerPaneComposerControls(paneId, {
        focusComposer,
        setComposerText: () => {},
        setSlashSelectedIndex: () => {},
        prefillSkillChip: () => {},
      });
      return () => {
        split.registerPaneComposerControls(paneId, null);
      };
    }, [focusComposer, paneId, split]);
    return null;
  }

  test("keeps focus callback stable across snapshot churn until composer mounts", async () => {
    const runtime = mockSplitRuntime();
    let mounted = false;
    const focusComposer = vi.fn(() => mounted);

    const { rerender } = render(
      <StrictMode>
        <ConversationSplitProvider runtime={runtime} snapshot={snapshotFor("draft-1")}>
          <ConversationSessionFocusComposerBridge sessionId="draft-1" surfaceActive ready />
          <PaneControlsRegistrar focusComposer={focusComposer} />
        </ConversationSplitProvider>
      </StrictMode>,
    );

    // Microtask runs before composer handle is ready -> returns false, does not drop rAF.
    await act(async () => {
      await new Promise<void>((resolve) => queueMicrotask(() => resolve()));
    });

    // Fresh snapshot arrives before rAF (mutating split context value); focus must still land on rAF.
    mounted = true;
    rerender(
      <StrictMode>
        <ConversationSplitProvider runtime={runtime} snapshot={snapshotFor("draft-1")}>
          <ConversationSessionFocusComposerBridge sessionId="draft-1" surfaceActive ready />
          <PaneControlsRegistrar focusComposer={focusComposer} />
        </ConversationSplitProvider>
      </StrictMode>,
    );
    await flushScheduledFocus();
    expect(focusComposer).toHaveBeenCalled();
    expect(focusComposer.mock.results.some((entry) => entry.value === true)).toBe(true);
  });

  test("honors explicit new-thread focus requests when the draft session ID is reused", async () => {
    const runtime = mockSplitRuntime();
    const focusComposer = vi.fn(() => true);

    const { rerender } = render(
      <StrictMode>
        <ConversationSplitProvider runtime={runtime} snapshot={snapshotFor("draft-1")}>
          <ConversationSessionFocusComposerBridge
            sessionId="draft-1"
            surfaceActive
            ready
            focusRequestId={1}
          />
          <PaneControlsRegistrar focusComposer={focusComposer} />
        </ConversationSplitProvider>
      </StrictMode>,
    );
    await flushScheduledFocus();
    expect(focusComposer).toHaveBeenCalled();

    focusComposer.mockClear();
    rerender(
      <StrictMode>
        <ConversationSplitProvider runtime={runtime} snapshot={snapshotFor("draft-1")}>
          <ConversationSessionFocusComposerBridge
            sessionId="draft-1"
            surfaceActive
            ready
            focusRequestId={2}
          />
          <PaneControlsRegistrar focusComposer={focusComposer} />
        </ConversationSplitProvider>
      </StrictMode>,
    );
    await flushScheduledFocus();
    expect(focusComposer).toHaveBeenCalled();
  });
});
