/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { ExtensionMessageBoxHost } from "@/components/extension-message-box-host";

afterEach(() => {
  vi.restoreAllMocks();
});

test("the dialog exposes the request and prevents dismissal while submitting the selected index", () => {
  const onReply = vi.fn(() => new Promise<void>(() => {}));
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
            buttons: ["Cancel", "Continue"],
            defaultId: 1,
            cancelId: 0,
          },
        },
      ]}
      onReply={onReply}
    />,
  );
  const dialog = screen.getByRole("dialog", {
    name: "Confirm Action",
    description: "Proceed with demo operation?",
  });
  expect(dialog.textContent).toContain("This runs on the daemon.");
  screen.getByRole("button", { name: "Close" });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(onReply).toHaveBeenCalledWith({
    requestId: "mb-1",
    ok: true,
    result: { response: 1 },
  });
  expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(onReply).toHaveBeenCalledTimes(1);
});

test("opens only browser URLs and replies once per external request across renders", () => {
  const open = vi.spyOn(window, "open").mockImplementation(() => null);
  const initialReply = vi.fn(async () => undefined);
  const onReply = vi.fn(async () => undefined);
  const request = {
    requestId: "ext-1",
    kind: "openExternal" as const,
    extensionId: "personal/demo",
    url: "https://example.invalid/auth",
  };
  const { rerender } = render(<ExtensionMessageBoxHost onReply={initialReply} />);
  rerender(<ExtensionMessageBoxHost pendingRequests={[request]} onReply={onReply} />);
  expect(open).toHaveBeenCalledWith(request.url, "_blank", "noopener,noreferrer");
  expect(initialReply).not.toHaveBeenCalled();
  expect(onReply).toHaveBeenCalledWith({ requestId: request.requestId, ok: true });

  rerender(<ExtensionMessageBoxHost pendingRequests={[request]} onReply={initialReply} />);
  expect(initialReply).not.toHaveBeenCalled();

  rerender(
    <ExtensionMessageBoxHost
      pendingRequests={[
        { ...request },
        { ...request, requestId: "ext-2", url: "file:///workspace/sample" },
      ]}
      onReply={onReply}
    />,
  );
  expect(open).toHaveBeenCalledTimes(1);
  expect(onReply).toHaveBeenCalledTimes(2);
  expect(onReply).toHaveBeenCalledWith(expect.objectContaining({ requestId: "ext-2", ok: false }));
});
