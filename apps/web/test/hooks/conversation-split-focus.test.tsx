/** @vitest-environment jsdom */

import "../components/setup";

import { act, render, waitFor } from "@testing-library/react";
import { memo, Profiler, useEffect } from "react";
import { describe, expect, test, vi } from "vitest";

import {
  ConversationSplitProvider,
  useConversationSplit,
  useOptionalConversationSplitSidebarDrag,
} from "@/contexts/conversation-split-context";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { DesktopSnapshot } from "@spiritagent/api/types";

type Split = ReturnType<typeof useConversationSplit>;

function mockRuntime(): DesktopRuntime {
  return {
    apiReady: true,
    setVisiblePaneSessions: vi.fn(async () => {}),
    setLayoutNavigationPending: vi.fn(async () => {}),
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

function snapshotFor(activeSessionId: string): DesktopSnapshot {
  return {
    activeSession: { sessionId: activeSessionId },
    conversation: { messages: [] },
  } as unknown as DesktopSnapshot;
}

function Capture({ outRef }: { outRef: { current: Split | null } }) {
  const split = useConversationSplit();
  useEffect(() => {
    outRef.current = split;
  });
  return null;
}

function paneIds(split: Split): string[] {
  const leaves: string[] = [];
  const walk = (node: NonNullable<Split["layout"]>) => {
    if (node.kind === "leaf") {
      leaves.push(node.paneId);
      return;
    }
    walk(node.first);
    walk(node.second);
  };
  if (split.layout) walk(split.layout);
  return leaves;
}

describe("conversation split focus", () => {
  test("clicking another pane moves focus immediately", async () => {
    const ref: { current: Split | null } = { current: null };
    render(
      <ConversationSplitProvider runtime={mockRuntime()} snapshot={snapshotFor("session-a")}>
        <Capture outRef={ref} />
      </ConversationSplitProvider>,
    );
    await waitFor(() => expect(ref.current?.layout?.kind).toBe("leaf"));

    const firstPane = ref.current!.layout;
    if (firstPane?.kind !== "leaf") throw new Error("expected a single pane");
    await act(async () => {
      await ref.current!.splitPane(firstPane.paneId);
    });
    await waitFor(() => expect(paneIds(ref.current!).length).toBe(2));

    const [paneA, paneB] = paneIds(ref.current!) as [string, string];
    expect(ref.current!.focusedPaneId).toBe(paneA);
    await act(async () => {
      ref.current!.focusPane(paneB, "session-b");
    });

    expect(ref.current!.focusedPaneId).toBe(paneB);
  });

  test("layout identity is stable across rerenders with a fresh runtime", async () => {
    const ref: { current: Split | null } = { current: null };
    const view = render(
      <ConversationSplitProvider runtime={mockRuntime()} snapshot={snapshotFor("session-a")}>
        <Capture outRef={ref} />
      </ConversationSplitProvider>,
    );
    await waitFor(() => expect(ref.current?.layout).not.toBeNull());
    const before = ref.current!.layout;

    view.rerender(
      <ConversationSplitProvider runtime={mockRuntime()} snapshot={snapshotFor("session-a")}>
        <Capture outRef={ref} />
      </ConversationSplitProvider>,
    );

    await waitFor(() => expect(ref.current?.layout).not.toBeNull());
    expect(ref.current!.layout).toBe(before);
  });

  test("keeps moveBackgroundShortcutTarget and sidebar drag context stable across streaming deltas", async () => {
    const ref: { current: Split | null } = { current: null };
    const runtime = mockRuntime();
    let splitConsumerCommits = 0;
    let sidebarDragConsumerCommits = 0;

    const SplitConsumer = memo(function SplitConsumer() {
      const split = useConversationSplit();
      useEffect(() => {
        ref.current = split;
      });
      return null;
    });

    const SidebarDragConsumer = memo(function SidebarDragConsumer() {
      useOptionalConversationSplitSidebarDrag();
      return null;
    });

    const MemoizedConsumers = memo(function MemoizedConsumers() {
      return (
        <>
          <Profiler
            id="split-consumer"
            onRender={() => {
              splitConsumerCommits += 1;
            }}
          >
            <SplitConsumer />
          </Profiler>
          <Profiler
            id="drag-consumer"
            onRender={() => {
              sidebarDragConsumerCommits += 1;
            }}
          >
            <SidebarDragConsumer />
          </Profiler>
        </>
      );
    });

    const tree = (snapshot: DesktopSnapshot) => (
      <ConversationSplitProvider runtime={runtime} snapshot={snapshot}>
        <MemoizedConsumers />
      </ConversationSplitProvider>
    );

    const view = render(tree(snapshotFor("session-a")));
    await waitFor(() => expect(ref.current?.layout).not.toBeNull());
    const initialTarget = ref.current!.moveBackgroundShortcutTarget;

    splitConsumerCommits = 0;
    sidebarDragConsumerCommits = 0;

    // Streaming assistant text deltas must not churn ConversationSplitContext or sidebar drag context.
    for (let i = 0; i < 10; i += 1) {
      view.rerender(
        tree({
          activeSession: { sessionId: "session-a" },
          conversation: {
            messages: [{ id: 1, role: "assistant", content: `delta ${i}` }],
          },
        } as unknown as DesktopSnapshot),
      );
    }
    expect(ref.current!.moveBackgroundShortcutTarget).toBe(initialTarget);
    expect(splitConsumerCommits).toBe(0);
    expect(sidebarDragConsumerCommits).toBe(0);

    // When a running execute tool appears, moveBackgroundShortcutTarget updates without churning sidebar drag consumers.
    view.rerender(
      tree({
        activeSession: { sessionId: "session-a" },
        conversation: {
          messages: [
            {
              id: 2,
              role: "tool",
              tool: { toolName: "execute", toolCallId: "exec-1", phase: "running" },
            },
          ],
        },
      } as unknown as DesktopSnapshot),
    );
    expect(ref.current!.moveBackgroundShortcutTarget).toEqual({
      eligible: true,
      sessionId: "session-a",
      toolCallId: "exec-1",
    });
    expect(splitConsumerCommits).toBe(1);
    expect(sidebarDragConsumerCommits).toBe(0);
  });

  test("reconciles an activeSessionId change arriving during a navigation lock once unlocked", async () => {
    window.sessionStorage.clear();
    const ref: { current: Split | null } = { current: null };
    let resolveCollapseSync!: () => void;
    let navPending = false;
    const listeners = new Set<() => void>();
    const setVisiblePaneSessions = vi.fn(async (ids: string[]) => {
      if (ids.length === 1 && ids[0] === "session-c") {
        await new Promise<void>((resolve) => {
          resolveCollapseSync = resolve;
        });
      }
    });
    const setLayoutNavigationPending = vi.fn((pending: boolean) => {
      navPending = pending;
      for (const listener of listeners) {
        listener();
      }
    });

    const runtime = {
      ...mockRuntime(),
      setVisiblePaneSessions,
      setLayoutNavigationPending,
      get layoutNavigationPending() {
        return navPending;
      },
    } as unknown as DesktopRuntime;

    const view = render(
      <ConversationSplitProvider runtime={runtime} snapshot={snapshotFor("session-a")}>
        <Capture outRef={ref} />
      </ConversationSplitProvider>,
    );
    await waitFor(() => expect(ref.current?.layout?.kind).toBe("leaf"));

    const firstPane = ref.current!.layout;
    if (firstPane?.kind !== "leaf") throw new Error("expected a single pane");
    await act(async () => {
      await ref.current!.splitPane(firstPane.paneId);
    });
    await waitFor(() => expect(paneIds(ref.current!).length).toBe(2));

    // Navigate externally to session-c -> triggers collapse-external-nav and holds navigation lock.
    view.rerender(
      <ConversationSplitProvider runtime={runtime} snapshot={snapshotFor("session-c")}>
        <Capture outRef={ref} />
      </ConversationSplitProvider>,
    );
    expect(navPending).toBe(true);

    // While lock is held, activeSessionId changes again to session-d.
    view.rerender(
      <ConversationSplitProvider runtime={runtime} snapshot={snapshotFor("session-d")}>
        <Capture outRef={ref} />
      </ConversationSplitProvider>,
    );

    // Release lock -> provider rerenders with layoutNavigationPending=false and must reconcile to session-d.
    await act(async () => {
      resolveCollapseSync();
      await Promise.resolve();
      await Promise.resolve();
    });
    view.rerender(
      <ConversationSplitProvider runtime={runtime} snapshot={snapshotFor("session-d")}>
        <Capture outRef={ref} />
      </ConversationSplitProvider>,
    );

    await waitFor(() => {
      expect(ref.current?.layout?.kind).toBe("leaf");
      if (ref.current?.layout?.kind === "leaf") {
        expect(ref.current.layout.sessionId).toBe("session-d");
      }
    });
  });
});
