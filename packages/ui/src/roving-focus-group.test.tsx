/** @vitest-environment jsdom */

import { act, Profiler, useLayoutEffect, useRef } from "react";
import { describe, expect, it, vi } from "vitest";

import { render } from "./test/render.js";
import { RovingFocusAction, RovingFocusGroup, RovingFocusItem } from "./roving-focus-group.js";

describe("RovingFocusGroup action synchronization", () => {
  it("syncs RovingFocusItem tabIndex with RovingFocusAction in an uncontrolled group", () => {
    const onTabStopChange = vi.fn();
    const container = render(
      <RovingFocusGroup defaultCurrentTabStopId="row-1" onCurrentTabStopIdChange={onTabStopChange}>
        <div>
          <RovingFocusItem asChild tabStopId="row-1">
            <button id="item-1" type="button">
              Row 1
            </button>
          </RovingFocusItem>
          <RovingFocusAction tabStopId="row-1">
            <button id="act-1" type="button">
              Action 1
            </button>
          </RovingFocusAction>
        </div>
        <div>
          <RovingFocusItem asChild tabStopId="row-2">
            <button id="item-2" type="button">
              Row 2
            </button>
          </RovingFocusItem>
          <RovingFocusAction tabStopId="row-2">
            <button id="act-2" type="button">
              Action 2
            </button>
          </RovingFocusAction>
        </div>
      </RovingFocusGroup>,
    );

    const item1 = container.querySelector<HTMLButtonElement>("#item-1")!;
    const item2 = container.querySelector<HTMLButtonElement>("#item-2")!;
    const act1 = container.querySelector<HTMLButtonElement>("#act-1")!;
    const act2 = container.querySelector<HTMLButtonElement>("#act-2")!;

    expect(item1.tabIndex).toBe(0);
    expect(act1.tabIndex).toBe(0);
    expect(item2.tabIndex).toBe(-1);
    expect(act2.tabIndex).toBe(-1);

    act(() => {
      act2.focus();
    });

    expect(item1.tabIndex).toBe(-1);
    expect(act1.tabIndex).toBe(-1);
    expect(item2.tabIndex).toBe(0);
    expect(act2.tabIndex).toBe(0);
    expect(onTabStopChange).toHaveBeenCalledTimes(1);
    expect(onTabStopChange).toHaveBeenCalledWith("row-2");
  });

  it("preserves active-item entry focus when uncontrolled without defaultCurrentTabStopId", () => {
    const container = render(
      <RovingFocusGroup orientation="horizontal">
        <RovingFocusItem asChild tabStopId="alpha">
          <button id="alpha" type="button">
            Alpha
          </button>
        </RovingFocusItem>
        <RovingFocusItem asChild tabStopId="beta" active>
          <button id="beta" type="button">
            Beta
          </button>
        </RovingFocusItem>
      </RovingFocusGroup>,
    );

    const group = container.firstElementChild as HTMLElement;
    const beta = container.querySelector<HTMLButtonElement>("#beta")!;

    act(() => {
      group.focus();
    });

    expect(document.activeElement).toBe(beta);
    expect(beta.tabIndex).toBe(0);
  });

  it("fires onCurrentTabStopIdChange once per item focus and allows controlled rejection retries", () => {
    const onTabStopChange = vi.fn();
    const container = render(
      <RovingFocusGroup currentTabStopId="row-1" onCurrentTabStopIdChange={onTabStopChange}>
        <RovingFocusItem asChild tabStopId="row-1">
          <button id="c-item-1" type="button">
            Row 1
          </button>
        </RovingFocusItem>
        <RovingFocusItem asChild tabStopId="row-2">
          <button id="c-item-2" type="button">
            Row 2
          </button>
        </RovingFocusItem>
        <RovingFocusAction tabStopId="row-2">
          <button id="c-act-2" type="button">
            Action 2
          </button>
        </RovingFocusAction>
      </RovingFocusGroup>,
    );

    const item2 = container.querySelector<HTMLButtonElement>("#c-item-2")!;
    const act2 = container.querySelector<HTMLButtonElement>("#c-act-2")!;

    act(() => {
      item2.focus();
    });
    expect(onTabStopChange).toHaveBeenCalledTimes(1);
    expect(onTabStopChange).toHaveBeenLastCalledWith("row-2");

    act(() => {
      act2.focus();
    });
    expect(onTabStopChange).toHaveBeenCalledTimes(2);
    expect(onTabStopChange).toHaveBeenLastCalledWith("row-2");
  });

  it("re-renders only the outgoing and incoming items/actions when focus moves across many items", () => {
    const ids = Array.from({ length: 20 }, (_, i) => `row-${i}`);
    const itemCommits = new Map<string, number>();
    const actionCommits = new Map<string, number>();

    const container = render(
      <RovingFocusGroup orientation="vertical" defaultCurrentTabStopId="row-0">
        {ids.map((id) => (
          <div key={id}>
            <Profiler
              id={`item-${id}`}
              onRender={() => {
                itemCommits.set(id, (itemCommits.get(id) ?? 0) + 1);
              }}
            >
              <RovingFocusItem asChild tabStopId={id}>
                <button id={id} type="button">
                  {id}
                </button>
              </RovingFocusItem>
            </Profiler>
            <Profiler
              id={`act-${id}`}
              onRender={() => {
                actionCommits.set(id, (actionCommits.get(id) ?? 0) + 1);
              }}
            >
              <RovingFocusAction tabStopId={id}>
                <button id={`act-${id}`} type="button">
                  act-{id}
                </button>
              </RovingFocusAction>
            </Profiler>
          </div>
        ))}
      </RovingFocusGroup>,
    );

    itemCommits.clear();
    actionCommits.clear();

    const row5 = container.querySelector<HTMLButtonElement>("#row-5")!;
    act(() => {
      row5.focus();
    });

    // Only outgoing row-0 and incoming row-5 should re-render.
    expect(Array.from(itemCommits.keys()).sort()).toEqual(["row-0", "row-5"]);
    expect(Array.from(actionCommits.keys()).sort()).toEqual(["row-0", "row-5"]);
    expect(container.querySelector<HTMLButtonElement>("#row-0")!.tabIndex).toBe(-1);
    expect(row5.tabIndex).toBe(0);
    expect(container.querySelector<HTMLButtonElement>("#act-row-5")!.tabIndex).toBe(0);
  });

  it("supports Shift+Tab exit, loop navigation, and RTL horizontal arrow reversal", async () => {
    const container = render(
      <RovingFocusGroup orientation="horizontal" dir="rtl" loop defaultCurrentTabStopId="first">
        <RovingFocusItem asChild tabStopId="first">
          <button id="rtl-first" type="button">
            First
          </button>
        </RovingFocusItem>
        <RovingFocusItem asChild tabStopId="second">
          <button id="rtl-second" type="button">
            Second
          </button>
        </RovingFocusItem>
      </RovingFocusGroup>,
    );

    const group = container.firstElementChild as HTMLElement;
    const first = container.querySelector<HTMLButtonElement>("#rtl-first")!;
    const second = container.querySelector<HTMLButtonElement>("#rtl-second")!;

    act(() => {
      first.focus();
    });
    // In RTL, ArrowLeft advances to the next item.
    act(() => {
      first.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.activeElement).toBe(second);

    // With loop=true, ArrowLeft wraps from second back to first.
    act(() => {
      second.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(document.activeElement).toBe(first);

    // Shift+Tab temporarily takes the group container out of Tab order until blur.
    expect(group.tabIndex).toBe(0);
    act(() => {
      first.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true }),
      );
    });
    expect(group.tabIndex).toBe(-1);
    act(() => {
      first.blur();
    });
    expect(group.tabIndex).toBe(0);
  });

  it("honors controlled mode and onCurrentTabStopIdChange during mount-time child focus", () => {
    const onTabStopChange = vi.fn();

    function AutoFocusChild() {
      const ref = useRef<HTMLButtonElement | null>(null);
      useLayoutEffect(() => {
        ref.current?.focus();
      }, []);
      return (
        <RovingFocusItem asChild tabStopId="row-2">
          <button ref={ref} id="mount-row-2" type="button">
            Row 2
          </button>
        </RovingFocusItem>
      );
    }

    const container = render(
      <RovingFocusGroup currentTabStopId="row-1" onCurrentTabStopIdChange={onTabStopChange}>
        <RovingFocusItem asChild tabStopId="row-1">
          <button id="mount-row-1" type="button">
            Row 1
          </button>
        </RovingFocusItem>
        <AutoFocusChild />
      </RovingFocusGroup>,
    );

    expect(onTabStopChange).toHaveBeenCalledTimes(1);
    expect(onTabStopChange).toHaveBeenCalledWith("row-2");
    // Controlled prop remained "row-1", so tabIndex must not be mutated to "row-2".
    expect(container.querySelector<HTMLButtonElement>("#mount-row-1")!.tabIndex).toBe(0);
    expect(container.querySelector<HTMLButtonElement>("#mount-row-2")!.tabIndex).toBe(-1);
  });
});
