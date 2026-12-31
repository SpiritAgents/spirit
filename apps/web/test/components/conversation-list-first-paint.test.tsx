/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  ConversationList,
  type ConversationListProps,
} from "@/components/conversation/conversation-list";
import { buildConversationRenderItems } from "@/lib/conversation-process-groups";
import { resolveTurnContinuePresentation } from "@/lib/conversation-continue-ui";
import { copyTextToClipboard } from "@/lib/copy-text-to-clipboard";
import i18n from "@/lib/i18n";
import { ScrollArea } from "@spiritagent/ui/scroll-area";
import { TooltipProvider } from "@spiritagent/ui/tooltip";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

vi.mock("@/components/spirit-streamdown-markdown", () => ({
  SpiritStreamdownMarkdown: ({ content }: { content: string }) => <div>{content}</div>,
}));
vi.mock("@/lib/copy-text-to-clipboard", () => ({ copyTextToClipboard: vi.fn(async () => true) }));

const messages: ConversationMessageSnapshot[] = [
  { id: 1, role: "user", content: "Session question", pending: false },
  { id: 2, role: "assistant", content: "Session answer", pending: false },
];
const runtime = {
  readWorkspaceTextFile: vi.fn<ConversationListProps["runtime"]["readWorkspaceTextFile"]>(),
  continueAssistantCompletion:
    vi.fn<ConversationListProps["runtime"]["continueAssistantCompletion"]>(),
} satisfies Partial<ConversationListProps["runtime"]>;

const listProps = {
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

function ConversationSurface({
  rows = messages,
  expanded = false,
}: {
  rows?: ConversationMessageSnapshot[];
  expanded?: boolean;
}) {
  const items = buildConversationRenderItems(rows, "main");
  return (
    <TooltipProvider>
      <ScrollArea>
        <ConversationList
          {...listProps}
          messages={rows}
          conversationRenderItems={items}
          turnContinue={resolveTurnContinuePresentation(rows, items)}
          processGroupManualOpenKey={() => "group"}
          processGroupManualOpen={{ group: expanded }}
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

test("a manual compaction toolbar copies only the summary and forks at the card", async () => {
  const card: ConversationMessageSnapshot = {
    id: 71,
    role: "assistant",
    content: "",
    aux: { compaction: "Checked files", manualCompaction: true },
    pending: false,
    turnOutcome: "completed",
    turnCompletedAt: new Date(2000).toISOString(),
  };
  const { container } = render(<ConversationSurface rows={[...messages, card]} />);
  const actions = within(
    container.querySelector<HTMLElement>('[data-conversation-message-id="71"]')!,
  );
  await act(async () => {
    fireEvent.click(actions.getByRole("button", { name: "Copy" }));
  });
  expect(copyTextToClipboard).toHaveBeenLastCalledWith("Checked files");
  fireEvent.click(actions.getByRole("button", { name: "Fork Thread" }));
  expect(listProps.onForkMessage).toHaveBeenLastCalledWith(card, 2);
});

test("a trailing summary hosts the toolbar and forks at the last body or tool in its turn", async () => {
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
  fireEvent.click(screen.getByRole("button", fork));
  expect(listProps.onForkMessage).toHaveBeenLastCalledWith(tool, 2);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
  });
  expect(copyTextToClipboard).toHaveBeenCalledWith(
    expect.stringMatching(/Session answer.*Read.*Checked files/s),
  );

  const settled = {
    turnCompletedAt: new Date(2000).toISOString(),
    turnOutcome: "stopped" as const,
  };
  const stoppedTool = { ...tool, ...settled };
  const stoppedSummary = { ...summary, ...settled, canContinue: true };
  const rows = [{ ...messages[0]!, startedAtMs: 0 }, stoppedTool, stoppedSummary];
  for (const expanded of [false, true]) {
    rerender(<ConversationSurface rows={rows} expanded={expanded} />);
    expect(screen.getByRole("button", { name: "Copy" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", fork));
    expect(listProps.onForkMessage).toHaveBeenLastCalledWith(stoppedTool, 1);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(runtime.continueAssistantCompletion).toHaveBeenLastCalledWith(stoppedSummary.id);
  }

  const next = { ...messages[0]!, id: 45, content: "Next" };
  rerender(<ConversationSurface rows={[...messages, next, summary]} />);
  expect(summaryActions().queryByRole("button", fork)).toBeNull();
  expect(summaryActions().getByRole("button", { name: "Copy" })).toBeTruthy();
});

test("an open generated image survives end-of-turn folding but not a session switch", async () => {
  const path = "/workspace/preview.png";
  const src = "data:image/png;base64,YWJj";
  const save = vi.fn(async () => true);
  const mediaRuntime = {
    ...listProps.runtime,
    readLocalImagePreviewDataUrl: async () => src,
    saveLocalImageAs: save,
  };
  const image: ConversationMessageSnapshot = {
    id: 2,
    role: "assistant",
    content: "",
    pending: false,
    startedAtMs: 1000,
    tool: {
      toolName: "tool_call",
      phase: "succeeded",
      headline: "Rendered",
      detailLines: [],
      artifact: "image",
      imagePaths: [path],
    },
  };
  const surface = (sessionId: string, completed: boolean) => {
    const rows: ConversationMessageSnapshot[] = [
      { ...messages[0]!, startedAtMs: 0 },
      completed
        ? { ...image, turnOutcome: "completed", turnCompletedAt: new Date(2000).toISOString() }
        : image,
    ];
    return (
      <TooltipProvider>
        <ScrollArea>
          <ConversationList
            {...listProps}
            runtime={mediaRuntime}
            sessionId={sessionId}
            conversationIsBusy={!completed}
            messages={rows}
            conversationRenderItems={buildConversationRenderItems(rows, "main")}
          />
        </ScrollArea>
      </TooltipProvider>
    );
  };
  const { rerender } = render(surface("first", false));
  const thumbnail = await screen.findByRole("button", { name: i18n.t("app.viewLargeImage") });
  fireEvent.click(thumbnail);
  const dialog = screen.getByRole("dialog");
  rerender(surface("first", true));
  expect(thumbnail.isConnected).toBe(false);
  expect(screen.getByRole("dialog")).toBe(dialog);
  expect(dialog.querySelector("img")?.src).toBe(src);
  await act(async () => {
    fireEvent.click(within(dialog).getByRole("button", { name: i18n.t("app.downloadImage") }));
  });
  expect(save).toHaveBeenCalledExactlyOnceWith(path);
  rerender(surface("second", true));
  expect(screen.queryByRole("dialog")).toBeNull();
  rerender(surface("first", true));
  expect(screen.queryByRole("dialog")).toBeNull();
});
