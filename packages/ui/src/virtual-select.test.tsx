/** @vitest-environment jsdom */

import { act, useState } from "react";
import { describe, expect, it, vi } from "vitest";

import { BranchSelectMenu } from "./chrome/branch-select-menu.js";
import { WorkspaceSelectorMenu } from "./chrome/workspace-selector-menu.js";
import { TooltipProvider } from "./tooltip.js";
import { render } from "./test/render.js";
import { VirtualSelect, VirtualSelectItem, VirtualSelectTrigger } from "./virtual-select.js";

const items = Array.from({ length: 1000 }, (_, index) => ({
  value: String(index),
  label: `Option ${index}`,
}));

function Picker({
  onValueChange,
  options,
}: {
  onValueChange(value: string): void;
  options: typeof items;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  return (
    <VirtualSelect
      trigger={<VirtualSelectTrigger aria-label="Choose">Choose</VirtualSelectTrigger>}
      value={null}
      onValueChange={onValueChange}
      open={open}
      onOpenChange={setOpen}
      placeholder="Filter"
      query={query}
      onQueryChange={setQuery}
      items={query ? options.filter((item) => item.label.includes(query)) : options}
      renderItem={(item, index) => (
        <VirtualSelectItem value={item.value} label={item.label} index={index}>
          {item.label}
        </VirtualSelectItem>
      )}
    />
  );
}

function sizeViewport(scrollHeight = 30_006) {
  const viewport = document.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!;
  Object.defineProperties(viewport, {
    clientHeight: { value: 240 },
    scrollHeight: { configurable: true, value: scrollHeight },
    scrollTo: {
      value: ({ top }: ScrollToOptions) => {
        viewport.scrollTop = top ?? 0;
      },
    },
  });
  return viewport;
}

async function press(element: HTMLElement, key: string) {
  await act(async () => {
    element.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
}

async function filter(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function openPicker(scrollHeight?: number) {
  const onValueChange = vi.fn();
  const view = (options: typeof items) => (
    <Picker onValueChange={onValueChange} options={options} />
  );
  const trigger = render(view(items)).querySelector("button")!;
  trigger.focus();
  await press(trigger, "ArrowDown");
  const input = document.querySelector<HTMLInputElement>("input[role=combobox]")!;
  const viewport = sizeViewport(scrollHeight);
  const activeOption = () => document.getElementById(input.getAttribute("aria-activedescendant")!);
  const scroll = (top: number) =>
    act(async () => {
      viewport.scrollTop = top;
      viewport.dispatchEvent(new Event("scroll"));
    });
  const refresh = (options: typeof items) =>
    act(async () => {
      render(view(options));
    });
  return { trigger, input, viewport, activeOption, scroll, refresh, onValueChange };
}

describe("VirtualSelect", () => {
  it("keeps keyboard navigation usable when row bounds vary by a fraction of a pixel", async () => {
    vi.useFakeTimers();
    const originalRect = HTMLElement.prototype.getBoundingClientRect;
    const reads = new WeakMap<HTMLElement, number>();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
      this: HTMLElement,
    ) {
      if (this.firstElementChild?.getAttribute("role") !== "option") return originalRect.call(this);
      // A zooming ancestor can change bounds on each read without a layout resize.
      const count = (reads.get(this) ?? 0) + 1;
      reads.set(this, count);
      return new DOMRect(0, 0, 200, 32 + (count % 2) * 0.00003);
    });
    const { input, viewport, onValueChange } = await openPicker(32_006);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await press(input, "PageDown");
    expect(viewport.scrollTop).toBeGreaterThan(items.length * 30 + 3 - viewport.clientHeight);
    await press(input, "Enter");
    expect(onValueChange).toHaveBeenCalledWith("999");
  });

  it("moves the active descendant across unmounted rows, selects it and restores focus", async () => {
    const { trigger, input, viewport, activeOption, scroll, onValueChange } = await openPicker();
    expect(document.querySelectorAll("[role=option]").length).toBeLessThan(30);
    await press(input, "PageDown");
    const last = activeOption();
    expect(last?.textContent).toBe("Option 999");
    expect(last?.getAttribute("aria-posinset")).toBe("1000");
    expect(last?.getAttribute("aria-setsize")).toBe("1000");
    expect(viewport.scrollTop).toBeGreaterThan(0);
    expect(document.activeElement).toBe(input);
    await scroll(0);
    expect(last?.isConnected).toBe(true);
    expect(document.querySelector("[role=option]")?.textContent).toBe("Option 0");
    await press(input, "Enter");
    expect(onValueChange).toHaveBeenCalledWith("999");
    expect(document.activeElement).toBe(trigger);
  });

  it("keeps the active option visible across inserts and preserves manual scroll on refresh", async () => {
    const { input, viewport, activeOption, scroll, refresh, onValueChange } = await openPicker();
    await press(input, "PageDown");
    const previousTop = viewport.scrollTop;
    const extended = [{ value: "new", label: "New Option" }, ...items];
    Object.defineProperty(viewport, "scrollHeight", { value: viewport.scrollHeight + 30 });
    await refresh(extended);
    expect(activeOption()?.textContent).toBe("Option 999");
    expect(activeOption()?.getAttribute("aria-posinset")).toBe("1001");
    expect(viewport.scrollTop).toBeGreaterThan(previousTop);
    await scroll(450);
    await refresh(extended.map((item) => ({ ...item })));
    expect(viewport.scrollTop).toBe(450);
    await refresh(items);
    expect(viewport.scrollTop).toBe(450);
    expect(activeOption()?.textContent).toBe("Option 999");
    await press(input, "Enter");
    expect(onValueChange).toHaveBeenCalledWith("999");
  });

  it("keeps a clipped option under the pointer after a catalog refresh", async () => {
    vi.useFakeTimers();
    const { input, viewport, activeOption, scroll, refresh, onValueChange } = await openPicker();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    await scroll(345);
    await refresh([...items]);
    viewport.style.overflowY = "auto";
    viewport.getBoundingClientRect = () => new DOMRect(0, 0, 200, 240);
    const option = (position: number) =>
      document.querySelector<HTMLElement>(`[role=option][aria-posinset="${position}"]`)!;
    const clipped = option(12);
    clipped.getBoundingClientRect = () => new DOMRect(0, 333 - viewport.scrollTop, 200, 30);
    Object.defineProperty(clipped, "offsetHeight", { value: 30 });
    const move = (row: HTMLElement, clientY: number) =>
      row.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "mouse",
          clientX: 80,
          clientY,
        }),
      );
    await act(async () => {
      // The pointer can cross another row in the same frame.
      move(option(13), 25);
      move(clipped, 3);
    });
    expect(viewport.scrollTop).toBe(345);
    // Scrolling can continue before the next paint.
    await scroll(350);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(64);
    });
    expect(viewport.scrollTop).toBe(350);
    expect(activeOption()).toBe(clipped);
    await press(input, "ArrowUp");
    expect(viewport.scrollTop).toBeLessThan(333);
    await press(input, "Enter");
    expect(onValueChange).toHaveBeenCalledWith("10");
  });

  it("reveals an unchanged first match for a new query and keeps manual scroll on refresh", async () => {
    const { input, viewport, activeOption, scroll, refresh, onValueChange } = await openPicker();
    await scroll(455);
    await filter(input, "0");
    expect(viewport.scrollTop).toBe(0);
    expect(activeOption()?.textContent).toBe("Option 0");
    await scroll(455);
    await refresh([...items]);
    expect(viewport.scrollTop).toBe(455);
    await press(input, "Enter");
    expect(onValueChange).toHaveBeenCalledWith("0");
  });

  it("reveals the first match when filtering removes the active option", async () => {
    const { input, viewport, activeOption, onValueChange } = await openPicker();
    await press(input, "PageDown");
    await filter(input, "22");
    expect(activeOption()?.textContent).toBe("Option 22");
    expect(viewport.scrollTop).toBe(0);
    await press(input, "Enter");
    expect(onValueChange).toHaveBeenCalledWith("22");
  });

  it("cancels a search without selecting and clears it on reopen", async () => {
    const { trigger, input, onValueChange } = await openPicker();
    await filter(input, "998");
    expect(document.querySelector("[role=option]")?.textContent).toBe("Option 998");
    await press(input, "Escape");
    expect(onValueChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
    await press(trigger, "ArrowDown");
    expect(document.querySelector<HTMLInputElement>("input[role=combobox]")?.value).toBe("");
    expect(document.querySelector("[role=option]")?.textContent).toBe("Option 0");
  });
});

