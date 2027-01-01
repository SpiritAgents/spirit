/** @vitest-environment jsdom */

import "./setup";

import { render } from "@testing-library/react";
import { memo } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ConversationList,
  type ConversationListProps,
} from "@/components/conversation/conversation-list";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import type { ConversationMessageSnapshot, ModelRef } from "@spiritagent/api/types";

const renderCounts = new Map<number, number>();
const latestPropsByRow = new Map<number, Record<string, unknown>>();

vi.mock("@/components/conversation/message-card", () => {
  const MessageCard = memo(function MessageCardSpy(props: Record<string, unknown>) {
    const index = props.listIndex as number;
    renderCounts.set(index, (renderCounts.get(index) ?? 0) + 1);
    latestPropsByRow.set(index, props);
    const message = props.message as ConversationMessageSnapshot;
    return <div data-testid={`message-${index}`}>{message.content}</div>;
  });
  return { MessageCard };
});

vi.mock("@/components/process-card-collapsible", () => ({
  ProcessCardCollapsible: () => null,
}));

vi.mock("@/components/tool-call/tool-call-collapsible", () => ({
  ToolCallCollapsible: () => null,
}));

const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");

beforeEach(() => {
  renderCounts.clear();
  latestPropsByRow.clear();
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.getAttribute("data-slot") === "scroll-area-viewport" ? 2000 : 80;
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  if (originalScrollTo) {
    Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  }
});

function createStableHarness() {
  const runtime = {
    hostKind: "electron",
    busyAction: "",
    continueAssistantCompletion: vi.fn(),
    abortShell: vi.fn(),
    reorderQueuedUserTurn: vi.fn(),
    sendQueuedUserTurnNow: vi.fn(),
    removeQueuedUserTurn: vi.fn(),
    setActiveModel: vi.fn(),
    setModelEffort: vi.fn(),
    setModelMode: vi.fn(),
    setModelThinkingEnabled: vi.fn(),
    setModelServiceTier: vi.fn(),
    readLocalImagePreviewDataUrl: vi.fn(),
    readLocalVideoPreviewUrl: vi.fn(),
    saveLocalImageAs: vi.fn(),
    readWorkspaceTextFile: vi.fn(),
    readHostTextFile: vi.fn(),
  } as unknown as ConversationListProps["runtime"];

  const pinScrollToTail = vi.fn();
  const processGroupManualOpen = {};
  const processGroupManualOpenKey = (groupId: string) => groupId;
  const onProcessGroupManualOpenChange = vi.fn();
  const shouldPlayProcessSealAnimation = () => false;
  const onRewindDraftChange = vi.fn();
  const rewindRichInputRef = { current: null };
  const onStartMessageRewind = vi.fn();
  const onSubmitMessageRewind = vi.fn();
  const onRewindRemoveLocalFileAttachment = vi.fn();
  const onRewindPickLocalFile = vi.fn();
  const onRewindPaste = vi.fn();
  const onRewindDragOver = vi.fn();
  const onRewindDrop = vi.fn();
  const onForkMessage = vi.fn();

  return function buildProps(
    messages: ConversationMessageSnapshot[],
    overrides: Partial<ConversationListProps> = {},
  ): ConversationListProps {
    return {
      messages,
      conversationRenderItems: messages.map((_, messageIndex) => ({
        kind: "message" as const,
        messageIndex,
      })),
      pinScrollToTail,
      subagentViewActive: false,
      sessionId: "session-1",
      conversationListScopeKey: "main",
      conversationListRemountEpoch: 0,
      conversationPendingAuxState: undefined,
      processGroupManualOpen,
      processGroupManualOpenKey,
      onProcessGroupManualOpenChange,
      shouldPlayProcessSealAnimation,
      workspaceRoot: "",
      runtime,
      turnContinue: undefined,
      conversationIsBusy: true,
      continueBusy: true,
      rewindDraft: null,
      onRewindDraftChange,
      messageRewindComposerEnabled: true,
      rewindRichInputRef,
      models: [],
      providerCatalog: [],
      activeModel: { providerId: "test", name: "model-a" } satisfies ModelRef,
      onOpenSubagentViewer: undefined,
      onOpenReadFile: undefined,
      onStartMessageRewind,
      onSubmitMessageRewind,
      onRewindRemoveLocalFileAttachment,
      onRewindPickLocalFile,
      onRewindPaste,
      onRewindDragOver,
      onRewindDrop,
      onForkMessage,
      ...overrides,
    };
  };
}

