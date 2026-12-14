/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { QueuedUserMessageActions } from "@/components/queued-user-message-actions";
import { MessageCard } from "@/components/conversation/message-card";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

class ObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
vi.stubGlobal("ResizeObserver", ObserverStub);
vi.stubGlobal("IntersectionObserver", ObserverStub);

test("renders a keyboard-focusable menu trigger and opens actions via keyboard", async () => {
  const onMoveUp = vi.fn();
  const onSendNow = vi.fn();
  const onDelete = vi.fn();

  const { getByRole, findByRole, queryByRole } = render(
    <QueuedUserMessageActions
      queueId="queue-1"
      canMoveUp
      onMoveUp={onMoveUp}
      onSendNow={onSendNow}
      onDelete={onDelete}
    >
      <div>Queued prompt</div>
    </QueuedUserMessageActions>,
  );

  const trigger = getByRole("button", { name: "Queued Message Actions" });
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");

  trigger.focus();
  expect(document.activeElement).toBe(trigger);

  fireEvent.keyDown(trigger, { key: "Enter" });
  const menu = await findByRole("menu", { name: "Queued Message Actions" });
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(getByRole("menuitem", { name: "Move Up" })).toBeTruthy();
  expect(getByRole("menuitem", { name: "Send Now" })).toBeTruthy();
  expect(getByRole("menuitem", { name: "Delete" })).toBeTruthy();

  fireEvent.keyDown(menu, { key: "Escape" });
  await waitFor(() => {
    expect(queryByRole("menu")).toBeNull();
  });
  expect(document.activeElement).toBe(trigger);
});

test("invokes move up, send now, and delete actions from pointer activation", async () => {
  const onMoveUp = vi.fn();
  const onSendNow = vi.fn();
  const onDelete = vi.fn();

  const { getByRole, findByRole } = render(
    <QueuedUserMessageActions
      queueId="queue-42"
      canMoveUp
      onMoveUp={onMoveUp}
      onSendNow={onSendNow}
      onDelete={onDelete}
    >
      <div>Queued prompt</div>
    </QueuedUserMessageActions>,
  );

  const trigger = getByRole("button", { name: "Queued Message Actions" });

  fireEvent.pointerDown(trigger, { button: 0 });
  fireEvent.click(await findByRole("menuitem", { name: "Move Up" }));
  expect(onMoveUp).toHaveBeenCalledWith("queue-42");

  fireEvent.pointerDown(trigger, { button: 0 });
  fireEvent.click(await findByRole("menuitem", { name: "Send Now" }));
  expect(onSendNow).toHaveBeenCalledWith("queue-42");

  fireEvent.pointerDown(trigger, { button: 0 });
  fireEvent.click(await findByRole("menuitem", { name: "Delete" }));
  expect(onDelete).toHaveBeenCalledWith("queue-42");
});

test("disables Move up when canMoveUp is false and disables all items while busy", async () => {
  const onMoveUp = vi.fn();
  const onSendNow = vi.fn();
  const onDelete = vi.fn();

  const { getByRole, findByRole, rerender } = render(
    <QueuedUserMessageActions
      queueId="queue-7"
      canMoveUp={false}
      onMoveUp={onMoveUp}
      onSendNow={onSendNow}
      onDelete={onDelete}
    >
      <div>Queued prompt</div>
    </QueuedUserMessageActions>,
  );

  const trigger = getByRole("button", { name: "Queued Message Actions" });
  fireEvent.pointerDown(trigger, { button: 0 });

  const moveUp = await findByRole("menuitem", { name: "Move Up" });
  const sendNow = getByRole("menuitem", { name: "Send Now" });
  const del = getByRole("menuitem", { name: "Delete" });

  expect(moveUp.getAttribute("aria-disabled")).toBe("true");
  expect(sendNow.getAttribute("aria-disabled")).toBeNull();
  expect(del.getAttribute("aria-disabled")).toBeNull();

  rerender(
    <QueuedUserMessageActions
      queueId="queue-7"
      canMoveUp
      busy
      onMoveUp={onMoveUp}
      onSendNow={onSendNow}
      onDelete={onDelete}
    >
      <div>Queued prompt</div>
    </QueuedUserMessageActions>,
  );

  expect((trigger as HTMLButtonElement).disabled).toBe(false);
  expect(getByRole("menuitem", { name: "Move Up" }).getAttribute("aria-disabled")).toBe("true");
  expect(getByRole("menuitem", { name: "Send Now" }).getAttribute("aria-disabled")).toBe("true");
  expect(getByRole("menuitem", { name: "Delete" }).getAttribute("aria-disabled")).toBe("true");
});

test("queued user MessageCard exposes a focusable actions trigger inside the message row", async () => {
  const onQueueSendNow = vi.fn();
  const message: ConversationMessageSnapshot = {
    id: 105,
    role: "user",
    content: "Follow up after current turn",
    pending: false,
    queued: true,
    queueId: "queue-105",
  };

  const { container, getByRole, findByRole } = render(
    <MessageCard
      sessionId="session-1"
      conversationListScopeKey="main"
      message={message}
      listIndex={1}
      compactAfterPrevious={false}
      tightenAfterPreviousMeta={false}
      showContinueButton={false}
      continueBusy={false}
      rewindSegments={[]}
      rewindLocalFileAttachments={[]}
      rewindSelected={false}
      rewindCanSubmit={false}
      rewindBusy={false}
      rewindRichInputRef={{ current: null }}
      canPickLocalFile={false}
      models={[]}
      providers={[]}
      providerCatalog={[]}
      activeModel={{ providerId: "test-provider", name: "test-model" }}
      agentMode="agent"
      onContinue={() => {}}
      onRewindSegmentsChange={() => {}}
      onRewindStart={() => {}}
      onRewindSubmit={() => {}}
      onRewindRemoveLocalFileAttachment={() => {}}
      onRewindPickLocalFile={() => {}}
      onRewindPaste={() => {}}
      onRewindDragOver={() => {}}
      onRewindDrop={() => {}}
      onModelSelect={() => {}}
      onModelEffortSelect={() => {}}
      onAgentModeChange={() => {}}
      showThinkingCollapsible={false}
      thinkingReasoningLive={false}
      collapseThinkingDuringToolPreview={false}
      turnActionsEligible={false}
      inActiveStreamingTurn={false}
      canCopyTurn={false}
      onCopyTurn={() => {}}
      readManagedImagePreviewDataUrl={async () => null}
      readManagedVideoPreviewUrl={async () => null}
      readLocalImagePreviewDataUrl={async () => null}
      readLocalVideoPreviewUrl={async () => null}
      saveLocalImageAs={async () => false}
      queuedCanMoveUp
      onQueueMoveUp={() => {}}
      onQueueSendNow={onQueueSendNow}
      onQueueDelete={() => {}}
    />,
  );

  const row = container.querySelector('[data-conversation-message-id="105"]');
  expect(row).not.toBeNull();
  const trigger = getByRole("button", { name: "Queued Message Actions" });
  expect(row?.contains(trigger)).toBe(true);

  fireEvent.pointerDown(trigger, { button: 0 });
  fireEvent.click(await findByRole("menuitem", { name: "Send Now" }));
  expect(onQueueSendNow).toHaveBeenCalledWith("queue-105");
});
