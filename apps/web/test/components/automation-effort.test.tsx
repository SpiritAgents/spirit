/** @vitest-environment jsdom */

import "./setup";

import type { ReactNode } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { AutomationSettingsPanel } from "@/components/automation-settings-panel";
import { CreateAutomationDialog } from "@/components/create-automation-dialog";
import { TooltipProvider } from "@/components/ui/tooltip";
import type {
  DesktopAutomationDefinition,
  DesktopCreateAutomationRequest,
  DesktopSnapshot,
  DesktopUpdateAutomationRequest,
} from "@/types";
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
    effort: "low",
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
    modelCatalogHints: [],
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

const baseDefinition: DesktopAutomationDefinition = {
  id: "auto-1",
  title: "Daily check",
  overview: "Review status",
  trigger: { kind: "time", schedule: { kind: "hourly" } },
  workspaceRoot: "/workspace/demo",
  modelRef,
  effort: "high",
  approvalLevel: "default",
  enabled: true,
  createdAtUnixMs: 1,
  updatedAtUnixMs: 1,
};

function TestWrapper({ children }: { children: ReactNode }) {
  return (
    <UiTestProviders>
      <TooltipProvider>{children}</TooltipProvider>
    </UiTestProviders>
  );
}

test("AutomationSettingsPanel hydrates saved effort and saves only canonical effort", async () => {
  const onSave = vi.fn<(patch: DesktopUpdateAutomationRequest) => void>();
  render(
    <AutomationSettingsPanel
      automationId={baseDefinition.id}
      definition={baseDefinition}
      snapshot={snapshot}
      pickerModels={pickerModels}
      pickerProviders={[{ id: "studio", displayName: "Studio" }]}
      onSave={onSave}
      triggerRuntime={triggerRuntime}
    />,
    { wrapper: TestWrapper },
  );

  // Trigger button reflects the saved automation effort ("High"), not the model's global effort ("Low")
  const modelTrigger = screen.getByRole("button", { name: "Select Model" });
  expect(modelTrigger.textContent).toContain("High");
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);

  // Edit title only: save patch omits effort so existing effort is preserved
  fireEvent.change(screen.getByDisplayValue("Daily check"), {
    target: { value: "Daily check updated" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => {
    expect(onSave).toHaveBeenCalledTimes(1);
  });
  expect(onSave).toHaveBeenCalledWith({ title: "Daily check updated" });
  expect("reasoningEffort" in (onSave.mock.calls[0]?.[0] ?? {})).toBe(false);
});

test("AutomationSettingsPanel shows automation effort in the model inspector and saves effort edits", async () => {
  const onSave = vi.fn<(patch: DesktopUpdateAutomationRequest) => void>();
  render(
    <AutomationSettingsPanel
      automationId={baseDefinition.id}
      definition={baseDefinition}
      snapshot={snapshot}
      pickerModels={pickerModels}
      pickerProviders={[{ id: "studio", displayName: "Studio" }]}
      onSave={onSave}
      triggerRuntime={triggerRuntime}
    />,
    { wrapper: TestWrapper },
  );

  // Open model picker and hover the active model row to reveal its inspector
  fireEvent.pointerDown(screen.getByRole("button", { name: "Select Model" }), { button: 0 });
  const modelRow = await screen.findByRole("menuitem", { name: "Model Alpha" });
  const tooltipTrigger = modelRow.closest<HTMLElement>('[data-slot="tooltip-trigger"]');
  expect(tooltipTrigger).not.toBeNull();
  const originalElementFromPoint = document.elementFromPoint;
  document.elementFromPoint = () => modelRow;
  try {
    fireEvent.pointerEnter(tooltipTrigger!, { clientX: 10, clientY: 10 });

    // Inspector displays automation's saved effort ("High"), not global model effort ("Low")
    const effortSelect = await screen.findByRole("combobox", { hidden: true });
    expect(effortSelect.textContent).toContain("High");

    // Switch effort to "Default" and save
    fireEvent.click(effortSelect);
    fireEvent.click(await screen.findByRole("option", { name: "Default", hidden: true }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Save", hidden: true }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave).toHaveBeenCalledWith({ effort: "default" });
    expect("reasoningEffort" in (onSave.mock.calls[0]?.[0] ?? {})).toBe(false);
  } finally {
    document.elementFromPoint = originalElementFromPoint;
  }
});

test("CreateAutomationDialog submits canonical effort without legacy reasoningEffort", async () => {
  const onSubmit = vi.fn<(request: DesktopCreateAutomationRequest) => void>();
  render(
    <CreateAutomationDialog
      open
      onOpenChange={() => {}}
      snapshot={snapshot}
      pickerModels={pickerModels}
      pickerProviders={[{ id: "studio", displayName: "Studio" }]}
      onSubmit={onSubmit}
      triggerRuntime={triggerRuntime}
    />,
    { wrapper: TestWrapper },
  );

  fireEvent.change(screen.getByPlaceholderText("Automation title"), {
    target: { value: "Hourly audit" },
  });
  fireEvent.change(screen.getByPlaceholderText("Briefly explain what this automation should do"), {
    target: { value: "Check build status" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create" }));

  await waitFor(() => {
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });
  const submitted = onSubmit.mock.calls[0]?.[0];
  expect(submitted?.effort).toBe("low");
  expect("reasoningEffort" in (submitted ?? {})).toBe(false);
});

test("AutomationSettingsPanel preserves saved effort when re-selecting the saved model", async () => {
  const otherRef = { providerId: "studio", name: "model-beta" };
  const modelsWithoutConfigEffort: ModelPickerModelProfile[] = [
    {
      providerId: "studio",
      ref: modelRef,
      name: "model-alpha",
      displayName: "Model Alpha",
      profile: {
        capabilities: ["languageModel"],
        effort: { values: ["low", "medium", "high"], default: "medium" },
      },
    },
    {
      providerId: "studio",
      ref: otherRef,
      name: "model-beta",
      displayName: "Model Beta",
      profile: {
        capabilities: ["languageModel"],
      },
    },
  ];
  const onSave = vi.fn<(patch: DesktopUpdateAutomationRequest) => void>();
  render(
    <AutomationSettingsPanel
      automationId={baseDefinition.id}
      definition={baseDefinition}
      snapshot={snapshot}
      pickerModels={modelsWithoutConfigEffort}
      pickerProviders={[{ id: "studio", displayName: "Studio" }]}
      onSave={onSave}
      triggerRuntime={triggerRuntime}
    />,
    { wrapper: TestWrapper },
  );

  // Re-selecting the active saved model keeps its saved effort ("High")
  fireEvent.pointerDown(screen.getByRole("button", { name: "Select Model" }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Model Alpha" }));
  expect(screen.getByRole("button", { name: "Select Model" }).textContent).toContain("High");
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);

  // Switching to another model and switching back restores the saved effort ("High")
  fireEvent.pointerDown(screen.getByRole("button", { name: "Select Model" }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Model Beta" }));
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false);

  fireEvent.pointerDown(screen.getByRole("button", { name: "Select Model" }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Model Alpha" }));
  expect(screen.getByRole("button", { name: "Select Model" }).textContent).toContain("High");
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
});

test("AutomationSettingsPanel trigger label matches effectiveActiveModelProfile for out-of-range overrides", () => {
  const unsupportedEffortModels: ModelPickerModelProfile[] = [
    {
      providerId: "studio",
      ref: modelRef,
      name: "model-alpha",
      displayName: "Model Alpha",
      profile: { capabilities: ["languageModel"] },
    },
  ];
  const { rerender } = render(
    <AutomationSettingsPanel
      automationId={baseDefinition.id}
      definition={{ ...baseDefinition, effort: "high" }}
      snapshot={snapshot}
      pickerModels={unsupportedEffortModels}
      pickerProviders={[{ id: "studio", displayName: "Studio" }]}
      onSave={() => {}}
      triggerRuntime={triggerRuntime}
    />,
    { wrapper: TestWrapper },
  );

  // Out-of-range automation effort on an effort-less model shows both warning and "High" label
  const trigger = screen.getByRole("button", { name: "Select Model" });
  expect(trigger.className).toContain("text-destructive");
  expect(trigger.textContent).toContain("High");

  // Valid "default" automation override clears a config.json knobsErrorField="effort" and hides suffix
  rerender(
    <AutomationSettingsPanel
      automationId="auto-2"
      definition={{ ...baseDefinition, id: "auto-2", effort: "default" }}
      snapshot={snapshot}
      pickerModels={[
        {
          providerId: "studio",
          ref: modelRef,
          name: "model-alpha",
          displayName: "Model Alpha",
          effort: "max",
          knobsErrorField: "effort",
          knobsError: "Unsupported effort",
          profile: { capabilities: ["languageModel"] },
        },
      ]}
      pickerProviders={[{ id: "studio", displayName: "Studio" }]}
      onSave={() => {}}
      triggerRuntime={triggerRuntime}
    />,
  );

  const clearedTrigger = screen.getByRole("button", { name: "Select Model" });
  expect(clearedTrigger.className).not.toContain("text-destructive");
  expect(clearedTrigger.textContent).not.toContain("Default");
});
