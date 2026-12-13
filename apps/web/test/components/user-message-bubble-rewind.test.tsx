/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { UserMessageBubble } from "@/components/user-message-bubble";
import i18n from "@/lib/i18n";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

beforeEach(async () => {
  await i18n.changeLanguage("en-US");
});

afterEach(() => {
  vi.restoreAllMocks();
});

function userMessage(
  overrides: Partial<ConversationMessageSnapshot> = {},
): ConversationMessageSnapshot {
  return {
    id: 1,
    role: "user",
    content: "Please summarize the release notes",
    pending: false,
    ...overrides,
  };
}

test("rewindable UserMessageBubble exposes an accessible action label and ignores clicks when text is selected", () => {
  const onRewindStart = vi.fn();
  render(
    <UserMessageBubble
      message={userMessage()}
      userBubbleClassName="rounded-lg"
      canStartRewind
      onRewindStart={onRewindStart}
      readLocalImagePreviewDataUrl={async () => null}
    />,
  );

  const bubble = screen.getByRole("button", { name: "Edit and Rewind Message" });
  expect(bubble).toBeTruthy();

  // Drag-selecting text inside the bubble must NOT trigger rewind on mouseup/click.
  vi.spyOn(window, "getSelection").mockReturnValue({
    toString: () => "release notes",
  } as unknown as Selection);
  fireEvent.click(bubble);
  expect(onRewindStart).not.toHaveBeenCalled();

  // Clicking without an active selection triggers rewind normally.
  vi.spyOn(window, "getSelection").mockReturnValue({
    toString: () => "",
  } as unknown as Selection);
  fireEvent.click(bubble);
  expect(onRewindStart).toHaveBeenCalledTimes(1);

  // Keyboard activation works when the bubble itself has focus.
  fireEvent.keyDown(bubble, { key: "Enter" });
  expect(onRewindStart).toHaveBeenCalledTimes(2);
});

test("attachment-only rewindable UserMessageBubble does not wrap interactive attachment previews in role=button", () => {
  const onRewindStart = vi.fn();
  const { container } = render(
    <UiTestProviders>
      <UserMessageBubble
        message={userMessage({
          content: "",
          localFileAttachments: [
            { path: "/virtual/screenshot.png", name: "screenshot.png", isImage: true },
          ],
        })}
        userBubbleClassName="rounded-lg"
        canStartRewind
        onRewindStart={onRewindStart}
        readLocalImagePreviewDataUrl={async () => null}
      />
    </UiTestProviders>,
  );

  // Only the dedicated message-bubble placeholder should carry the rewind role="button",
  // not an outer wrapper around ComposerLocalFileStrip's interactive preview controls.
  const rewindButtons = container.querySelectorAll(
    '[role="button"][aria-label="Edit and Rewind Message"]',
  );
  expect(rewindButtons).toHaveLength(1);
  expect(rewindButtons[0]?.getAttribute("data-spirit-surface")).toBe("message-bubble");
  for (const button of rewindButtons) {
    expect(button.querySelector("button")).toBeNull();
  }
});
