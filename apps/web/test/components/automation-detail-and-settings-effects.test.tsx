/** @vitest-environment jsdom */

import "./setup";

import type { ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { AutomationDetailView } from "@/components/automation-detail-view";
import { AutomationSettingsPanel } from "@/components/automation-settings-panel";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type {
  DesktopAutomationDefinition,
  DesktopAutomationDetail,
  DesktopAutomationListItem,
  DesktopSnapshot,
} from "@spiritagent/api/types";
import type { ModelPickerModelProfile } from "@spiritagent/ui/model-picker";
import { UiTestProviders } from "./ui-test-providers";

const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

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
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
});

const modelRef = { providerId: "studio", name: "model-alpha" };

const pickerModels: ModelPickerModelProfile[] = [
  {
    providerId: "studio",
    ref: modelRef,
    name: "model-alpha",
    displayName: "Model Alpha",
    profile: { capabilities: ["languageModel"] },
  },
];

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

function makeListItem(
  overrides: Partial<DesktopAutomationListItem> = {},
): DesktopAutomationListItem {
  return {
    id: "auto-1",
    title: "First Automation",
    scheduleLabel: "Hourly",
    trigger: { kind: "time", schedule: { kind: "hourly" } },
    enabled: true,
    updatedAtUnixMs: 1,
    ...overrides,
  };
}

function makeSnapshot(automationsList: DesktopAutomationListItem[] = []): DesktopSnapshot {
  return {
    workspaceRoot: "/workspace/demo",
    workspaceBinding: "project",
    userHomeDirectory: "/home/demo",
    availableWorkspaces: [{ path: "/workspace/demo", label: "demo" }],
    automationsList,
    config: {
      activeModel: modelRef,
      providers: [],
      models: [],
    },
    conversation: {
      approvalLevel: "default",
    },
  } as unknown as DesktopSnapshot;
}

function makeDefinition(
  overrides: Partial<DesktopAutomationDefinition> = {},
): DesktopAutomationDefinition {
  return {
    id: "auto-1",
    title: "First Automation",
    overview: "First overview",
    trigger: { kind: "time", schedule: { kind: "hourly" } },
    workspaceRoot: "/workspace/demo",
    modelRef,
    approvalLevel: "default",
    enabled: true,
    createdAtUnixMs: 1,
    updatedAtUnixMs: 1,
    ...overrides,
  };
}

function TestWrapper({ children }: { children: ReactNode }) {
  return (
    <UiTestProviders>
      <TooltipProvider>{children}</TooltipProvider>
    </UiTestProviders>
  );
}

