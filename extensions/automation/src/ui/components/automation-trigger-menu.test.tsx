/** @vitest-environment jsdom */

import "../../test-fixtures/setup.js";

import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { AutomationTriggerMenu, type AutomationTriggerRuntime } from "./automation-trigger-menu.js";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { ContributedTrigger } from "../../page-contract.js";

const contribution: ContributedTrigger = {
  kind: "extension:personal/demo/activity",
  extensionId: "personal/demo",
  contributionId: "activity",
  name: "Repository Activity",
  description: "React to activity.",
  configuration: "menu",
  inputSchema: { type: "object" },
  icon: { type: "spirit", name: "globe" },
};

function runtime(overrides: Partial<AutomationTriggerRuntime> = {}) {
  return {
    contributions: [contribution],
    resolveMenu: vi.fn(async ({ path }: { path: string[] }) => ({
      items:
        path.length === 0
          ? [{ action: "submenu" as const, id: "spirit", label: "Spirit" }]
          : [
              {
                action: "select" as const,
                id: "created",
                label: "Created",
                config: { repository: "spirit", event: "created" },
              },
            ],
    })),
    cancelMenu: vi.fn(async () => {}),
    validate: vi.fn(async ({ kind, config }) => ({ kind, config, label: "Spirit activity" })),
    openExtensionDetails: vi.fn(),
    ...overrides,
  };
}

test("a native nested trigger selection is validated before changing the draft", async () => {
  const onTriggerChange = vi.fn();
  const triggerRuntime = runtime();
  const { getByRole, findByText } = render(
    <TooltipProvider>
      <AutomationTriggerMenu
        trigger={{ kind: "time", schedule: { kind: "hourly" } }}
        onTriggerChange={onTriggerChange}
        runtime={triggerRuntime}
      />
    </TooltipProvider>,
  );
  fireEvent.pointerDown(getByRole("button", { name: /Hourly/ }), { button: 0 });
  fireEvent.click(await findByText("Repository Activity"));
  fireEvent.click(await findByText("Spirit"));
  fireEvent.click(await findByText("Created"));

  await waitFor(() => {
    expect(triggerRuntime.validate).toHaveBeenCalledWith({
      kind: contribution.kind,
      config: { repository: "spirit", event: "created" },
    });
  });
  expect(onTriggerChange).toHaveBeenCalledWith({
    kind: contribution.kind,
    config: { repository: "spirit", event: "created" },
    label: "Spirit activity",
  });
});

test("a keyboard user can set the daily time and leave the fields without dismissing the trigger menu", async () => {
  const onTriggerChange = vi.fn();
  const { getByRole, findByRole } = render(
    <TooltipProvider>
      <AutomationTriggerMenu
        trigger={{ kind: "time", schedule: { kind: "hourly" } }}
        onTriggerChange={onTriggerChange}
        runtime={runtime()}
      />
    </TooltipProvider>,
  );
  const trigger = getByRole("button", { name: /Hourly/ });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.keyDown(await findByRole("menuitem", { name: "Time" }), { key: "ArrowRight" });
  fireEvent.keyDown(await findByRole("menuitem", { name: "Hourly" }), { key: "ArrowDown" });
  const daily = getByRole("menuitem", { name: "Daily" });
  fireEvent.keyDown(daily, { key: "Enter" });

  const hour = await findByRole("combobox", { name: "Hour" });
  const minute = getByRole("combobox", { name: "Minute" });
  await waitFor(() => expect(document.activeElement).toBe(hour));
  fireEvent.keyDown(hour, { key: "Tab" });
  expect(document.activeElement).toBe(minute);
  fireEvent.keyDown(minute, { key: "ArrowDown" });
  await findByRole("option", { name: "00" });
  fireEvent.keyDown(minute, { key: "ArrowDown" });
  const next = await findByRole("option", { name: "01" });
  expect(document.activeElement).toBe(minute);
  expect(minute.getAttribute("aria-activedescendant")).toBe(next.id);
  fireEvent.keyDown(minute, { key: "Enter" });
  expect(onTriggerChange).toHaveBeenLastCalledWith({
    kind: "time",
    schedule: { kind: "daily", hour: 20, minute: 1 },
  });
  fireEvent.keyDown(minute, { key: "Escape" });
  await waitFor(() => expect(document.activeElement).toBe(daily));
  fireEvent.keyDown(daily, { key: "ArrowDown" });
  fireEvent.keyDown(getByRole("menuitem", { name: "Weekly" }), { key: "ArrowRight" });
  const weekday = await findByRole("combobox", { name: "Weekday" });
  await waitFor(() => expect(document.activeElement).toBe(weekday));
  expect(onTriggerChange).toHaveBeenCalledTimes(2);
});

async function openTriggerMenuByKeyboard(resolveMenu: AutomationTriggerRuntime["resolveMenu"]) {
  const view = render(
    <TooltipProvider>
      <AutomationTriggerMenu
        trigger={{ kind: "time", schedule: { kind: "hourly" } }}
        onTriggerChange={vi.fn()}
        runtime={runtime({ resolveMenu })}
      />
    </TooltipProvider>,
  );
  const { getByRole, findByRole } = view;
  const trigger = getByRole("button", { name: /Hourly/ });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  fireEvent.keyDown(await findByRole("menuitem", { name: "Time" }), { key: "ArrowDown" });
  const activity = getByRole("menuitem", { name: contribution.name });
  await act(async () => {
    fireEvent.keyDown(activity, { key: "ArrowRight" });
  });
  return view;
}

