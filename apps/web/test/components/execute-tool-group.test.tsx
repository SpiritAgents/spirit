/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { MinimalToolCallCard } from "@/components/minimal-tool-call-card";
import { ExecuteChildToolsProvider } from "@/components/tool-call/execute-child-tools-context";
import { ExecuteToolGroup } from "@/components/tool-call/execute-tool-group";
import { ToolCallCollapsible } from "@/components/tool-call/tool-call-collapsible";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import {
  executeToolHasExpandableOutput,
  isElidedForegroundExecuteMessage,
} from "@/lib/execute-tool-group";
import i18n from "@/lib/i18n";
import { toolHasExpandableContent } from "@/lib/tool-call-display";
import type { ConversationMessageSnapshot, ToolBlockSnapshot } from "@spiritagent/api/types";

vi.mock("@/components/shell-tool-xterm-output", () => ({
  ShellToolXtermOutput: ({ text }: { text: string }) => <pre>{text}</pre>,
}));

vi.mock("@/components/shell-tool-command-highlight", () => ({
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

test("an execute without inner calls never displays raw script code and expands only when output exists", () => {
  const { rerender } = render(
    <TooltipProvider>
      <ExecuteChildToolsProvider value={new Map([["exec-1", []]])}>
        <ExecuteToolGroup tool={executeTool} renderChildTool={(tool) => <p>{tool.headline}</p>} />
      </ExecuteChildToolsProvider>
    </TooltipProvider>,
  );

  expect(screen.queryByRole("button", { name: "View Code" })).toBeNull();
  expect(screen.queryByText(CODE)).toBeNull();
  expect(screen.queryByRole("button", { expanded: false })).toBeNull();

  const withOutput: ToolBlockSnapshot = {
    ...executeTool,
    phase: "succeeded",
    outputExcerpt: "computed 42",
  };
  rerender(
    <TooltipProvider>
      <ExecuteChildToolsProvider value={new Map([["exec-1", []]])}>
        <ExecuteToolGroup tool={withOutput} renderChildTool={(tool) => <p>{tool.headline}</p>} />
      </ExecuteChildToolsProvider>
    </TooltipProvider>,
  );

  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("computed 42")).toBeTruthy();
  expect(screen.queryByText(CODE)).toBeNull();
});

test("inner calls promote the summary directly to the header without Executed prefix or Code toggle", () => {
  renderGroup([child(1, "read_file", "succeeded"), child(2, "edit_file", "succeeded")]);

  expect(screen.getByText("1 Explored, 1 Edited")).toBeTruthy();
  expect(screen.queryByText(/Executing|Executed/)).toBeNull();
  expect(screen.queryByRole("button", { name: "View Code" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("read_file card")).toBeTruthy();
  expect(screen.queryByText(CODE)).toBeNull();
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

test("execute expandability predicates match ExecuteToolExpandedBody across detailLines and backgroundTask", () => {
  const foregroundDetailOnly: ToolBlockSnapshot = {
    toolCallId: "exec-detail",
    toolName: "execute",
    phase: "succeeded",
    headline: "Executed",
    detailLines: ["ignored detail line"],
  };
  const foregroundMessage: ConversationMessageSnapshot = {
    id: 1,
    role: "assistant",
    content: "",
    pending: false,
    tool: foregroundDetailOnly,
  };
  expect(executeToolHasExpandableOutput(foregroundDetailOnly)).toBe(false);
  expect(toolHasExpandableContent(foregroundDetailOnly)).toBe(false);
  expect(isElidedForegroundExecuteMessage(foregroundMessage, new Set())).toBe(true);

  const backgroundExcerptOnly: ToolBlockSnapshot = {
    toolCallId: "exec-bg-excerpt",
    toolName: "execute",
    phase: "succeeded",
    headline: "Executed",
    detailLines: [],
    outputExcerpt: "ignored when backgroundTask is present",
    backgroundTask: {
      version: 1,
      id: "bg-1",
      runtimeId: "rt-1",
      toolCallId: "exec-bg-excerpt",
      kind: "execute",
      status: "completed",
      input: "return 1;",
      argumentsJson: "{}",
      owner: { id: "owner-1", pid: 1 },
      ownerSessionId: "session-1",
      background: true,
      outputPath: "",
      startedAtUnixMs: 1,
      updatedAtUnixMs: 2,
      endedAtUnixMs: 2,
      elapsedMs: 1,
    },
  };
  expect(executeToolHasExpandableOutput(backgroundExcerptOnly)).toBe(false);
  expect(toolHasExpandableContent(backgroundExcerptOnly)).toBe(false);

  const { rerender } = render(
    <TooltipProvider>
      <ExecuteChildToolsProvider value={new Map([["exec-bg-excerpt", []]])}>
        <ExecuteToolGroup
          tool={backgroundExcerptOnly}
          renderChildTool={(tool) => <p>{tool.headline}</p>}
        />
      </ExecuteChildToolsProvider>
    </TooltipProvider>,
  );
  expect(screen.queryByRole("button", { expanded: false })).toBeNull();

  const backgroundWithSavedOutput: ToolBlockSnapshot = {
    ...backgroundExcerptOnly,
    backgroundTask: {
      ...backgroundExcerptOnly.backgroundTask!,
      outputPath: "/tmp/bg-1.log",
    },
    backgroundTaskOutput: { text: "saved output", truncated: false },
  };
  expect(executeToolHasExpandableOutput(backgroundWithSavedOutput)).toBe(true);
  expect(toolHasExpandableContent(backgroundWithSavedOutput)).toBe(true);
  expect(
    executeToolHasExpandableOutput({
      ...backgroundExcerptOnly,
      backgroundTaskOutput: { text: "inline snapshot output", truncated: false },
    }),
  ).toBe(true);

  rerender(
    <TooltipProvider>
      <ExecuteChildToolsProvider value={new Map([["exec-bg-excerpt", []]])}>
        <ExecuteToolGroup
          tool={backgroundWithSavedOutput}
          renderChildTool={(tool) => <p>{tool.headline}</p>}
        />
      </ExecuteChildToolsProvider>
    </TooltipProvider>,
  );
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("saved output")).toBeTruthy();

  const notificationWithError: ToolBlockSnapshot = {
    ...backgroundExcerptOnly,
    taskNotification: {
      eventId: "bg-1:completed",
      origin: "background-task",
      restored: false,
      outputError: "ENOENT",
    },
  };
  expect(executeToolHasExpandableOutput(notificationWithError)).toBe(true);
  expect(toolHasExpandableContent(notificationWithError)).toBe(true);
});

test("caps execute output ScrollArea viewport height and overscroll when no child tools exist", () => {
  const executeWithOutput: ToolBlockSnapshot = {
    ...executeTool,
    phase: "succeeded",
    outputExcerpt: "final script stdout",
  };
  const { container } = render(
    <TooltipProvider>
      <ExecuteChildToolsProvider value={new Map()}>
        <ExecuteToolGroup
          tool={executeWithOutput}
          renderChildTool={(tool) => <p>{tool.headline}</p>}
        />
      </ExecuteChildToolsProvider>
    </TooltipProvider>,
  );

  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("final script stdout")).toBeTruthy();
  const scrollAreaRoot = container.querySelector('[data-slot="scroll-area"]');
  expect(scrollAreaRoot?.className).toContain("[&>[data-radix-scroll-area-viewport]]:max-h-96");
  expect(scrollAreaRoot?.className).toContain(
    "[&>[data-radix-scroll-area-viewport]]:overscroll-contain",
  );
});

test("localizes provider waiting message and tool detail expand/collapse aria-labels", async () => {
  await i18n.changeLanguage("zh-Hans-CN");
  try {
    const runningProviderTool: ToolBlockSnapshot = {
      toolCallId: "prov-1",
      toolName: "web_search",
      phase: "running",
      headline: "Searching web",
      providerToolLabel: "Web Search",
      argsExcerpt: '{"query":"spirit"}',
      detailLines: [],
    };
    const subagentTool: ToolBlockSnapshot = {
      toolCallId: "sub-1",
      toolName: "subagent",
      phase: "succeeded",
      headline: "Subagent",
      outputExcerpt: "done",
      detailLines: [],
    };

    render(
      <TooltipProvider>
        <MinimalToolCallCard tool={runningProviderTool} />
        <MinimalToolCallCard tool={subagentTool} onOpenSubagentViewer={() => {}} />
      </TooltipProvider>,
    );

    const providerTrigger = screen
      .getAllByRole("button", { expanded: false })
      .find((btn) => btn.textContent?.includes("Web Search"));
    fireEvent.click(providerTrigger!);
    expect(screen.getByText("等待输出…")).toBeTruthy();

    const expandBtn = screen.getByRole("button", { name: "展开工具详情" });
    fireEvent.click(expandBtn);
    expect(screen.getByRole("button", { name: "收起工具详情" })).toBeTruthy();
  } finally {
    await i18n.changeLanguage("en-US");
  }
});
