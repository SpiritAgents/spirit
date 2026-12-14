/** @vitest-environment jsdom */

import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { RovingFocusAction, RovingFocusGroup, RovingFocusItem } from "./roving-focus-group.js";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("RovingFocusGroup action synchronization", () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    host?.remove();
    host = null;
  });

  function renderTree(element: ReactElement): HTMLDivElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root?.render(element);
    });
    return host;
  }

  it("syncs RovingFocusItem tabIndex with RovingFocusAction in an uncontrolled group", () => {
    const onTabStopChange = vi.fn();
    const container = renderTree(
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
    const container = renderTree(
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
    const container = renderTree(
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
});
