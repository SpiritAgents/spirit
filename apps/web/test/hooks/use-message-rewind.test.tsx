/** @vitest-environment jsdom */

import "../components/setup";

import { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import { MessageCard } from "@/components/conversation/message-card";
import { useMessageRewind } from "@/hooks/useMessageRewind";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import type { useSubagentViewer } from "@/hooks/useSubagentViewer";
import { UiTestProviders } from "../components/ui-test-providers";

const userMessage: ConversationMessageSnapshot = {
  id: 31,
  role: "user",
  content: "Original prompt",
  pending: false,
  canRewind: true,
};

function RewindHarness({
  busyAction = "",
  showNestedPopover = false,
}: {
  busyAction?: DesktopRuntime["busyAction"];
  showNestedPopover?: boolean;
}) {
  const [popoverOpen, setPopoverOpen] = useState(showNestedPopover);
  const runtime = {
    busyAction,
    hostKind: "web",
    readLocalImagePreviewDataUrl: vi.fn(async () => null),
    readLocalVideoPreviewUrl: vi.fn(async () => null),
    readManagedImagePreviewDataUrl: vi.fn(async () => null),
    readManagedVideoPreviewUrl: vi.fn(async () => null),
    saveLocalImageAs: vi.fn(async () => {}),
    rewindAndSubmitMessage: vi.fn(async () => true),
    classifyLocalFileComposerRoute: vi.fn(async () => "file"),
    pickLocalFile: vi.fn(async () => []),
    ingestClipboardImage: vi.fn(async () => null),
    snapshot: { workspaceRoot: "/workspace" },
  } as unknown as DesktopRuntime;

  const subagentViewer = {
    active: false,
    close: vi.fn(async () => {}),
  } as unknown as ReturnType<typeof useSubagentViewer>;

  const rewind = useMessageRewind({
    runtime,
    messages: [userMessage],
    subagentViewer,
    messageRewindComposerEnabled: true,
    activeSessionReadOnly: false,
  });

  const rewindSelected = rewind.rewindDraft?.listIndex === 0;

  return (
    <TooltipProvider>
      <UiTestProviders>
        <div data-spirit-surface="conversation-scroll">
          {popoverOpen ? (
            <div data-slot="popover-content" data-state="open">
              <button type="button" onClick={() => setPopoverOpen(false)}>
                Close Popover
              </button>
            </div>
          ) : null}
          {rewindSelected ? (
            <button
              type="button"
              aria-label="Cancel Rewind Edit"
              onClick={rewind.cancelMessageRewind}
            />
          ) : null}
          <MessageCard
            message={userMessage}
            listIndex={0}
            sessionId="session-1"
            conversationListScopeKey="test-scope"
            compactAfterPrevious={false}
            tightenAfterPreviousMeta={false}
            hiddenByProcessGroup={false}
            showThinkingCollapsible={false}
            thinkingReasoningLive={false}
            collapseThinkingDuringToolPreview={false}
            turnActionsEligible={false}
            inActiveStreamingTurn={false}
            canCopyTurn={false}
            onCopyTurn={() => {}}
            showContinueButton={false}
            continueBusy={false}
            rewindSelected={rewindSelected}
            rewindSegments={rewind.rewindDraft?.segments ?? []}
            rewindLocalFileAttachments={rewind.rewindDraft?.localFileAttachments ?? []}
            rewindRichInputRef={rewind.rewindRichInputRef}
            rewindCanSubmit={Boolean(rewindSelected)}
            canPickLocalFile={false}
            rewindBusy={busyAction === "rewind"}
            models={[]}
            activeModel={{ providerId: "", name: "" }}
            agentMode="agent"
            onContinue={() => {}}
            onRewindStart={rewind.startMessageRewind}
            onRewindSegmentsChange={(segments) =>
              rewind.setRewindDraft((current) => (current ? { ...current, segments } : current))
            }
            onRewindSubmit={rewind.submitMessageRewind}
            onRewindRemoveLocalFileAttachment={rewind.removeRewindLocalFileAttachment}
            onRewindPickLocalFile={rewind.pickRewindLocalFileFromPalette}
            onRewindPaste={rewind.handleRewindComposerPaste}
            onRewindDragOver={rewind.handleRewindComposerDragOver}
            onRewindDrop={rewind.handleRewindComposerDrop}
            onModelSelect={() => {}}
            onModelEffortSelect={() => {}}
            onAgentModeChange={() => {}}
            readManagedImagePreviewDataUrl={runtime.readManagedImagePreviewDataUrl}
            readManagedVideoPreviewUrl={runtime.readManagedVideoPreviewUrl}
            readLocalImagePreviewDataUrl={runtime.readLocalImagePreviewDataUrl}
            readLocalVideoPreviewUrl={runtime.readLocalVideoPreviewUrl}
            saveLocalImageAs={runtime.saveLocalImageAs}
          />
        </div>
      </UiTestProviders>
    </TooltipProvider>
  );
}

describe("useMessageRewind Escape dismissal and focus restoration", () => {
  test("dismisses rewind edit on Escape and restores focus to the message bubble", () => {
    const { container } = render(<RewindHarness />);

    const bubble = container.querySelector<HTMLElement>('[data-spirit-surface="message-bubble"]');
    expect(bubble).toBeTruthy();
    fireEvent.click(bubble!);

    expect(container.querySelector('[data-spirit-surface="message-bubble"]')).toBeNull();
    expect(screen.getByRole("textbox")).toBeTruthy();

    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });

    expect(screen.queryByRole("textbox")).toBeNull();
    const restoredBubble = container.querySelector<HTMLElement>(
      '[data-spirit-surface="message-bubble"]',
    );
    expect(restoredBubble).toBeTruthy();
    expect(document.activeElement).toBe(restoredBubble);
  });

  test("dismisses rewind edit via cancelMessageRewind backdrop and restores focus", () => {
    const { container } = render(<RewindHarness />);

    fireEvent.click(container.querySelector('[data-spirit-surface="message-bubble"]')!);
    expect(screen.getByRole("textbox")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel Rewind Edit" }));

    expect(screen.queryByRole("textbox")).toBeNull();
    const restoredBubble = container.querySelector<HTMLElement>(
      '[data-spirit-surface="message-bubble"]',
    );
    expect(document.activeElement).toBe(restoredBubble);
  });

  test("ignores Escape during IME composition and while a nested popover is open", () => {
    const { container } = render(<RewindHarness showNestedPopover />);

    fireEvent.click(container.querySelector('[data-spirit-surface="message-bubble"]')!);
    expect(screen.getByRole("textbox")).toBeTruthy();

    // Nested open popover prevents Escape from closing rewind mode
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.getByRole("textbox")).toBeTruthy();

    // Close the popover, then verify IME composition Escape is still ignored
    fireEvent.click(screen.getByRole("button", { name: "Close Popover" }));
    act(() => {
      fireEvent.keyDown(window, { key: "Escape", isComposing: true });
      fireEvent.keyDown(window, { key: "Escape", keyCode: 229 });
    });
    expect(screen.getByRole("textbox")).toBeTruthy();

    // Plain Escape now dismisses rewind mode and restores focus
    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement).toBe(
      container.querySelector('[data-spirit-surface="message-bubble"]'),
    );
  });

  test("does not dismiss rewind edit while rewind submission is busy", () => {
    const { container, rerender } = render(<RewindHarness busyAction="" />);

    fireEvent.click(container.querySelector('[data-spirit-surface="message-bubble"]')!);
    act(() => {
      rerender(<RewindHarness busyAction="rewind" />);
    });

    act(() => {
      fireEvent.keyDown(window, { key: "Escape" });
    });
    expect(screen.getByRole("textbox")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Cancel Rewind Edit" }));
    expect(screen.getByRole("textbox")).toBeTruthy();
  });
});
