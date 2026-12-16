/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { DelayToolDuration } from "@/components/delay-tool-duration";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

function makeDelayTool(overrides: Partial<ToolBlockSnapshot> = {}): ToolBlockSnapshot {
  return {
    toolName: "delay",
    phase: "running",
    ...overrides,
  } as ToolBlockSnapshot;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("DelayToolDuration reactivity", () => {
  test("updates displayed duration when argsExcerpt streams in before a deadline exists", () => {
    const { rerender } = render(
      <UiTestProviders>
        <DelayToolDuration tool={makeDelayTool({ argsExcerpt: '{"sec' })} />
      </UiTestProviders>,
    );

    const timer = screen.getByRole("timer");
    expect(timer.getAttribute("aria-label")).toBe("");

    rerender(
      <UiTestProviders>
        <DelayToolDuration tool={makeDelayTool({ argsExcerpt: '{"seconds": 30}' })} />
      </UiTestProviders>,
    );
    expect(screen.getByRole("timer").getAttribute("aria-label")).toBe("30s");

    rerender(
      <UiTestProviders>
        <DelayToolDuration tool={makeDelayTool({ argsExcerpt: '{"seconds": 45}' })} />
      </UiTestProviders>,
    );
    expect(screen.getByRole("timer").getAttribute("aria-label")).toBe("45s");
  });

  test("updates displayed duration when elapsedMs arrives or changes while already finished", () => {
    const baseDelay = {
      startedAtUnixMs: 1_000,
      deadlineUnixMs: 31_000,
    };

    const { rerender } = render(
      <UiTestProviders>
        <DelayToolDuration
          tool={makeDelayTool({
            phase: "succeeded",
            delay: baseDelay,
          })}
        />
      </UiTestProviders>,
    );

    expect(screen.getByRole("timer").getAttribute("aria-label")).toBe("");

    rerender(
      <UiTestProviders>
        <DelayToolDuration
          tool={makeDelayTool({
            phase: "succeeded",
            delay: { ...baseDelay, elapsedMs: 12_000 },
          })}
        />
      </UiTestProviders>,
    );
    expect(screen.getByRole("timer").getAttribute("aria-label")).toBe("12s");

    rerender(
      <UiTestProviders>
        <DelayToolDuration
          tool={makeDelayTool({
            phase: "succeeded",
            delay: { ...baseDelay, elapsedMs: 19_000 },
          })}
        />
      </UiTestProviders>,
    );
    expect(screen.getByRole("timer").getAttribute("aria-label")).toBe("19s");
  });

  test("keeps live countdown ticking without resetting the interval on unrelated rerenders", () => {
    vi.setSystemTime(10_000);
    const baseDelay = {
      startedAtUnixMs: 10_000,
      deadlineUnixMs: 20_000,
    };

    const { rerender } = render(
      <UiTestProviders>
        <DelayToolDuration
          tool={makeDelayTool({
            phase: "running",
            argsExcerpt: '{"seconds": 10}',
            delay: baseDelay,
          })}
        />
      </UiTestProviders>,
    );

    expect(screen.getByRole("timer").getAttribute("aria-label")).toBe("10s");

    act(() => {
      vi.advanceTimersByTime(600);
    });

    // Parent rerenders with a new tool object reference but identical delay timing.
    rerender(
      <UiTestProviders>
        <DelayToolDuration
          tool={makeDelayTool({
            phase: "running",
            argsExcerpt: '{"seconds": 10}',
            delay: { ...baseDelay },
          })}
        />
      </UiTestProviders>,
    );

    // Remaining 400ms completes the original 1s interval tick -> updates to 9s.
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(screen.getByRole("timer").getAttribute("aria-label")).toBe("9s");
  });
});
