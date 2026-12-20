/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { RichSegment } from "@spiritagent/ui/composer";
import { RovingFocusGroup } from "@spiritagent/ui/roving-focus-group";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

import { ComposerDock } from "@/components/conversation/composer-dock";
import { SessionListRow } from "@/components/thread-sidebar/session-list-row";
import { WorkspaceToolsFloatingComposer } from "@/components/workspace-tools-floating-composer";
import {
  ConversationSplitProvider,
  useConversationSplit,
} from "@/contexts/conversation-split-context";
import type { FocusedPaneComposerBinding } from "@/contexts/focused-pane-composer-context";
import type { DesktopRuntime } from "@/hooks/useDesktopRuntime";
import { useComposerDockFixture } from "./composer-dock-fixture";
import { UiTestProviders } from "./ui-test-providers";

const source = {
  sessionId: "source",
  displayName: "Notes",
  transcriptPath: "/notes/transcript.jsonl",
};
const runtime = {
  hostKind: "web",
  approvalGuidance: "",
  questionDrafts: {},
  sessions: [source],
  pickerModels: [],
  pickerProviders: [],
  settings: { activeModel: { providerId: "test", name: "model" } },
} as unknown as DesktopRuntime;

function Sidebar({ rows }: { rows: (typeof source)[] }) {
  const split = useConversationSplit();
  return (
    <RovingFocusGroup>
      {rows.map((row) => (
        <SessionListRow
          key={row.sessionId}
          {...row}
          selected={false}
          nested={false}
          onSelectSession={() => {}}
        />
      ))}
      <button onDragEnter={() => split.setPaneDropTarget({ paneId: "left", zone: "above" })}>
        {split.paneDropTarget?.zone ?? "No split"}
      </button>
    </RovingFocusGroup>
  );
}

function Pane({
  id,
  floating = false,
  visible = true,
  overrides,
  readOnly = false,
  onFocus,
}: {
  id: string;
  floating?: boolean;
  visible?: boolean;
  overrides?: Parameters<typeof useComposerDockFixture>[0];
  readOnly?: boolean;
  onFocus?: () => void;
}) {
  const [segments, setSegments] = useState<RichSegment[]>([{ kind: "text", value: "abcdef" }]);
  const dock = useComposerDockFixture({
    paneSessionId: id,
    composerSegments: segments,
    onComposerSegmentsChange: setSegments,
    composerPlaceholder: id,
    ...overrides,
  });
  return (
    <section data-testid={id}>
      {floating ? (
        <WorkspaceToolsFloatingComposer
          visible={visible}
          useTranslucency={false}
          bindingOverride={{
            paneId: id,
            sessionId: id,
            snapshot: null,
            baseSnapshot: null,
            runtime,
            workspaceTools: {} as FocusedPaneComposerBinding["workspaceTools"],
            activeSessionReadOnly: readOnly,
            composerDock: dock,
          }}
        />
      ) : (
        <ComposerDock
          {...dock}
          snapshot={null}
          runtime={runtime}
          activeSessionReadOnly={readOnly}
          isEmptySession={false}
          continueBusy={false}
          useTranslucency={false}
          onPaneFocus={onFocus}
        />
      )}
      <output>{JSON.stringify(segments)}</output>
    </section>
  );
}

function panes(children: React.ReactNode, rows = [source]) {
  return (
    <TooltipProvider>
      <UiTestProviders>
        <ConversationSplitProvider snapshot={null} runtime={runtime}>
          <Sidebar rows={rows} />
          {children}
        </ConversationSplitProvider>
      </UiTestProviders>
    </TooltipProvider>
  );
}

function renderPanes(children: React.ReactNode) {
  return render(panes(children));
}

function dragTransfer() {
  const types: string[] = [];
  return { types, setData: (type: string) => types.push(type), dropEffect: "none" };
}