test("streaming deltas do not invalidate memo(MessageCard) on unchanged historical rows", () => {
  const buildProps = createStableHarness();
  const history: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Question 1", pending: false },
    { id: 2, role: "assistant", content: "Answer 1", pending: false },
    { id: 3, role: "user", content: "Question 2", pending: false },
    { id: 4, role: "assistant", content: "Answer 2", pending: false },
  ];
  const initialTail: ConversationMessageSnapshot = {
    id: 5,
    role: "assistant",
    content: "Streaming",
    pending: true,
  };

  const { rerender } = render(
    <ScrollArea>
      <ConversationList {...buildProps([...history, initialTail])} />
    </ScrollArea>,
  );

  const baseline = new Map(renderCounts);

  for (let delta = 1; delta <= 5; delta += 1) {
    // Pass fresh JSON-parsed config objects on every poll snapshot (models, providerCatalog,
    // activeModel) to mirror real IPC polling.
    rerender(
      <ScrollArea>
        <ConversationList
          {...buildProps([...history, { ...initialTail, content: `Streaming ${delta}` }], {
            models: [],
            providerCatalog: [],
            activeModel: { providerId: "test", name: "model-a" },
          })}
        />
      </ScrollArea>,
    );
  }

  for (let row = 0; row < history.length; row += 1) {
    expect(renderCounts.get(row)).toBe(baseline.get(row));
  }
  expect((renderCounts.get(4) ?? 0) - (baseline.get(4) ?? 0)).toBe(5);
});

test("rewind-selected row receives live rewind segments, provider catalog, and active model", () => {
  const buildProps = createStableHarness();
  const messages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Editable question", pending: false, canRewind: true },
    { id: 2, role: "assistant", content: "Answer", pending: false },
  ];
  const rewindSegments = [{ kind: "text" as const, value: "Edited prompt" }];
  const activeModel: ModelRef = { providerId: "p1", name: "m1" };
  const providerCatalog: NonNullable<ConversationListProps["providerCatalog"]> = [];

  render(
    <ScrollArea>
      <ConversationList
        {...buildProps(messages, {
          conversationIsBusy: false,
          continueBusy: false,
          activeModel,
          providerCatalog,
          rewindDraft: {
            messageId: 1,
            listIndex: 0,
            segments: rewindSegments,
            localFileAttachments: [],
          },
        })}
      />
    </ScrollArea>,
  );

  expect(latestPropsByRow.get(0)?.rewindSelected).toBe(true);
  expect(latestPropsByRow.get(0)?.rewindSegments).toBe(rewindSegments);
  expect(latestPropsByRow.get(0)?.activeModel).toBe(activeModel);
  expect(latestPropsByRow.get(0)?.providerCatalog).toBe(providerCatalog);

  expect(latestPropsByRow.get(1)?.rewindSelected).toBe(false);
  expect(latestPropsByRow.get(1)?.rewindSegments).toEqual([]);
  expect(latestPropsByRow.get(1)?.providerCatalog).toBeUndefined();
});

