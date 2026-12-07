/** @vitest-environment jsdom */

import "./setup";

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { TooltipProvider } from "@/components/ui/tooltip";
import { WorkspaceSelectorMenu } from "@/components/workspace-selector-menu";
import { clearTooltipItemInteractionSlots } from "@/hooks/tooltip-item-interaction-store";
import type { DesktopSnapshot } from "@/types";

const WORKSPACES: DesktopSnapshot["availableWorkspaces"] = [
  { path: "/Users/example/work/alpha", label: "alpha" },
  { path: "/Users/example/work/beta", label: "beta" },
];

let resizeCallbacks: Array<() => void> = [];
let hitElement: Element | null = null;
const originalElementFromPoint = document.elementFromPoint;

beforeEach(() => {
  resizeCallbacks = [];
  hitElement = null;
  document.elementFromPoint = vi.fn(() => hitElement);
  clearTooltipItemInteractionSlots();
  vi.stubGlobal(
    "PointerEvent",
    class extends MouseEvent {
      pointerType: string;
      constructor(type: string, init: PointerEventInit = {}) {
        super(type, init);
        this.pointerType = init.pointerType ?? "mouse";
      }
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private callback: ResizeObserverCallback;
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback;
      }
      observe() {
        resizeCallbacks.push(() => this.callback([], this as unknown as ResizeObserver));
      }
      unobserve() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.elementFromPoint = originalElementFromPoint;
  clearTooltipItemInteractionSlots();
});

function openMenu() {
  const trigger = screen.getByRole("button", { name: "Select Workspace" });
  fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0 });
  return screen.getByRole("menu");
}

test("renders workspace labels without path subtitles and supports filtering and selection", () => {
  const onSelectWorkspace = vi.fn();

  render(
    <TooltipProvider>
      <WorkspaceSelectorMenu
        currentWorkspaceRoot={WORKSPACES[0]!.path}
        workspaceBinding="project"
        availableWorkspaces={WORKSPACES}
        onSelectWorkspace={onSelectWorkspace}
      />
    </TooltipProvider>,
  );

  const menu = openMenu();

  expect(screen.getByRole("menuitem", { name: "alpha" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "beta" })).toBeTruthy();
  expect(menu.textContent).not.toContain("/Users/example/work/alpha");
  expect(menu.textContent).not.toContain("/Users/example/work/beta");

  const searchInput = screen.getByPlaceholderText("Search workspaces");
  fireEvent.change(searchInput, { target: { value: "work/beta" } });
  expect(screen.queryByRole("menuitem", { name: "alpha" })).toBeNull();

  const betaItem = screen.getByRole("menuitem", { name: "beta" });
  fireEvent.click(betaItem);
  expect(onSelectWorkspace).toHaveBeenCalledWith("/Users/example/work/beta");
});

test("sizes the workspace panel to its content height with a viewport-bounded max height", () => {
  render(
    <TooltipProvider>
      <WorkspaceSelectorMenu
        currentWorkspaceRoot={WORKSPACES[0]!.path}
        workspaceBinding="project"
        availableWorkspaces={WORKSPACES}
        onSelectWorkspace={() => {}}
        onAddWorkspace={() => {}}
        onSelectNoWorkspace={() => {}}
      />
    </TooltipProvider>,
  );

  const menu = openMenu();
  const contentTokens = menu.className.split(/\s+/);

  expect(contentTokens).toContain(
    "max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))]",
  );
  expect(contentTokens.some((token) => token.startsWith("h-"))).toBe(false);
  expect(contentTokens.some((token) => token.startsWith("min-h-") && token !== "min-h-0")).toBe(
    false,
  );

  const scrollArea = menu.querySelector<HTMLElement>('[data-slot="scroll-area"]');
  expect(scrollArea).toBeTruthy();
  const scrollAreaTokens = (scrollArea?.className ?? "").split(/\s+/);
  expect(scrollAreaTokens).toContain("flex");
  expect(scrollAreaTokens).toContain("flex-col");
  expect(scrollAreaTokens).toContain("flex-auto");
  expect(scrollAreaTokens).toContain("min-h-0");
  expect(scrollAreaTokens).toContain("[&>[data-radix-scroll-area-viewport]]:h-auto");
  expect(scrollAreaTokens).toContain("[&>[data-radix-scroll-area-viewport]]:flex-auto");
  expect(scrollAreaTokens).not.toContain("flex-1");
  expect(scrollAreaTokens).not.toContain("[&>[data-radix-scroll-area-viewport]]:h-full");
});

