/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import { ActionPickerDialog } from "@/components/action-picker-dialog";
import { AppearanceProvider } from "@/hooks/useAppearance";
import type { ActionPaletteTaskItem } from "@/lib/action-palette";
import i18n from "@/lib/i18n";

const tasks = Array.from({ length: 80 }, (_, index) => ({
  key: `key-${index}`,
  label: `Task ${index}`,
}));

type TaskOptions = { disabledKey?: string; taskItems?: ActionPaletteTaskItem[] };

function openTasks(options: TaskOptions = {}) {
  const onRunTask = vi.fn();
  const onOpenChange = vi.fn();
  const show = ({ disabledKey, taskItems = tasks }: TaskOptions) => (
    <AppearanceProvider>
      <ActionPickerDialog
        open
        onOpenChange={onOpenChange}
        onSelect={vi.fn()}
        onSavePatch={vi.fn()}
        taskItems={taskItems}
        onRunTask={onRunTask}
        shouldIncludeItem={() => true}
        isItemDisabled={(item) => item.kind === "task-option" && item.taskKey === disabledKey}
      />
    </AppearanceProvider>
  );
  const { rerender } = render(show(options));
  fireEvent.click(screen.getByRole("option", { name: i18n.t("actionPalette.runTask") }));
  return {
    input: screen.getByRole("combobox"),
    onRunTask,
    onOpenChange,
    refresh: (next: TaskOptions = options) => rerender(show(next)),
  };
}

function sizeTaskList() {
  const list = screen.getByRole("listbox");
  Object.defineProperties(list, {
    clientHeight: { value: 280 },
    scrollHeight: { value: tasks.length * 35 + 4 },
    scrollTo: {
      value: ({ top }: ScrollToOptions) => {
        list.scrollTop = top ?? 0;
      },
    },
  });
  return list;
}

test("an equivalent task refresh keeps the focused command in view and runs it once", async () => {
  const { input, refresh, onRunTask, onOpenChange } = openTasks();
  const list = sizeTaskList();
  fireEvent.keyDown(input, { key: "ArrowDown", metaKey: true });
  await screen.findByText("Task 79");
  const offset = list.scrollTop;
  expect(offset).toBeGreaterThan(0);

  refresh();
  const target = await screen.findByText("Task 79");
  expect(
    document.getElementById(input.getAttribute("aria-activedescendant")!)?.contains(target),
  ).toBe(true);
  expect(list.scrollTop).toBe(offset);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onRunTask).toHaveBeenCalledExactlyOnceWith("key-79");
  expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
});

test.each([
  { disabledKey: undefined, first: 0 },
  { disabledKey: "key-0", first: 1 },
])(
  "clearing a single match reveals and runs the first enabled task at index $first",
  ({ disabledKey, first }) => {
    const { input, onRunTask } = openTasks({ disabledKey });
    const list = sizeTaskList();
    fireEvent.change(input, { target: { value: "79" } });
    expect(screen.getByRole("option").textContent).toBe("Task 79");
    fireEvent.change(input, { target: { value: "" } });
    const target = screen.getByRole("option", { name: tasks[first].label });
    expect(input.getAttribute("aria-activedescendant")).toBe(target.id);
    expect(list.scrollTop).toBeLessThanOrEqual(4 + first * 35);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRunTask).toHaveBeenCalledExactlyOnceWith(tasks[first].key);
  },
);

test("adding task details keeps a visible keyboard target in view and respects manual scrolling", () => {
  const { input, refresh, onRunTask } = openTasks();
  const list = sizeTaskList();
  fireEvent.keyDown(input, { key: "PageDown" });
  const target = screen.getByRole("option", { name: "Task 10" });
  expect(input.getAttribute("aria-activedescendant")).toBe(target.id);
  refresh({
    taskItems: tasks.map((task, index) => (index < 8 ? { ...task, detail: "Build" } : task)),
  });
  const start = 4 + 8 * 48 + 2 * 35;
  expect(input.getAttribute("aria-activedescendant")).toBe(target.id);
  expect(list.scrollTop).toBeLessThanOrEqual(start);
  expect(list.scrollTop + list.clientHeight).toBeGreaterThanOrEqual(start + 35);
  list.scrollTop = 1500;
  fireEvent.scroll(list);
  refresh();
  expect(list.scrollTop).toBe(1500);
  expect(document.getElementById(input.getAttribute("aria-activedescendant")!)?.textContent).toBe(
    tasks[10].label,
  );
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onRunTask).toHaveBeenCalledExactlyOnceWith("key-10");
});

test("task activation respects the current disabled state for keyboard and click", () => {
  const { input, refresh, onRunTask, onOpenChange } = openTasks();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  refresh({ disabledKey: "key-1" });
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "Task 1" }));
  expect(onRunTask).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("option", { name: "Task 2" }));
  expect(onRunTask).toHaveBeenCalledExactlyOnceWith("key-2");
  expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
});

test.each([
  { task: tasks[0], top: -10 },
  { task: tasks[3], top: 95 },
])(
  "clipped option $task.label can be clicked without moving the highlight on hover",
  ({ task, top }) => {
    const { input, onRunTask, onOpenChange } = openTasks();
    const list = screen.getByRole("listbox");
    const clipped = screen.getByRole("option", { name: task.label });
    const middle = screen.getByRole("option", { name: "Task 1" });
    list.getBoundingClientRect = () => new DOMRect(0, 0, 320, 110);
    clipped.getBoundingClientRect = () => new DOMRect(0, top, 320, 35);
    middle.getBoundingClientRect = () => new DOMRect(0, 25, 320, 35);

    fireEvent.pointerMove(middle, { pointerType: "mouse" });
    expect(input.getAttribute("aria-activedescendant")).toBe(middle.id);
    fireEvent.pointerMove(clipped, { pointerType: "mouse" });
    expect(input.getAttribute("aria-activedescendant")).toBe(middle.id);
    fireEvent.click(clipped);
    expect(onRunTask).toHaveBeenCalledExactlyOnceWith(task.key);
    expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
  },
);
