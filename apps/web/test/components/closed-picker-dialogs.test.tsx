/** @vitest-environment jsdom */

import "./setup";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { ActionPickerDialog } from "@/components/action-picker-dialog";
import { WorkspaceFilePickerDialog } from "@/components/workspace-file-picker-dialog";
import { AppearanceProvider } from "@/hooks/useAppearance";

afterEach(() => {
  cleanup();
});

describe("closed latched picker dialogs", () => {
  test("ActionPickerDialog performs zero item derivations while closed and resets cleanly on reopen", () => {
    const filterCalls = vi.fn((_tick: number) => true);
    const onOpenChange = vi.fn();

    function Harness({ open, tick }: { open: boolean; tick: number }) {
      return (
        <AppearanceProvider>
          <ActionPickerDialog
            open={open}
            onOpenChange={onOpenChange}
            onSelect={vi.fn()}
            onSavePatch={vi.fn(async () => {})}
            shouldIncludeItem={() => {
              filterCalls(tick);
              return true;
            }}
          />
        </AppearanceProvider>
      );
    }

    const { rerender } = render(<Harness open={true} tick={0} />);
    expect(filterCalls).toHaveBeenCalled();

    // Enter a query while open
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "theme" } });

    // Close dialog
    rerender(<Harness open={false} tick={1} />);
    filterCalls.mockClear();

    // Simulate streaming deltas with fresh callback identities while closed
    for (let tick = 2; tick < 25; tick += 1) {
      rerender(<Harness open={false} tick={tick} />);
    }
    expect(filterCalls).not.toHaveBeenCalled();

    // Reopen dialog: derives fresh items and resets query
    rerender(<Harness open={true} tick={25} />);
    expect(filterCalls).toHaveBeenCalled();
    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("");
  });

  test("WorkspaceFilePickerDialog performs zero search derivations while closed and refreshes on reopen", () => {
    const searchSpy = vi.fn((_query: string, _tick: number) => ["src/index.ts"]);

    function Harness({ open, tick }: { open: boolean; tick: number }) {
      return (
        <WorkspaceFilePickerDialog
          open={open}
          onOpenChange={vi.fn()}
          workspaceRoot="/repo"
          workspaceBinding="project"
          indexReady
          searchWorkspaceFiles={(query) => {
            searchSpy(query, tick);
            return ["src/index.ts"];
          }}
          recentFiles={[`src/recent-${tick}.ts`]}
          onOpenWorkspaceFile={vi.fn()}
          onOpenExternalFile={vi.fn()}
          statHostTextFile={async () => ({ exists: false, isFile: false })}
        />
      );
    }

    const { rerender } = render(<Harness open={true} tick={0} />);
    expect(searchSpy).toHaveBeenCalled();

    rerender(<Harness open={false} tick={1} />);
    searchSpy.mockClear();

    for (let tick = 2; tick < 25; tick += 1) {
      rerender(<Harness open={false} tick={tick} />);
    }
    expect(searchSpy).not.toHaveBeenCalled();

    rerender(<Harness open={true} tick={25} />);
    expect(searchSpy).toHaveBeenCalled();
  });
});

test("task results support keyboard selection, Escape returns to the root and keeps the Actions menu open", async () => {
  const onOpenChange = vi.fn();
  const onRunTask = vi.fn();
  const taskItems = Array.from({ length: 120 }, (_, index) => ({
    key: `key-${index}`,
    label: `Task ${index}`,
  }));
  render(
    <AppearanceProvider>
      <ActionPickerDialog
        open
        onOpenChange={onOpenChange}
        onSelect={vi.fn()}
        onSavePatch={vi.fn()}
        taskItems={taskItems}
        onRunTask={onRunTask}
      />
    </AppearanceProvider>,
  );
  const input = screen.getByRole("combobox");
  fireEvent.click(await screen.findByRole("option", { name: "Run Task" }));
  await screen.findByText("Task 0");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(onOpenChange).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("option", { name: "Run Task" }));
  expect(screen.queryByText("Task 119")).toBeNull();
  fireEvent.change(input, { target: { value: "119" } });
  await screen.findByText("Task 119");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onRunTask).toHaveBeenCalledExactlyOnceWith("key-119");
  expect(onOpenChange).toHaveBeenCalledExactlyOnceWith(false);
});
