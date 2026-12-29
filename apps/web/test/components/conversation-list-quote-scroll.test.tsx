/** @vitest-environment jsdom */

import "./setup";

import { act, render } from "@testing-library/react";
import { memo, useState } from "react";
import { COLLAPSIBLE_CLOSE_UNMOUNT_DELAY_MS } from "@spiritagent/ui/collapsible-animation";
import { buildConversationRenderItems } from "@/lib/conversation-process-groups";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  ConversationList,
  type ConversationListProps,
} from "@/components/conversation/conversation-list";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import type { ConversationMessageSnapshot, ModelRef } from "@spiritagent/api/types";

vi.mock("@/components/conversation/message-card", async (importOriginal) => {
  const MessageCard = memo(function MessageCardStub(props: Record<string, unknown>) {
    const index = props.listIndex as number;
    const message = props.message as ConversationMessageSnapshot;
    return <div data-testid={`message-${index}`}>{message.content}</div>;
  });
  return {
    ...(await importOriginal<typeof import("@/components/conversation/message-card")>()),
    MessageCard,
  };
});

vi.mock("@/components/tool-call/tool-call-collapsible", () => ({
  ToolCallCollapsible: () => null,
}));

const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");

function createHarness() {
  const runtime = {
    hostKind: "web",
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
    readManagedImagePreviewDataUrl: vi.fn(),
    readManagedVideoPreviewUrl: vi.fn(),
    readLocalImagePreviewDataUrl: vi.fn(),
    readLocalVideoPreviewUrl: vi.fn(),
    saveLocalImageAs: vi.fn(),
    readWorkspaceTextFile: vi.fn(),
    readHostTextFile: vi.fn(),
  } as unknown as ConversationListProps["runtime"];

  const pinScrollToTail = vi.fn();
  const cancelSendTop = vi.fn();
  const releaseTailFollow = vi.fn();
  const onQuoteScrollHandled = vi.fn();

  function buildProps(
    messages: ConversationMessageSnapshot[],
    overrides: Partial<ConversationListProps> = {},
  ): ConversationListProps {
    return {
      messages,
      conversationRenderItems: messages.map((_, messageIndex) => ({
        kind: "message" as const,
        messageIndex,
      })),
      executeChildTools: new Map(),
      pinScrollToTail,
      cancelSendTop,
      releaseTailFollow,
      onQuoteScrollHandled,
      subagentViewActive: false,
      sessionId: "session-1",
      conversationListScopeKey: "main",
      conversationListRemountEpoch: 0,
      conversationPendingAuxState: undefined,
      processGroupManualOpen: {},
      processGroupManualOpenKey: (groupId: string) => groupId,
      onProcessGroupManualOpenChange: vi.fn(),
      shouldPlayProcessSealAnimation: () => false,
      workspaceRoot: "",
      runtime,
      turnContinue: undefined,
      activeSessionReadOnly: false,
      conversationIsBusy: true,
      continueBusy: false,
      rewindDraft: null,
      onRewindDraftChange: vi.fn(),
      messageRewindComposerEnabled: true,
      rewindRichInputRef: { current: null },
      models: [],
      providerCatalog: [],
      activeModel: { providerId: "test", name: "model-a" } satisfies ModelRef,
      onOpenSubagentViewer: undefined,
      onOpenReadFile: undefined,
      onStartMessageRewind: vi.fn(),
      onSubmitMessageRewind: vi.fn(),
      onRewindRemoveLocalFileAttachment: vi.fn(),
      onRewindPickLocalFile: vi.fn(),
      onRewindPaste: vi.fn(),
      onRewindDragOver: vi.fn(),
      onRewindDrop: vi.fn(),
      onForkMessage: vi.fn(),
      ...overrides,
    };
  }

  return {
    buildProps,
    pinScrollToTail,
    cancelSendTop,
    releaseTailFollow,
    onQuoteScrollHandled,
  };
}

function WorkedConversation({
  count = 1,
  quote,
}: {
  count?: number;
  quote?: ConversationListProps["quoteScrollRequest"];
}) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const messages: ConversationMessageSnapshot[] = [
    { id: 0, role: "user", content: "Request", pending: false, startedAtMs: 0 },
    ...Array.from({ length: count * 2 }, (_, index): ConversationMessageSnapshot => ({
      id: index + 1,
      role: "assistant",
      pending: false,
      startedAtMs: index + 1,
      turnCompletedAt: new Date(10000).toISOString(),
      turnOutcome: "completed",
      content: index % 2 === 0 ? "Progress" : "",
      tool:
        index % 2 === 0
          ? undefined
          : {
              toolName: "read_file",
              phase: "succeeded",
              headline: "Read",
              detailLines: [],
            },
    })),
  ];
  const props = createHarness().buildProps(messages, {
    conversationIsBusy: false,
    conversationRenderItems: buildConversationRenderItems(messages, "main"),
    processGroupManualOpen: open,
    onProcessGroupManualOpenChange: (id, value) =>
      setOpen((current) => ({ ...current, [id]: value })),
    quoteScrollRequest: quote,
  });
  return (
    <ScrollArea>
      <ConversationList {...props} />
    </ScrollArea>
  );
}

