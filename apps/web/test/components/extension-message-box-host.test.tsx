/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ExtensionMessageBoxHost } from "@/components/extension-message-box-host";

afterEach(() => {
  vi.restoreAllMocks();
});

test("renders reverse-RPC showMessageBox dialog and replies with the selected button index", () => {
  const onReply = vi.fn(async () => undefined);
  render(
    <ExtensionMessageBoxHost
      pendingRequests={[
        {
          requestId: "mb-1",
          kind: "showMessageBox",
          extensionId: "personal/demo",
          messageBox: {
            title: "Confirm Action",
            message: "Proceed with demo operation?",
            detail: "This runs on the daemon.",
            buttons: ["Continue", "Cancel"],
            defaultId: 0,
            cancelId: 1,
          },
        },
      ]}
      onReply={onReply}
    />,
  );

  expect(screen.getByText("Confirm Action")).toBeTruthy();
  expect(screen.getByText("Proceed with demo operation?")).toBeTruthy();
  expect(screen.getByText("This runs on the daemon.")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(onReply).toHaveBeenCalledWith({
    requestId: "mb-1",
    ok: true,
    result: { response: 0 },
  });
});

test("executes reverse-RPC openExternal via window.open and replies once", () => {
  const openSpy = vi.spyOn(window, "open").mockImplementation(() => null);
  const onReply = vi.fn(async () => undefined);

  const { rerender } = render(
    <ExtensionMessageBoxHost
      pendingRequests={[
        {
          requestId: "ext-1",
          kind: "openExternal",
          extensionId: "personal/demo",
          url: "https://example.com/auth",
        },
      ]}
      onReply={onReply}
    />,
  );

  expect(openSpy).toHaveBeenCalledTimes(1);
  expect(openSpy).toHaveBeenCalledWith("https://example.com/auth", "_blank", "noopener,noreferrer");
  expect(onReply).toHaveBeenCalledWith({ requestId: "ext-1", ok: true });

  // Re-rendering with the same pending request does not open a duplicate window.
  rerender(
    <ExtensionMessageBoxHost
      pendingRequests={[
        {
          requestId: "ext-1",
          kind: "openExternal",
          extensionId: "personal/demo",
          url: "https://example.com/auth",
        },
      ]}
      onReply={onReply}
    />,
  );
  expect(openSpy).toHaveBeenCalledTimes(1);
});

test("links dialog aria-describedby to DialogDescription and guards dismissal while submitting", () => {
  const onReply = vi.fn(() => new Promise<void>(() => {}));
  render(
    <ExtensionMessageBoxHost
      pendingRequests={[
        {
          requestId: "mb-2",
          kind: "showMessageBox",
          extensionId: "personal/demo",
          messageBox: {
            title: "Delete Resource",
            message: "This action cannot be undone.",
            buttons: ["Delete", "Cancel"],
            defaultId: 0,
            cancelId: 1,
          },
        },
      ]}
      onReply={onReply}
    />,
  );

  const dialog = screen.getByRole("dialog");
  const describedBy = dialog.getAttribute("aria-describedby");
  expect(describedBy).toBeTruthy();
  expect(document.getElementById(describedBy!)?.textContent).toBe("This action cannot be undone.");
  expect(document.querySelector("[data-slot='dialog-close']")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(onReply).toHaveBeenCalledTimes(1);
  expect(document.querySelector("[data-slot='dialog-close']")).toBeNull();

  // Escape must not trigger a cancel reply while a submission is in flight
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onReply).toHaveBeenCalledTimes(1);
});
