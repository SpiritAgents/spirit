/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render } from "@testing-library/react";
import { expect, test } from "vitest";

import {
  AssistantCompactionCollapsible,
  AssistantThinkingCollapsible,
} from "@/components/conversation/conversation-thinking-collapsibles";
import { AppearanceProvider } from "@/hooks/useAppearance";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

const previews = {
  readManagedImagePreviewDataUrl: async () => null,
  readManagedVideoPreviewUrl: async () => null,
};
test.each([
  { kind: "thinking", status: "Thinking", completed: "Thought" },
  { kind: "compaction", status: "Compacting", completed: "Compacted" },
] as const)(
  "$kind auto-expands live content and becomes keyboard interactive only once complete",
  ({ kind, status, completed }) => {
    function panel(text: string, pending: boolean) {
      const message: ConversationMessageSnapshot = {
        id: 1,
        role: "assistant",
        content: "",
        pending,
        aux: { [kind]: text },
      };
      return kind === "thinking" ? (
        <AssistantThinkingCollapsible
          {...previews}
          message={message}
          reasoningLive={pending}
          collapseDuringToolPreview={false}
        />
      ) : (
        <AssistantCompactionCollapsible
          {...previews}
          message={message}
          pendingAuxState={
            pending ? { kind: "compacting", statusText: "| Compacting…" } : undefined
          }
        />
      );
    }
    const view = render(panel(status + "…", true), { wrapper: AppearanceProvider });
    view.getByText(status);
    expect(view.queryByRole("button")).toBeNull();
    view.rerender(panel("Summarizing prior turns", true));
    expect(view.getByRole("paragraph").textContent).toBe("Summarizing prior turns");
    expect(view.queryByRole("button")).toBeNull();
    view.rerender(panel("Summarized prior turns", false));
    const trigger = view.getByRole("button", { name: completed, expanded: false });
    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByRole("paragraph").textContent).toBe("Summarized prior turns");
  },
);