test("omits an empty footer container when no footer actions are visible", () => {
  render(
    <TooltipProvider>
      <WorkspaceSelectorMenu
        currentWorkspaceRoot={WORKSPACES[0]!.path}
        workspaceBinding="project"
        availableWorkspaces={WORKSPACES}
        onSelectWorkspace={() => {}}
        onSelectNoWorkspace={() => {}}
        showNoWorkspaceOption={false}
      />
    </TooltipProvider>,
  );

  const menu = openMenu();
  expect(menu.querySelector(".border-t")).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "Add Workspace" })).toBeNull();
  expect(screen.queryByRole("menuitem", { name: "No Workspace" })).toBeNull();
});

test("renders footer actions when enabled and invokes their callbacks", () => {
  const onAddWorkspace = vi.fn();
  const onSelectNoWorkspace = vi.fn();

  render(
    <TooltipProvider>
      <WorkspaceSelectorMenu
        currentWorkspaceRoot={WORKSPACES[0]!.path}
        workspaceBinding="project"
        availableWorkspaces={WORKSPACES}
        onSelectWorkspace={() => {}}
        onAddWorkspace={onAddWorkspace}
        onSelectNoWorkspace={onSelectNoWorkspace}
      />
    </TooltipProvider>,
  );

  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Add Workspace" }));
  expect(onAddWorkspace).toHaveBeenCalledTimes(1);

  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "No Workspace" }));
  expect(onSelectNoWorkspace).toHaveBeenCalledTimes(1);
});

test("truncated workspace label tooltip displays only the label", async () => {
  vi.useFakeTimers();

  const longWorkspace = {
    path: "/Users/example/projects/very-long-workspace-directory-name",
    label: "very-long-workspace-directory-name",
  };

  render(
    <TooltipProvider>
      <WorkspaceSelectorMenu
        currentWorkspaceRoot={longWorkspace.path}
        workspaceBinding="project"
        availableWorkspaces={[longWorkspace]}
        onSelectWorkspace={() => {}}
      />
    </TooltipProvider>,
  );

  openMenu();
  const item = screen.getByRole("menuitem", { name: longWorkspace.label });
  const labelSpan = item.querySelector("span") as HTMLSpanElement;
  Object.defineProperty(labelSpan, "scrollWidth", { value: 320, configurable: true });
  Object.defineProperty(labelSpan, "clientWidth", { value: 140, configurable: true });

  act(() => {
    for (const callback of resizeCallbacks) {
      callback();
    }
  });

  hitElement = item;
  fireEvent.pointerMove(item, { pointerType: "mouse", clientX: 20, clientY: 20 });
  fireEvent.pointerOver(item, { pointerType: "mouse", clientX: 20, clientY: 20 });

  await act(async () => {
    await vi.advanceTimersByTimeAsync(350);
  });

  const tooltip = document.querySelector<HTMLElement>('[data-slot="tooltip-content"]');
  expect(tooltip).toBeTruthy();
  expect(tooltip?.textContent).toBe(longWorkspace.label);
  expect(tooltip?.textContent).not.toContain(longWorkspace.path);
  const tooltipLabel = tooltip?.querySelector<HTMLElement>("span");
  expect(tooltipLabel?.className).toContain("min-w-0");
  expect(tooltipLabel?.className).toContain("max-w-full");
  expect(tooltipLabel?.className).toContain("break-words");
  expect(tooltipLabel?.className).not.toContain("max-w-xs");
});
