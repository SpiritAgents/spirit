/** @vitest-environment jsdom */

import "./setup";

import { Profiler } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

const mockSplitState = {
  layout: null as import("@/lib/conversation-split-layout").SplitLayoutNode | null,
  focusedPaneId: "p1" as string | null,
  anchorPaneId: "p1" as string | null,
  threadSidebarAnchorPaneId: "p1" as string | null,
  paneCount: 4,
  highlightedSplitIds: new Set<string>(),
  paneDragActive: false,
  paneDragSourcePaneId: null as string | null,
  sidebarSessionDragActive: false,
  draggedSessionReference: null,
  focusPane: vi.fn(),
  beginSideChat: vi.fn(),
  splitPane: vi.fn(),
  closePaneById: vi.fn(),
  startPaneDrag: vi.fn(),
  clearPaneDrag: vi.fn(),
  completePaneDrop: vi.fn(),
  completeSidebarSessionDrop: vi.fn(),
  updateRatio: vi.fn(),
  updateRatios: vi.fn(),
  persistLayoutBinding: vi.fn(),
  setSplitResizeHighlight: vi.fn(),
};

vi.mock("@/contexts/conversation-split-context", () => ({
  useConversationSplit: () => mockSplitState,
  useOptionalConversationSplit: () => mockSplitState,
}));

import { ConversationSplitRoot } from "@/components/conversation/conversation-split-root";
import { WorkspaceGitTab } from "@/components/workspace-git-tab";
import { DirectionProvider } from "@spiritagent/ui/direction";
import { TooltipProvider } from "@spiritagent/ui/tooltip";

Element.prototype.setPointerCapture ??= () => {};
Element.prototype.releasePointerCapture ??= () => {};
Element.prototype.hasPointerCapture ??= () => true;

afterEach(() => {
  vi.restoreAllMocks();
});

test("WorkspaceGitTab divider drag updates CSS variable via rAF without re-rendering on pointermove and reverts on pointercancel", () => {
  const rafQueue: FrameRequestCallback[] = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
    rafQueue.push(cb);
    return rafQueue.length;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});

  let counting = false;
  let commitsDuringMove = 0;

  const { container } = render(
    <DirectionProvider dir="ltr">
      <TooltipProvider>
        <Profiler
          id="git-tab"
          onRender={() => {
            if (counting) commitsDuringMove += 1;
          }}
        >
          <WorkspaceGitTab
            isActive
            gitChipBusy={false}
            readGitWorkingTree={async () => ({ isRepository: true, changes: [] })}
            readGitHistory={async () => ({
              isRepository: true,
              commits: [],
              logCommits: [],
              rows: [],
              hasMore: false,
            })}
            readGitCommitMessage={async () => ({
              isRepository: true,
              oid: "",
              subject: "",
              author: "",
              authoredAt: "",
              fullMessage: "",
            })}
            submitGitChip={async () => true}
          />
        </Profiler>
      </TooltipProvider>
    </DirectionProvider>,
  );

  const root = container.firstElementChild as HTMLElement;
  Object.defineProperty(root, "clientHeight", { configurable: true, value: 600 });
  const separator = screen.getByRole("separator", {
    name: /resize changes and history height/i,
  });

  fireEvent.pointerDown(separator, { pointerId: 1, clientY: 200 });
  const startHeightVar = root.style.getPropertyValue("--git-changes-pane-height");
  counting = true;
  for (let step = 1; step <= 20; step += 1) {
    fireEvent.pointerMove(separator, { pointerId: 1, clientY: 200 + step * 3 });
  }
  counting = false;
  expect(commitsDuringMove).toBe(0);
  // Flush rAF to verify CSS variable preview updates.
  while (rafQueue.length > 0) {
    rafQueue.shift()!(performance.now());
  }
  expect(root.style.getPropertyValue("--git-changes-pane-height")).not.toBe(startHeightVar);

  // Pointercancel reverts to the starting height.
  fireEvent.pointerCancel(separator, { pointerId: 1, clientY: 260 });
  expect(root.style.getPropertyValue("--git-changes-pane-height")).toBe(startHeightVar);

  // Second drag commits cleanly on pointerUp.
  fireEvent.pointerDown(separator, { pointerId: 2, clientY: 200 });
  fireEvent.pointerMove(separator, { pointerId: 2, clientY: 240 });
  fireEvent.pointerUp(separator, { pointerId: 2, clientY: 240 });
  expect(Number(separator.getAttribute("aria-valuenow"))).toBeGreaterThan(
    parseInt(startHeightVar, 10),
  );
});

