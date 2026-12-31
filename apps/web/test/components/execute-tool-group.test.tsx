/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { ProcessCardCollapsible } from "@/components/process-card-collapsible";
import { buildProcessItems } from "@spiritagent/sessions/lib/process-groups";
import { ToolCallCollapsible } from "@/components/tool-call/tool-call-collapsible";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import {
  executeToolHasExpandableOutput,
  isElidedForegroundExecuteMessage,
} from "@spiritagent/sessions/lib/execute-tool-group";
import i18n from "@/lib/i18n";
import { formatToolCallSummaryPlainText, toolHasExpandableContent } from "@/lib/tool-call-display";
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

function renderTool(tool: ToolBlockSnapshot) {
  return (
    <ToolCallCollapsible
      tool={tool}
      readLocalImagePreviewDataUrl={noopMedia}
      readLocalVideoPreviewUrl={noopMedia}
      readManagedVideoPreviewUrl={noopMedia}
      saveLocalImageAs={noopSave}
    />
  );
}

function renderGroup(children: readonly ToolBlockSnapshot[]) {
  const messageIds = new Map<string, number>();
  const view = (items: readonly ToolBlockSnapshot[]) => {
    const messages: ConversationMessageSnapshot[] = [backgroundExecute("running"), ...items].map(
      (tool) => {
        if (!tool.toolCallId) throw new Error("Expected a tool call ID");
        const id = messageIds.get(tool.toolCallId) ?? messageIds.size;
        messageIds.set(tool.toolCallId, id);
        return { id, role: "assistant", content: "", pending: false, tool };
      },
    );
    const [group] = buildProcessItems(messages, "thread");
    if (group?.kind !== "process-group") throw new Error("Expected a process group");
    return (
      <TooltipProvider>
        <ProcessCardCollapsible
          {...group}
          messages={messages}
          readManagedImagePreviewDataUrl={noopMedia}
          readManagedVideoPreviewUrl={noopMedia}
          renderToolBlock={(message) => renderTool(message.tool!)}
        />
      </TooltipProvider>
    );
  };
  const result = render(view(children));
  return { rerender: (items: readonly ToolBlockSnapshot[]) => result.rerender(view(items)) };
}

test("an execute without inner calls never displays raw script code and expands only when output exists", () => {
  const { rerender } = render(<TooltipProvider>{renderTool(executeTool)}</TooltipProvider>);

  expect(screen.queryByRole("button", { name: "View Code" })).toBeNull();
  expect(screen.queryByText(CODE)).toBeNull();
  expect(screen.queryByRole("button", { expanded: false })).toBeNull();

  const withOutput: ToolBlockSnapshot = {
    ...executeTool,
    phase: "succeeded",
    outputExcerpt: "computed 42",
  };
  rerender(<TooltipProvider>{renderTool(withOutput)}</TooltipProvider>);

  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("computed 42")).toBeTruthy();
  expect(screen.queryByText(CODE)).toBeNull();
});

test("expands an aggregate summary into the individual tool calls", () => {
  renderGroup([child(1, "read_file", "succeeded"), child(2, "edit_file", "succeeded")]);

  expect(screen.getByText("1 Explored, 1 Edited")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText(i18n.t("tool.execute", { context: "running" }))).toBeTruthy();
  expect(screen.getByText("Read")).toBeTruthy();
  expect(screen.queryByText(CODE)).toBeNull();
});

test("inserting a late background child keeps the following tool's output expanded", () => {
  const following = {
    ...executeTool,
    toolCallId: "exec-2",
    phase: "succeeded" as const,
    outputExcerpt: "following output",
  };
  const lateChild = {
    ...child(1, "web_search", "succeeded"),
    headlineDetail: "late search",
    outputExcerpt: "late output",
  };
  const { rerender } = renderGroup([following]);
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  fireEvent.click(screen.getByRole("button", { name: formatToolCallSummaryPlainText(following) }));
  expect(screen.getByText(following.outputExcerpt)).toBeTruthy();

  rerender([lateChild, following]);

  expect(screen.getByText(following.outputExcerpt)).toBeTruthy();
  expect(screen.getByRole("button", { name: /late search/, expanded: false })).toBeTruthy();
  expect(screen.queryByText(lateChild.outputExcerpt)).toBeNull();
});

