/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { LaunchSplash } from "@/components/launch-splash";
import { ExecuteToolExpandedBody } from "@/components/minimal-tool-call-card";
import { ToolCallDiffHostProvider } from "@/components/tool-call-diff-host-context";
import type { ToolBlockSnapshot } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("LaunchSplash phase transition", () => {
  test("transitions immediately to leaving when active becomes false and completes exit after EXIT_MS", () => {
    vi.useFakeTimers();
    const phases: string[] = [];

    const { rerender } = render(
      <LaunchSplash active onPhaseChange={(phase) => phases.push(phase)} />,
    );
    expect(phases).toEqual(["running"]);

    rerender(<LaunchSplash active={false} onPhaseChange={(phase) => phases.push(phase)} />);
    expect(phases).toEqual(["running", "leaving"]);

    act(() => {
      vi.advanceTimersByTime(520);
    });
    expect(phases).toEqual(["running", "leaving", "gone"]);
  });
});

describe("ExecuteToolExpandedBody background output polling", () => {
  test("recovers from transient read failures with backoff while running and clears stale errors on path change", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const readHostTextFile = vi.fn(async (path: string) => {
      calls += 1;
      if (path === "/tmp/task-a.log" && calls === 1) {
        throw new Error("File not ready");
      }
      return { text: `output from ${path}` };
    });

    const runningToolA = {
      toolName: "execute",
      phase: "running",
      backgroundTask: {
        id: "task-a",
        outputPath: "/tmp/task-a.log",
        startedAtUnixMs: 1,
      },
    } as unknown as ToolBlockSnapshot;

    const diffHost = {
      readHostTextFile,
    };

    const { rerender } = render(
      <UiTestProviders>
        <ToolCallDiffHostProvider value={diffHost}>
          <ExecuteToolExpandedBody tool={runningToolA} open />
        </ToolCallDiffHostProvider>
      </UiTestProviders>,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("status").textContent).toContain("File not ready");

    await act(async () => {
      vi.advanceTimersByTime(2_000);
      await Promise.resolve();
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("output from /tmp/task-a.log")).toBeTruthy();

    readHostTextFile.mockRejectedValueOnce(new Error("Missing task-b"));
    const completedToolB = {
      toolName: "execute",
      phase: "succeeded",
      backgroundTask: {
        id: "task-b",
        outputPath: "/tmp/task-b.log",
        startedAtUnixMs: 1,
        endedAtUnixMs: 2,
      },
    } as unknown as ToolBlockSnapshot;

    rerender(
      <UiTestProviders>
        <ToolCallDiffHostProvider value={diffHost}>
          <ExecuteToolExpandedBody tool={completedToolB} open />
        </ToolCallDiffHostProvider>
      </UiTestProviders>,
    );

    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole("status").textContent).toContain("Missing task-b");

    readHostTextFile.mockImplementationOnce(() => new Promise(() => {}));
    const completedToolC = {
      toolName: "execute",
      phase: "succeeded",
      backgroundTask: {
        id: "task-c",
        outputPath: "/tmp/task-c.log",
        startedAtUnixMs: 1,
        endedAtUnixMs: 2,
      },
    } as unknown as ToolBlockSnapshot;

    rerender(
      <UiTestProviders>
        <ToolCallDiffHostProvider value={diffHost}>
          <ExecuteToolExpandedBody tool={completedToolC} open />
        </ToolCallDiffHostProvider>
      </UiTestProviders>,
    );

    expect(screen.queryByRole("status")).toBeNull();
  });
});
