/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { UserMessageBubble } from "@/components/user-message-bubble";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";
import { ComposerChipNavigateContext, skillContextText } from "@spiritagent/ui/composer";
import { UiTestProviders } from "./ui-test-providers";

function renderBubble(
  content: string,
  localFileAttachments?: ConversationMessageSnapshot["localFileAttachments"],
) {
  const onRewindStart = vi.fn();
  const navigate = vi.fn();
  const view = render(
    <UiTestProviders>
      <ComposerChipNavigateContext.Provider
        value={{ isNavigable: () => true, navigate, threadTitle: () => undefined }}
      >
        <UserMessageBubble
          message={{ id: 1, role: "user", content, pending: false, localFileAttachments }}
          collapseKey="thread:1"
          userBubbleClassName=""
          canStartRewind
          onRewindStart={onRewindStart}
          readLocalImagePreviewDataUrl={async () => null}
        />
      </ComposerChipNavigateContext.Provider>
    </UiTestProviders>,
  );
  return { ...view, onRewindStart, navigate };
}

test("a stored skill chip shows its title and navigates by its original slash alias", () => {
  const alias = "/github-review";
  const { getByRole, navigate } = renderBubble(skillContextText(alias));
  const chip = getByRole("button", { name: "GitHub Review" });
  expect(chip.textContent).toBe("GitHub Review");
  fireEvent.click(chip);
  expect(navigate).toHaveBeenCalledWith({ kind: "skill", alias });
});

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
