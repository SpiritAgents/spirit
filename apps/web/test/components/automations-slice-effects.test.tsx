/** @vitest-environment jsdom */

import "./setup";

import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { CreateAutomationDialog } from "@/components/create-automation-dialog";
import { LaunchSplash } from "@/components/launch-splash";
import { ExecuteToolExpandedBody } from "@/components/minimal-tool-call-card";
import { ToolCallDiffHostProvider } from "@/components/tool-call-diff-host-context";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type {
  DesktopCreateAutomationRequest,
  DesktopSnapshot,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";
import type { ModelPickerModelProfile } from "@spiritagent/ui/model-picker";
import { UiTestProviders } from "./ui-test-providers";

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

beforeEach(() => {
  HTMLElement.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

function TestWrapper({ children }: { children: ReactNode }) {
  return (
    <UiTestProviders>
      <TooltipProvider>{children}</TooltipProvider>
    </UiTestProviders>
  );
}

const modelRef = { providerId: "studio", name: "model-alpha" };

const pickerModelsWithEffort: ModelPickerModelProfile[] = [
  {
    providerId: "studio",
    ref: modelRef,
    name: "model-alpha",
    displayName: "Model Alpha",
    effort: "medium",
    profile: {
      capabilities: ["languageModel"],
      effort: { values: ["low", "medium", "high"], default: "medium" },
    },
  },
];

const snapshot = {
  workspaceRoot: "/workspace/demo",
  workspaceBinding: "project",
  userHomeDirectory: "/home/demo",
  availableWorkspaces: [{ path: "/workspace/demo", label: "demo" }],
  config: {
    activeModel: modelRef,
    providers: [],
    models: [],
  },
  conversation: {
    approvalLevel: "default",
  },
} as unknown as DesktopSnapshot;

const triggerRuntime = {
  contributions: [],
  supportsExtensionTriggers: false,
  resolveMenu: vi.fn(async () => ({ items: [] })),
  cancelMenu: vi.fn(async () => {}),
  validate: vi.fn(async () => ({
    kind: "time" as const,
    schedule: { kind: "hourly" as const },
  })),
};

describe("CreateAutomationDialog effect-free form initialization", () => {
  test("derives default effort when pickerModels finish loading after dialog opens", async () => {
    const onSubmit = vi.fn<(request: DesktopCreateAutomationRequest) => Promise<void>>(
      async () => {},
    );

    const { rerender } = render(
      <CreateAutomationDialog
        open
        onOpenChange={vi.fn()}
        snapshot={snapshot}
        pickerModels={[]}
        pickerModelsLoaded={false}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onSubmit={onSubmit}
        triggerRuntime={triggerRuntime}
      />,
      { wrapper: TestWrapper },
    );

    fireEvent.change(screen.getByLabelText("Automation title"), {
      target: { value: "Nightly check" },
    });
    fireEvent.change(screen.getByLabelText("Briefly explain what this automation should do"), {
      target: { value: "Verify nightly build" },
    });

    // Models arrive after dialog is already open.
    rerender(
      <CreateAutomationDialog
        open
        onOpenChange={vi.fn()}
        snapshot={snapshot}
        pickerModels={pickerModelsWithEffort}
        pickerModelsLoaded
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onSubmit={onSubmit}
        triggerRuntime={triggerRuntime}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0]?.effort).toBe("medium");
  });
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
      workspaceRoot: "/workspace/demo",
      readWorkspaceTextFile: vi.fn(async () => ({ text: "" })),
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

    // Backoff retry after 2s recovers and clears error.
    await act(async () => {
      vi.advanceTimersByTime(2_000);
      await Promise.resolve();
    });
    expect(screen.queryByRole("status")).toBeNull();
    expect(screen.getByText("output from /tmp/task-a.log")).toBeTruthy();

    // Switching outputPath to a failing path and then back to a new path does not leak errors across paths.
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

    // Switching to task-c immediately hides task-b's error even before task-c resolves.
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
