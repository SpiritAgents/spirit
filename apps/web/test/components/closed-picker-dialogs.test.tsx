/** @vitest-environment jsdom */

import "./setup";
import { QuickPickerFixture } from "./quick-picker-fixture";

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

afterEach(() => {
  cleanup();
});

describe("closed quick picker", () => {
  test("the Actions tab performs zero item derivations while closed and resets cleanly on reopen", () => {
    const filterCalls = vi.fn((_tick: number) => true);
    const onTabChange = vi.fn();

    function Harness({ open, tick }: { open: boolean; tick: number }) {
      return (
        <QuickPickerFixture
          tab={open ? "actions" : null}
          onTabChange={onTabChange}
          onSelect={vi.fn()}
          onSavePatch={vi.fn(async () => {})}
          shouldIncludeItem={() => {
            filterCalls(tick);
            return true;
          }}
        />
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

  test("the Files tab performs zero search derivations while closed and refreshes on reopen", () => {
    const searchSpy = vi.fn((_query: string, _tick: number) => ["src/index.ts"]);

    function Harness({ open, tick }: { open: boolean; tick: number }) {
      return (
        <QuickPickerFixture
          tab={open ? "files" : null}
          onTabChange={vi.fn()}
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
  const onTabChange = vi.fn();
  const onRunTask = vi.fn();
  const taskItems = Array.from({ length: 120 }, (_, index) => ({
    key: `key-${index}`,
    label: `Task ${index}`,
  }));
  render(
    <QuickPickerFixture
      tab="actions"
      onTabChange={onTabChange}
      onSelect={vi.fn()}
      onSavePatch={vi.fn()}
      taskItems={taskItems}
      onRunTask={onRunTask}
    />,
  );
  const input = screen.getByRole("combobox");
  fireEvent.click(await screen.findByRole("option", { name: "Run Task" }));
  await screen.findByText("Task 0");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(onTabChange).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole("option", { name: "Run Task" }));
  expect(screen.queryByText("Task 119")).toBeNull();
  fireEvent.change(input, { target: { value: "119" } });
  await screen.findByText("Task 119");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onRunTask).toHaveBeenCalledExactlyOnceWith("key-119");
  expect(onTabChange).toHaveBeenCalledExactlyOnceWith(null);
});
