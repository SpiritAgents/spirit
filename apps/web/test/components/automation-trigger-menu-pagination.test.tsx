/** @vitest-environment jsdom */

import "./setup";

import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  AutomationTriggerMenu,
  type AutomationTriggerRuntime,
} from "@/components/automation-trigger-menu";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { DesktopExtensionAutomationTrigger } from "@spiritagent/api/types";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

let activeIntersectionCallbacks: Array<() => void> = [];
let observerConstructCount = 0;

class ControlledIntersectionObserver {
  private readonly callback: IntersectionObserverCallback;
  private disconnected = false;

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    observerConstructCount += 1;
  }

  observe(target: Element) {
    const trigger = () => {
      if (this.disconnected) return;
      this.callback(
        [{ isIntersecting: true, target } as IntersectionObserverEntry],
        this as unknown as IntersectionObserver,
      );
    };
    activeIntersectionCallbacks.push(trigger);
    // Simulate a sentinel that is already inside the viewport when observed.
    queueMicrotask(trigger);
  }

  unobserve() {}

  disconnect() {
    this.disconnected = true;
  }
}

const contribution: DesktopExtensionAutomationTrigger = {
  kind: "extension:local/demo/events",
  extensionId: "local/demo",
  contributionId: "events",
  name: "Project Events",
  description: "React to project events.",
  configuration: "menu",
  inputSchema: { type: "object" },
  icon: { type: "spirit", name: "globe" },
};

beforeEach(() => {
  activeIntersectionCallbacks = [];
  observerConstructCount = 0;
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  vi.stubGlobal("IntersectionObserver", ControlledIntersectionObserver);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AutomationTriggerMenu pagination and session lifecycle", () => {
  test("does not enter an infinite retry loop when loading the next page fails while sentinel stays intersecting", async () => {
    let page2Attempts = 0;
    const resolveMenu = vi.fn(async ({ page }: { page?: number }) => {
      if (page === 2) {
        page2Attempts += 1;
        throw new Error("Page 2 failed");
      }
      return {
        items: [
          {
            action: "select" as const,
            id: "event-1",
            label: "Event One",
            config: { event: "one" },
          },
        ],
        hasMore: true,
      };
    });

    const runtime: AutomationTriggerRuntime = {
      contributions: [contribution],
      supportsExtensionTriggers: true,
      resolveMenu,
      cancelMenu: vi.fn(async () => {}),
      validate: vi.fn(async ({ kind, config }) => ({ kind, config, label: "Event One" })),
    };

    const { getByRole, findByText, findByRole } = render(
      <TooltipProvider>
        <AutomationTriggerMenu
          trigger={{ kind: "time", schedule: { kind: "hourly" } }}
          onTriggerChange={vi.fn()}
          runtime={runtime}
        />
      </TooltipProvider>,
    );

    fireEvent.pointerDown(getByRole("button", { name: /Hourly/ }), { button: 0 });
    fireEvent.click(await findByText("Project Events"));

    // Page 1 resolves with hasMore=true, observer fires immediately -> page 2 fails -> Retry button appears.
    const retryButton = await findByRole("button", { name: "Retry" });
    expect(retryButton).toBeTruthy();

    // Flush extra microtasks/ticks to ensure no automatic retry loop occurs.
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(page2Attempts).toBe(1);
    expect(observerConstructCount).toBe(1);

    // Explicit Retry reloads page 1 cleanly.
    resolveMenu.mockResolvedValueOnce({
      items: [
        {
          action: "select" as const,
          id: "event-recovered",
          label: "Event Recovered",
          config: { event: "recovered" },
        },
      ],
      hasMore: false,
    });

    fireEvent.click(retryButton);
    expect(await findByText("Event Recovered")).toBeTruthy();
  });

  test("generates a fresh sessionId across StrictMode remount and swallows cancelMenu rejection", async () => {
    const resolveSessionIds: string[] = [];
    const cancelledSessionIds: string[] = [];

    const runtime: AutomationTriggerRuntime = {
      contributions: [contribution],
      supportsExtensionTriggers: true,
      resolveMenu: vi.fn(async ({ sessionId }: { sessionId: string }) => {
        resolveSessionIds.push(sessionId);
        return {
          items: [
            {
              action: "select" as const,
              id: "event-1",
              label: "Event One",
              config: { event: "one" },
            },
          ],
          hasMore: false,
        };
      }),
      cancelMenu: vi.fn(async ({ sessionId }: { sessionId: string }) => {
        cancelledSessionIds.push(sessionId);
        throw new Error("Already disposed");
      }),
      validate: vi.fn(async ({ kind, config }) => ({ kind, config, label: "Event One" })),
    };

    const { getByRole, findByText, unmount } = render(
      <StrictMode>
        <TooltipProvider>
          <AutomationTriggerMenu
            trigger={{ kind: "time", schedule: { kind: "hourly" } }}
            onTriggerChange={vi.fn()}
            runtime={runtime}
          />
        </TooltipProvider>
      </StrictMode>,
    );

    fireEvent.pointerDown(getByRole("button", { name: /Hourly/ }), { button: 0 });
    fireEvent.click(await findByText("Project Events"));
    await findByText("Event One");

    await waitFor(() => {
      expect(resolveSessionIds.length).toBeGreaterThanOrEqual(2);
    });

    // StrictMode mount -> cleanup -> remount must use a new sessionId that was not already cancelled.
    const firstSessionId = resolveSessionIds[0];
    const secondSessionId = resolveSessionIds[resolveSessionIds.length - 1];
    expect(firstSessionId).toBeTruthy();
    expect(secondSessionId).toBeTruthy();
    expect(secondSessionId).not.toBe(firstSessionId);
    expect(cancelledSessionIds).toContain(firstSessionId);
    expect(cancelledSessionIds).not.toContain(secondSessionId);

    unmount();
    expect(cancelledSessionIds).toContain(secondSessionId);
  });
});