test("a background question respects a manual collapse across the answer and next question", () => {
  const read = child(1, "read_file", "succeeded");
  const question = child(2, "ask_questions", "pending-approval");
  const { rerender } = renderGroup([read, question]);
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  fireEvent.click(screen.getByRole("button", { expanded: true }));

  const answered = child(2, "ask_questions", "succeeded");
  rerender([read, answered]);
  expect(screen.getByRole("button", { expanded: false })).toBeTruthy();
  rerender([read, answered, child(3, "ask_questions", "pending-approval")]);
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

function backgroundExecute(status: "running" | "failed"): ToolBlockSnapshot {
  return {
    ...executeTool,
    phase: "succeeded",
    backgroundTask: {
      version: 1,
      id: "bg-1",
      runtimeId: "rt-1",
      toolCallId: "exec-1",
      kind: "execute",
      status,
      ...(status === "failed" ? { endedAtUnixMs: 2 } : {}),
      input: CODE,
      argumentsJson: "{}",
      owner: { id: "owner-1", pid: 1 },
      ownerSessionId: "session-1",
      background: true,
      outputPath: "",
      startedAtUnixMs: 1,
      updatedAtUnixMs: 2,
      elapsedMs: 1,
    },
  };
}

test("a failed background execute keeps its failure on the individual card and in copied text", () => {
  const failed: ToolBlockSnapshot = {
    ...backgroundExecute("failed"),
    backgroundTaskOutput: { text: "saved output", truncated: false },
  };
  const succeeded: ToolBlockSnapshot = {
    ...executeTool,
    toolCallId: "exec-2",
    phase: "succeeded",
    outputExcerpt: "done",
  };
  render(
    <TooltipProvider>
      {[failed, succeeded].map((tool) => (
        <ToolCallCollapsible
          key={tool.toolCallId}
          tool={tool}
          readLocalImagePreviewDataUrl={noopMedia}
          readLocalVideoPreviewUrl={noopMedia}
          readManagedVideoPreviewUrl={noopMedia}
          saveLocalImageAs={noopSave}
        />
      ))}
    </TooltipProvider>,
  );
  const failure = i18n.t("settings.failed");
  const copied = formatToolCallSummaryPlainText(failed);
  expect(copied).toContain(failure);
  const button = screen.getByRole("button", { name: copied });
  fireEvent.click(button);
  expect(screen.getByText("saved output")).toBeTruthy();
  expect(formatToolCallSummaryPlainText(succeeded)).not.toContain(failure);
  expect(failed.phase).toBe("succeeded");
});

test("inner todo_write never renders a card or counts in execute group stats", () => {
  renderGroup([child(1, "read_file", "succeeded"), child(2, "todo_write", "succeeded")]);

  expect(screen.getByText("1 Explored")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("Read")).toBeTruthy();
  expect(screen.queryByText("todo_write card")).toBeNull();
});

test("expanding subagent output and opening its viewer are separate actions", () => {
  const subagent = {
    ...child(1, "subagent", "succeeded"),
    headlineDetail: "Audit renderer",
    outputExcerpt: "Found two issues",
  };
  const openViewer = vi.fn();
  render(
    <TooltipProvider>
      <ToolCallCollapsible
        tool={subagent}
        readLocalImagePreviewDataUrl={noopMedia}
        readLocalVideoPreviewUrl={noopMedia}
        readManagedVideoPreviewUrl={noopMedia}
        saveLocalImageAs={noopSave}
        onOpenSubagentViewer={openViewer}
      />
    </TooltipProvider>,
  );

  fireEvent.click(screen.getByRole("button", { name: /\S/, expanded: false }));
  screen.getByRole("button", { name: i18n.t("tool.collapseDetails"), expanded: true });
  screen.getByText(subagent.outputExcerpt);
  expect(openViewer).not.toHaveBeenCalled();

  fireEvent.click(
    screen.getByRole("button", { name: (name) => name.includes(subagent.headlineDetail) }),
  );
  expect(openViewer).toHaveBeenCalledExactlyOnceWith(subagent.toolCallId);
});

test("inner provider-tool cards render localized headlines, expand Input/Output, and honor suppressExpand", () => {
  const searchHeadlines = {
    "en-US": { default: "Search", running: "Searching", succeeded: "Searched" },
  };
  const expandableProviderTool: ToolBlockSnapshot = {
    toolCallId: "exec-1#cm1",
    parentToolCallId: "exec-1",
    toolName: "web_search",
    phase: "succeeded",
    headline: "Searched",
    headlineDetail: "spirit code mode",
    toolCardHeadlines: searchHeadlines,
    argsExcerpt: '{"query":"spirit code mode"}',
    outputExcerpt: "1. https://example.invalid/spirit",
    detailLines: [],
  };
  const compactProviderTool: ToolBlockSnapshot = {
    toolCallId: "exec-1#cm2",
    parentToolCallId: "exec-1",
    toolName: "web_search",
    phase: "succeeded",
    headline: "Searched",
    headlineDetail: "compact query",
    toolCardHeadlines: searchHeadlines,
    suppressExpand: true,
    argsExcerpt: '{"query":"compact"}',
    outputExcerpt: "hidden output",
    detailLines: [],
  };

  renderGroup([expandableProviderTool, compactProviderTool]);

  expect(screen.getByText("2 Explored")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("spirit code mode")).toBeTruthy();
  expect(screen.getByText("compact query")).toBeTruthy();

  const childExpandButtons = screen
    .getAllByRole("button", { expanded: false })
    .filter((button) => button.textContent?.includes("spirit code mode"));
  expect(childExpandButtons).toHaveLength(1);
  expect(
    screen
      .getAllByRole("button", { expanded: false })
      .some((button) => button.textContent?.includes("compact query")),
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
    <TooltipProvider>{renderTool(backgroundExcerptOnly)}</TooltipProvider>,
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

  rerender(<TooltipProvider>{renderTool(backgroundWithSavedOutput)}</TooltipProvider>);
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
