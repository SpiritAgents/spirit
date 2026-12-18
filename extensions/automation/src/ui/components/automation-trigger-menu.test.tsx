/** @vitest-environment jsdom */

import "../../test-fixtures/setup.js";

import { fireEvent, render, waitFor } from "@testing-library/react";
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
