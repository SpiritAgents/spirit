/** @vitest-environment jsdom */

import "./setup";
import { QuickPickerFixture } from "./quick-picker-fixture";

import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import type {
  DesktopExtensionListItem,
  DesktopExtensionSearchItem,
  DesktopSnapshot,
} from "@spiritagent/api/types";

type DeclaredSearchItem = DesktopExtensionSearchItem & { searchText: string };

const baseItems: DeclaredSearchItem[] = Array.from({ length: 80 }, (_, index) => ({
  id: `item-${index}`,
  title: `Entry ${index}`,
  searchText: `entry ${index}`,
}));

type ListOptions = { disabledId?: string; items?: DeclaredSearchItem[] };

function makeSnapshot(items: DeclaredSearchItem[]): DesktopSnapshot {
  const ext: DesktopExtensionListItem = {
    id: "test/entries",
    displayName: "Entries",
    version: "1.0.0",
    enabled: true,
    supportedHosts: ["desktop"],
    desktopSearch: [
      {
        id: "entries",
        name: "Entries",
        placeholder: "Search entries",
        items,
      },
    ],
  };
  return { extensionsList: [ext] } as DesktopSnapshot;
}

function openEntries(options: ListOptions = {}) {
  const onRunExtensionItem = vi.fn(async () => {});
  const onTabChange = vi.fn();
  const show = ({ disabledId, items = baseItems }: ListOptions) => {
    const resolvedItems = disabledId
      ? items.map((item) => (item.id === disabledId ? { ...item, disabled: true } : item))
      : items;
    return (
      <QuickPickerFixture
        tab="extension:test/entries/entries"
        onTabChange={onTabChange}
        onSelect={vi.fn()}
        onSavePatch={vi.fn()}
        snapshot={makeSnapshot(resolvedItems)}
        onRunExtensionItem={onRunExtensionItem}
      />
    );
  };
  const { rerender } = render(show(options));
  return {
    input: screen.getByRole("combobox"),
    onRunExtensionItem,
    onTabChange,
    refresh: (next: ListOptions = options) => rerender(show(next)),
  };
}

function sizeEntryList() {
  const list = screen.getByRole("listbox");
  Object.defineProperties(list, {
    clientHeight: { value: 280 },
    scrollHeight: { value: baseItems.length * 35 + 4 },
    scrollTo: {
      value: ({ top }: ScrollToOptions) => {
        list.scrollTop = top ?? 0;
      },
    },
  });
  return list;
}

test("an equivalent list refresh keeps the focused entry in view and runs it once", async () => {
  const { input, refresh, onRunExtensionItem, onTabChange } = openEntries();
  const list = sizeEntryList();
  fireEvent.keyDown(input, { key: "ArrowDown", metaKey: true });
  await screen.findByText("Entry 79");
  const offset = list.scrollTop;
  expect(offset).toBeGreaterThan(0);

  refresh();
  const target = await screen.findByText("Entry 79");
  expect(
    document.getElementById(input.getAttribute("aria-activedescendant")!)?.contains(target),
  ).toBe(true);
  expect(list.scrollTop).toBe(offset);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onRunExtensionItem).toHaveBeenCalledExactlyOnceWith({
    extensionId: "test/entries",
    contributionId: "entries",
    id: "item-79",
    path: [],
  });
  expect(onTabChange).toHaveBeenCalledExactlyOnceWith(null);
});

test.each([
  { disabledId: undefined, first: 0 },
  { disabledId: "item-0", first: 1 },
])(
  "clearing a single match reveals and runs the first enabled entry at index $first",
  ({ disabledId, first }) => {
    const { input, onRunExtensionItem } = openEntries({ disabledId });
    const list = sizeEntryList();
    fireEvent.change(input, { target: { value: "79" } });
    expect(screen.getByRole("option").textContent).toBe("Entry 79");
    fireEvent.change(input, { target: { value: "" } });
    const target = screen.getByRole("option", { name: baseItems[first]!.title });
    expect(input.getAttribute("aria-activedescendant")).toBe(target.id);
    expect(list.scrollTop).toBeLessThanOrEqual(4 + first * 35);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onRunExtensionItem).toHaveBeenCalledExactlyOnceWith({
      extensionId: "test/entries",
      contributionId: "entries",
      id: baseItems[first]!.id,
      path: [],
    });
  },
);