test("offscreen media and message spacing still update when row keys stay the same", () => {
  const buildProps = createStableHarness();
  const history: ConversationMessageSnapshot[] = Array.from({ length: 101 }, (_, id) => ({
    id,
    role: id % 2 ? "assistant" : "user",
    content: "History",
    pending: false,
  }));
  const media = (size: string): ConversationMessageSnapshot => ({
    id: 101,
    role: "assistant",
    pending: false,
    content: "",
    tool: {
      artifact: "image",
      toolCallId: "image",
      toolName: "tool_call",
      phase: "running",
      headline: "Image",
      detailLines: [],
      argsExcerpt: JSON.stringify({ arguments: { size } }),
    },
  });
  const summary: ConversationMessageSnapshot = {
    id: 102,
    role: "assistant",
    pending: false,
    content: "",
  };
  const tail: ConversationMessageSnapshot = {
    id: 103,
    role: "assistant",
    pending: true,
    content: "Streaming",
  };
  const view = (image: ConversationMessageSnapshot, meta = summary) => (
    <ScrollArea>
      <ConversationList {...buildProps([...history, image, meta, tail])} />
    </ScrollArea>
  );
  const { container, rerender } = render(view(media("1024x512")));
  const list = container.querySelector<HTMLElement>('[data-spirit-surface="conversation-list"]')!;
  expect(latestPropsByRow.has(101)).toBe(false);
  const height = () => Number.parseFloat(list.style.height);
  const wide = height();
  const portrait = media("512x1024");
  rerender(view(portrait));
  expect(height()).toBeGreaterThan(wide);
  const tall = height();
  rerender(view(portrait, { ...summary, aux: { compaction: "Summary", manualCompaction: true } }));
  expect(height()).toBeLessThan(tall);
});

test("virtual row ref stays stable across streaming deltas and scrollMargin observes only viewport", () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  const observedTargets: Element[] = [];
  const unobservedTargets: Element[] = [];
  let rowObserveDuringDeltas = 0;
  let rowUnobserveDuringDeltas = 0;
  let trackingDeltas = false;

  globalThis.ResizeObserver = class TrackingResizeObserver {
    observe(target: Element) {
      observedTargets.push(target);
      if (trackingDeltas && target.hasAttribute("data-index")) {
        rowObserveDuringDeltas += 1;
      }
    }
    unobserve(target: Element) {
      unobservedTargets.push(target);
      if (trackingDeltas && target.hasAttribute("data-index")) {
        rowUnobserveDuringDeltas += 1;
      }
    }
    disconnect() {}
  } as unknown as typeof ResizeObserver;

  try {
    const buildProps = createStableHarness();
    const history: ConversationMessageSnapshot[] = [
      { id: 1, role: "user", content: "Question 1", pending: false },
      { id: 2, role: "assistant", content: "Answer 1", pending: false },
    ];
    const tail: ConversationMessageSnapshot = {
      id: 3,
      role: "assistant",
      content: "Streaming",
      pending: true,
    };

    const { rerender } = render(
      <ScrollArea>
        <ConversationList {...buildProps([...history, tail])} />
      </ScrollArea>,
    );

    // scrollMargin ResizeObserver must observe the scroll viewport, never the growing list container.
    expect(
      observedTargets.some((el) => el.getAttribute("data-slot") === "scroll-area-viewport"),
    ).toBe(true);
    expect(
      observedTargets.some((el) => el.getAttribute("data-spirit-surface") === "conversation-list"),
    ).toBe(false);

    let dataIndexReadsDuringDeltas = 0;
    const origGetAttribute = Element.prototype.getAttribute;
    vi.spyOn(Element.prototype, "getAttribute").mockImplementation(function (
      this: Element,
      name: string,
    ) {
      if (trackingDeltas && name === "data-index") {
        dataIndexReadsDuringDeltas += 1;
      }
      return origGetAttribute.call(this, name);
    });

    trackingDeltas = true;
    for (let delta = 1; delta <= 10; delta += 1) {
      rerender(
        <ScrollArea>
          <ConversationList
            {...buildProps([...history, { ...tail, content: `Streaming ${delta}` }])}
          />
        </ScrollArea>,
      );
    }
    trackingDeltas = false;

    expect(rowObserveDuringDeltas).toBe(0);
    expect(rowUnobserveDuringDeltas).toBe(0);
    expect(dataIndexReadsDuringDeltas).toBe(0);
  } finally {
    globalThis.ResizeObserver = originalResizeObserver;
  }
});