test("a keyboard-opened trigger gives focus to the loaded search before navigating its results", async () => {
  const resolveMenu = vi.fn<AutomationTriggerRuntime["resolveMenu"]>().mockResolvedValue({
    items: [{ action: "submenu", id: "project", label: "Project" }],
    searchPlaceholder: "Find a project",
  });
  const { getByRole, findByRole } = await openTriggerMenuByKeyboard(resolveMenu);
  const search = await findByRole("textbox");
  expect(document.activeElement).toBe(search);
  fireEvent.keyDown(search, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(search);
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(document.activeElement).toBe(getByRole("menuitem", { name: "Project" }));
});

test("a keyboard user can retry the first page before the search field is available", async () => {
  const resolveMenu = vi
    .fn<AutomationTriggerRuntime["resolveMenu"]>()
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce({ items: [], searchPlaceholder: "Find a project" });
  const { findByRole } = await openTriggerMenuByKeyboard(resolveMenu);
  const retry = await findByRole("menuitem", { name: "Retry" });
  expect(document.activeElement).toBe(retry);
  fireEvent.keyDown(retry, { key: "Enter" });
  const search = await findByRole("textbox");
  expect(document.activeElement).toBe(search);
});

test("a keyboard user can retry a failed search and navigate its results without losing the query", async () => {
  const resolveMenu = vi
    .fn<AutomationTriggerRuntime["resolveMenu"]>()
    .mockResolvedValueOnce({ items: [], searchPlaceholder: "Find a project" })
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce({ items: [{ action: "submenu", id: "project", label: "Project" }] });
  const { findByRole } = await openTriggerMenuByKeyboard(resolveMenu);
  const search = await findByRole("textbox");
  fireEvent.change(search, { target: { value: "proj" } });
  const retry = await findByRole("menuitem", { name: "Retry" });
  expect(document.activeElement).toBe(search);
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(document.activeElement).toBe(retry);
  fireEvent.keyDown(retry, { key: "Enter" });
  expect(document.activeElement).toBe(search);
  const project = await findByRole("menuitem", { name: "Project" });
  expect(resolveMenu).toHaveBeenLastCalledWith(expect.objectContaining({ query: "proj", page: 1 }));
  expect(search).toHaveProperty("value", "proj");
  expect(document.activeElement).toBe(search);
  fireEvent.keyDown(search, { key: "ArrowDown" });
  expect(document.activeElement).toBe(project);
});

test("the trigger search retains focus while filtering and after a failed search", async () => {
  const pending = Promise.withResolvers<never>();
  const resolveMenu = vi
    .fn<AutomationTriggerRuntime["resolveMenu"]>()
    .mockResolvedValueOnce({ items: [], searchPlaceholder: "Find a project" })
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({ items: [{ action: "submenu", id: "project", label: "Project" }] });
  const { getByRole, findByText, findByPlaceholderText } = render(
    <TooltipProvider>
      <AutomationTriggerMenu
        trigger={{ kind: "time", schedule: { kind: "hourly" } }}
        onTriggerChange={vi.fn()}
        runtime={runtime({ resolveMenu })}
      />
    </TooltipProvider>,
  );
  fireEvent.pointerDown(getByRole("button", { name: /Hourly/ }), { button: 0 });
  fireEvent.click(await findByText("Repository Activity"));
  const input = await findByPlaceholderText("Find a project");
  input.focus();
  fireEvent.change(input, { target: { value: "missing" } });
  await waitFor(() => expect(resolveMenu).toHaveBeenCalledTimes(2));
  expect(document.activeElement).toBe(input);
  pending.reject(new Error("Unavailable"));
  await findByText("Retry");
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "name" } });
  await findByText("Project");
  expect(document.activeElement).toBe(input);
});

test("an unauthorized trigger disables selection and navigates to extension details", async () => {
  const unauthorizedContribution = {
    ...contribution,
    authorization: { configured: false },
  };
  const triggerRuntime = runtime({
    contributions: [unauthorizedContribution],
  });
  const onTriggerChange = vi.fn();
  const originalHitTest = document.elementFromPoint;
  try {
    const { getByRole, findByRole } = render(
      <TooltipProvider>
        <AutomationTriggerMenu
          trigger={{ kind: "time", schedule: { kind: "hourly" } }}
          onTriggerChange={onTriggerChange}
          runtime={triggerRuntime}
        />
      </TooltipProvider>,
    );
    fireEvent.pointerDown(getByRole("button"), { button: 0 });
    const row = getByRole("menuitem", { name: contribution.name });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    document.elementFromPoint = vi.fn(() => row);
    fireEvent.pointerMove(row.parentElement!, { pointerType: "mouse", clientX: 20, clientY: 20 });
    fireEvent.pointerOver(row.parentElement!, { pointerType: "mouse", clientX: 20, clientY: 20 });
    await findByRole("tooltip");
    const action = getByRole("button", { name: `Authorize ${contribution.name}` });
    fireEvent.click(action);
    expect(triggerRuntime.openExtensionDetails).toHaveBeenCalledWith(contribution.extensionId);
    expect(triggerRuntime.resolveMenu).not.toHaveBeenCalled();
    expect(triggerRuntime.validate).not.toHaveBeenCalled();
    expect(onTriggerChange).not.toHaveBeenCalled();
  } finally {
    document.elementFromPoint = originalHitTest;
  }
});