test("adding item descriptions keeps a visible keyboard target in view and respects manual scrolling", () => {
  const { input, refresh, onRunExtensionItem } = openEntries();
  const list = sizeEntryList();
  fireEvent.keyDown(input, { key: "PageDown" });
  const target = screen.getByRole("option", { name: "Entry 10" });
  expect(input.getAttribute("aria-activedescendant")).toBe(target.id);
  refresh({
    items: baseItems.map((item, index) => (index < 8 ? { ...item, description: "Build" } : item)),
  });
  const start = 4 + 8 * 48 + 2 * 35;
  expect(input.getAttribute("aria-activedescendant")).toBe(target.id);
  expect(list.scrollTop).toBeLessThanOrEqual(start);
  expect(list.scrollTop + list.clientHeight).toBeGreaterThanOrEqual(start + 35);
  list.scrollTop = 1500;
  fireEvent.scroll(list);
  refresh();
  expect(list.scrollTop).toBe(1500);
  expect(document.getElementById(input.getAttribute("aria-activedescendant")!)?.textContent).toBe(
    baseItems[10]!.title,
  );
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onRunExtensionItem).toHaveBeenCalledExactlyOnceWith({
    extensionId: "test/entries",
    contributionId: "entries",
    id: "item-10",
    path: [],
  });
});

test("entry activation respects the current disabled state for keyboard and click", () => {
  const { input, refresh, onRunExtensionItem, onTabChange } = openEntries();
  fireEvent.keyDown(input, { key: "ArrowDown" });
  refresh({ disabledId: "item-1" });
  fireEvent.keyDown(input, { key: "Enter" });
  fireEvent.click(screen.getByRole("option", { name: "Entry 1" }));
  expect(onRunExtensionItem).not.toHaveBeenCalled();
  expect(onTabChange).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("option", { name: "Entry 2" }));
  expect(onRunExtensionItem).toHaveBeenCalledExactlyOnceWith({
    extensionId: "test/entries",
    contributionId: "entries",
    id: "item-2",
    path: [],
  });
  expect(onTabChange).toHaveBeenCalledExactlyOnceWith(null);
});

test.each([
  { entry: baseItems[0]!, top: -10 },
  { entry: baseItems[3]!, top: 95 },
])(
  "clipped option $entry.title can be clicked without moving the highlight on hover",
  ({ entry, top }) => {
    const { input, onRunExtensionItem, onTabChange } = openEntries();
    const list = screen.getByRole("listbox");
    const clipped = screen.getByRole("option", { name: entry.title });
    const middle = screen.getByRole("option", { name: "Entry 1" });
    list.getBoundingClientRect = () => new DOMRect(0, 0, 320, 110);
    clipped.getBoundingClientRect = () => new DOMRect(0, top, 320, 35);
    middle.getBoundingClientRect = () => new DOMRect(0, 25, 320, 35);

    fireEvent.pointerMove(middle, { pointerType: "mouse" });
    expect(input.getAttribute("aria-activedescendant")).toBe(middle.id);
    fireEvent.pointerMove(clipped, { pointerType: "mouse" });
    expect(input.getAttribute("aria-activedescendant")).toBe(middle.id);
    fireEvent.click(clipped);
    expect(onRunExtensionItem).toHaveBeenCalledExactlyOnceWith({
      extensionId: "test/entries",
      contributionId: "entries",
      id: entry.id,
      path: [],
    });
    expect(onTabChange).toHaveBeenCalledExactlyOnceWith(null);
  },
);