describe("AutomationDetailView async race and snapshot scoping", () => {
  test("ignores stale out-of-order getAutomation responses when switching automationId", async () => {
    const firstDeferred = createDeferred<DesktopAutomationDetail>();
    const secondDeferred = createDeferred<DesktopAutomationDetail>();
    const getAutomation = vi.fn((id: string) => {
      if (id === "auto-1") return firstDeferred.promise;
      return secondDeferred.promise;
    });

    const snapshot = makeSnapshot([
      makeListItem({ id: "auto-1", title: "Fallback First" }),
      makeListItem({ id: "auto-2", title: "Fallback Second" }),
    ]);

    const { rerender } = render(
      <AutomationDetailView
        automationId="auto-1"
        snapshot={snapshot}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
      { wrapper: TestWrapper },
    );

    expect(getAutomation).toHaveBeenCalledWith("auto-1");

    // Switch to auto-2 before auto-1 resolves.
    rerender(
      <AutomationDetailView
        automationId="auto-2"
        snapshot={snapshot}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
    );

    expect(getAutomation).toHaveBeenCalledWith("auto-2");

    // Resolve auto-2 first.
    await act(async () => {
      secondDeferred.resolve({
        definition: makeDefinition({ id: "auto-2", title: "Loaded Second" }),
        runs: [],
      });
      await Promise.resolve();
    });

    expect(screen.getByText("Loaded Second")).toBeTruthy();

    // Stale auto-1 response resolves later: must NOT overwrite auto-2.
    await act(async () => {
      firstDeferred.resolve({
        definition: makeDefinition({ id: "auto-1", title: "Loaded First" }),
        runs: [],
      });
      await Promise.resolve();
    });

    expect(screen.getByText("Loaded Second")).toBeTruthy();
    expect(screen.queryByText("Loaded First")).toBeNull();
  });

  test("does not re-fetch when unrelated automationsList entries change and handles fetch rejections", async () => {
    const getAutomation = vi
      .fn<(id: string) => Promise<DesktopAutomationDetail | undefined>>()
      .mockRejectedValueOnce(new Error("Temporary failure"))
      .mockResolvedValue({
        definition: makeDefinition({ id: "auto-1", title: "Recovered First" }),
        runs: [],
      });

    const initialList = [
      makeListItem({ id: "auto-1", updatedAtUnixMs: 10 }),
      makeListItem({ id: "auto-2", updatedAtUnixMs: 10 }),
    ];

    const { rerender } = render(
      <AutomationDetailView
        automationId="auto-1"
        snapshot={makeSnapshot(initialList)}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
      { wrapper: TestWrapper },
    );

    await waitFor(() => {
      expect(getAutomation).toHaveBeenCalledTimes(1);
    });

    // Updating only auto-2 creates a new automationsList reference, which must NOT trigger a refetch for auto-1.
    rerender(
      <AutomationDetailView
        automationId="auto-1"
        snapshot={makeSnapshot([
          makeListItem({ id: "auto-1", updatedAtUnixMs: 10 }),
          makeListItem({ id: "auto-2", updatedAtUnixMs: 20 }),
        ])}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
    );

    expect(getAutomation).toHaveBeenCalledTimes(1);

    // Updating auto-1's own version metadata triggers a refresh.
    rerender(
      <AutomationDetailView
        automationId="auto-1"
        snapshot={makeSnapshot([
          makeListItem({ id: "auto-1", updatedAtUnixMs: 11 }),
          makeListItem({ id: "auto-2", updatedAtUnixMs: 20 }),
        ])}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
    );

    await waitFor(() => {
      expect(getAutomation).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText("Recovered First")).toBeTruthy();
  });

  test("settles loading state after a mid-flight A -> B -> A switch back to an already-loaded automation", async () => {
    const firstDetail: DesktopAutomationDetail = {
      definition: makeDefinition({ id: "auto-1", title: "Loaded First" }),
      runs: [],
    };
    const secondDeferred = createDeferred<DesktopAutomationDetail>();
    const returnDeferred = createDeferred<DesktopAutomationDetail>();

    let auto1Calls = 0;
    const getAutomation = vi.fn((id: string) => {
      if (id === "auto-1") {
        auto1Calls += 1;
        return auto1Calls === 1 ? Promise.resolve(firstDetail) : returnDeferred.promise;
      }
      return secondDeferred.promise;
    });

    const snapshot = makeSnapshot([
      makeListItem({ id: "auto-1", title: "Loaded First" }),
      makeListItem({ id: "auto-2", title: "Fallback Second" }),
    ]);

    const { container, rerender } = render(
      <AutomationDetailView
        automationId="auto-1"
        snapshot={snapshot}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
      { wrapper: TestWrapper },
    );

    await waitFor(() => {
      expect(container.querySelector(".opacity-70")).toBeNull();
    });

    // Switch to auto-2 while its fetch stays in flight (sets loadingState to auto-2/true).
    rerender(
      <AutomationDetailView
        automationId="auto-2"
        snapshot={snapshot}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
    );

    expect(container.querySelector(".opacity-70")).not.toBeNull();

    // Switch back to auto-1 before auto-2 settles: triggers a silent refresh for auto-1.
    rerender(
      <AutomationDetailView
        automationId="auto-1"
        snapshot={snapshot}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
    );

    // Once auto-1's silent refresh resolves, loading state must settle to false.
    await act(async () => {
      returnDeferred.resolve({
        definition: makeDefinition({ id: "auto-1", title: "Loaded First Refreshed" }),
        runs: [],
      });
      await Promise.resolve();
    });

    expect(container.querySelector(".opacity-70")).toBeNull();
    expect(screen.getByText("Loaded First Refreshed")).toBeTruthy();

    // Late auto-2 resolution must remain ignored and keep loading settled.
    await act(async () => {
      secondDeferred.resolve({
        definition: makeDefinition({ id: "auto-2", title: "Loaded Second" }),
        runs: [],
      });
      await Promise.resolve();
    });

    expect(container.querySelector(".opacity-70")).toBeNull();
    expect(screen.getByText("Loaded First Refreshed")).toBeTruthy();
  });
});

describe("AutomationSettingsPanel stale definition isolation", () => {
  test("switching automationId and opening Settings before fetch resolves does not lock form to previous automation", async () => {
    const firstDetail: DesktopAutomationDetail = {
      definition: makeDefinition({
        id: "auto-1",
        title: "Alpha Title",
        overview: "Alpha Overview",
      }),
      runs: [],
    };
    const secondDeferred = createDeferred<DesktopAutomationDetail>();

    const getAutomation = vi.fn((id: string) => {
      if (id === "auto-1") return Promise.resolve(firstDetail);
      return secondDeferred.promise;
    });

    const snapshot = makeSnapshot([
      makeListItem({ id: "auto-1", title: "Alpha Title" }),
      makeListItem({ id: "auto-2", title: "Beta Title" }),
    ]);

    const { rerender } = render(
      <AutomationDetailView
        automationId="auto-1"
        snapshot={snapshot}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
      { wrapper: TestWrapper },
    );

    await waitFor(() => {
      expect(getAutomation).toHaveBeenCalledWith("auto-1");
    });

    // Switch to auto-2 while its detail fetch is still pending, then open Settings immediately.
    rerender(
      <AutomationDetailView
        automationId="auto-2"
        snapshot={snapshot}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={vi.fn(async () => {})}
        triggerRuntime={triggerRuntime}
      />,
    );

    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));

    // Must show loading instead of auto-1's stale title.
    expect(screen.queryByDisplayValue("Alpha Title")).toBeNull();
    expect(screen.getByText("Loading")).toBeTruthy();

    // Once auto-2 resolves, Settings form must hydrate with auto-2's data.
    await act(async () => {
      secondDeferred.resolve({
        definition: makeDefinition({
          id: "auto-2",
          title: "Beta Title",
          overview: "Beta Overview",
        }),
        runs: [],
      });
      await Promise.resolve();
    });

    expect((await screen.findByDisplayValue("Beta Title")) as HTMLInputElement).toBeTruthy();
    expect((screen.getByDisplayValue("Beta Overview") as HTMLTextAreaElement).value).toBe(
      "Beta Overview",
    );
  });

  test("ignores a mismatched definition prop until definition.id matches automationId", () => {
    const firstDef = makeDefinition({ id: "auto-1", title: "Alpha Title" });
    const secondDef = makeDefinition({ id: "auto-2", title: "Beta Title" });
    const snapshot = makeSnapshot();

    const { rerender } = render(
      <AutomationSettingsPanel
        automationId="auto-2"
        definition={firstDef}
        snapshot={snapshot}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onSave={vi.fn()}
        triggerRuntime={triggerRuntime}
      />,
      { wrapper: TestWrapper },
    );

    expect(screen.queryByDisplayValue("Alpha Title")).toBeNull();
    expect(screen.getByText("Loading")).toBeTruthy();

    rerender(
      <AutomationSettingsPanel
        automationId="auto-2"
        definition={secondDef}
        snapshot={snapshot}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onSave={vi.fn()}
        triggerRuntime={triggerRuntime}
      />,
    );

    expect(screen.getByDisplayValue("Beta Title")).toBeTruthy();
  });
});
