/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { ExecuteChildToolsProvider } from "@/components/tool-call/execute-child-tools-context";
import { ExecuteToolGroup } from "@/components/tool-call/execute-tool-group";
import { TooltipProvider } from "@/components/ui/tooltip";
import i18n from "@/lib/i18n";
import type { ToolBlockSnapshot } from "@/types";

vi.mock("@/components/shell-tool-xterm-output", () => ({
  ShellToolXtermOutput: ({ text }: { text: string }) => <pre>{text}</pre>,
}));

vi.mock("@/components/shell-tool-command-highlight", () => ({
  ExecuteToolCodeHighlight: ({ code }: { code: string }) => <pre>{code}</pre>,
  ShellToolCommandHighlight: ({ command }: { command: string }) => <span>{command}</span>,
  JsonToolArgumentsHighlight: ({ argumentsJson }: { argumentsJson: string }) => (
    <pre>{argumentsJson}</pre>
  ),
}));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const CODE = 'await tools.read_file({ path: "a.ts" });';

const executeTool: ToolBlockSnapshot = {
  toolCallId: "exec-1",
  toolName: "execute",
  phase: "running",
  headline: "Executing",
  detailLines: [],
  argsExcerpt: JSON.stringify({ name: "execute", code: CODE }),
};

function child(
  index: number,
  toolName: string,
  phase: ToolBlockSnapshot["phase"],
): ToolBlockSnapshot {
  return {
    toolCallId: `exec-1#cm${index}`,
    parentToolCallId: "exec-1",
    toolName,
    phase,
    headline: `${toolName} card`,
    detailLines: [],
  };
}

function renderGroup(children: readonly ToolBlockSnapshot[]) {
  const view = (items: readonly ToolBlockSnapshot[]) => (
    <TooltipProvider>
      <ExecuteChildToolsProvider value={new Map([["exec-1", items]])}>
        <ExecuteToolGroup tool={executeTool} renderChildTool={(tool) => <p>{tool.headline}</p>} />
      </ExecuteChildToolsProvider>
    </TooltipProvider>
  );
  const result = render(view(children));
  return { rerender: (items: readonly ToolBlockSnapshot[]) => result.rerender(view(items)) };
}

test("an execute without inner calls shows its script directly and offers no Code toggle", () => {
  renderGroup([]);

  expect(screen.queryByRole("button", { name: "View Code" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getAllByText(CODE).some((element) => element.tagName === "PRE")).toBe(true);
});

test("inner calls summarize the header and the Code toggle swaps tool cards for the script", () => {
  renderGroup([child(1, "read_file", "succeeded"), child(2, "edit_file", "succeeded")]);

  expect(screen.getByText("1 Explored, 1 Edited")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("read_file card")).toBeTruthy();
  expect(screen.queryByText(CODE)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "View Code" }));
  expect(screen.getByText(CODE)).toBeTruthy();
  expect(screen.queryByText("read_file card")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Back to Tool Calls" }));
  expect(screen.getByText("read_file card")).toBeTruthy();
});

test("an inner call waiting on the user opens the group and closes it once answered", () => {
  const { rerender } = renderGroup([child(1, "read_file", "succeeded")]);
  expect(screen.getByRole("button", { expanded: false })).toBeTruthy();

  rerender([child(1, "read_file", "succeeded"), child(2, "ask_questions", "pending-approval")]);
  expect(screen.getByRole("button", { expanded: true })).toBeTruthy();

  rerender([child(1, "read_file", "succeeded"), child(2, "ask_questions", "succeeded")]);
  expect(screen.getByRole("button", { expanded: false })).toBeTruthy();
});

test("a group the user opened stays open after an inner approval resolves", () => {
  const { rerender } = renderGroup([child(1, "shell", "running")]);
  fireEvent.click(screen.getByRole("button", { expanded: false }));

  rerender([child(1, "shell", "pending-approval")]);
  rerender([child(1, "shell", "succeeded")]);

  expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
});
