/** @vitest-environment jsdom */

import "./setup";

import { act, render } from "@testing-library/react";
import { createRef } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

import { useMessageQuoteActions } from "@/components/message-quote-actions-context";
import type { DesktopSnapshot } from "@spiritagent/api/types";
import type { ComposerRichInputHandle } from "@spiritagent/ui/composer";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { UiTestProviders } from "./ui-test-providers";

type QuoteScrollHandler = (request: {
  messageId: number;
  behavior: ScrollBehavior;
  nonce: number;
}) => void;

const registeredQuoteHandlers = new Map<
  string,
  { sessionId: string; handler: QuoteScrollHandler }
>();
const capturedQuoteActionsValues: unknown[] = [];
const capturedListQuoteRequests: Array<{ sessionId: string; request: unknown }> = [];
const capturedMcpPaneCallbacks: Array<{
  getCurrentComposerText: unknown;
  onReplaceComposerText: unknown;
  onAppendComposerText: unknown;
  onFocusComposer: unknown;
}> = [];

const mockSetPaneDropTarget = vi.fn();
const mockAddMessageQuoteToSideChat = vi.fn();
const mockRegisterQuoteScrollHandler = (
  paneId: string,
  sessionId: string,
  handler: QuoteScrollHandler | null,
) => {
  if (!handler) {
    registeredQuoteHandlers.delete(paneId);
  } else {
    registeredQuoteHandlers.set(paneId, { sessionId, handler });
  }
};

vi.mock("@/contexts/conversation-split-context", () => ({
  useConversationSplit: () => ({
    paneCount: 2,
    paneDropTarget: null,
    setPaneDropTarget: mockSetPaneDropTarget,
    addMessageQuoteToSideChat: mockAddMessageQuoteToSideChat,
    isSideChatPane: () => false,
    moveBackgroundShortcutTarget: null,
    registerQuoteScrollHandler: mockRegisterQuoteScrollHandler,
  }),
}));

vi.mock("@/contexts/workspace-tools-chrome-context", () => ({
  useWorkspaceToolsChromeFullScreen: () => false,
}));

vi.mock("@/components/mcp-app/mcp-app-pane-host", () => ({
  McpAppPaneProvider: (props: {
    getCurrentComposerText: unknown;
    onReplaceComposerText: unknown;
    onAppendComposerText: unknown;
    onFocusComposer: unknown;
    children: React.ReactNode;
  }) => {
    capturedMcpPaneCallbacks.push({
      getCurrentComposerText: props.getCurrentComposerText,
      onReplaceComposerText: props.onReplaceComposerText,
      onAppendComposerText: props.onAppendComposerText,
      onFocusComposer: props.onFocusComposer,
    });
    return <>{props.children}</>;
  },
}));

vi.mock("@/components/layout/desktop-layout-chrome-bar", () => ({
  DesktopLayoutChromeBar: () => <div data-testid="chrome-bar" />,
}));

vi.mock("@/components/conversation/composer-dock", () => ({
  ComposerDock: () => <div data-testid="composer-dock" />,
}));

vi.mock("@/components/conversation/conversation-message-selection-menu", () => ({
  ConversationMessageSelectionMenu: () => null,
}));

vi.mock("@/components/conversation/conversation-list", () => ({
  ConversationList: (props: { sessionId: string; quoteScrollRequest: unknown }) => {
    const quoteActions = useMessageQuoteActions();
    capturedQuoteActionsValues.push(quoteActions);
    capturedListQuoteRequests.push({
      sessionId: props.sessionId,
      request: props.quoteScrollRequest,
    });
    return <div data-testid="conversation-list" />;
  },
}));

vi.mock("@/hooks/useConversationSessionScrollTail", () => ({
  useConversationSessionScrollTail: () => ({ listSettling: false }),
}));

vi.mock("@/hooks/useConversationSendTopScroll", () => ({
  useConversationSendTopScroll: () => ({
    sendTopTriggerNonce: 0,
    registerAnchorResolver: vi.fn(),
    syncSendTopLayout: vi.fn(),
    cancelSendTop: vi.fn(),
    isSendTopBlockingTail: () => false,
  }),
}));

vi.mock("@/hooks/useConversationStreamScrollTail", () => ({
  useConversationStreamScrollTail: () => ({
    pinScrollToTail: vi.fn(),
    showScrollToBottom: false,
    releaseTailFollow: vi.fn(),
    enterSendTopTurn: vi.fn(),
    syncScrollToBottomVisibility: vi.fn(),
  }),
}));

import {
  ConversationView,
  type ConversationViewProps,
} from "@/components/conversation/conversation-view";