test("ConversationSplitRoot junction drag previews via DOM refs in LTR and RTL, commits once on pointerup, and reverts on pointercancel", () => {
  mockSplitState.updateRatios.mockClear();
  mockSplitState.persistLayoutBinding.mockClear();
  mockSplitState.setSplitResizeHighlight.mockClear();
  mockSplitState.layout = {
    kind: "split",
    splitId: "root-h",
    direction: "horizontal",
    ratio: 0.5,
    first: {
      kind: "split",
      splitId: "left-v",
      direction: "vertical",
      ratio: 0.5,
      first: { kind: "leaf", paneId: "p1", sessionId: "s1" },
      second: { kind: "leaf", paneId: "p2", sessionId: "s2" },
    },
    second: {
      kind: "split",
      splitId: "right-v",
      direction: "vertical",
      ratio: 0.5,
      first: { kind: "leaf", paneId: "p3", sessionId: "s3" },
      second: { kind: "leaf", paneId: "p4", sessionId: "s4" },
    },
  };

  const { container, rerender } = render(
    <DirectionProvider dir="ltr">
      <ConversationSplitRoot
        useTranslucency={false}
        renderPane={({ paneId }) => <div data-testid={`pane-${paneId}`}>{paneId}</div>}
      />
    </DirectionProvider>,
  );

  const splitContainer = container.querySelector<HTMLElement>(
    '[data-spirit-surface="conversation-split"]',
  )!;
  splitContainer.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 }) as DOMRect;
  const junction = screen.getByRole("separator", { name: /resize split intersection/i });

  fireEvent.pointerDown(junction, { pointerId: 1, clientX: 500, clientY: 400 });
  for (let i = 1; i <= 20; i += 1) {
    fireEvent.pointerMove(junction, { pointerId: 1, clientX: 500 + i * 5, clientY: 400 + i * 4 });
  }
  // Zero React layout commits during drag move!
  expect(mockSplitState.updateRatios).toHaveBeenCalledTimes(0);

  fireEvent.pointerUp(junction, { pointerId: 1, clientX: 600, clientY: 480 });
  expect(mockSplitState.updateRatios).toHaveBeenCalledTimes(1);
  expect(mockSplitState.updateRatios).toHaveBeenCalledWith(
    [
      { splitId: "root-h", ratio: 0.6 },
      { splitId: "left-v", ratio: 0.6 },
      { splitId: "right-v", ratio: 0.6 },
    ],
    { persist: false },
  );
  expect(mockSplitState.persistLayoutBinding).toHaveBeenCalledTimes(1);

  // Pointercancel reverts without committing.
  mockSplitState.updateRatios.mockClear();
  mockSplitState.persistLayoutBinding.mockClear();
  fireEvent.pointerDown(junction, { pointerId: 2, clientX: 500, clientY: 400 });
  fireEvent.pointerMove(junction, { pointerId: 2, clientX: 700, clientY: 500 });
  fireEvent.pointerCancel(junction, { pointerId: 2, clientX: 700, clientY: 500 });
  expect(mockSplitState.updateRatios).toHaveBeenCalledTimes(0);
  expect(mockSplitState.persistLayoutBinding).toHaveBeenCalledTimes(0);

  // RTL direction mirrors horizontal ratio calculation.
  rerender(
    <DirectionProvider dir="rtl">
      <ConversationSplitRoot
        useTranslucency={false}
        renderPane={({ paneId }) => <div data-testid={`pane-${paneId}`}>{paneId}</div>}
      />
    </DirectionProvider>,
  );
  const rtlContainer = container.querySelector<HTMLElement>(
    '[data-spirit-surface="conversation-split"]',
  )!;
  rtlContainer.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: 1000, bottom: 800, width: 1000, height: 800 }) as DOMRect;
  const rtlJunction = screen.getByRole("separator", { name: /resize split intersection/i });
  fireEvent.pointerDown(rtlJunction, { pointerId: 3, clientX: 400, clientY: 400 });
  fireEvent.pointerMove(rtlJunction, { pointerId: 3, clientX: 300, clientY: 400 });
  fireEvent.pointerUp(rtlJunction, { pointerId: 3, clientX: 300, clientY: 400 });
  expect(mockSplitState.updateRatios).toHaveBeenCalledWith(
    [
      { splitId: "root-h", ratio: 0.7 },
      { splitId: "left-v", ratio: 0.5 },
      { splitId: "right-v", ratio: 0.5 },
    ],
    { persist: false },
  );

  // Clicking a SplitDivider without moving must not nudge or commit the ratio.
  mockSplitState.updateRatio.mockClear();
  mockSplitState.persistLayoutBinding.mockClear();
  const rootDivider = container.querySelector<HTMLElement>(
    '[data-split-id="root-h"] [role="separator"]',
  )!;
  fireEvent.pointerDown(rootDivider, { pointerId: 4, clientX: 506, clientY: 400 });
  fireEvent.pointerUp(rootDivider, { pointerId: 4, clientX: 506, clientY: 400 });
  expect(mockSplitState.updateRatio).not.toHaveBeenCalled();
  expect(mockSplitState.persistLayoutBinding).not.toHaveBeenCalled();

  // Lost pointer capture on junction rolls back highlight without committing.
  mockSplitState.updateRatios.mockClear();
  mockSplitState.setSplitResizeHighlight.mockClear();
  fireEvent.pointerDown(rtlJunction, { pointerId: 5, clientX: 400, clientY: 400 });
  fireEvent.pointerMove(rtlJunction, { pointerId: 5, clientX: 250, clientY: 400 });
  fireEvent.lostPointerCapture(rtlJunction, { pointerId: 5 });
  expect(mockSplitState.updateRatios).not.toHaveBeenCalled();
  expect(mockSplitState.setSplitResizeHighlight).toHaveBeenLastCalledWith(null);
});
