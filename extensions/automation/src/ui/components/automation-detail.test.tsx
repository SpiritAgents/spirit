/** @vitest-environment jsdom */

import "../../test-fixtures/setup.js";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import type { AutomationDetail } from "../../page-contract.js";
import { AutomationDetailView } from "./automation-detail-view.js";
import { AutomationSettingsPanel } from "./automation-settings-panel.js";
import type { AutomationDefinition, AutomationListItem } from "@spiritagent/automations";
import type { ModelPickerModelProfile } from "@spiritagent/ui/model-picker";
import { UiTestProviders, makeEditor } from "../../test-fixtures/ui-test-providers.js";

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

function makeListItem(overrides: Partial<AutomationListItem> = {}): AutomationListItem {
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

function makeDefinition(overrides: Partial<AutomationDefinition> = {}): AutomationDefinition {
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

type DetailProps = Parameters<typeof AutomationDetailView>[0];

function detail(title: string, id = "auto-1", updatedAtUnixMs = 1): AutomationDetail {
  return { definition: makeDefinition({ title, id, updatedAtUnixMs }), runs: [] };
}

function showDetail(
  getAutomation: DetailProps["getAutomation"],
  updateAutomation: DetailProps["updateAutomation"] = vi.fn(async () => {}),
  list: AutomationListItem[] = [
    makeListItem(),
    makeListItem({ id: "auto-2", title: "Second Automation" }),
  ],
) {
  function view(automationId: string, items: AutomationListItem[]) {
    return (
      <AutomationDetailView
        automationId={automationId}
        items={items}
        editor={makeEditor(modelRef, pickerModels)}
        onBack={vi.fn()}
        onOpenSession={vi.fn()}
        getAutomation={getAutomation}
        updateAutomation={updateAutomation}
      />
    );
  }
  const { rerender } = render(view("auto-1", list), { wrapper: UiTestProviders });
  return (id: string, items = list) => rerender(view(id, items));
}

function openSettings() {
  fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
}

test("selecting another automation discards late responses from the first", async () => {
  const first = Promise.withResolvers<AutomationDetail>();
  const second = Promise.withResolvers<AutomationDetail>();
  const select = showDetail((id) => (id === "auto-1" ? first.promise : second.promise));

  select("auto-2");
  await act(async () => second.resolve(detail("Loaded Second", "auto-2")));
  screen.getByText("Loaded Second");
  await act(async () => first.resolve(detail("Loaded First")));
  screen.getByText("Loaded Second");
  expect(screen.queryByText("Loaded First")).toBeNull();
});

test("opening Settings during a switch never edits the previous automation", async () => {
  const second = Promise.withResolvers<AutomationDetail>();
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
  const second = Promise.withResolvers<AutomationDetail>();
  const refreshed = Promise.withResolvers<AutomationDetail>();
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
  const first = Promise.withResolvers<AutomationDetail>();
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
    editor: makeEditor(modelRef, pickerModels),
    onSave: vi.fn(),
  };
  const { rerender } = render(
    <AutomationSettingsPanel {...props} definition={makeDefinition()} />,
    { wrapper: UiTestProviders },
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

test("editing a title keeps concurrent policy, model and trigger updates", async () => {
  const onSave = vi.fn();
  const props = { automationId: "auto-1", editor: makeEditor(modelRef, pickerModels), onSave };
  const initial = makeDefinition({
    approvalLevel: "bypass-approval",
    trigger: {
      kind: "extension:personal/demo/events",
      label: "Activity",
      config: {},
      state: { cursor: 1 },
    },
  });
  const view = render(<AutomationSettingsPanel {...props} definition={initial} />, {
    wrapper: UiTestProviders,
  });
  fireEvent.change(screen.getByDisplayValue(initial.title), { target: { value: "Updated title" } });
  const latest = makeDefinition({
    overview: "New overview",
    workspaceRoot: "/workspace/second",
    modelRef: { ...modelRef, name: "model-beta" },
    effort: "high",
    trigger: {
      kind: "extension:personal/demo/events",
      label: "Latest activity",
      config: {},
      state: { cursor: 2 },
    },
  });
  view.rerender(<AutomationSettingsPanel {...props} definition={latest} />);
  screen.getByDisplayValue(latest.overview);
  screen.getByText("Latest activity");
  await act(async () => fireEvent.click(saveButton()));
  expect(onSave).toHaveBeenCalledExactlyOnceWith({ title: "Updated title" });
});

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
  const saveRefresh = Promise.withResolvers<AutomationDetail>();
  const snapshotRefresh = Promise.withResolvers<AutomationDetail>();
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