function buildProps(overrides?: {
  sessionId?: string;
  paneDropOverlayActive?: boolean;
  composerRichInputRef?: React.RefObject<ComposerRichInputHandle | null>;
  composerDockRef?: (node: HTMLDivElement | null) => void;
  onComposerSegmentsChange?: (segments: never[]) => void;
  onMessageQuoteAddToThread?: () => void;
}): ConversationViewProps {
  const sessionId = overrides?.sessionId ?? "session-a";
  const snapshot = {
    workspaceRoot: "/workspace",
    activeSession: { sessionId, displayName: "Thread", readOnly: false },
    config: { activeModel: { providerId: "prov-1", name: "model-1" } },
    conversation: { isBusy: false, messages: [] },
  } as unknown as DesktopSnapshot;

  return {
    useTranslucency: false,
    isEmptySession: false,
    paneContentStatus: "ready",
    snapshot,
    subagentViewActive: false,
    onExitSubagentViewer: vi.fn(),
    onNewThread: vi.fn(),
    newThreadBusy: false,
    compactionDemoActive: false,
    onCompactionDemoStop: vi.fn(),
    longConversationListDemoActive: false,
    onLongConversationListDemoStop: vi.fn(),
    longConversationListDemoStats: null,
    approvalPreviewDemoActive: false,
    onApprovalPreviewDemoStop: vi.fn(),
    approvalPreviewDemoApprovals: [],
    toolCardPreviewDemoActive: false,
    onToolCardPreviewDemoStop: vi.fn(),
    toolCardPreviewDemoTools: [],
    rewindDraft: null,
    onRewindDraftClear: vi.fn(),
    conversationScrollBedPaddingPx: 120,
    paneId: "pane-1",
    paneDropOverlayActive: overrides?.paneDropOverlayActive ?? false,
    paneDragSourcePaneId: "pane-2",
    onPaneDrop: vi.fn(),
    showComposerDock: false,
    list: {
      messages: [],
      models: [],
      conversationRenderItems: [],
      executeChildTools: new Map(),
      sessionId,
      conversationListScopeKey: "main",
      conversationListRemountEpoch: 0,
      conversationPendingAuxState: undefined,
      processGroupManualOpen: {},
      processGroupManualOpenKey: (groupId: string) => groupId,
      onProcessGroupManualOpenChange: vi.fn(),
      shouldPlayProcessSealAnimation: () => false,
      runtime: {
        pickerModels: [],
        pickerProviders: [],
        pickerProviderCatalog: [],
        settings: { activeModel: { providerId: "prov-1", name: "model-1" } },
        openExtensionLink: vi.fn(async () => true),
      } as never,
      turnContinue: { canContinue: false } as never,
      activeSessionReadOnly: false,
      continueBusy: false,
      rewindDraft: null,
      onRewindDraftChange: vi.fn(),
      messageRewindComposerEnabled: false,
      rewindRichInputRef: createRef(),
      onOpenSubagentViewer: vi.fn(),
      onOpenReadFile: vi.fn(),
      onStartMessageRewind: vi.fn(),
      onForkMessage: vi.fn(),
      onSubmitMessageRewind: vi.fn(),
      onRewindRemoveLocalFileAttachment: vi.fn(),
      onRewindPickLocalFile: vi.fn(),
      onRewindPaste: vi.fn(),
      onRewindDragOver: vi.fn(),
      onRewindDrop: vi.fn(),
    },
    composerDock: {
      paneSessionId: sessionId,
      composerSegments: [],
      composerRichInputRef: overrides?.composerRichInputRef ?? createRef(),
      composerDockRef: overrides?.composerDockRef ?? vi.fn(),
      onComposerSegmentsChange: overrides?.onComposerSegmentsChange ?? vi.fn(),
      onMessageQuoteAddToThread: overrides?.onMessageQuoteAddToThread ?? vi.fn(),
    } as unknown as ConversationViewProps["composerDock"],
    branchCheckout: undefined,
  };
}

beforeEach(() => {
  registeredQuoteHandlers.clear();
  capturedQuoteActionsValues.length = 0;
  capturedListQuoteRequests.length = 0;
  capturedMcpPaneCallbacks.length = 0;
});

