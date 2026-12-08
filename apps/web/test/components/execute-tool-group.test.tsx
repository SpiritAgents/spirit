/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { ExecuteChildToolsProvider } from "@/components/tool-call/execute-child-tools-context";
import { ExecuteToolGroup } from "@/components/tool-call/execute-tool-group";
import {
  TOOL_CARD_EXPAND_CHEVRON_CLASS,
  TOOL_CARD_HEADER_BUTTON_CLASS,
  TOOL_CARD_HOVER_REVEAL_CLASS,
} from "@/components/tool-call/tool-call-chrome";
import { ToolCallCollapsible } from "@/components/tool-call/tool-call-collapsible";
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
  await i18n.changeLanguage("en-US");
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

test("Move to Background button matches View Code header chrome and hover-reveal behavior", () => {
  const onMoveToBackground = vi.fn();
  render(
    <TooltipProvider>
      <ExecuteChildToolsProvider value={new Map([["exec-1", [child(1, "read_file", "running")]]])}>
        <ExecuteToolGroup
          tool={executeTool}
          onMoveToBackground={onMoveToBackground}
          moveBackgroundShortcutEligible
          renderChildTool={(tool) => <p>{tool.headline}</p>}
        />
      </ExecuteChildToolsProvider>
    </TooltipProvider>,
  );

  const moveButton = screen.getByRole("button", { name: "Move to Background" });
  const codeButton = screen.getByRole("button", { name: "View Code" });
  const expandTrigger = screen.getByRole("button", { expanded: false });
  const chevron = expandTrigger.querySelector("svg");

  for (const token of [
    ...TOOL_CARD_HEADER_BUTTON_CLASS.split(" "),
    ...TOOL_CARD_HOVER_REVEAL_CLASS.split(" "),
  ]) {
    expect(moveButton.className).toContain(token);
    expect(codeButton.className).toContain(token);
  }
  expect(moveButton.className).toContain("!transition-none");
  expect(codeButton.className).toContain("!transition-none");
  expect(moveButton.className).not.toContain("transition-all");
  expect(codeButton.className).not.toContain("transition-all");
  expect(moveButton.className).not.toContain("!transition-[opacity,transform]");
  expect(codeButton.className).not.toContain("!transition-[opacity,transform]");
  expect(moveButton.className).toContain("size-6");
  expect(codeButton.className).toContain("size-6");

  expect(chevron).toBeTruthy();
  const chevronClass = chevron?.getAttribute("class") ?? "";
  for (const token of TOOL_CARD_EXPAND_CHEVRON_CLASS.split(" ")) {
    expect(chevronClass).toContain(token);
  }
  expect(chevronClass).toContain("transition-transform");
  expect(chevronClass).not.toContain("transition-all");

  fireEvent.click(moveButton);
  expect(onMoveToBackground).toHaveBeenCalledWith("exec-1");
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

const noopMedia = async () => null;
const noopSave = async () => false;

function renderGroupWithRealChildren(children: readonly ToolBlockSnapshot[]) {
  return render(
    <TooltipProvider>
      <ExecuteChildToolsProvider value={new Map([["exec-1", children]])}>
        <ToolCallCollapsible
          tool={executeTool}
          readLocalImagePreviewDataUrl={noopMedia}
          readLocalVideoPreviewUrl={noopMedia}
          readManagedVideoPreviewUrl={noopMedia}
          saveLocalImageAs={noopSave}
        />
      </ExecuteChildToolsProvider>
    </TooltipProvider>,
  );
}

test("inner finish_task never renders a card or counts in execute group stats", () => {
  renderGroupWithRealChildren([
    child(1, "read_file", "succeeded"),
    child(2, "finish_task", "succeeded"),
  ]);

  expect(screen.getByText("1 Explored")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("Read")).toBeTruthy();
  expect(screen.queryByText("finish_task card")).toBeNull();
});

test("an execute whose only inner call is finish_task shows no Code toggle", () => {
  renderGroupWithRealChildren([child(1, "finish_task", "succeeded")]);

  expect(screen.queryByRole("button", { name: "View Code" })).toBeNull();
  expect(screen.queryByText("finish_task card")).toBeNull();
});

test("inner provider-tool cards render label, expand Input/Output, and honor suppressExpand", () => {
  const expandableProviderTool: ToolBlockSnapshot = {
    toolCallId: "exec-1#cm1",
    parentToolCallId: "exec-1",
    toolName: "web_search",
    phase: "succeeded",
    headline: "Called",
    headlineDetail: "Web Search",
    providerToolLabel: "Web Search",
    argsExcerpt: '{"query":"spirit code mode"}',
    outputExcerpt: "1. https://example.invalid/spirit",
    detailLines: [],
  };
  const compactProviderTool: ToolBlockSnapshot = {
    toolCallId: "exec-1#cm2",
    parentToolCallId: "exec-1",
    toolName: "web_search",
    phase: "succeeded",
    headline: "Called",
    headlineDetail: "Compact Search",
    providerToolLabel: "Compact Search",
    suppressExpand: true,
    argsExcerpt: '{"query":"compact"}',
    outputExcerpt: "hidden output",
    detailLines: [],
  };

  renderGroupWithRealChildren([expandableProviderTool, compactProviderTool]);

  expect(screen.getByText("2 Explored")).toBeTruthy();

  // Open the execute group.
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("Web Search")).toBeTruthy();
  expect(screen.getByText("Compact Search")).toBeTruthy();

  // Only the non-suppressed provider tool card renders an expand trigger button.
  const childExpandButtons = screen
    .getAllByRole("button", { expanded: false })
    .filter((button) => button.textContent?.includes("Web Search"));
  expect(childExpandButtons).toHaveLength(1);
  expect(
    screen
      .getAllByRole("button", { expanded: false })
      .some((button) => button.textContent?.includes("Compact Search")),
  ).toBe(false);

  fireEvent.click(childExpandButtons[0]!);
  expect(screen.getByText('{"query":"spirit code mode"}')).toBeTruthy();
  expect(screen.getByText("1. https://example.invalid/spirit")).toBeTruthy();
});

test("inner apply_patch card counts as edit and expands its before/after diff", () => {
  const applyPatchTool: ToolBlockSnapshot = {
    toolCallId: "exec-1#cm1",
    parentToolCallId: "exec-1",
    toolName: "apply_patch",
    phase: "succeeded",
    headline: "Edited",
    headlineDetail: "src/app.ts",
    editLineDelta: { added: 1, removed: 1 },
    argsExcerpt: JSON.stringify({
      operation: {
        type: "update_file",
        path: "src/app.ts",
        diff: "@@ \n-const oldVal = 1;\n+const newVal = 2;\n*** End Patch",
      },
    }),
    fileChangeDiff: {
      path: "src/app.ts",
      before: "const oldVal = 1;",
      after: "const newVal = 2;",
    },
    detailLines: [],
  };

  renderGroupWithRealChildren([applyPatchTool]);

  expect(screen.getByText("1 Edited")).toBeTruthy();

  // Open the execute group, then expand the inner apply_patch card.
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("src/app.ts")).toBeTruthy();

  const patchButton = screen
    .getAllByRole("button", { expanded: false })
    .find((button) => button.textContent?.includes("src/app.ts"));
  expect(patchButton).toBeTruthy();
  expect(patchButton?.textContent).toContain("+1");
  expect(patchButton?.textContent).toContain("-1");
  fireEvent.click(patchButton!);

  expect(screen.getByText("const oldVal = 1;")).toBeTruthy();
  expect(screen.getByText("const newVal = 2;")).toBeTruthy();
});

test("inner create_automation card displays under its own tool name with schedule", () => {
  const createAutomationTool: ToolBlockSnapshot = {
    toolCallId: "exec-1#cm1",
    parentToolCallId: "exec-1",
    toolName: "create_automation",
    phase: "succeeded",
    headline: "Created",
    argsExcerpt: JSON.stringify({
      title: "Morning Digest",
      trigger: { kind: "time", schedule: { kind: "daily", hour: 8, minute: 30 } },
    }),
    detailLines: [],
  };

  renderGroupWithRealChildren([createAutomationTool]);

  expect(screen.getByText("1 Created")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("Created")).toBeTruthy();
  expect(screen.getByText("Morning Digest")).toBeTruthy();
  expect(screen.getByText("Daily 08:30")).toBeTruthy();
});
