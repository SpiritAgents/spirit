/** @vitest-environment jsdom */

import "../components/setup";

import { render, renderHook } from "@testing-library/react";
import { StrictMode, useLayoutEffect } from "react";
import { expect, test, vi } from "vitest";

import { useConversationViewState } from "@/hooks/useConversationViewState";
import { rerollDoodleVariantForSession } from "@/lib/doodle";
import type {
  ConversationMessageSnapshot,
  DesktopSnapshot,
  PendingAssistantAux,
} from "@spiritagent/api/types";

function createHarness() {
  const noopDemo = {
    active: false,
    messages: [],
    pendingAuxState: undefined,
    stop: vi.fn(),
  };
  const subagentViewer = {
    active: false,
    toolCallId: null,
    open: vi.fn(),
    close: vi.fn(),
  };
  const runtime = {
    busyAction: "",
    paneSendBusySessionId: null,
    summary: { canInterrupt: false },
    pendingQuestions: null,
  } as unknown as Parameters<typeof useConversationViewState>[0]["runtime"];
  const t = ((key: string) => key) as unknown as Parameters<
    typeof useConversationViewState
  >[0]["t"];

  return { noopDemo, subagentViewer, runtime, t };
}

function makeSnapshot(
  messages: ConversationMessageSnapshot[],
  pendingAuxState?: PendingAssistantAux,
): DesktopSnapshot {
  return {
    runtimeReady: true,
    workspaceRoot: "/repo",
    workspaceBinding: "project",
    availableWorkspaces: [],
    activeSession: { sessionId: "session-1" },
    config: { models: [] },
    conversation: {
      isBusy: true,
      messages,
      pendingAuxState,
      rewindWarnings: [],
      pendingToolApproval: null,
      pendingQuestions: null,
    },
  } as unknown as DesktopSnapshot;
}

test("the workspace doodle follows the pane selection before the host snapshot changes", () => {
  const { noopDemo, subagentViewer, runtime } = createHarness();
  const snapshot = makeSnapshot([]);
  snapshot.availableWorkspaces = [{ path: "/next", label: "Target" }];
  rerollDoodleVariantForSession("session-1", {
    includeWorkspaceVariants: true,
    random: () => 0.99,
  });
  const t = ((key: string, options?: { workspace: string }) =>
    options?.workspace ?? key) as unknown as ReturnType<typeof createHarness>["t"];
  const { result, rerender } = renderHook(() =>
    useConversationViewState({
      runtime,
      snapshot,
      useIsolatedPane: true,
      subagentViewActive: false,
      subagentViewer: subagentViewer as never,
      compactionDemo: noopDemo as never,
      longConversationListDemo: noopDemo as never,
      approvalPreviewDemo: noopDemo as never,
      toolCardPreviewDemo: noopDemo as never,
      t,
      language: "en-US",
    }),
  );
  expect(result.current.doodleText).toBe("repo");
  runtime.pendingWorkspaceSwitches = new Map([
    [
      "session-1",
      {
        workspaceBinding: "project",
        workspaceRoot: "/next",
        selectGit: vi.fn(),
      },
    ],
  ]);
  rerender();
  expect(result.current.doodleText).toBe("Target");
  runtime.pendingWorkspaceSwitches = new Map([
    ["session-1", { workspaceBinding: "none", selectGit: vi.fn() }],
  ]);
  rerender();
  expect(result.current.doodleText).toBe("app.doodle.letsBuild");
  runtime.pendingWorkspaceSwitches = new Map();
  rerender();
  expect(result.current.doodleText).toBe("repo");
});

