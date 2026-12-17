/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { UserMessageBubble } from "@/components/user-message-bubble";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

function renderBubble(
  content: string,
  localFileAttachments?: ConversationMessageSnapshot["localFileAttachments"],
) {
  const onRewindStart = vi.fn();
  const view = render(
    <UiTestProviders>
      <UserMessageBubble
        message={{ id: 1, role: "user", content, pending: false, localFileAttachments }}
        userBubbleClassName=""
        canStartRewind
        onRewindStart={onRewindStart}
        readLocalImagePreviewDataUrl={async () => null}
      />
    </UiTestProviders>,
  );
  return { ...view, onRewindStart };
}

test("a text selection suppresses click-to-rewind on messages with attachments", () => {
  const { getByRole, getByTitle, getByText, onRewindStart } = renderBubble("Inspect this log", [
    { path: "/workspace/trace.log", name: "trace.log", isImage: false },
  ]);
  const action = getByRole("button", { name: "Edit and Rewind Message" });
  expect(action.contains(getByTitle("trace.log"))).toBe(false);
  const text = getByText("Inspect this log");
  const selection = window.getSelection()!;
  selection.selectAllChildren(text);
  fireEvent.click(text);
  expect(onRewindStart).not.toHaveBeenCalled();

  selection.removeAllRanges();
  fireEvent.click(text);
  expect(onRewindStart).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(action, { key: "Enter" });
  expect(onRewindStart).toHaveBeenCalledTimes(2);
});

test("attachment-only messages expose a separate rewind action outside the preview", () => {
  const { getByRole, getByTitle, onRewindStart } = renderBubble("", [
    { path: "/workspace/screenshot.png", name: "screenshot.png", isImage: true },
  ]);

  const action = getByRole("button", { name: "Edit and Rewind Message" });
  expect(action.tagName).toBe("BUTTON");
  expect(action.contains(getByTitle("screenshot.png"))).toBe(false);
  fireEvent.click(action);
  expect(onRewindStart).toHaveBeenCalledOnce();
});

test("a whitespace-only message with no attachments renders nothing", () => {
  expect(renderBubble("   ").container.firstChild).toBeNull();
});