describe("Branch selector", () => {
  function picker(
    branches: string[],
    occupiedBranches?: ReadonlyMap<string, string>,
    select = vi.fn(),
  ) {
    const trigger = render(
      <TooltipProvider>
        <BranchSelectMenu
          branches={branches}
          currentBranch={branches[0]}
          occupiedBranches={occupiedBranches}
          labels={{
            selectBranch: "Choose",
            noBranch: "None",
            branchCheckedOutAt: (path) => "Checked out at " + path,
          }}
          onBranchChange={select}
        />
      </TooltipProvider>,
    ).querySelector("button")!;
    act(() => trigger.focus());
    return { trigger, select };
  }

  it("shows the complete checkout location on hover without accepting a click", async ({
    onTestFinished,
  }) => {
    vi.useFakeTimers();
    const path = "/project/worktrees/" + "long-directory-name/".repeat(5) + "feature";
    vi.spyOn(Element.prototype, "scrollWidth", "get").mockImplementation(function (this: Element) {
      return this.textContent?.includes(path) ? 600 : 0;
    });
    const { trigger, select } = picker(["main", "feature", "next"], new Map([["feature", path]]));
    await press(trigger, "ArrowDown");
    const occupied = document.querySelector<HTMLElement>("[role=option][aria-disabled=true]")!;
    expect(occupied.textContent).toContain("Checked out at " + path);
    const hitTest = document.elementFromPoint;
    document.elementFromPoint = () => occupied;
    onTestFinished(() => {
      document.elementFromPoint = hitTest;
    });
    await act(async () => {
      occupied.dispatchEvent(
        new PointerEvent("pointermove", {
          bubbles: true,
          pointerType: "mouse",
          clientX: 5,
          clientY: 10,
        }),
      );
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(document.querySelector("[role=tooltip]")?.textContent).toContain(path);
    await act(async () => occupied.click());
    expect(select).not.toHaveBeenCalled();
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    await press(trigger, "ArrowDown");
    await press(trigger, "Enter");
    expect(select).toHaveBeenCalledExactlyOnceWith("next");
  });

  it("blocks Enter when an already highlighted branch becomes occupied", async () => {
    const branches = ["main", "feature"];
    const { trigger, select } = picker(branches);
    await press(trigger, "ArrowDown");
    await press(trigger, "ArrowDown");
    expect(
      document.getElementById(trigger.getAttribute("aria-activedescendant")!)?.textContent,
    ).toBe("feature");
    picker(branches, new Map([["feature", "/worktrees/feature"]]), select);
    await press(trigger, "Enter");
    expect(select).not.toHaveBeenCalled();
  });

  it("skips unmounted occupied branches during typeahead and scrolls past their detail lines", async () => {
    const occupied = new Map(items.map(({ value }) => ["topic-" + value, "/worktrees/" + value]));
    const { trigger, select } = picker(["main", ...occupied.keys(), "next"], occupied);
    await press(trigger, "t");
    expect(select).not.toHaveBeenCalled();
    await press(trigger, "ArrowDown");
    const viewport = sizeViewport(46_066);
    expect(document.querySelectorAll("[role=option]").length).toBeLessThan(30);
    await press(trigger, "ArrowDown");
    expect(viewport.scrollTop).toBeGreaterThan(46_000 - viewport.clientHeight);
    expect(
      document.getElementById(trigger.getAttribute("aria-activedescendant")!)?.textContent,
    ).toBe("next");
    await press(trigger, "Enter");
    expect(select).toHaveBeenCalledExactlyOnceWith("next");
  });
});

async function openWorkspacePicker() {
  const add = vi.fn();
  const unbind = vi.fn();
  const select = vi.fn();
  const trigger = render(
    <TooltipProvider>
      <WorkspaceSelectorMenu
        labels={{
          selectWorkspace: "Choose",
          searchWorkspace: "Filter",
          addWorkspace: "Add",
          noWorkspace: "None",
          noMatches: "Empty",
          currentWorkspace: "Current",
        }}
        currentWorkspaceRoot="/999"
        workspaceBinding="project"
        availableWorkspaces={items.map(({ value, label }) => ({ path: "/" + value, label }))}
        onSelectWorkspace={select}
        onAddWorkspace={add}
        onSelectNoWorkspace={unbind}
      />
    </TooltipProvider>,
  ).querySelector("button")!;
  trigger.focus();
  await press(trigger, "ArrowDown");
  const input = document.querySelector<HTMLInputElement>("input[role=combobox]")!;
  sizeViewport();
  const active = () => document.getElementById(input.getAttribute("aria-activedescendant")!);
  return { trigger, input, active, add, unbind, select };
}

describe("Workspace selector", () => {
  it("moves through the fixed actions and wraps back into the virtual list in both directions", async () => {
    const { input, active, add, unbind, select } = await openWorkspacePicker();
    for (const label of ["Add", "None", "Option 0"]) {
      await press(input, "ArrowDown");
      expect(active()?.textContent).toBe(label);
    }
    for (const label of ["None", "Add", "Option 999"]) {
      await press(input, "ArrowUp");
      expect(active()?.textContent).toBe(label);
    }
    expect(document.activeElement).toBe(input);
    await press(input, "ArrowDown");
    await press(input, "Enter");
    expect(add).toHaveBeenCalledTimes(1);
    expect(unbind).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });

  it("does not invoke workspace actions through typeahead on a closed trigger", async () => {
    const { input, trigger, add, unbind, select } = await openWorkspacePicker();
    await press(input, "Escape");
    await press(trigger, "a");
    expect(add).not.toHaveBeenCalled();
    expect(unbind).not.toHaveBeenCalled();
    expect(select).not.toHaveBeenCalled();
  });
});
