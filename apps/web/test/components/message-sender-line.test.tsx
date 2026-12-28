/** @vitest-environment jsdom */

import "./setup";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { MessageSenderLine } from "@/components/message-sender-line";
import { ComposerChipNavigateContext } from "@spiritagent/ui/composer";
import { UiTestProviders } from "./ui-test-providers";

afterEach(cleanup);

function renderLine(listedTitle: string | undefined, storedTitle?: string) {
  const navigate = vi.fn();
  const view = render(
    <UiTestProviders>
      <ComposerChipNavigateContext.Provider
        value={{
          isNavigable: () => listedTitle !== undefined,
          navigate,
          threadTitle: () => listedTitle,
        }}
      >
        <MessageSenderLine
          sender={{
            kind: "thread",
            threadId: "thread-2",
            ...(storedTitle ? { title: storedTitle } : {}),
          }}
        />
      </ComposerChipNavigateContext.Provider>
    </UiTestProviders>,
  );
  return { ...view, navigate };
}

test("the current thread title opens the sending thread", () => {
  const { container, navigate } = renderLine("Renamed Thread", "Old Title");
  expect(container.textContent).toBe("Sent from Renamed Thread");
  fireEvent.click(screen.getByRole("button", { name: "Renamed Thread" }));
  expect(navigate).toHaveBeenCalledWith({ kind: "thread", sessionId: "thread-2" });
});

test("a thread that no longer exists keeps its stored title without a link", () => {
  const { container } = renderLine(undefined, "Old Title");
  expect(container.textContent).toBe("Sent from Old Title");
  expect(screen.queryByRole("button")).toBeNull();
});
