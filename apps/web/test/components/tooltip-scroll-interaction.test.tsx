/** @vitest-environment jsdom */

import "./setup";

import { useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  Tooltip,
  TooltipContent,
  TooltipItem,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  FilteredOverlayMenu,
  FilteredOverlayMenuTrigger,
} from "@/components/ui/filtered-overlay-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { clearTooltipItemInteractionSlots } from "@/hooks/tooltip-item-interaction-store";

const items = [{ id: "alpha" }, { id: "beta" }];
let hit: Element | null;
let hitTest: ReturnType<typeof vi.fn>;
const originalHitTest = document.elementFromPoint;
const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;

function Fixture({ delay = 0, showAlpha = true }: { delay?: number; showAlpha?: boolean }) {
  return (
    <TooltipProvider>
      <div data-testid="viewport" style={{ height: 40, overflowY: "auto" }}>
        <Tooltip getItemId={(item: (typeof items)[number]) => item.id} delayDuration={delay}>
          <Tooltip.Zone>
            {items
              .filter((item) => showAlpha || item.id !== "alpha")
              .map((item) => (
                <TooltipItem key={item.id} item={item}>
                  <button data-testid={item.id} type="button">
                    {item.id}
                  </button>
                </TooltipItem>
              ))}
            <div data-testid="gap">Group Label</div>
          </Tooltip.Zone>
          <TooltipContent>
            {(item) => (
              <div data-testid="detail">
                {(item as (typeof items)[number]).id}
                <button type="button">Detail Action</button>
              </div>
            )}
          </TooltipContent>
        </Tooltip>
      </div>
    </TooltipProvider>
  );
}

