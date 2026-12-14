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
  test("reveals all hover-hidden controls (Copy, Fork, timestamp) in the focused turn only", () => {
    const completedAt = new Date().toISOString();
    render(
      <TooltipProvider>
        <div data-testid="turn-1">
          <MessageTurnActions
            showCopy
            onCopy={() => true}
            showFork
            forkBusy={false}
            forkEnabled
            onFork={() => {}}
            showContinueButton={false}
            continueBusy={false}
            onContinue={() => {}}
            turnActionsAlwaysVisible={false}
            turnActionsHoverRevealed={false}
            completedAt={completedAt}
          />
        </div>
        <div data-testid="turn-2">
          <MessageTurnActions
            showCopy
            onCopy={() => true}
            showFork
            forkBusy={false}
            forkEnabled
            onFork={() => {}}
            showContinueButton={false}
            continueBusy={false}
            onContinue={() => {}}
            turnActionsAlwaysVisible={false}
            turnActionsHoverRevealed={false}
            completedAt={completedAt}
          />
        </div>
      </TooltipProvider>,
    );

    const [copy1, copy2] = screen.getAllByRole("button", { name: "Copy" });
    const [fork1, fork2] = screen.getAllByRole("button", { name: "Fork Thread" });
    const [timestamp1, timestamp2] = screen.getAllByText("Just now");

    // Both turns start hidden
    expect(copy1!.className).toContain("opacity-0");
    expect(fork1!.className).toContain("opacity-0");
    expect(timestamp1!.className).toContain("opacity-0");
    expect(copy2!.className).toContain("opacity-0");
    expect(fork2!.className).toContain("opacity-0");
    expect(timestamp2!.className).toContain("opacity-0");

    // Focusing Copy in turn 1 reveals Copy, Fork, and timestamp in turn 1 only
    fireEvent.focus(copy1!);
    expect(copy1!.className).not.toContain("opacity-0");
    expect(fork1!.className).not.toContain("opacity-0");
    expect(timestamp1!.className).not.toContain("opacity-0");

    // Turn 2 remains completely hidden
    expect(copy2!.className).toContain("opacity-0");
    expect(fork2!.className).toContain("opacity-0");
    expect(timestamp2!.className).toContain("opacity-0");

    // Moving focus from Copy to Fork within turn 1 keeps turn 1 revealed
    fireEvent.blur(copy1!, { relatedTarget: fork1! });
    fireEvent.focus(fork1!);
    expect(copy1!.className).not.toContain("opacity-0");
    expect(fork1!.className).not.toContain("opacity-0");
    expect(timestamp1!.className).not.toContain("opacity-0");

    // Blurring out of turn 1 hides turn 1 again
    fireEvent.blur(fork1!, { relatedTarget: document.body });
    expect(copy1!.className).toContain("opacity-0");
    expect(fork1!.className).toContain("opacity-0");
    expect(timestamp1!.className).toContain("opacity-0");
  });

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
      expect(toastErrorSpy).toHaveBeenCalledWith("Could not copy message to clipboard.", {
        id: "turn-copy-failed",
      });
    });
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();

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
      expect(toastErrorSpy).toHaveBeenCalledWith("Could not copy message to clipboard.", {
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
