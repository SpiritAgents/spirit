/** @vitest-environment jsdom */

import "./setup";

import { act, render, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { useComposerSuggestionAnchor } from "@/hooks/use-composer-suggestion-anchor";
import type { ComposerRichInputHandle } from "@spiritagent/ui/composer";

type FakeResizeObserverRecord = {
  callback: ResizeObserverCallback;
  observed: Set<Element>;
  disconnected: boolean;
};

let observerRecords: FakeResizeObserverRecord[] = [];
const originalResizeObserver = globalThis.ResizeObserver;

class FakeResizeObserver implements ResizeObserver {
  private readonly record: FakeResizeObserverRecord;

  constructor(callback: ResizeObserverCallback) {
    this.record = { callback, observed: new Set(), disconnected: false };
    observerRecords.push(this.record);
  }

  observe(target: Element) {
    this.record.observed.add(target);
  }

  unobserve(target: Element) {
    this.record.observed.delete(target);
  }

  disconnect() {
    this.record.disconnected = true;
    this.record.observed.clear();
  }
}

beforeEach(() => {
  observerRecords = [];
  globalThis.ResizeObserver = FakeResizeObserver;
});

afterEach(() => {
  globalThis.ResizeObserver = originalResizeObserver;
  vi.restoreAllMocks();
});

function Harness({
  offset,
  getCaretRect,
}: {
  offset: number | null;
  getCaretRect: (offset: number) => DOMRect | null;
}) {
  const composerRef = useRef<HTMLDivElement | null>(null);
  const richInputRef = useRef<ComposerRichInputHandle | null>({
    focus: () => {},
    getPlainTextCaretClientRect: getCaretRect,
    insertTextAtPlainOffset: () => {},
    replacePlainRangeWithAttachment: () => {},
    replacePlainRangeWithText: () => {},
    setPlainText: () => {},
  } as unknown as ComposerRichInputHandle);

  const anchor = useComposerSuggestionAnchor(richInputRef, offset, composerRef);

  return (
    <div>
      <div data-testid="unrelated-scroller" />
      <div data-testid="pane-shell">
        <div ref={composerRef} data-testid="composer-root">
          <div data-testid="composer-inner-scroller" />
        </div>
      </div>
      <output data-testid="anchor-coords">
        {anchor ? `${anchor.left},${anchor.top},${anchor.width},${anchor.height}` : "null"}
      </output>
    </div>
  );
}

test("re-measures suggestion anchor on composer/ancestor ResizeObserver and multiline composer scroll", async () => {
  let currentRect = new DOMRect(120, 400, 0, 18);
  const getCaretRect = vi.fn(() => currentRect);

  const { getByTestId, rerender, unmount } = render(
    <Harness offset={4} getCaretRect={getCaretRect} />,
  );

  expect(getByTestId("anchor-coords").textContent).toBe("120,400,1,18");
  expect(observerRecords).toHaveLength(1);
  const observer = observerRecords[0]!;
  expect(observer.observed.has(getByTestId("composer-root"))).toBe(true);
  expect(observer.observed.has(getByTestId("pane-shell"))).toBe(true);

  // Sidebar toggle / split-pane resize shifts the composer horizontally via ResizeObserver.
  currentRect = new DOMRect(320, 400, 2, 18);
  act(() => {
    observer.callback([], observer as unknown as ResizeObserver);
  });
  await waitFor(() => {
    expect(getByTestId("anchor-coords").textContent).toBe("320,400,2,18");
  });

  // Scrolling inside a tall multiline composer updates the caret vertical coordinate.
  currentRect = new DOMRect(320, 356, 2, 18);
  act(() => {
    getByTestId("composer-inner-scroller").dispatchEvent(new Event("scroll"));
  });
  await waitFor(() => {
    expect(getByTestId("anchor-coords").textContent).toBe("320,356,2,18");
  });

  // Scrolling an ancestor pane container also updates the anchor.
  currentRect = new DOMRect(320, 310, 2, 18);
  act(() => {
    getByTestId("pane-shell").dispatchEvent(new Event("scroll"));
  });
  await waitFor(() => {
    expect(getByTestId("anchor-coords").textContent).toBe("320,310,2,18");
  });

  // Scrolling an unrelated container (e.g. portaled dropdown or sibling pane) is ignored.
  const callsBeforeUnrelatedScroll = getCaretRect.mock.calls.length;
  currentRect = new DOMRect(999, 999, 2, 18);
  act(() => {
    getByTestId("unrelated-scroller").dispatchEvent(new Event("scroll"));
  });
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(getCaretRect.mock.calls.length).toBe(callsBeforeUnrelatedScroll);
  expect(getByTestId("anchor-coords").textContent).toBe("320,310,2,18");

  // Closing the suggestion menu disconnects ResizeObserver and returns null.
  rerender(<Harness offset={null} getCaretRect={getCaretRect} />);
  expect(getByTestId("anchor-coords").textContent).toBe("null");
  expect(observer.disconnected).toBe(true);

  unmount();
});
