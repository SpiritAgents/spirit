/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import { ProcessCardCollapsible } from "@/components/process-card-collapsible";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import { buildConversationRenderItems } from "@/lib/conversation-process-groups";
import type { ProcessToolCounts } from "@spiritagent/sessions/lib/process-tool-category";
import i18n from "@/lib/i18n";
import type {
  ConversationMessageSnapshot,
  PendingAssistantAux,
  ToolBlockSnapshot,
} from "@spiritagent/api/types";

vi.mock("@/hooks/useAppearance", () => ({
  useAppearance: () => ({ resolvedDark: false }),
}));

beforeEach(async () => {
  await i18n.changeLanguage("en-US");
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

function makeToolCounts(overrides: Partial<ProcessToolCounts> = {}): ProcessToolCounts {
  return {
    explore: 0,
    view: 0,
    create: 0,
    edit: 0,
    delete: 0,
    ask: 0,
    diagnose: 0,
    run: 0,
    delegate: 0,
    other: 0,
    ...overrides,
  };
}

function renderMergedGroup(messages: ConversationMessageSnapshot[]) {
  const view = (
    nextMessages: ConversationMessageSnapshot[],
    pendingAuxState?: PendingAssistantAux,
    title?: string,
  ) => {
    const nextItems = buildConversationRenderItems(nextMessages, "main", {
      pendingAuxKind: pendingAuxState?.kind,
    });
    const nextGroup = nextItems.find((item) => item.kind === "process-group");
    if (!nextGroup || nextGroup.kind !== "process-group") {
      throw new Error("Expected a process-group item on rerender");
    }
    return (
      <TooltipProvider>
        <ProcessCardCollapsible
          groupId={nextGroup.groupId}
          title={title}
          messageIndices={nextGroup.messageIndices}
          elidedMessageIndices={nextGroup.elidedMessageIndices}
          messages={nextMessages}
          toolCounts={nextGroup.toolCounts}
          running={nextGroup.running}
          awaitingModel={nextGroup.awaitingModel}
          pendingAuxState={pendingAuxState}
          failed={nextGroup.failed}
          renderToolBlock={(message) => <p>{message.tool?.headline}</p>}
          readManagedImagePreviewDataUrl={noopPreview}
          readManagedVideoPreviewUrl={noopPreview}
        />
      </TooltipProvider>
    );
  };
  const rendered = render(view(messages));
  return {
    rerender: (
      nextMessages: ConversationMessageSnapshot[],
      pendingAuxState?: PendingAssistantAux,
      title?: string,
    ) => rendered.rerender(view(nextMessages, pendingAuxState, title)),
  };
}

test("expanded function group transitions from a placeholder to live reasoning to a reviewable thought", () => {
  const base = [toolMessage(1, { toolName: "web_search", headline: "Searched docs" })];
  const pending: ConversationMessageSnapshot = {
    id: 2,
    role: "assistant",
    content: "",
    pending: true,
  };
  const { rerender } = renderMergedGroup(base);
  rerender([...base, pending], { kind: "thinking", statusText: "Thinking…" });
  expect(screen.queryByText("Thinking")).toBeNull();
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("Thinking")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Thinking" })).toBeNull();

  const text = "Check the examples next.";
  const streaming = { ...pending, aux: { thinking: text } };
  rerender([...base, streaming], { kind: "thinking", statusText: "Thinking…", detailText: text });
  expect(
    screen.getByText("Thinking").closest("[data-conversation-message-id]")?.textContent,
  ).toContain(text);

  rerender([
    ...base,
    { ...streaming, pending: false },
    toolMessage(3, { toolName: "read_file", phase: "preview", headline: "Reading examples" }),
  ]);
  expect(screen.queryByText("Thinking")).toBeNull();
  const thought = screen.getByRole("button", { name: "Thought", expanded: false });
  expect(
    screen.getByText("Searched docs").compareDocumentPosition(thought) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    thought.compareDocumentPosition(screen.getByText("Reading examples")) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  fireEvent.click(thought);
  expect(screen.getByText(text)).toBeTruthy();
});

test("reasoning after an unfinished provider tool streams until the next preview", () => {
  const messages: ConversationMessageSnapshot[] = [
    toolMessage(1, { toolName: "web_search", phase: "running" }),
    {
      id: 2,
      role: "assistant",
      content: "",
      pending: true,
      aux: { thinking: "Checking results." },
    },
  ];
  const { rerender } = renderMergedGroup(messages);
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("Thinking")).toBeTruthy();
  rerender([...messages, toolMessage(3, { toolName: "lookup", phase: "preview" })]);
  expect(screen.getByRole("button", { name: "Thought", expanded: false })).toBeTruthy();
});

test("merged foreground executes summarize and expand their children together", () => {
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

  const { rerender } = renderMergedGroup(messages);

  expect(screen.getByText("1 Explored, 1 Ran")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByRole("button", { name: "1 Explored, 1 Ran", expanded: true })).toBeTruthy();
  rerender(messages, undefined, "Check project setup");
  expect(screen.getByRole("button", { name: "Check project setup", expanded: true })).toBeTruthy();
  expect(screen.queryByText("1 Explored, 1 Ran")).toBeNull();
  expect(screen.getByText("Read README.md")).toBeTruthy();
  expect(screen.getByText("Ran pnpm test")).toBeTruthy();
});

test("a shell approval leaves the group closed until the user opens it", () => {
  const base = [toolMessage(1, { toolName: "read_file", headline: "Read a.ts" })];
  const shell = (phase: ToolBlockSnapshot["phase"]) =>
    toolMessage(2, { toolName: "shell", toolCallId: "build", phase, headline: "Run build" });
  const { rerender } = renderMergedGroup(base);

  rerender([...base, shell("pending-approval")]);
  fireEvent.click(screen.getByRole("button", { expanded: false }));
  expect(screen.getByText("Run build")).toBeTruthy();

  rerender([...base, shell("succeeded")]);
  expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
  expect(screen.getByText("Run build")).toBeTruthy();
});

test("renders assistant thinking above tool block when a tool message includes reasoning", () => {
  const messages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Inspect config", pending: false },
    {
      ...toolMessage(20, {
        toolName: "read_file",
        toolCallId: "c-20",
        headline: "Read config.ts",
      }),
      aux: { thinking: "Checking configuration keys before editing." },
    },
  ];

  const { container } = render(
    <TooltipProvider>
      <ProcessCardCollapsible
        groupId="group-thinking-tool"
        messageIndices={[1]}
        messages={messages}
        toolCounts={makeToolCounts({ explore: 1 })}
        manualOpen
        renderToolBlock={(message) => <p>{message.tool?.headline}</p>}
        readManagedImagePreviewDataUrl={noopPreview}
        readManagedVideoPreviewUrl={noopPreview}
      />
    </TooltipProvider>,
  );

  const itemWrapper = container.querySelector('[data-conversation-message-id="20"]');
  expect(itemWrapper).not.toBeNull();

  const thinkingToggle = screen.getByRole("button", { name: "Thought" });
  const toolHeadline = screen.getByText("Read config.ts");
  expect(itemWrapper?.contains(thinkingToggle)).toBe(true);
  expect(itemWrapper?.contains(toolHeadline)).toBe(true);
  expect(
    thinkingToggle.compareDocumentPosition(toolHeadline) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();

  fireEvent.click(thinkingToggle);
  expect(screen.getByText("Checking configuration keys before editing.")).toBeTruthy();
});

test("stamps data-conversation-message-id on standalone thinking and tool items for quote links", () => {
  const messages: ConversationMessageSnapshot[] = [
    { id: 1, role: "user", content: "Investigate", pending: false },
    {
      id: 31,
      role: "assistant",
      content: "",
      pending: false,
      aux: { thinking: "First inspect the test runner." },
    },
    toolMessage(32, {
      toolName: "shell",
      toolCallId: "c-32",
      headline: "Ran unit tests",
    }),
  ];

  render(
    <TooltipProvider>
      <ProcessCardCollapsible
        groupId="group-quote-ids"
        messageIndices={[1, 2]}
        messages={messages}
        toolCounts={makeToolCounts({ run: 1 })}
        manualOpen
        renderToolBlock={(message) => <p>{message.tool?.headline}</p>}
        readManagedImagePreviewDataUrl={noopPreview}
        readManagedVideoPreviewUrl={noopPreview}
      />
    </TooltipProvider>,
  );

  const thinkingToggle = screen.getByRole("button", { name: "Thought" });
  fireEvent.click(thinkingToggle);
  const thinkingBody = screen.getByText("First inspect the test runner.");
  expect(
    thinkingBody
      .closest("[data-conversation-message-id]")
      ?.getAttribute("data-conversation-message-id"),
  ).toBe("31");

  const toolHeadline = screen.getByText("Ran unit tests");
  expect(
    toolHeadline
      .closest("[data-conversation-message-id]")
      ?.getAttribute("data-conversation-message-id"),
  ).toBe("32");
});
