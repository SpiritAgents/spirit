/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { ProcessCardCollapsible } from "@/components/process-card-collapsible";
import { TooltipProvider } from "@/components/ui/tooltip";
import { buildConversationRenderItems } from "@/lib/conversation-process-groups";
import i18n from "@/lib/i18n";
import type { ConversationMessageSnapshot, ToolBlockSnapshot } from "@/types";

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

function toolMessage(
  id: number,
  tool: Partial<ToolBlockSnapshot> & { toolName: string },
): ConversationMessageSnapshot {
  return {
    id,
    role: "assistant",
    content: "",
    pending: false,
    tool: {
      phase: "succeeded",
      headline: tool.toolName,
      detailLines: [],
      ...tool,
    },
  };
}

const noopPreview = async () => null;

function renderMergedGroup(
  messages: ConversationMessageSnapshot[],
  onMoveToBackground?: (toolCallId: string) => void,
) {
  const items = buildConversationRenderItems(messages, "main");
  const group = items.find((item) => item.kind === "process-group");
  if (!group || group.kind !== "process-group") {
    throw new Error("Expected a process-group item");
  }
  const view = (nextMessages: ConversationMessageSnapshot[]) => {
    const nextItems = buildConversationRenderItems(nextMessages, "main");
    const nextGroup = nextItems.find((item) => item.kind === "process-group");
    if (!nextGroup || nextGroup.kind !== "process-group") {
      throw new Error("Expected a process-group item on rerender");
    }
    return (
      <TooltipProvider>
        <ProcessCardCollapsible
          groupId={nextGroup.groupId}
          messageIndices={nextGroup.messageIndices}
          elidedMessageIndices={nextGroup.elidedMessageIndices}
          messages={nextMessages}
          toolCounts={nextGroup.toolCounts}
          running={nextGroup.running}
          failed={nextGroup.failed}
          awaitsUser={nextGroup.awaitsUser}
          activeExecuteToolCallId={nextGroup.activeExecuteToolCallId}
          onMoveToBackground={onMoveToBackground}
          renderToolBlock={(message) => <p>{message.tool?.headline}</p>}
          readManagedImagePreviewDataUrl={noopPreview}
          readManagedVideoPreviewUrl={noopPreview}
        />
      </TooltipProvider>
    );
  };
  const rendered = render(view(messages));
  return {
    rerender: (nextMessages: ConversationMessageSnapshot[]) =>
      rendered.rerender(view(nextMessages)),
  };
}

test("merged foreground executes promote the summary to the header without Executed prefix and flatten children", () => {
  const messages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Tour", pending: false },
    toolMessage(2, { toolName: "execute", toolCallId: "exec-1", headline: "Executed" }),
    toolMessage(3, {
      toolName: "read_file",
      toolCallId: "exec-1#cm1",
      parentToolCallId: "exec-1",
      headline: "Read README.md",
    }),
    toolMessage(4, { toolName: "execute", toolCallId: "exec-2", headline: "Executed" }),
    toolMessage(5, {
      toolName: "shell",
      toolCallId: "exec-2#cm1",
      parentToolCallId: "exec-2",
      headline: "Ran pnpm test",
    }),
    { id: 6, role: "assistant", content: "Summary.", pending: false },
  ];

  renderMergedGroup(messages);

  expect(screen.getByText("1 Explored, 1 Ran")).toBeTruthy();
  expect(screen.queryByText(/Executed/)).toBeNull();

  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("Read README.md")).toBeTruthy();
  expect(screen.getByText("Ran pnpm test")).toBeTruthy();
  expect(screen.queryByText("Executed")).toBeNull();
});

