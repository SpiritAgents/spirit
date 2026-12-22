/** @vitest-environment jsdom */

import "../../test-fixtures/setup.js";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { AutomationSettingsPanel } from "./automation-settings-panel.js";
import { CreateAutomationDialog } from "./create-automation-dialog.js";
import type {
  AutomationDefinition,
  ValidatedAutomationCreateInput,
  ValidatedAutomationUpdateInput,
} from "@spiritagent/automations";
import type { ModelPickerModelProfile } from "@spiritagent/ui/model-picker";
import { UiTestProviders, makeEditor } from "../../test-fixtures/ui-test-providers.js";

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

const baseDefinition: AutomationDefinition = {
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

test("AutomationSettingsPanel preserves saved effort when editing the title", async () => {
  const onSave = vi.fn<(patch: ValidatedAutomationUpdateInput) => void>();
  render(
    <AutomationSettingsPanel
      automationId={baseDefinition.id}
      definition={baseDefinition}
      editor={makeEditor(modelRef, pickerModels)}
      onSave={onSave}
    />,
    { wrapper: UiTestProviders },
  );

  const modelTrigger = screen.getByRole("combobox", { name: "Select Model" });
  expect(modelTrigger.textContent).toContain("High");
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);

  fireEvent.change(screen.getByDisplayValue("Daily check"), {
    target: { value: "Daily check updated" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => {
    expect(onSave).toHaveBeenCalledTimes(1);
  });
  expect(onSave).toHaveBeenCalledWith({ title: "Daily check updated" });
});

test("AutomationSettingsPanel shows automation effort in the model inspector and saves effort edits", async () => {
  const onSave = vi.fn<(patch: ValidatedAutomationUpdateInput) => void>();
  render(
    <AutomationSettingsPanel
      automationId={baseDefinition.id}
      definition={baseDefinition}
      editor={makeEditor(modelRef, pickerModels)}
      onSave={onSave}
    />,
    { wrapper: UiTestProviders },
  );

  fireEvent.keyDown(screen.getByRole("combobox", { name: "Select Model" }), { key: "ArrowDown" });
  const modelRow = await screen.findByRole("option", { name: "Model Alpha" });
  const originalElementFromPoint = document.elementFromPoint;
  document.elementFromPoint = () => modelRow;
  try {
    fireEvent.pointerEnter(modelRow, { clientX: 9, clientY: 10, pointerType: "mouse" });
    fireEvent.pointerMove(modelRow, { clientX: 10, clientY: 10, pointerType: "mouse" });

    const effortSelect = await screen.findByRole("combobox", { name: "Effort" });
    expect(effortSelect.textContent).toContain("High");

    fireEvent.keyDown(effortSelect, { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("option", { name: "Default", hidden: true }));
    fireEvent.keyDown(document.body, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Save", hidden: true }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledTimes(1);
    });
    expect(onSave).toHaveBeenCalledWith({ effort: "default" });
  } finally {
    document.elementFromPoint = originalElementFromPoint;
  }
});

test("CreateAutomationDialog uses the active model's effort for new automations", async () => {
  const onSubmit = vi.fn<(request: ValidatedAutomationCreateInput) => void>();
  render(
    <CreateAutomationDialog
      open
      onOpenChange={() => {}}
      editor={makeEditor(modelRef, pickerModels)}
      onSubmit={onSubmit}
    />,
    { wrapper: UiTestProviders },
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
  const onSave = vi.fn<(patch: ValidatedAutomationUpdateInput) => void>();
  render(
    <AutomationSettingsPanel
      automationId={baseDefinition.id}
      definition={baseDefinition}
      editor={makeEditor(modelRef, modelsWithoutConfigEffort)}
      onSave={onSave}
    />,
    { wrapper: UiTestProviders },
  );

  fireEvent.keyDown(screen.getByRole("combobox", { name: "Select Model" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Model Alpha" }));
  expect(screen.getByRole("combobox", { name: "Select Model" }).textContent).toContain("High");
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);

  fireEvent.keyDown(screen.getByRole("combobox", { name: "Select Model" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Model Beta" }));
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(false);

  fireEvent.keyDown(screen.getByRole("combobox", { name: "Select Model" }), { key: "ArrowDown" });
  fireEvent.click(await screen.findByRole("option", { name: "Model Alpha" }));
  expect(screen.getByRole("combobox", { name: "Select Model" }).textContent).toContain("High");
  expect(screen.getByRole("button", { name: "Save" }).hasAttribute("disabled")).toBe(true);
});
