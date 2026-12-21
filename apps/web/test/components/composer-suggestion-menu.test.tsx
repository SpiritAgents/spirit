/** @vitest-environment jsdom */

import "./setup";

import { useRef, useState } from "react";
import { act, fireEvent, render } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import {
  ComposerSuggestionMenu,
  buildSkillSlashSuggestions,
  handleSuggestionKeyDown,
  type ComposerSuggestionMenuState,
} from "@spiritagent/ui/composer";
import { UiTestProviders } from "./ui-test-providers";

const skills = [{ id: "review", name: "review", enabled: true, description: "Review changes" }];

function Harness({
  query = "/",
  select,
  dismiss,
}: {
  query?: string;
  select(index: number): void;
  dismiss(): void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);
  const menu: ComposerSuggestionMenuState = {
    query,
    items: buildSkillSlashSuggestions(query, skills),
    selectedIndex: index,
    onSelectedIndexChange: setIndex,
    onSelect: select,
    onDismiss: dismiss,
  };
  return (
    <UiTestProviders>
      <div ref={rootRef}>
        <textarea onKeyDown={(event) => handleSuggestionKeyDown(event, menu)} />
        <button>Attach</button>
      </div>
      <ComposerSuggestionMenu id="suggestions" menu={menu} className="" rootRef={rootRef} />
    </UiTestProviders>
  );
}

test("search flattens groups while preserving selectable results", () => {
  const select = vi.fn();
  const dismiss = vi.fn();
  const view = render(<Harness select={select} dismiss={dismiss} />);
  expect(view.getAllByRole("group")).toHaveLength(2);
  view.rerender(<Harness query="/re" select={select} dismiss={dismiss} />);
  expect(view.queryAllByRole("group")).toHaveLength(0);
  const result = view.getByRole("option");
  fireEvent.pointerDown(result);
  fireEvent.click(result);
  expect(select).toHaveBeenCalledWith(0);
  expect(dismiss).not.toHaveBeenCalled();
});

test("hover changes the Enter target without moving focus away from the editor", () => {
  const select = vi.fn();
  const view = render(<Harness select={select} dismiss={vi.fn()} />);
  const editor = view.getByRole("textbox");
  editor.focus();
  const option = view.getAllByRole("option")[2]!;
  fireEvent.pointerMove(option, { pointerType: "mouse" });
  expect(view.getByRole("option", { selected: true })).toBe(option);
  expect(fireEvent.mouseDown(option)).toBe(false);
  expect(document.activeElement).toBe(editor);
  fireEvent.keyDown(editor, { key: "Enter" });
  expect(select).toHaveBeenCalledWith(2);
});

test("wheel and momentum follow the row under the pointer until keyboard navigation takes over", () => {
  const select = vi.fn();
  const view = render(<Harness select={select} dismiss={vi.fn()} />);
  const editor = view.getByRole("textbox");
  editor.focus();
  const rows = view.getAllByRole("option");
  const viewport = rows[0]!.closest("[data-radix-scroll-area-viewport]")!;
  const original = document.elementFromPoint;
  let hovered = rows[1]!;
  document.elementFromPoint = (x, y) => (x === 60 && y === 80 ? hovered.firstElementChild : null);
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    fireEvent.wheel(rows[0]!, { clientX: 60, clientY: 80, deltaY: 28 });
    act(() => vi.advanceTimersToNextFrame());
    expect(view.getByRole("option", { selected: true })).toBe(hovered);

    hovered = rows[2]!;
    fireEvent.scroll(viewport);
    act(() => vi.advanceTimersToNextFrame());
    expect(view.getByRole("option", { selected: true })).toBe(hovered);
    expect(document.activeElement).toBe(editor);
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(select).toHaveBeenCalledWith(2);

    fireEvent.wheel(hovered, { clientX: 60, clientY: 80, deltaY: 28 });
    fireEvent.keyDown(editor, { key: "ArrowUp" });
    fireEvent.scroll(viewport);
    act(() => vi.advanceTimersToNextFrame());
    expect(view.getByRole("option", { selected: true })).toBe(rows[1]);
  } finally {
    vi.useRealTimers();
    document.elementFromPoint = original;
  }
});

test("clicks within the composer preserve the menu and outside clicks dismiss it", () => {
  const dismiss = vi.fn();
  const view = render(<Harness select={vi.fn()} dismiss={dismiss} />);
  fireEvent.pointerDown(view.getByRole("textbox"));
  fireEvent.pointerDown(view.getByRole("button"));
  expect(dismiss).not.toHaveBeenCalled();
  fireEvent.pointerDown(document.body);
  expect(dismiss).toHaveBeenCalledOnce();
});