test("live merged process group exposes a single Move to Background button bound to the active execute", () => {
  const onMoveToBackground = vi.fn();
  const messages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Work", pending: false },
    toolMessage(2, { toolName: "execute", toolCallId: "exec-1", phase: "succeeded" }),
    toolMessage(3, {
      toolName: "read_file",
      toolCallId: "exec-1#cm1",
      parentToolCallId: "exec-1",
      headline: "Read a.ts",
    }),
    toolMessage(4, { toolName: "execute", toolCallId: "exec-2", phase: "running" }),
    toolMessage(5, {
      toolName: "shell",
      toolCallId: "exec-2#cm1",
      parentToolCallId: "exec-2",
      phase: "running",
      headline: "Running tests",
    }),
  ];

  renderMergedGroup(messages, onMoveToBackground);

  const moveButton = screen.getByRole("button", { name: "Move to Background" });
  fireEvent.click(moveButton);
  expect(onMoveToBackground).toHaveBeenCalledTimes(1);
  expect(onMoveToBackground).toHaveBeenCalledWith("exec-2");
});

test("live merged process group auto-opens for pending approval and closes once answered", () => {
  const base: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Run", pending: false },
    toolMessage(2, { toolName: "execute", toolCallId: "exec-1", phase: "running" }),
    toolMessage(3, {
      toolName: "read_file",
      toolCallId: "exec-1#cm1",
      parentToolCallId: "exec-1",
      headline: "Read a.ts",
    }),
  ];

  const { rerender } = renderMergedGroup(base);
  expect(screen.getByRole("button", { expanded: false })).toBeTruthy();

  rerender([
    ...base,
    toolMessage(4, {
      toolName: "shell",
      toolCallId: "exec-1#cm2",
      parentToolCallId: "exec-1",
      phase: "pending-approval",
      headline: "Run build",
    }),
  ]);
  expect(screen.getByRole("button", { expanded: true })).toBeTruthy();

  rerender([
    ...base,
    toolMessage(4, {
      toolName: "shell",
      toolCallId: "exec-1#cm2",
      parentToolCallId: "exec-1",
      phase: "succeeded",
      headline: "Run build",
    }),
  ]);
  expect(screen.getByRole("button", { expanded: false })).toBeTruthy();
});

test("preview and pending-approval foreground executes do not expose Move to Background until running", () => {
  const onMoveToBackground = vi.fn();
  const base = (phase: ToolBlockSnapshot["phase"]): ConversationMessageSnapshot[] => [
    { id: 1, role: "user", content: "Work", pending: false },
    toolMessage(2, { toolName: "execute", toolCallId: "exec-1", phase }),
    toolMessage(3, {
      toolName: "read_file",
      toolCallId: "exec-1#cm1",
      parentToolCallId: "exec-1",
      headline: "Read a.ts",
    }),
  ];

  const { rerender } = renderMergedGroup(base("preview"), onMoveToBackground);
  expect(screen.queryByRole("button", { name: "Move to Background" })).toBeNull();

  rerender(base("pending-approval"));
  expect(screen.queryByRole("button", { name: "Move to Background" })).toBeNull();

  rerender(base("running"));
  const moveButton = screen.getByRole("button", { name: "Move to Background" });
  fireEvent.click(moveButton);
  expect(onMoveToBackground).toHaveBeenCalledTimes(1);
  expect(onMoveToBackground).toHaveBeenCalledWith("exec-1");
});