test("useConversationViewState renders once per streaming snapshot while preserving structural sharing", () => {
  const { noopDemo, subagentViewer, runtime, t } = createHarness();
  let renderExecutions = 0;
  let latestState: ReturnType<typeof useConversationViewState> | null = null;

  function Host({ snapshot }: { snapshot: DesktopSnapshot }) {
    renderExecutions += 1;
    latestState = useConversationViewState({
      runtime,
      snapshot,
      subagentViewActive: false,
      subagentViewer: subagentViewer as never,
      compactionDemo: noopDemo as never,
      longConversationListDemo: noopDemo as never,
      approvalPreviewDemo: noopDemo as never,
      toolCardPreviewDemo: noopDemo as never,
      t,
      language: "en-US",
    });
    return <div data-epoch={latestState.conversationListRemountEpoch} />;
  }

  const initialSnapshot = makeSnapshot(
    [
      { id: 1, role: "user", content: "Hello", pending: false },
      { id: 2, role: "assistant", content: "Stream 0", pending: true },
    ],
    { kind: "thinking", statusText: "Thinking", detailText: "thinking" },
  );

  const { rerender } = render(<Host snapshot={initialSnapshot} />);
  expect(renderExecutions).toBe(1);
  const firstUserMsgRef = latestState!.messages[0];
  const initialAuxRef = latestState!.conversationPendingAuxState;
  const initialItems = latestState!.conversationRenderItems;

  // 5 streaming deltas with freshly cloned JSON-like snapshot objects and unchanged aux
  for (let i = 1; i <= 5; i += 1) {
    rerender(
      <Host
        snapshot={makeSnapshot(
          [
            { id: 1, role: "user", content: "Hello", pending: false },
            { id: 2, role: "assistant", content: `Stream ${i}`, pending: true },
          ],
          { kind: "thinking", statusText: "Thinking", detailText: "thinking" },
        )}
      />,
    );
  }
  expect(renderExecutions).toBe(6);
  expect(latestState!.messages[0]).toBe(firstUserMsgRef);
  expect(latestState!.conversationPendingAuxState).toBe(initialAuxRef);
  expect(latestState!.conversationRenderItems).toBe(initialItems);
  expect(latestState!.conversationListRemountEpoch).toBe(0);

  rerender(
    <Host
      snapshot={makeSnapshot(
        [
          { id: 1, role: "user", content: "Hello", pending: false },
          { id: 2, role: "assistant", content: "Stream 5", pending: false },
          { id: 3, role: "user", content: "Follow-up", pending: false },
        ],
        { kind: "thinking", statusText: "Thinking", detailText: "more thinking" },
      )}
    />,
  );
  expect(renderExecutions).toBe(7);
  expect(latestState!.conversationListRemountEpoch).toBe(0);

  // Shrinking message count (rewind) bumps remountEpoch by 1 (useProcessSealAnimationPlan resets its
  // state once when planResetKey changes, which is unrelated to streaming deltas).
  rerender(
    <Host snapshot={makeSnapshot([{ id: 1, role: "user", content: "Hello", pending: false }])} />,
  );
  expect(latestState!.conversationListRemountEpoch).toBe(1);
});

test("removing a post-tool placeholder keeps the open group mounted until the next preview", () => {
  const { noopDemo, subagentViewer, runtime, t } = createHarness();
  const tool: ConversationMessageSnapshot = {
    id: 1,
    role: "assistant",
    content: "",
    pending: false,
    tool: { toolName: "web_search", phase: "succeeded", headline: "Searched", detailLines: [] },
  };
  const queued: ConversationMessageSnapshot = {
    id: 3,
    role: "user",
    content: "Next",
    pending: false,
    queued: true,
  };
  const initialProps = makeSnapshot(
    [tool, { id: 2, role: "assistant", content: "", pending: true }, queued],
    { kind: "thinking", statusText: "" },
  );
  const { result, rerender } = renderHook(
    (snapshot: DesktopSnapshot) =>
      useConversationViewState({
        runtime,
        snapshot,
        subagentViewActive: false,
        subagentViewer: subagentViewer as never,
        compactionDemo: noopDemo as never,
        longConversationListDemo: noopDemo as never,
        approvalPreviewDemo: noopDemo as never,
        toolCardPreviewDemo: noopDemo as never,
        t,
        language: "en-US",
      }),
    { initialProps },
  );
  const epoch = result.current.conversationListRemountEpoch;
  expect(result.current.conversationRenderItems[0]).toMatchObject({
    messageIndices: [0, 1],
    awaitingModel: true,
  });
  rerender(makeSnapshot([tool, queued]));
  expect(result.current.conversationListRemountEpoch).toBe(epoch);
  expect(result.current.conversationRenderItems[0]).toMatchObject({
    messageIndices: [0],
    awaitingModel: true,
  });
  rerender(
    makeSnapshot([tool, { ...tool, id: 4, tool: { ...tool.tool!, phase: "preview" } }, queued]),
  );
  expect(result.current.conversationListRemountEpoch).toBe(epoch);
  expect(result.current.conversationRenderItems[0]).toMatchObject({
    messageIndices: [0, 1],
    running: true,
  });
});