async function placeCaret(id: string, offset: number) {
  const editor = screen.getByRole("textbox", { name: id });
  await act(async () => {
    editor.focus();
    window.getSelection()!.collapse(editor.querySelector("p span")!.firstChild!, offset);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

function surface(id: string) {
  return screen
    .getByTestId(id)
    .querySelector<HTMLElement>('[data-spirit-surface="composer-surface"]')!;
}

function draft(id: string) {
  return JSON.parse(screen.getByTestId(id).querySelector("output")!.textContent!);
}

const originalRect = Range.prototype.getBoundingClientRect;
beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect();
});
afterEach(() => {
  Range.prototype.getBoundingClientRect = originalRect;
});

test("dropping a sidebar thread uses the destination editor's last caret and clears the split target", async () => {
  const focus = vi.fn();
  renderPanes(
    <>
      <Pane id="left" />
      <Pane id="right" onFocus={focus} />
    </>,
  );
  await act(async () => {});
  await placeCaret("right", 2);
  await placeCaret("left", 4);
  const row = screen.getByRole("button", { name: "Notes" });
  const dataTransfer = dragTransfer();
  await act(async () => {
    row.focus();
    window.getSelection()!.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
  });
  fireEvent.dragStart(row, { dataTransfer });
  const zone = screen.getByText("No split");
  fireEvent.dragEnter(zone);
  expect(zone.textContent).toBe("above");
  expect(fireEvent.dragOver(surface("right"), { dataTransfer })).toBe(false);
  expect(dataTransfer.dropEffect).toBe("copy");
  expect(zone.textContent).toBe("No split");
  fireEvent.dragLeave(surface("right"), { relatedTarget: zone });
  fireEvent.dragEnter(zone);
  expect(zone.textContent).toBe("above");
  await act(async () => {
    fireEvent.drop(surface("right"), { dataTransfer });
  });
  expect(draft("right")).toEqual([
    { kind: "text", value: "ab" },
    {
      kind: "sessionReference",
      title: "Notes",
      path: source.transcriptPath,
      sessionId: source.sessionId,
    },
    { kind: "text", value: "cdef" },
  ]);
  expect(draft("left")).toEqual([{ kind: "text", value: "abcdef" }]);
  expect(focus).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "right" }));
  expect(zone.textContent).toBe("No split");
});

test("a collapsed fullscreen input opens for a sidebar drag and accepts the reference", async () => {
  renderPanes(<Pane id="full" floating />);
  await act(async () => {});
  const row = screen.getByRole("button", { name: "Notes" });
  const dataTransfer = dragTransfer();
  fireEvent.pointerDown(row);
  expect(screen.getByRole("button", { name: "Expand Composer" })).toBeDefined();
  fireEvent.dragStart(row, { dataTransfer });
  expect(screen.queryByRole("button", { name: "Expand Composer" })).toBeNull();
  fireEvent.dragEnd(row);
  expect(screen.getByRole("button", { name: "Expand Composer" })).toBeDefined();
  fireEvent.dragStart(row, { dataTransfer });
  await act(async () => {
    fireEvent.drop(surface("full"), { dataTransfer });
  });
  expect(draft("full")[1]).toMatchObject({ kind: "sessionReference", sessionId: source.sessionId });
  expect(screen.queryByRole("button", { name: "Expand Composer" })).toBeNull();
});

test("read-only and source panes leave the drag available for splitting", async () => {
  renderPanes(
    <>
      <Pane id="source" />
      <Pane id="locked" readOnly />
    </>,
  );
  await act(async () => {});
  const row = screen.getByRole("button", { name: "Notes" });
  const dataTransfer = dragTransfer();
  fireEvent.dragStart(row, { dataTransfer });
  for (const id of ["source", "locked"]) {
    expect(fireEvent.drop(surface(id), { dataTransfer })).toBe(true);
    expect(draft(id)).toEqual([{ kind: "text", value: "abcdef" }]);
  }
});