function MenuFixture({
  onDetailChange,
  alphaHasDetail = true,
}: {
  onDetailChange?: (value: string) => void;
  alphaHasDetail?: boolean;
}) {
  const [open, setOpen] = useState(true);
  return (
    <TooltipProvider>
      <FilteredOverlayMenu
        open={open}
        onOpenChange={setOpen}
        filterValue=""
        onFilterChange={() => {}}
        filterPlaceholder="Search Items"
        trigger={
          <FilteredOverlayMenuTrigger>
            <span>Items</span>
          </FilteredOverlayMenuTrigger>
        }
      >
        <Tooltip getItemId={(item: (typeof items)[number]) => item.id} delayDuration={0}>
          <Tooltip.Zone>
            {items.map((item) => (
              <TooltipItem
                key={item.id}
                item={item.id === "alpha" && !alphaHasDetail ? null : item}
              >
                <DropdownMenuItem data-testid={item.id}>{item.id}</DropdownMenuItem>
              </TooltipItem>
            ))}
          </Tooltip.Zone>
          <TooltipContent>
            {(item) => (
              <div data-testid="detail">
                {(item as (typeof items)[number]).id}
                {onDetailChange && (
                  <Select defaultValue="standard" onValueChange={onDetailChange}>
                    <SelectTrigger aria-label="Detail Mode">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="standard">Standard</SelectItem>
                      <SelectItem value="extended">Extended</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </div>
            )}
          </TooltipContent>
        </Tooltip>
      </FilteredOverlayMenu>
    </TooltipProvider>
  );
}

async function advance(milliseconds = 32) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

function moveTo(element: Element) {
  hit = element;
  fireEvent.pointerMove(element, { pointerType: "mouse", clientX: 20, clientY: 20 });
  fireEvent.pointerOver(element, { pointerType: "mouse", clientX: 20, clientY: 20 });
}

beforeEach(() => {
  vi.useFakeTimers();
  hit = null;
  hitTest = vi.fn(() => hit);
  document.elementFromPoint = hitTest;
  HTMLElement.prototype.scrollIntoView = vi.fn();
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
      observe() {}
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
  document.elementFromPoint = originalHitTest;
  HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  clearTooltipItemInteractionSlots();
});

test("scroll retargets an open detail without new pointer boundary events", async () => {
  render(<Fixture />);
  moveTo(screen.getByTestId("alpha"));
  await advance();
  expect(screen.getByTestId("detail").textContent).toContain("alpha");

  hit = screen.getByTestId("beta");
  hitTest.mockClear();
  fireEvent.scroll(screen.getByTestId("viewport"));
  fireEvent.scroll(screen.getByTestId("viewport"));
  await advance();

  expect(screen.getByTestId("detail").textContent).toContain("beta");
  expect(hitTest).toHaveBeenCalledTimes(1);
});

test("opening and switching details preserves the original row DOM", async () => {
  render(<Fixture />);
  const alpha = screen.getByTestId("alpha");
  const beta = screen.getByTestId("beta");
  alpha.focus();
  moveTo(alpha);
  await advance();
  expect(screen.getByTestId("alpha")).toBe(alpha);
  expect(document.activeElement).toBe(alpha);

  hit = beta;
  fireEvent.scroll(screen.getByTestId("viewport"));
  await advance();
  expect(screen.getByTestId("beta")).toBe(beta);
  expect(screen.getByTestId("alpha")).toBe(alpha);
});

test("scrolling onto a group label closes the previous detail", async () => {
  render(<Fixture />);
  moveTo(screen.getByTestId("alpha"));
  await advance();

  hit = screen.getByTestId("gap");
  fireEvent.scroll(screen.getByTestId("viewport"));
  await advance(300);

  expect(screen.queryByTestId("detail")).toBeNull();
});

test("scrolling within the same item does not restart its opening delay", async () => {
  render(<Fixture delay={100} />);
  moveTo(screen.getByTestId("alpha"));
  await advance(64);
  fireEvent.scroll(screen.getByTestId("viewport"));
  await advance(64);
  expect(screen.getByTestId("detail").textContent).toContain("alpha");
});

test("scroll replaces a pending opening target without showing the old detail", async () => {
  render(<Fixture delay={100} />);
  moveTo(screen.getByTestId("alpha"));
  await advance(64);
  hit = screen.getByTestId("beta");
  fireEvent.scroll(screen.getByTestId("viewport"));
  await advance(64);
  expect(screen.queryByTestId("detail")).toBeNull();
  await advance(64);
  expect(screen.getByTestId("detail").textContent).toContain("beta");
});

test("the detail remains open while its contents scroll or receive keyboard input", async () => {
  render(<Fixture />);
  moveTo(screen.getByTestId("alpha"));
  await advance();
  const detailButton = screen.getByRole("button", { name: "Detail Action" });
  moveTo(detailButton);
  await advance();
  fireEvent.scroll(screen.getByTestId("detail"));
  fireEvent.keyDown(detailButton, { key: "ArrowDown" });
  await advance(300);
  expect(screen.getByTestId("detail").textContent).toContain("alpha");
});

test("a portaled select remains part of its detail during scrolling", async () => {
  render(<Fixture />);
  moveTo(screen.getByTestId("alpha"));
  await advance();
  const select = document.createElement("div");
  select.setAttribute("data-slot", "select-content");
  document.body.append(select);
  try {
    moveTo(select);
    fireEvent.scroll(select);
    await advance(300);
    expect(screen.getByTestId("detail").textContent).toContain("alpha");
  } finally {
    select.remove();
  }
});

test("keyboard scrolling retains focus until an actual pointer input takes over", async () => {
  render(<MenuFixture />);
  await advance();
  moveTo(screen.getByTestId("alpha"));
  await advance();
  expect(document.activeElement).toBe(screen.getByTestId("alpha"));

  fireEvent.keyDown(screen.getByTestId("alpha"), { key: "ArrowDown" });
  expect(document.activeElement).toBe(screen.getByTestId("beta"));
  hit = screen.getByTestId("alpha");
  const viewport = document.querySelector("[data-radix-scroll-area-viewport]")!;
  fireEvent.scroll(viewport);
  // A browser may send a boundary event after keyboard scrolling at the old coordinates.
  fireEvent.pointerOver(hit, { pointerType: "mouse", clientX: 20, clientY: 20 });
  await advance(300);
  expect(document.activeElement).toBe(screen.getByTestId("beta"));
  expect(screen.queryByTestId("detail")).toBeNull();

  fireEvent.wheel(hit, { clientX: 20, clientY: 20, deltaY: 20 });
  fireEvent.scroll(viewport);
  await advance();
  expect(document.activeElement).toBe(screen.getByTestId("alpha"));
  expect(screen.getByTestId("detail").textContent).toContain("alpha");
});

test("missing elementFromPoint leaves pointer reconciliation without a hit", async () => {
  render(<Fixture />);
  Object.defineProperty(document, "elementFromPoint", { value: undefined, configurable: true });
  moveTo(screen.getByTestId("alpha"));
  await advance();
  expect(screen.queryByTestId("detail")).toBeNull();
});

test("scroll updates menu focus and removes the previous pointer highlight", async () => {
  render(<MenuFixture />);
  await advance();
  const alpha = screen.getByTestId("alpha");
  const beta = screen.getByTestId("beta");
  moveTo(alpha);
  await advance();
  hit = beta;
  fireEvent.scroll(document.querySelector("[data-radix-scroll-area-viewport]")!);
  await advance();
  expect(document.activeElement).toBe(beta);
  expect(screen.getByTestId("alpha")).toBe(alpha);
  expect(alpha.className).not.toContain("!bg-overlay-hover");
  expect(beta.className).toContain("!bg-overlay-hover");
  expect(screen.getByTestId("detail").textContent).toContain("beta");
});

test("menu rows without detail content keep their normal pointer focus highlight", async () => {
  render(<MenuFixture alphaHasDetail={false} />);
  await advance();
  const row = screen.getByTestId("alpha");
  moveTo(row);
  await advance();
  expect(document.activeElement).toBe(row);
  expect(row.className).toContain("focus:bg-overlay-hover");
  expect(screen.queryByTestId("detail")).toBeNull();
});

test("touch scrolling does not open hover content", async () => {
  render(<Fixture />);
  hit = screen.getByTestId("alpha");
  fireEvent.pointerOver(hit, { pointerType: "touch", clientX: 20, clientY: 20 });
  fireEvent.scroll(screen.getByTestId("viewport"));
  await advance(300);
  expect(screen.queryByTestId("detail")).toBeNull();
});

test("plain triggers keep their child and forwarded ref stable while opening", async () => {
  const ref = vi.fn();
  render(
    <TooltipProvider>
      <Tooltip delayDuration={0}>
        <TooltipTrigger asChild ref={ref}>
          <button data-testid="plain" type="button">
            Plain Trigger
          </button>
        </TooltipTrigger>
        <TooltipContent>
          <div data-testid="detail">Plain Detail</div>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>,
  );
  const trigger = screen.getByTestId("plain");
  ref.mockClear();
  moveTo(trigger);
  await advance();
  expect(screen.getByTestId("plain")).toBe(trigger);
  expect(ref).not.toHaveBeenCalled();
  expect(trigger.getAttribute("aria-describedby")).toBe(
    document.querySelector('[role="tooltip"]')?.id,
  );
});

test("keyboard focus opens item details, switches with focus, and closes on blur", async () => {
  render(<Fixture />);
  const alpha = screen.getByTestId("alpha");
  const beta = screen.getByTestId("beta");

  fireEvent.keyDown(document.body, { key: "Tab" });
  act(() => alpha.focus());
  await advance();
  expect(screen.getByTestId("detail").textContent).toContain("alpha");
  expect(alpha.parentElement?.getAttribute("aria-describedby")).toBe(
    document.querySelector('[role="tooltip"]')?.id,
  );

  fireEvent.keyDown(alpha, { key: "ArrowDown" });
  act(() => beta.focus());
  await advance();
  expect(screen.getByTestId("detail").textContent).toContain("beta");

  act(() => beta.blur());
  await advance(300);
  expect(screen.queryByTestId("detail")).toBeNull();
});

test("Escape dismisses keyboard-focused details without reopening on the same focus", async () => {
  render(<Fixture />);
  const alpha = screen.getByTestId("alpha");
  fireEvent.keyDown(document.body, { key: "Tab" });
  act(() => alpha.focus());
  await advance();
  expect(screen.getByTestId("detail")).toBeTruthy();

  fireEvent.keyDown(alpha, { key: "Escape" });
  await advance(300);
  expect(screen.queryByTestId("detail")).toBeNull();
});

test("pointer-induced focus does not open keyboard details", async () => {
  render(<Fixture />);
  const alpha = screen.getByTestId("alpha");
  fireEvent.pointerMove(alpha, { pointerType: "mouse", clientX: 20, clientY: 20 });
  act(() => alpha.focus());
  await advance(300);
  expect(screen.queryByTestId("detail")).toBeNull();
});

test("choosing an option inside a detail keeps both the detail and model menu open", async () => {
  const onDetailChange = vi.fn();
  render(<MenuFixture onDetailChange={onDetailChange} />);
  await advance();
  moveTo(screen.getByTestId("alpha"));
  await advance();
  const trigger = screen.getByRole("combobox", { name: "Detail Mode" });
  moveTo(trigger);
  await advance();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  await advance();
  const option = screen.getByRole("option", { name: "Extended" });
  act(() => option.focus());
  fireEvent.keyDown(option, { key: "Enter" });
  await advance(300);
  expect(onDetailChange).toHaveBeenCalledWith("extended");
  expect(screen.getByRole("menu")).toBeTruthy();
  expect(screen.getByTestId("detail").textContent).toContain("alpha");
  expect(screen.queryByRole("listbox")).toBeNull();
});

test("click-dismissed content stays closed until the pointer leaves its trigger zone", async () => {
  const { rerender } = render(<Fixture />);
  moveTo(screen.getByTestId("alpha"));
  await advance();
  fireEvent.pointerDown(screen.getByTestId("alpha"), {
    pointerType: "mouse",
    clientX: 20,
    clientY: 20,
  });
  // Updating timing must not unregister the still-mounted trigger zone.
  rerender(<Fixture delay={10} />);
  fireEvent.scroll(screen.getByTestId("viewport"));
  await advance(300);
  expect(screen.queryByTestId("detail")).toBeNull();

  moveTo(document.body);
  await advance();
  moveTo(screen.getByTestId("alpha"));
  await advance();
  expect(screen.getByTestId("detail").textContent).toContain("alpha");
});

test("removing the source row closes its hovered detail", async () => {
  const { rerender } = render(<Fixture />);
  moveTo(screen.getByTestId("alpha"));
  await advance();
  const detailButton = screen.getByRole("button", { name: "Detail Action" });
  moveTo(detailButton);
  await advance();
  fireEvent.keyDown(detailButton, { key: "ArrowDown" });
  rerender(<Fixture showAlpha={false} />);
  await advance(300);
  expect(screen.queryByTestId("detail")).toBeNull();
});

test("an opening timer waits for the pending scroll hit-test before showing content", async () => {
  render(<Fixture delay={100} />);
  moveTo(screen.getByTestId("alpha"));
  await advance(16);
  await advance(99);
  hit = screen.getByTestId("beta");
  fireEvent.scroll(screen.getByTestId("viewport"));
  await advance(1);
  expect(screen.queryByTestId("detail")).toBeNull();
  await advance(150);
  expect(screen.getByTestId("detail").textContent).toContain("beta");
});

function TriggerMenuFixture({
  suppressTooltipWhenOpen = true,
  withInnerTooltip = false,
}: {
  suppressTooltipWhenOpen?: boolean;
  withInnerTooltip?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <TooltipProvider>
      <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
        <Tooltip
          open={suppressTooltipWhenOpen && menuOpen ? false : undefined}
          delayDuration={0}
          disableHoverableContent
        >
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <button data-testid="menu-trigger" type="button">
                Work Location
              </button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            Select Work Location
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent side="top" align="start">
          {withInnerTooltip ? (
            <Tooltip delayDuration={0} disableHoverableContent>
              <TooltipTrigger asChild>
                <DropdownMenuItem data-testid="menu-option">Local</DropdownMenuItem>
              </TooltipTrigger>
              <TooltipContent side="right" sideOffset={8}>
                Local Detail
              </TooltipContent>
            </Tooltip>
          ) : (
            <DropdownMenuItem data-testid="menu-option">Local</DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  );
}

function getPortalTopLevelNode(element: Element): ChildNode | null {
  let node: ChildNode | null = element;
  while (node && node.parentNode !== document.body) {
    node = node.parentNode;
  }
  return node;
}

function isBehindInDomOrder(behind: Element, front: Element): boolean {
  const behindRoot = getPortalTopLevelNode(behind);
  const frontRoot = getPortalTopLevelNode(front);
  if (!behindRoot || !frontRoot) {
    return false;
  }
  return Boolean(behindRoot.compareDocumentPosition(frontRoot) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function getTooltipElement(): HTMLElement {
  const element = document.querySelector<HTMLElement>('[data-slot="tooltip-content"]');
  if (!element) {
    throw new Error("Expected tooltip-content element in DOM");
  }
  return element;
}

test("keyboard opening a dropdown menu closes a suppressed tooltip immediately and keeps it behind the menu", async () => {
  render(<TriggerMenuFixture suppressTooltipWhenOpen />);
  const trigger = screen.getByTestId("menu-trigger");
  trigger.getBoundingClientRect = () =>
    ({
      x: 100,
      y: 200,
      top: 200,
      left: 100,
      right: 200,
      bottom: 228,
      width: 100,
      height: 28,
      toJSON() {},
    }) as DOMRect;

  fireEvent.keyDown(document.body, { key: "Tab" });
  act(() => trigger.focus());
  await advance();

  const openTooltip = getTooltipElement();
  expect(openTooltip.getAttribute("data-state")).toBe("delayed-open");

  // Open the menu via keyboard (Enter triggers DropdownMenuTrigger onKeyDown).
  fireEvent.keyDown(trigger, { key: "Enter" });
  act(() => trigger.blur());
  await advance(16);

  const menu = screen.getByRole("menu");
  const closingTooltip = getTooltipElement();
  // Suppressed tooltip must start closing immediately (not stay open for 120ms).
  expect(closingTooltip.getAttribute("data-state")).toBe("closed");
  // Exiting tooltip must stay behind the newly opened menu in DOM order.
  expect(isBehindInDomOrder(closingTooltip, menu)).toBe(true);

  await advance(150);
  expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull();
});

test("blur-delayed tooltip exit keeps the tooltip behind an already-open menu", async () => {
  render(<TriggerMenuFixture suppressTooltipWhenOpen={false} />);
  const trigger = screen.getByTestId("menu-trigger");

  fireEvent.keyDown(document.body, { key: "Tab" });
  act(() => trigger.focus());
  await advance();
  expect(getTooltipElement().getAttribute("data-state")).toBe("delayed-open");

  fireEvent.keyDown(trigger, { key: "Enter" });
  act(() => trigger.blur());
  await advance(16);

  const menu = screen.getByRole("menu");
  expect(isBehindInDomOrder(getTooltipElement(), menu)).toBe(true);

  // Advance past closeDelayMs (120ms) into the 100ms exit linger window.
  await advance(130);
  const closingTooltip = getTooltipElement();
  expect(closingTooltip.getAttribute("data-state")).toBe("closed");
  expect(isBehindInDomOrder(closingTooltip, menu)).toBe(true);
});

test("mouse click opening a dropdown menu keeps the exiting tooltip behind the menu", async () => {
  render(<TriggerMenuFixture suppressTooltipWhenOpen />);
  const trigger = screen.getByTestId("menu-trigger");
  moveTo(trigger);
  await advance();
  expect(getTooltipElement().getAttribute("data-state")).toBe("delayed-open");

  fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0, clientX: 20, clientY: 20 });
  await advance(16);

  const menu = screen.getByRole("menu");
  const closingTooltip = getTooltipElement();
  expect(closingTooltip.getAttribute("data-state")).toBe("closed");
  expect(isBehindInDomOrder(closingTooltip, menu)).toBe(true);
});

test("opening a tooltip inside an open menu while the trigger tooltip is lingering layers the new tooltip above the menu", async () => {
  render(<TriggerMenuFixture suppressTooltipWhenOpen withInnerTooltip />);
  const trigger = screen.getByTestId("menu-trigger");
  moveTo(trigger);
  await advance();
  expect(getTooltipElement().textContent).toContain("Select Work Location");

  fireEvent.pointerDown(trigger, { pointerType: "mouse", button: 0, clientX: 20, clientY: 20 });
  await advance(16);
  const menu = screen.getByRole("menu");
  expect(getTooltipElement().getAttribute("data-state")).toBe("closed");
  expect(isBehindInDomOrder(getTooltipElement(), menu)).toBe(true);

  // Hover an item inside the menu while the previous tooltip is still within its 100ms exit linger.
  const option = screen.getByTestId("menu-option");
  moveTo(option);
  await advance(16);
  const innerTooltip = getTooltipElement();
  expect(innerTooltip.textContent).toContain("Local Detail");
  expect(isBehindInDomOrder(menu, innerTooltip)).toBe(true);
});

test("unmounting a trigger during exit keeps the frozen anchor rect instead of drifting to origin", async () => {
  const { rerender } = render(<Fixture showAlpha />);
  const alpha = screen.getByTestId("alpha");
  alpha.getBoundingClientRect = () =>
    ({
      x: 120,
      y: 240,
      top: 240,
      left: 120,
      right: 220,
      bottom: 268,
      width: 100,
      height: 28,
      toJSON() {},
    }) as DOMRect;

  moveTo(alpha);
  await advance();
  const wrapperBefore = getTooltipElement().parentElement as HTMLElement;
  expect(wrapperBefore.hasAttribute("data-radix-popper-content-wrapper")).toBe(true);
  const transformBefore = wrapperBefore.style.transform;

  // Simulate removing the hovered row (e.g. closing a menu or filtering a list) while closing.
  fireEvent.pointerDown(alpha, { pointerType: "mouse", button: 0, clientX: 130, clientY: 250 });
  rerender(<Fixture showAlpha={false} />);
  await advance(16);

  const closingTooltip = getTooltipElement();
  expect(closingTooltip.getAttribute("data-state")).toBe("closed");
  expect(closingTooltip.parentElement).toBe(wrapperBefore);
  expect((closingTooltip.parentElement as HTMLElement).style.transform).toBe(transformBefore);
});