describe("ConversationList scrolling", () => {
  let scrollToSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return this.getAttribute("data-slot") === "scroll-area-viewport" ? 400 : 120;
    });
    scrollToSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, "scrollTo", {
      configurable: true,
      value: scrollToSpy,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.restoreAllMocks();
    if (originalScrollTo) {
      Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
    } else {
      Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
    }
  });

  test("keeps Worked content mounted through collapse and a quick reversal", () => {
    const { getByRole, getByTestId, queryByTestId, getAllByRole } = render(<WorkedConversation />);
    const trigger = getByRole("button");
    expect(queryByTestId("message-1")).toBeNull();
    act(() => trigger.click());
    const child = getByTestId("message-1");
    const content = document.getElementById(trigger.getAttribute("aria-controls")!)!;
    expect(content.contains(child)).toBe(true);
    act(() => getAllByRole("button")[1]!.click());
    act(() => trigger.click());
    expect(content.getAttribute("aria-hidden")).toBe("true");
    expect(child.isConnected).toBe(true);
    act(() => trigger.click());
    act(() => vi.advanceTimersByTime(COLLAPSIBLE_CLOSE_UNMOUNT_DELAY_MS));
    expect(getByTestId("message-1")).toBe(child);
    act(() => trigger.click());
    act(() => vi.advanceTimersByTime(COLLAPSIBLE_CLOSE_UNMOUNT_DELAY_MS));
    expect(child.isConnected).toBe(false);
    act(() => trigger.click());
    expect(getAllByRole("button")[1]!.getAttribute("aria-expanded")).toBe("true");
  });

  test("opens a quoted tool deep in a Worked group without mounting the full run", async () => {
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const { queryByTestId, getByRole } = render(
      <WorkedConversation count={100} quote={{ messageId: 180, nonce: 1, behavior: "instant" }} />,
    );
    await act(async () => {});
    expect(queryByTestId("message-99")).toBeNull();
    expect(scroll).toHaveBeenCalledTimes(1);
    const target = scroll.mock.contexts[0] as HTMLElement;
    expect(target.querySelector("button")?.getAttribute("aria-expanded")).toBe("true");
    expect(getByRole("button", { name: /worked/i }).getAttribute("aria-expanded")).toBe("true");
  });

  test("keeps the visible rows anchored when an image above them loads during upward scrolling", () => {
    const resize = new Map<Element, (height: number) => void>();
    vi.stubGlobal(
      "ResizeObserver",
      class extends ResizeObserver {
        constructor(private callback: ResizeObserverCallback) {
          super(callback);
        }
        override observe(target: Element) {
          resize.set(target, (blockSize) => {
            const box = [{ blockSize, inlineSize: target.clientWidth }];
            this.callback(
              [
                {
                  target,
                  contentRect: target.getBoundingClientRect(),
                  borderBoxSize: box,
                  contentBoxSize: box,
                  devicePixelContentBoxSize: box,
                },
              ],
              this,
            );
          });
        }
      },
    );
    const messages = Array.from({ length: 11 }, (_, id): ConversationMessageSnapshot => ({
      id,
      role: "assistant",
      content: id === 1 ? "![Preview](image.png)" : `Paragraph ${id}`,
      pending: false,
    }));
    const { container, getByTestId } = render(
      <ScrollArea>
        <ConversationList {...createHarness().buildProps(messages)} />
      </ScrollArea>,
    );
    const viewport = container.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
    const scroll = (top: number) => {
      viewport.scrollTop = top;
      viewport.dispatchEvent(new Event("scroll"));
    };
    const imageRow = getByTestId("message-1").closest("[data-index]")!;
    const list = imageRow.parentElement!;
    // Emulate the browser clamping a scroll write to the current layout's scroll range.
    const maxScroll = () => Number.parseFloat(list.style.height) - viewport.offsetHeight;
    scrollToSpy.mockImplementation(({ top }: ScrollToOptions) => {
      viewport.scrollTop = Math.min(top ?? 0, maxScroll());
    });
    act(() => scroll(maxScroll()));
    const readingPosition = maxScroll() - 54;
    act(() => scroll(readingPosition));
    act(() => resize.get(imageRow)!(120 + 336));
    expect(viewport.scrollTop).toBe(readingPosition + 336);
  });

  test("does not re-run quote scroll or reset its timer on streaming deltas", () => {
    const harness = createHarness();
    const baseMessages: ConversationMessageSnapshot[] = [
      { id: 1, role: "user", content: "First prompt", pending: false, canRewind: true },
      { id: 2, role: "assistant", content: "Chunk 1", pending: true, canRewind: false },
    ];
    const quoteRequest = { messageId: 1, behavior: "smooth" as const, nonce: 1 };

    const { rerender } = render(
      <ScrollArea>
        <ConversationList {...harness.buildProps(baseMessages, { quoteScrollRequest: null })} />
      </ScrollArea>,
    );

    scrollToSpy.mockClear();
    harness.releaseTailFollow.mockClear();
    harness.cancelSendTop.mockClear();

    rerender(
      <ScrollArea>
        <ConversationList
          {...harness.buildProps(baseMessages, { quoteScrollRequest: quoteRequest })}
        />
      </ScrollArea>,
    );

    expect(harness.cancelSendTop).toHaveBeenCalledTimes(1);
    expect(harness.releaseTailFollow).toHaveBeenCalledTimes(1);
    const initialScrollCalls = scrollToSpy.mock.calls.length;
    expect(initialScrollCalls).toBeGreaterThan(0);

    // Streaming deltas arrive at 200ms and 350ms while the 450ms quote-scroll timer is pending.
    act(() => {
      vi.advanceTimersByTime(200);
    });
    rerender(
      <ScrollArea>
        <ConversationList
          {...harness.buildProps(
            [baseMessages[0]!, { ...baseMessages[1]!, content: "Chunk 1 + Chunk 2" }],
            { quoteScrollRequest: quoteRequest },
          )}
        />
      </ScrollArea>,
    );

    act(() => {
      vi.advanceTimersByTime(150);
    });
    rerender(
      <ScrollArea>
        <ConversationList
          {...harness.buildProps(
            [baseMessages[0]!, { ...baseMessages[1]!, content: "Chunk 1 + Chunk 2 + Chunk 3" }],
            { quoteScrollRequest: quoteRequest },
          )}
        />
      </ScrollArea>,
    );

    expect(harness.cancelSendTop).toHaveBeenCalledTimes(1);
    expect(harness.releaseTailFollow).toHaveBeenCalledTimes(1);
    expect(scrollToSpy.mock.calls.length).toBe(initialScrollCalls);
    expect(harness.onQuoteScrollHandled).not.toHaveBeenCalled();

    // Remaining 100ms completes the original 450ms timer without having been reset.
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(harness.onQuoteScrollHandled).toHaveBeenCalledTimes(1);
  });

  test("resets tail-pin suppression on cleanup when quote scroll is cancelled mid-flight by session switch", () => {
    const harness = createHarness();
    const session1Messages: ConversationMessageSnapshot[] = [
      { id: 1, role: "user", content: "Session 1 prompt", pending: false, canRewind: true },
      { id: 2, role: "assistant", content: "Session 1 reply", pending: false, canRewind: false },
    ];
    const session2Messages: ConversationMessageSnapshot[] = [
      { id: 10, role: "user", content: "Session 2 prompt", pending: false, canRewind: true },
    ];

    const { rerender } = render(
      <ScrollArea>
        <ConversationList
          {...harness.buildProps(session1Messages, {
            sessionId: "session-1",
            quoteScrollRequest: { messageId: 1, behavior: "smooth", nonce: 1 },
          })}
        />
      </ScrollArea>,
    );

    act(() => {
      vi.advanceTimersByTime(100);
    });
    harness.pinScrollToTail.mockClear();

    rerender(
      <ScrollArea>
        <ConversationList
          {...harness.buildProps(session2Messages, {
            sessionId: "session-2",
            quoteScrollRequest: null,
          })}
        />
      </ScrollArea>,
    );

    // Append messages in session-2 so virtualizer totalSize grows; tail pinning must NOT stay suppressed.
    harness.pinScrollToTail.mockClear();
    rerender(
      <ScrollArea>
        <ConversationList
          {...harness.buildProps(
            [
              ...session2Messages,
              { id: 11, role: "assistant", content: "New reply", pending: true, canRewind: false },
              { id: 12, role: "assistant", content: "More reply", pending: true, canRewind: false },
            ],
            {
              sessionId: "session-2",
              quoteScrollRequest: null,
            },
          )}
        />
      </ScrollArea>,
    );

    expect(harness.pinScrollToTail).toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(harness.onQuoteScrollHandled).not.toHaveBeenCalled();
  });
});
