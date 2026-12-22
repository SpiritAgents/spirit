/** @vitest-environment jsdom */

import "../../test-fixtures/setup.js";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";

import { CreateAutomationDialog } from "./create-automation-dialog.js";
import type { ValidatedAutomationCreateInput } from "@spiritagent/automations";
import type { ModelPickerModelProfile } from "@spiritagent/ui/model-picker";
import { UiTestProviders, makeEditor } from "../../test-fixtures/ui-test-providers.js";

const validModelRef = { providerId: "studio", name: "model-alpha" };
const staleModelRef = { providerId: "studio", name: "removed-model" };

const pickerModels: ModelPickerModelProfile[] = [
  {
    providerId: "studio",
    ref: validModelRef,
    name: "model-alpha",
    displayName: "Model Alpha",
    profile: { capabilities: ["languageModel"] },
  },
];

describe("CreateAutomationDialog", () => {
  test("associates accessible labels with title and overview inputs", () => {
    render(
      <CreateAutomationDialog
        open
        onOpenChange={vi.fn()}
        editor={makeEditor(validModelRef, pickerModels)}
        onSubmit={vi.fn(async () => {})}
      />,
      { wrapper: UiTestProviders },
    );

    const titleInput = screen.getByLabelText("Automation title") as HTMLInputElement;
    const overviewInput = screen.getByLabelText(
      "Briefly explain what this automation should do",
    ) as HTMLTextAreaElement;

    expect(titleInput.tagName).toBe("INPUT");
    expect(titleInput.labels?.length).toBe(1);
    expect(overviewInput.tagName).toBe("TEXTAREA");
    expect(overviewInput.labels?.length).toBe(1);
  });

  test("disables Create and shows a hint when activeModel is not in pickerModels", () => {
    render(
      <CreateAutomationDialog
        open
        onOpenChange={vi.fn()}
        editor={makeEditor(staleModelRef, pickerModels)}
        onSubmit={vi.fn(async () => {})}
      />,
      { wrapper: UiTestProviders },
    );

    fireEvent.change(screen.getByLabelText("Automation title"), {
      target: { value: "Hourly audit" },
    });
    fireEvent.change(screen.getByLabelText("Briefly explain what this automation should do"), {
      target: { value: "Check build status" },
    });

    expect(screen.getByRole("status").textContent).toContain("no longer available");
    expect(screen.getByRole("button", { name: "Create" }).hasAttribute("disabled")).toBe(true);
  });

  test("completing a revoked submission leaves the next draft open", async () => {
    const submission = Promise.withResolvers<void>();
    const props = {
      editor: makeEditor(validModelRef, pickerModels),
      onOpenChange: vi.fn(),
      onSubmit: vi.fn(() => submission.promise),
    };
    const { rerender } = render(<CreateAutomationDialog open {...props} />, {
      wrapper: UiTestProviders,
    });
    fireEvent.change(screen.getByLabelText("Automation title"), {
      target: { value: "Hourly audit" },
    });
    fireEvent.change(screen.getByLabelText("Briefly explain what this automation should do"), {
      target: { value: "Check build status" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(props.onSubmit).toHaveBeenCalledOnce();

    rerender(<CreateAutomationDialog open={false} {...props} />);
    rerender(<CreateAutomationDialog open {...props} />);
    fireEvent.change(screen.getByLabelText("Automation title"), {
      target: { value: "New draft" },
    });
    await act(async () => submission.resolve());
    expect(props.onOpenChange).not.toHaveBeenCalled();
    screen.getByDisplayValue("New draft");
  });

  test("awaits onSubmit before closing, preserves draft on error, and closes on success", async () => {
    const firstSubmit = Promise.withResolvers<void>();
    const secondSubmit = Promise.withResolvers<void>();
    const onSubmit = vi
      .fn<(request: ValidatedAutomationCreateInput) => Promise<void>>()
      .mockImplementationOnce(() => firstSubmit.promise)
      .mockImplementationOnce(() => secondSubmit.promise);
    const onOpenChange = vi.fn();

    render(
      <CreateAutomationDialog
        open
        onOpenChange={onOpenChange}
        editor={makeEditor(validModelRef, pickerModels)}
        onSubmit={onSubmit}
      />,
      { wrapper: UiTestProviders },
    );

    const titleInput = screen.getByLabelText("Automation title") as HTMLInputElement;
    const overviewInput = screen.getByLabelText(
      "Briefly explain what this automation should do",
    ) as HTMLTextAreaElement;
    fireEvent.change(titleInput, { target: { value: "Hourly audit" } });
    fireEvent.change(overviewInput, { target: { value: "Check build status" } });

    const createButton = screen.getByRole("button", { name: "Create" });
    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    fireEvent.click(createButton);

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(createButton.hasAttribute("disabled")).toBe(true);
    expect(cancelButton.hasAttribute("disabled")).toBe(true);

    await act(async () => {
      firstSubmit.reject(new Error("Invalid schedule"));
      await Promise.resolve();
    });

    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("Invalid schedule");
    expect(titleInput.value).toBe("Hourly audit");
    expect(overviewInput.value).toBe("Check build status");
    expect(createButton.hasAttribute("disabled")).toBe(false);

    fireEvent.click(createButton);
    await act(async () => {
      secondSubmit.resolve();
      await Promise.resolve();
    });

    expect(onSubmit).toHaveBeenCalledTimes(2);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

const pickerModelsWithEffort: ModelPickerModelProfile[] = [
  {
    providerId: "studio",
    ref: validModelRef,
    name: "model-alpha",
    displayName: "Model Alpha",
    effort: "medium",
    profile: {
      capabilities: ["languageModel"],
      effort: { values: ["low", "medium", "high"], default: "medium" },
    },
  },
];

describe("CreateAutomationDialog effect-free form initialization", () => {
  test("derives default effort when pickerModels finish loading after dialog opens", async () => {
    const onSubmit = vi.fn<(request: ValidatedAutomationCreateInput) => Promise<void>>(
      async () => {},
    );

    const { rerender } = render(
      <CreateAutomationDialog
        open
        onOpenChange={vi.fn()}
        editor={makeEditor(validModelRef, [], false)}
        onSubmit={onSubmit}
      />,
      { wrapper: UiTestProviders },
    );

    fireEvent.change(screen.getByLabelText("Automation title"), {
      target: { value: "Nightly check" },
    });
    fireEvent.change(screen.getByLabelText("Briefly explain what this automation should do"), {
      target: { value: "Verify nightly build" },
    });

    rerender(
      <CreateAutomationDialog
        open
        onOpenChange={vi.fn()}
        editor={makeEditor(validModelRef, pickerModelsWithEffort)}
        onSubmit={onSubmit}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledTimes(1);
    });
    expect(onSubmit.mock.calls[0]?.[0]?.effort).toBe("medium");
  });
});

test("a pending trigger cannot submit the previous schedule and failures preserve the draft", async () => {
  const editor = makeEditor(validModelRef, pickerModels);
  editor.triggerRuntime.contributions.push({
    extensionId: "local/demo",
    contributionId: "event",
    kind: "extension:local/demo/event",
    name: "Project Event",
    description: "Start when the project changes.",
    icon: { type: "spirit", name: "globe" },
    inputSchema: { type: "object" },
    configuration: "none",
  });
  const validation = Promise.withResolvers<never>();
  editor.triggerRuntime.validate = () => validation.promise;
  const submit = vi.fn();
  render(<CreateAutomationDialog open onOpenChange={vi.fn()} editor={editor} onSubmit={submit} />, {
    wrapper: UiTestProviders,
  });
  fireEvent.change(screen.getByLabelText("Automation title"), {
    target: { value: "Project review" },
  });
  fireEvent.change(screen.getByLabelText("Briefly explain what this automation should do"), {
    target: { value: "Review the project." },
  });
  fireEvent.pointerDown(screen.getByRole("button", { name: /Daily/ }), { button: 0 });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Project Event" }));
  const create = screen.getByRole<HTMLButtonElement>("button", { name: "Create" });
  expect(create.disabled).toBe(true);
  fireEvent.click(create);
  expect(submit).not.toHaveBeenCalled();

  await act(async () => validation.reject(new Error("Project unavailable")));
  expect(screen.getByRole("alert").textContent).toContain("Project unavailable");
  screen.getByDisplayValue("Project review");
  expect(create.disabled).toBe(false);
});