test("only removing the drag source ends the split preview and restores file drops", async () => {
  const onComposerDragOver = vi.fn();
  const onComposerDrop = vi.fn();
  const pane = <Pane id="left" overrides={{ onComposerDragOver, onComposerDrop }} />;
  const other = { ...source, sessionId: "other", displayName: "Other" };
  const { rerender } = render(panes(pane, [source, other]));
  await act(async () => {});
  const row = screen.getByRole("button", { name: "Notes" });
  fireEvent.dragStart(row, { dataTransfer: dragTransfer() });
  const zone = screen.getByText("No split");
  fireEvent.dragEnter(zone);
  rerender(panes(pane, [source]));
  expect(zone.textContent).toBe("above");
  rerender(panes(pane, []));
  expect(zone.textContent).toBe("No split");
  const dataTransfer = { types: ["Files"], files: [new File(["notes"], "notes.txt")] };
  fireEvent.dragOver(surface("left"), { dataTransfer });
  fireEvent.drop(surface("left"), { dataTransfer });
  expect(onComposerDragOver).toHaveBeenCalledOnce();
  expect(onComposerDrop).toHaveBeenCalledOnce();
  expect(draft("left")).toEqual([{ kind: "text", value: "abcdef" }]);
});

test("file drags use the original handlers even if sidebar drag state is stale", async () => {
  const onComposerDragOver = vi.fn((event: React.DragEvent) => event.stopPropagation());
  const onComposerDrop = vi.fn();
  renderPanes(<Pane id="left" overrides={{ onComposerDragOver, onComposerDrop }} />);
  await act(async () => {});
  const row = screen.getByRole("button", { name: "Notes" });
  fireEvent.dragStart(row, { dataTransfer: dragTransfer() });
  const dataTransfer = { types: ["Files"], files: [new File(["notes"], "notes.txt")] };
  fireEvent.dragOver(surface("left"), { dataTransfer });
  fireEvent.drop(surface("left"), { dataTransfer });
  expect(onComposerDragOver).toHaveBeenCalledOnce();
  expect(onComposerDrop).toHaveBeenCalledOnce();
  expect(draft("left")).toEqual([{ kind: "text", value: "abcdef" }]);
});

test.each([
  {
    kind: "approval",
    overrides: {
      showPendingApprovalInComposer: true,
      pendingApproval: { requestId: "approve", toolName: "read_file", prompt: "Read notes?" },
    },
  },
  {
    kind: "question",
    overrides: {
      showPendingQuestionsInComposer: true,
      pendingQuestions: {
        toolCallId: "ask",
        toolName: "ask_questions",
        request: {
          questions: [
            {
              id: "q",
              title: "Proceed?",
              allowMultiple: false,
              options: [{ id: "yes", label: "Yes" }],
            },
          ],
        },
      },
    },
  },
])(
  "a new $kind stays visible after drag cancellation until manually collapsed",
  async ({ overrides }) => {
    const { rerender } = renderPanes(<Pane id="full" floating />);
    await act(async () => {});
    const row = screen.getByRole("button", { name: "Notes" });
    fireEvent.pointerDown(row);
    fireEvent.dragStart(row, { dataTransfer: dragTransfer() });
    rerender(panes(<Pane id="full" floating overrides={overrides} />));
    fireEvent.dragEnd(row);
    expect(screen.queryByRole("button", { name: "Expand Composer" })).toBeNull();

    fireEvent.pointerDown(row);
    fireEvent.dragStart(row, { dataTransfer: dragTransfer() });
    fireEvent.dragEnd(row);
    expect(screen.getByRole("button", { name: "Expand Composer" })).toBeDefined();
  },
);

test("exiting fullscreen mid-drag leaves the input expanded next time", async () => {
  const { rerender } = renderPanes(<Pane id="full" floating />);
  await act(async () => {});
  const row = screen.getByRole("button", { name: "Notes" });
  fireEvent.pointerDown(row);
  fireEvent.dragStart(row, { dataTransfer: dragTransfer() });
  rerender(panes(<Pane id="full" floating visible={false} />));
  fireEvent.dragEnd(row);
  rerender(panes(<Pane id="full" floating />));
  expect(screen.queryByRole("button", { name: "Expand Composer" })).toBeNull();
});
