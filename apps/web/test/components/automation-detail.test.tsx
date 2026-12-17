/** @vitest-environment jsdom */

import "./setup";

import type { ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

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

type DetailProps = Parameters<typeof AutomationDetailView>[0];

function detail(title: string, id = "auto-1", updatedAtUnixMs = 1): DesktopAutomationDetail {
  return { definition: makeDefinition({ title, id, updatedAtUnixMs }), runs: [] };
}

function showDetail(
  getAutomation: DetailProps["getAutomation"],
  updateAutomation: DetailProps["updateAutomation"] = vi.fn(async () => {}),
  list: DesktopAutomationListItem[] = [
    makeListItem(),
    makeListItem({ id: "auto-2", title: "Second Automation" }),
  ],
) {
  function view(automationId: string, items: DesktopAutomationListItem[]) {
    return (
      <AutomationDetailView
        automationId={automationId}
        snapshot={makeSnapshot(items)}
        pickerModels={pickerModels}
        pickerProviders={[{ id: "studio", displayName: "Studio" }]}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={updateAutomation}
        triggerRuntime={triggerRuntime}
      />
    );
  }
  const { rerender } = render(view("auto-1", list), { wrapper: TestWrapper });
  return (id: string, items = list) => rerender(view(id, items));
}

function openSettings() {
  fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
}

test("selecting another automation discards late responses from the first", async () => {
  const first = Promise.withResolvers<DesktopAutomationDetail>();
  const second = Promise.withResolvers<DesktopAutomationDetail>();
  const select = showDetail((id) => (id === "auto-1" ? first.promise : second.promise));

  select("auto-2");
  await act(async () => second.resolve(detail("Loaded Second", "auto-2")));
  screen.getByText("Loaded Second");
  await act(async () => first.resolve(detail("Loaded First")));
  screen.getByText("Loaded Second");
  expect(screen.queryByText("Loaded First")).toBeNull();
});

test("opening Settings during a switch never edits the previous automation", async () => {
  const second = Promise.withResolvers<DesktopAutomationDetail>();
  const select = showDetail((id) =>
    id === "auto-1" ? Promise.resolve(detail("Alpha Title")) : second.promise,
  );
  await screen.findByText("Alpha Title");
  select("auto-2");
  openSettings();
  expect(screen.queryByRole("textbox")).toBeNull();
  await act(async () => second.resolve(detail("Beta Title", "auto-2")));
  screen.getByDisplayValue("Beta Title");
});

test("returning to a loaded automation uses its refreshed definition even if the other request finishes last", async () => {
  const second = Promise.withResolvers<DesktopAutomationDetail>();
  const refreshed = Promise.withResolvers<DesktopAutomationDetail>();
  const getAutomation = vi
    .fn<DetailProps["getAutomation"]>()
    .mockResolvedValueOnce(detail("Loaded First"))
    .mockReturnValueOnce(second.promise)
    .mockReturnValueOnce(refreshed.promise);
  const select = showDetail(getAutomation);
  await screen.findByText("Loaded First");
  select("auto-2");
  screen.getByText("Second Automation");
  select("auto-1");

  await act(async () => refreshed.resolve(detail("Refreshed First")));
  screen.getByText("Refreshed First");
  await act(async () => second.resolve(detail("Loaded Second", "auto-2")));
  openSettings();
  screen.getByDisplayValue("Refreshed First");
});

test("after a failed fetch only changes to the selected automation trigger a retry", async () => {
  const first = Promise.withResolvers<DesktopAutomationDetail>();
  const getAutomation = vi
    .fn<DetailProps["getAutomation"]>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue(detail("Recovered First"));
  const select = showDetail(getAutomation);
  await act(async () => first.reject(new Error("Temporary failure")));

  const other = makeListItem({ id: "auto-2", updatedAtUnixMs: 2 });
  select("auto-1", [makeListItem(), other]);
  expect(getAutomation).toHaveBeenCalledOnce();

  select("auto-1", [makeListItem({ updatedAtUnixMs: 2 }), other]);
  await screen.findByText("Recovered First");
  expect(getAutomation).toHaveBeenCalledTimes(2);
});

test("a mismatched definition cannot initialize the settings form", () => {
  const props = {
    automationId: "auto-2",
    snapshot: makeSnapshot(),
    pickerModels,
    pickerProviders: [{ id: "studio", displayName: "Studio" }],
    onSave: vi.fn(),
    triggerRuntime,
  };
  const { rerender } = render(
    <AutomationSettingsPanel {...props} definition={makeDefinition()} />,
    { wrapper: TestWrapper },
  );
  expect(screen.queryByRole("textbox")).toBeNull();
  rerender(
    <AutomationSettingsPanel
      {...props}
      definition={makeDefinition({ id: "auto-2", title: "Beta Title" })}
    />,
  );
  screen.getByDisplayValue("Beta Title");
});

function saveButton() {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Save" });
}

async function submitTitle() {
  openSettings();
  const titleInput = await screen.findByDisplayValue("Daily check");
  fireEvent.change(titleInput, { target: { value: "Weekly audit" } });
  fireEvent.click(saveButton());
}

test("saving preserves edits until the server returns the persisted definition", async () => {
  const pending = Promise.withResolvers<void>();
  const updateAutomation = vi.fn(() => pending.promise);
  const getAutomation = vi
    .fn<DetailProps["getAutomation"]>()
    .mockResolvedValueOnce(detail("Daily check"))
    .mockResolvedValueOnce(detail("Weekly audit (saved)"));
  showDetail(getAutomation, updateAutomation);
  await submitTitle();
  expect(updateAutomation).toHaveBeenCalledExactlyOnceWith("auto-1", { title: "Weekly audit" });
  expect(getAutomation).toHaveBeenCalledOnce();
  expect(saveButton().disabled).toBe(true);
  screen.getByDisplayValue("Weekly audit");

  await act(async () => pending.resolve());
  screen.getByDisplayValue("Weekly audit (saved)");
  expect(saveButton().disabled).toBe(true);
});

test("failed saves preserve the draft and allow retry without fetching stale state", async () => {
  const getAutomation = vi.fn(async () => detail("Daily check"));
  showDetail(getAutomation, async () => {
    throw new Error("Disk full");
  });
  await submitTitle();
  expect((await screen.findByRole("alert")).textContent).toContain("Disk full");
  expect(getAutomation).toHaveBeenCalledOnce();
  screen.getByDisplayValue("Weekly audit");
  expect(saveButton().disabled).toBe(false);
});

async function startOverlappingRefresh() {
  const initial = detail("Daily check");
  const saveRefresh = Promise.withResolvers<DesktopAutomationDetail>();
  const snapshotRefresh = Promise.withResolvers<DesktopAutomationDetail>();
  const getAutomation = vi
    .fn<DetailProps["getAutomation"]>()
    .mockResolvedValueOnce(initial)
    .mockReturnValueOnce(saveRefresh.promise)
    .mockReturnValueOnce(snapshotRefresh.promise);
  const select = showDetail(getAutomation);
  await submitTitle();
  await waitFor(() => expect(getAutomation).toHaveBeenCalledTimes(2));
  select("auto-1", [makeListItem({ title: "Weekly audit", updatedAtUnixMs: 2 })]);
  expect(getAutomation).toHaveBeenCalledTimes(3);
  return { initial, saveRefresh, snapshotRefresh };
}

test("a stale post-save result waits for the newer snapshot refresh", async () => {
  const { initial, saveRefresh, snapshotRefresh } = await startOverlappingRefresh();
  await act(async () => saveRefresh.resolve(initial));
  screen.getByDisplayValue("Weekly audit");
  expect(saveButton().disabled).toBe(true);

  await act(async () => snapshotRefresh.resolve(detail("Refreshed audit", "auto-1", 2)));
  screen.getByDisplayValue("Refreshed audit");
  expect(saveButton().disabled).toBe(true);
});

test("a late post-save result cannot clear the newer snapshot error or the draft", async () => {
  const { initial, saveRefresh, snapshotRefresh } = await startOverlappingRefresh();
  await act(async () => snapshotRefresh.reject(new Error("Refresh failed")));
  await act(async () => saveRefresh.resolve(initial));

  expect(screen.getByRole("alert").textContent).toContain("Refresh failed");
  screen.getByDisplayValue("Weekly audit");
  expect(saveButton().disabled).toBe(false);
});