test("pending approval arriving during seal-collapse window keeps the process group open", () => {
  vi.useFakeTimers();
  try {
    const messages: ConversationMessageSnapshot[] = [
      { id: 1, role: "user", content: "Run", pending: false },
      toolMessage(2, {
        toolName: "read_file",
        toolCallId: "c1",
        headline: "Read a.ts",
      }),
    ];
    const renderCard = (props: {
      groupId: string;
      playSealAnimation: boolean;
      awaitsUser: boolean;
    }) => (
      <TooltipProvider>
        <ProcessCardCollapsible
          groupId={props.groupId}
          messageIndices={[1]}
          messages={messages}
          toolCounts={{
            explore: 1,
            edit: 0,
            run: 0,
            web: 0,
            memory: 0,
            other: 0,
          }}
          playSealAnimation={props.playSealAnimation}
          awaitsUser={props.awaitsUser}
          renderToolBlock={(message) => <p>{message.tool?.headline}</p>}
          readManagedImagePreviewDataUrl={noopPreview}
          readManagedVideoPreviewUrl={noopPreview}
        />
      </TooltipProvider>
    );

    const view = render(renderCard({ groupId: "g1", playSealAnimation: true, awaitsUser: false }));
    expect(screen.getByRole("button", { expanded: true })).toBeTruthy();

    // Approval arrives before the 32ms seal-collapse timer fires.
    view.rerender(renderCard({ groupId: "g1", playSealAnimation: true, awaitsUser: true }));
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(screen.getByRole("button", { expanded: true })).toBeTruthy();

    // Collapses once the approval is answered.
    view.rerender(renderCard({ groupId: "g1", playSealAnimation: true, awaitsUser: false }));
    expect(screen.getByRole("button", { expanded: false })).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

test("changing groupId resets approval auto-open state to the new group's awaitsUser", () => {
  const messages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Run", pending: false },
    toolMessage(2, {
      toolName: "shell",
      toolCallId: "c1",
      phase: "pending-approval",
      headline: "Run build",
    }),
  ];
  const renderCard = (groupId: string, awaitsUser: boolean) => (
    <TooltipProvider>
      <ProcessCardCollapsible
        groupId={groupId}
        messageIndices={[1]}
        messages={messages}
        toolCounts={{
          explore: 0,
          edit: 0,
          run: 1,
          web: 0,
          memory: 0,
          other: 0,
        }}
        awaitsUser={awaitsUser}
        renderToolBlock={(message) => <p>{message.tool?.headline}</p>}
        readManagedImagePreviewDataUrl={noopPreview}
        readManagedVideoPreviewUrl={noopPreview}
      />
    </TooltipProvider>
  );

  const view = render(renderCard("group-a", true));
  expect(screen.getByRole("button", { expanded: true })).toBeTruthy();

  // User collapses group-a while awaitsUser is still true.
  fireEvent.click(screen.getByRole("button", { expanded: true }));
  expect(screen.getByRole("button", { expanded: false })).toBeTruthy();

  // Switching to group-b with awaitsUser=true must auto-open group-b.
  view.rerender(renderCard("group-b", true));
  expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
});

test("process group summaries use locale-native separators, summaryWithMore templates, and CJK interpolation spacing", async () => {
  const messages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Run many tools", pending: false },
    toolMessage(2, { toolName: "read_file", toolCallId: "t1", headline: "Read a" }),
    toolMessage(3, { toolName: "grep", toolCallId: "t2", headline: "Search b" }),
    toolMessage(4, { toolName: "shell", toolCallId: "t3", headline: "Run c" }),
    toolMessage(5, { toolName: "create_file", toolCallId: "t4", headline: "Create d" }),
    toolMessage(6, { toolName: "edit_file", toolCallId: "t5", headline: "Edit e" }),
    { id: 7, role: "assistant", content: "Done.", pending: false },
  ];

  await i18n.changeLanguage("zh-Hans-CN");
  const zhView = renderMergedGroup(messages);
  expect(screen.getByText("2 次探索、1 次运行、1 次创建等")).toBeTruthy();

  await act(async () => {
    await i18n.changeLanguage("ja");
  });
  zhView.rerender(messages);
  expect(screen.getByText("2 件探索、1 回実行、1 件作成など")).toBeTruthy();

  await act(async () => {
    await i18n.changeLanguage("de");
  });
  zhView.rerender(messages);
  expect(screen.getByText("2 Erkundet, 1 Ausgeführt, 1 Erstellt und mehr")).toBeTruthy();

  await act(async () => {
    await i18n.changeLanguage("en-US");
  });
  zhView.rerender(messages);
  expect(screen.getByText("2 Explored, 1 Ran, 1 Created, and more")).toBeTruthy();
});
