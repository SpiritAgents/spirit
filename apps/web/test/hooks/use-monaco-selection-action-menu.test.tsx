/** @vitest-environment jsdom */

import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import type * as Monaco from "monaco-editor";
import { afterEach, expect, test, vi } from "vitest";

import { useMonacoSelectionActionMenu } from "@/hooks/use-monaco-selection-action-menu";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function mountMenu() {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  const container = document.createElement("div");
  const containerRef = { current: container };
  let selection = "";
  const getValueInRange = vi.fn(() => selection);
  const listeners = new Set<() => void>();
  const editor = {
    getDomNode: () => container,
    getSelection: () => ({ startLineNumber: 2, endLineNumber: 3, isEmpty: () => !selection }),
    getModel: () => ({ getValueInRange }),
    onDidChangeCursorSelection(listener: () => void) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
  } as unknown as Monaco.editor.IStandaloneCodeEditor;
  const { result } = renderHook(() => useMonacoSelectionActionMenu({ containerRef, editor }));
  function select(text: string) {
    selection = text;
    for (const listener of listeners) listener();
  }
  return { result, container, select, getValueInRange };
}

test("reads a drag only on release and immediately dismisses an open menu on whitespace", () => {
  const { container, select, getValueInRange, result } = mountMenu();
  act(() => {
    select("first");
    select(" first\nsecond ");
  });
  expect(result.current.open).toBe(false);
  expect(getValueInRange).not.toHaveBeenCalled();

  fireEvent.mouseUp(container, { clientX: 12, clientY: 34 });
  act(() => vi.advanceTimersToNextFrame());
  expect(getValueInRange).toHaveBeenCalledOnce();
  expect(result.current).toMatchObject({
    open: true,
    selectionText: "first\nsecond",
    lineRange: { lineStart: 2, lineEnd: 3 },
    anchor: { x: 12, y: 34 },
  });
  act(() => select(" \n "));
  expect(result.current).toMatchObject({ open: false, selectionText: "", anchor: null });
});

test("a selection collapsed immediately after a keyboard sync cannot leave a stale menu", () => {
  const { container, select, result, getValueInRange } = mountMenu();
  select("selected");
  fireEvent.keyUp(container, { key: "Shift" });
  act(() => {
    vi.advanceTimersToNextFrame();
    select("");
  });
  expect(getValueInRange).toHaveBeenCalledOnce();
  expect(result.current).toMatchObject({ open: false, selectionText: "", anchor: null });
});
