/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { UserMessageBubble } from "@/components/user-message-bubble";
import { UiTestProviders } from "./ui-test-providers";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

function renderBubble(
  message: ConversationMessageSnapshot,
  overrides: {
    canStartRewind?: boolean;
    queued?: boolean;
    onRewindStart?: () => void;
  } = {},
) {
  return render(
    <UiTestProviders>
      <TooltipProvider>
        <UserMessageBubble
          message={message}
          userBubbleClassName="rounded-2xl bg-muted px-3 py-2"
          canStartRewind={overrides.canStartRewind ?? false}
          queued={overrides.queued ?? false}
          onRewindStart={overrides.onRewindStart ?? (() => {})}
          readLocalImagePreviewDataUrl={async () => null}
          saveLocalImageAs={async () => false}
        />
      </TooltipProvider>
    </UiTestProviders>,
  );
}

test("attachment-only user message renders attachment strip without an Empty message bubble", () => {
  const message: ConversationMessageSnapshot = {
    id: 100,
    role: "user",
    content: "",
    pending: false,
    localFileAttachments: [
      {
        path: "/workspace/screenshot.png",
        name: "screenshot.png",
        isImage: true,
      },
    ],
  };

  const { container, getByLabelText, queryByText } = renderBubble(message);

  expect(container.querySelector('[data-spirit-surface="message-bubble"]')).toBeNull();
  expect(queryByText("Empty message")).toBeNull();
  expect(getByLabelText("screenshot.png")).toBeTruthy();
});

test("user message with both attachment and text renders attachment strip and text bubble", () => {
  const message: ConversationMessageSnapshot = {
    id: 101,
    role: "user",
    content: "Please inspect this log",
    pending: false,
    localFileAttachments: [
      {
        path: "/workspace/trace.log",
        name: "trace.log",
        isImage: false,
      },
    ],
  };

  const { container, getByLabelText, getByText, queryByText } = renderBubble(message);

  expect(container.querySelector('[data-spirit-surface="message-bubble"]')).not.toBeNull();
  expect(getByText("Please inspect this log")).toBeTruthy();
  expect(getByLabelText("trace.log")).toBeTruthy();
  expect(queryByText("Empty message")).toBeNull();
});

test("attachment-only rewindable user message triggers rewind from the attachment strip", () => {
  const onRewindStart = vi.fn();
  const message: ConversationMessageSnapshot = {
    id: 102,
    role: "user",
    content: "",
    pending: false,
    canRewind: true,
    localFileAttachments: [
      {
        path: "/workspace/notes.txt",
        name: "notes.txt",
        isImage: false,
      },
    ],
  };

  const { container } = renderBubble(message, { canStartRewind: true, onRewindStart });

  const rewindTrigger = container.querySelector('[role="button"]');
  expect(rewindTrigger).not.toBeNull();
  expect(container.querySelector('[data-spirit-surface="message-bubble"]')).toBeNull();

  fireEvent.keyDown(rewindTrigger!, { key: "Enter" });
  expect(onRewindStart).toHaveBeenCalledOnce();
});

test("truly empty user message with no text and no attachments renders nothing", () => {
  const message: ConversationMessageSnapshot = {
    id: 103,
    role: "user",
    content: "   ",
    pending: false,
  };

  const { container } = renderBubble(message);

  expect(container.firstChild).toBeNull();
});