describe("ConversationView state and render stability", () => {
  test("cancels pending drop-overlay microtask when drop overlay deactivates before microtask runs", async () => {
    const propsOn = buildProps({ paneDropOverlayActive: true });
    const propsOff = buildProps({ paneDropOverlayActive: false });
    const queuedCallbacks: VoidFunction[] = [];
    const queueMicrotaskSpy = vi
      .spyOn(globalThis, "queueMicrotask")
      .mockImplementation((callback: VoidFunction) => {
        queuedCallbacks.push(callback);
      });
    const querySelectorSpy = vi.spyOn(document, "querySelector");

    try {
      const { container, rerender } = render(
        <TooltipProvider>
          <UiTestProviders>
            <ConversationView {...propsOn} />
          </UiTestProviders>
        </TooltipProvider>,
      );

      expect(queuedCallbacks.length).toBeGreaterThan(0);

      rerender(
        <TooltipProvider>
          <UiTestProviders>
            <ConversationView {...propsOff} />
          </UiTestProviders>
        </TooltipProvider>,
      );

      querySelectorSpy.mockClear();
      act(() => {
        for (const callback of queuedCallbacks.splice(0)) {
          callback();
        }
      });

      expect(querySelectorSpy).not.toHaveBeenCalledWith('[data-pane-drop-host="pane-2"]');
      expect(container.querySelector("[data-pane-drop-zone]")).toBeNull();
    } finally {
      queueMicrotaskSpy.mockRestore();
      querySelectorSpy.mockRestore();
    }
    await act(async () => {
      await Promise.resolve();
    });
  });

  test("memoizes MessageQuoteActionsProvider value and keeps McpAppPaneProvider callbacks stable across composerDock wrapper churn", () => {
    const composerRichInputRef = createRef<ComposerRichInputHandle | null>();
    const composerDockRef = vi.fn();
    const onComposerSegmentsChange = vi.fn();
    const onMessageQuoteAddToThread = vi.fn();

    const shared = {
      composerRichInputRef,
      composerDockRef,
      onComposerSegmentsChange,
      onMessageQuoteAddToThread,
    };

    const { rerender } = render(
      <TooltipProvider>
        <UiTestProviders>
          <ConversationView {...buildProps(shared)} />
        </UiTestProviders>
      </TooltipProvider>,
    );

    rerender(
      <TooltipProvider>
        <UiTestProviders>
          <ConversationView {...buildProps(shared)} />
        </UiTestProviders>
      </TooltipProvider>,
    );

    expect(capturedQuoteActionsValues.length).toBeGreaterThanOrEqual(2);
    expect(capturedQuoteActionsValues[0]).toBe(
      capturedQuoteActionsValues[capturedQuoteActionsValues.length - 1],
    );

    expect(capturedMcpPaneCallbacks.length).toBeGreaterThanOrEqual(2);
    const first = capturedMcpPaneCallbacks[0]!;
    const last = capturedMcpPaneCallbacks[capturedMcpPaneCallbacks.length - 1]!;
    expect(first.getCurrentComposerText).toBe(last.getCurrentComposerText);
    expect(first.onReplaceComposerText).toBe(last.onReplaceComposerText);
    expect(first.onAppendComposerText).toBe(last.onAppendComposerText);
    expect(first.onFocusComposer).toBe(last.onFocusComposer);
  });

  test("scopes and clears quoteScrollRequest when switching sessions", () => {
    const { rerender } = render(
      <TooltipProvider>
        <UiTestProviders>
          <ConversationView {...buildProps({ sessionId: "session-a" })} />
        </UiTestProviders>
      </TooltipProvider>,
    );

    const registered = registeredQuoteHandlers.get("pane-1");
    expect(registered?.sessionId).toBe("session-a");

    act(() => {
      registered!.handler({ messageId: 42, behavior: "smooth", nonce: 1 });
    });
    expect(capturedListQuoteRequests[capturedListQuoteRequests.length - 1]).toMatchObject({
      sessionId: "session-a",
      request: { messageId: 42, behavior: "smooth", nonce: 1 },
    });

    // Switch to session-b without ConversationList consuming session-a's scroll request.
    rerender(
      <TooltipProvider>
        <UiTestProviders>
          <ConversationView {...buildProps({ sessionId: "session-b" })} />
        </UiTestProviders>
      </TooltipProvider>,
    );

    const sessionBEntries = capturedListQuoteRequests.filter(
      (entry) => entry.sessionId === "session-b",
    );
    expect(sessionBEntries.length).toBeGreaterThan(0);
    for (const entry of sessionBEntries) {
      expect(entry.request).toBeNull();
    }
  });

  test("keeps Tool Card Preview Demo visible even when ConversationList is not mounted", () => {
    const props = {
      ...buildProps({ sessionId: "session-demo" }),
      isEmptySession: false,
      toolCardPreviewDemoActive: true,
    };
    const { container } = render(
      <TooltipProvider>
        <UiTestProviders>
          <ConversationView {...props} />
        </UiTestProviders>
      </TooltipProvider>,
    );

    const scrollBody = container.querySelector<HTMLDivElement>(
      '[data-spirit-surface="conversation-scroll-body"]',
    )!;
    expect(scrollBody.style.visibility).not.toBe("hidden");
  });
});
