/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, describe, expect, test, vi } from "vitest";

import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { MessageTurnActions } from "@/components/conversation/message-turn-actions";
import { copyTextToClipboard } from "@/lib/copy-text-to-clipboard";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("MessageTurnActions", () => {
  test("shows an error toast when onCopy returns false or rejects", async () => {
    const toastErrorSpy = vi.spyOn(toast, "error").mockReturnValue("turn-copy-failed");

    const { rerender } = render(
      <TooltipProvider>
        <MessageTurnActions
          showCopy
          onCopy={() => Promise.resolve(false)}
          showFork={false}
          forkBusy={false}
          forkEnabled={false}
          onFork={() => {}}
          showContinueButton={false}
          continueBusy={false}
          onContinue={() => {}}
          turnActionsAlwaysVisible
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => {
      expect(toastErrorSpy).toHaveBeenCalledWith(expect.any(String), {
        id: "turn-copy-failed",
      });
    });

    toastErrorSpy.mockClear();
    rerender(
      <TooltipProvider>
        <MessageTurnActions
          showCopy
          onCopy={() => Promise.reject(new Error("Permission denied"))}
          showFork={false}
          forkBusy={false}
          forkEnabled={false}
          onFork={() => {}}
          showContinueButton={false}
          continueBusy={false}
          onContinue={() => {}}
          turnActionsAlwaysVisible
        />
      </TooltipProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await waitFor(() => {
      expect(toastErrorSpy).toHaveBeenCalledWith(expect.any(String), {
        id: "turn-copy-failed",
      });
    });
  });
});

describe("copyTextToClipboard", () => {
  test("falls back to execCommand('copy') and restores focus when Clipboard API rejects", async () => {
    const trigger = document.createElement("button");
    document.body.append(trigger);
    trigger.focus();

    const writeText = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const execCommand = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execCommand,
    });

    const ok = await copyTextToClipboard("hello world");
    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith("hello world");
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(document.activeElement).toBe(trigger);

    trigger.remove();
  });

  test("returns false when both Clipboard API and execCommand fail", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("NotAllowedError"));
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    const execCommand = vi.fn().mockReturnValue(false);
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: execCommand,
    });

    const ok = await copyTextToClipboard("hello world");
    expect(ok).toBe(false);
  });
});
