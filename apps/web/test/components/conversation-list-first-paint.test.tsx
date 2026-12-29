/** @vitest-environment jsdom */

import "./setup";

import { fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ConversationList,
  type ConversationListProps,
} from "@/components/conversation/conversation-list";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

vi.mock("@/components/spirit-streamdown-markdown", () => ({
  SpiritStreamdownMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("@/components/process-card-collapsible", () => ({
  ProcessCardCollapsible: () => null,
}));
vi.mock("@/components/tool-call/tool-call-collapsible", () => ({
  ToolCallCollapsible: () => null,
}));

const messages: ConversationMessageSnapshot[] = [
  { id: 1, role: "user", content: "Session question", pending: false },
  { id: 2, role: "assistant", content: "Session answer", pending: false },
];
const runtime = {
  readWorkspaceTextFile: vi.fn<ConversationListProps["runtime"]["readWorkspaceTextFile"]>(),
} satisfies Partial<ConversationListProps["runtime"]>;

const listProps = {
  executeChildTools: new Map(),
  pinScrollToTail: vi.fn(),
  subagentViewActive: false,
  sessionId: "session",
  conversationListScopeKey: "main",
  conversationListRemountEpoch: 0,
  conversationPendingAuxState: undefined,
  processGroupManualOpen: {},
  processGroupManualOpenKey: (groupId: string) => groupId,
  onProcessGroupManualOpenChange: vi.fn(),
  shouldPlayProcessSealAnimation: () => false,
  workspaceRoot: "",
  runtime: runtime as unknown as ConversationListProps["runtime"],
  turnContinue: undefined,
  activeSessionReadOnly: false,
  conversationIsBusy: false,
  continueBusy: false,
  rewindDraft: null,
  onRewindDraftChange: vi.fn(),
  messageRewindComposerEnabled: false,
  rewindRichInputRef: { current: null },
  models: [],
  activeModel: { providerId: "test", name: "test-model" },
  onOpenSubagentViewer: undefined,
  onOpenReadFile: undefined,
  onStartMessageRewind: vi.fn(),
  onSubmitMessageRewind: vi.fn(),
  onRewindRemoveLocalFileAttachment: vi.fn(),
  onRewindPickLocalFile: vi.fn(),
  onRewindPaste: vi.fn(),
  onRewindDragOver: vi.fn(),
  onRewindDrop: vi.fn(),
  onForkMessage: vi.fn(),
} satisfies Omit<ConversationListProps, "messages" | "conversationRenderItems">;

function ConversationSurface({ rows = messages }: { rows?: ConversationMessageSnapshot[] }) {
  return (
    <TooltipProvider>
      <ScrollArea>
        <ConversationList
          {...listProps}
          messages={rows}
          conversationRenderItems={rows.map((_, messageIndex) => ({
            kind: "message" as const,
            messageIndex,
          }))}
        />
      </ScrollArea>
    </TooltipProvider>
  );
}

const originalScrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollTo");

beforeEach(() => {
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn(() => 1),
  );
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.getAttribute("data-slot") === "scroll-area-viewport" ? 600 : 80;
  });
  Object.defineProperty(HTMLElement.prototype, "scrollTo", {
    configurable: true,
    value: vi.fn(),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalScrollTo) {
    Object.defineProperty(HTMLElement.prototype, "scrollTo", originalScrollTo);
  } else {
    Reflect.deleteProperty(HTMLElement.prototype, "scrollTo");
  }
});

test("remounting a conversation surface never waits a frame to populate its virtual rows", () => {
  const { rerender } = render(<div>Extensions</div>);

  for (let round = 0; round < 2; round += 1) {
    rerender(
      <StrictMode>
        <ConversationSurface />
      </StrictMode>,
    );
    expect(screen.getByText("Session question")).toBeTruthy();
    expect(screen.getByText("Session answer")).toBeTruthy();
    rerender(<div>Extensions</div>);
    expect(screen.queryByText("Session question")).toBeNull();
    expect(screen.queryByText("Session answer")).toBeNull();
  }
});

test("a trailing summary hosts the toolbar and forks at the last body or tool in its turn", () => {
  const summary: ConversationMessageSnapshot = {
    id: 71,
    role: "assistant",
    content: "",
    aux: { compaction: "Checked files" },
    pending: false,
  };
  const tool: ConversationMessageSnapshot = {
    id: 24,
    role: "assistant",
    content: "",
    tool: { toolName: "read_file", phase: "succeeded", headline: "Read", detailLines: [] },
    pending: false,
  };
  const { container, rerender } = render(<ConversationSurface rows={[...messages, summary]} />);
  const summaryActions = () =>
    within(container.querySelector<HTMLElement>('[data-conversation-message-id="71"]')!);
  const fork = { name: "Fork Thread" };
  expect(screen.getAllByRole("button", fork)).toHaveLength(1);
  fireEvent.click(summaryActions().getByRole("button", fork));
  expect(listProps.onForkMessage).toHaveBeenLastCalledWith(messages[1], 1);
  rerender(<ConversationSurface rows={[...messages, tool, summary]} />);
  fireEvent.click(summaryActions().getByRole("button", fork));
  expect(listProps.onForkMessage).toHaveBeenLastCalledWith(tool, 2);

  const next = { ...messages[0]!, id: 45, content: "Next" };
  rerender(<ConversationSurface rows={[...messages, next, summary]} />);
  expect(summaryActions().queryByRole("button", fork)).toBeNull();
  expect(summaryActions().getByRole("button", { name: "Copy" })).toBeTruthy();
});