test("a queued follow-up keeps streaming groups stable until titles, tools or timing change", () => {
  const { noopDemo, subagentViewer, runtime, t } = createHarness();
  const user: ConversationMessageSnapshot = {
    id: 1,
    role: "user",
    content: "Inspect",
    pending: false,
    startedAtMs: 1000,
  };
  function frame(content: string, phase: "running" | "succeeded", title: string) {
    const snapshot = makeSnapshot([
      user,
      {
        id: 2,
        role: "assistant",
        content: "",
        pending: false,
        tool: {
          toolCallId: "read",
          toolName: "read_file",
          phase,
          headline: "Read",
          detailLines: [],
        },
      },
      { id: 3, role: "assistant", content, pending: true, startedAtMs: 5000 },
      { id: 4, role: "user", content: "Next", pending: false, queued: true },
    ]);
    snapshot.conversation.processGroupTitles = [
      { sequence: 1, firstCallId: "read", throughCallId: "read", title },
    ];
    return snapshot;
  }
  const { result, rerender } = renderHook(
    (snapshot: DesktopSnapshot) =>
      useConversationViewState({
        runtime,
        snapshot,
        subagentViewActive: false,
        subagentViewer: subagentViewer as never,
        compactionDemo: noopDemo as never,
        longConversationListDemo: noopDemo as never,
        approvalPreviewDemo: noopDemo as never,
        toolCardPreviewDemo: noopDemo as never,
        t,
        language: "en-US",
      }),
    { initialProps: frame(" ", "running", "Inspect") },
  );
  expect(result.current.conversationRenderItems[1]).toMatchObject({ sealed: false });
  rerender(frame("Part", "running", "Inspect"));
  const items = result.current.conversationRenderItems;
  expect(items[1]).toMatchObject({ sealed: true, running: true, title: "Inspect" });
  rerender(frame("Partial", "running", "Inspect"));
  expect(result.current.conversationRenderItems).toBe(items);
  expect(result.current.messages[2]?.content).toBe("Partial");

  rerender(frame("Partial", "running", "Inspect files"));
  expect(result.current.conversationRenderItems[1]).toMatchObject({ title: "Inspect files" });
  rerender(frame("Partial result", "succeeded", "Inspect files"));
  expect(result.current.conversationRenderItems[1]).not.toHaveProperty("running");

  const finished = frame("Partial results", "succeeded", "Inspect files");
  finished.conversation.isBusy = false;
  for (const message of finished.conversation.messages) {
    if (message.role !== "assistant") continue;
    message.pending = false;
    message.turnCompletedAt = new Date(7000).toISOString();
    message.turnOutcome = "completed";
  }
  rerender(finished);
  expect(result.current.conversationRenderItems[1]).toMatchObject({
    kind: "worked-group",
    durationMs: 4000,
    children: [{ title: "Inspect files" }],
  });
});

test("conversationListRemountEpoch increments synchronously on the rewind commit under StrictMode", () => {
  const { noopDemo, subagentViewer, runtime, t } = createHarness();
  let latestEpoch = -1;
  const childObservations: Array<{ count: number; epoch: number }> = [];

  function Child({ count, epoch }: { count: number; epoch: number }) {
    useLayoutEffect(() => {
      childObservations.push({ count, epoch });
    }, [count, epoch]);
    return <div data-epoch={epoch} />;
  }

  function Host({ snapshot }: { snapshot: DesktopSnapshot }) {
    const state = useConversationViewState({
      runtime,
      snapshot,
      subagentViewActive: false,
      subagentViewer: subagentViewer as never,
      compactionDemo: noopDemo as never,
      longConversationListDemo: noopDemo as never,
      approvalPreviewDemo: noopDemo as never,
      toolCardPreviewDemo: noopDemo as never,
      t,
      language: "en-US",
    });
    latestEpoch = state.conversationListRemountEpoch;
    return (
      <Child count={state.sessionMessages.length} epoch={state.conversationListRemountEpoch} />
    );
  }

  const { rerender } = render(
    <StrictMode>
      <Host
        snapshot={makeSnapshot([
          { id: 1, role: "user", content: "One", pending: false },
          { id: 2, role: "assistant", content: "Two", pending: false },
        ])}
      />
    </StrictMode>,
  );
  expect(latestEpoch).toBe(0);
  childObservations.length = 0;

  rerender(
    <StrictMode>
      <Host snapshot={makeSnapshot([{ id: 1, role: "user", content: "One", pending: false }])} />
    </StrictMode>,
  );
  expect(latestEpoch).toBe(1);
  // Child layout effects must never see the shrunk message list paired with the stale epoch 0.
  expect(childObservations).toEqual([{ count: 1, epoch: 1 }]);
});

test("isolated pane stays non-interruptible while its own submit is still in flight", () => {
  const { noopDemo, subagentViewer, runtime, t } = createHarness();
  const busySnapshot = makeSnapshot([{ id: 1, role: "user", content: "Hello", pending: false }]);
  runtime.paneSendBusySessionId = "session-1";

  const { result, rerender } = renderHook(() =>
    useConversationViewState({
      runtime,
      snapshot: busySnapshot,
      useIsolatedPane: true,
      subagentViewActive: false,
      subagentViewer: subagentViewer as never,
      compactionDemo: noopDemo as never,
      longConversationListDemo: noopDemo as never,
      approvalPreviewDemo: noopDemo as never,
      toolCardPreviewDemo: noopDemo as never,
      t,
      language: "en-US",
    }),
  );

  expect(result.current.conversationInterruptible).toBe(false);

  runtime.paneSendBusySessionId = null;
  rerender();
  expect(result.current.conversationInterruptible).toBe(true);
});
