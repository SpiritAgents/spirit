/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";

import type {
  DesktopExtensionListItem,
  DesktopExtensionSearch,
  DesktopExtensionSearchQueryRequest,
  DesktopExtensionSearchResult,
  DesktopSnapshot,
} from "@spiritagent/api/types";
import { pruneExtensionSearchCache } from "@/lib/extension-search";
import { QuickPickerFixture, type PickerProps } from "./quick-picker-fixture";

const notes: DesktopExtensionSearch = {
  id: "notes",
  name: "Notes",
  placeholder: "Search notes",
  emptyMessage: "No matching notes",
  authorization: "account",
};

function extension(
  search: DesktopExtensionSearch[],
  configured = true,
  override: Partial<DesktopExtensionListItem> = {},
): DesktopExtensionListItem {
  return {
    id: "test/notes",
    displayName: "Notebook",
    version: "1.0.0",
    enabled: true,
    supportedHosts: ["desktop"],
    authorizations: [{ id: "account", displayName: "Account", action: "sign-in", configured }],
    desktopSearch: search,
    ...override,
  };
}

function Picker({
  tab: initial = "all",
  extensions = [extension([notes])],
  ...props
}: Partial<PickerProps> & { extensions?: DesktopExtensionListItem[] }) {
  const [tab, setTab] = useState(initial);
  return (
    <>
      <button type="button" onClick={() => setTab(initial)}>
        Open
      </button>
      <QuickPickerFixture
        tab={tab}
        onTabChange={setTab}
        snapshot={{ extensionsList: extensions } as DesktopSnapshot}
        {...props}
      />
    </>
  );
}

const NOTES_TAB = "extension:test/notes/notes";
const note = (id: string, title = `Note ${id}`) => ({ id, title });
const result = (...items: DesktopExtensionSearchResult["groups"][number]["items"]) => ({
  groups: [{ items }],
});
const rows = () => screen.queryAllByRole("option").map((row) => row.textContent);
const groups = () => screen.getAllByRole("group").map((group) => group.getAttribute("aria-label"));
const type = (value: string) =>
  fireEvent.change(screen.getByRole("combobox"), { target: { value } });

/** Answers each query when the test says so. */
function queue() {
  const calls: {
    request: DesktopExtensionSearchQueryRequest;
    /** Without a value, the host replaced the query with a newer one. */
    resolve(value: DesktopExtensionSearchResult | null): Promise<void>;
    reject(): Promise<void>;
  }[] = [];
  const onQueryExtension = vi.fn(
    (request: DesktopExtensionSearchQueryRequest) =>
      new Promise<DesktopExtensionSearchResult | null>((resolve, reject) => {
        calls.push({
          request,
          resolve: (value) => act(async () => resolve(value)),
          reject: () => act(async () => reject(new Error("Failed"))),
        });
      }),
  );
  return { calls, onQueryExtension };
}

afterEach(() => pruneExtensionSearchCache([]));

test("All shows other sources first and sorts an extension's groups among them", async () => {
  const { calls, onQueryExtension } = queue();
  render(<Picker recentFiles={["a.ts"]} onQueryExtension={onQueryExtension} />);
  expect(groups()).toEqual(["Actions", "Files", "Settings"]);
  expect(calls[0]!.request).toMatchObject({ scope: "all", query: "", path: [] });
  await calls[0]!.resolve({
    groups: [{ items: [note("1")] }, { name: "Drafts", items: [note("2")] }],
  });
  expect(groups()).toEqual(["Actions", "Drafts", "Files", "Notes", "Settings"]);
  const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
  expect(tabs).toEqual(["All", "Actions", "Files", "Notes", "Settings", "Threads"]);
});

test("reopening shows the last results at once and replaces them after a refresh", async () => {
  const { calls, onQueryExtension } = queue();
  const onRunExtensionItem = vi.fn(async () => {});
  render(
    <Picker
      tab={NOTES_TAB}
      onQueryExtension={onQueryExtension}
      onRunExtensionItem={onRunExtensionItem}
    />,
  );
  expect(screen.getByRole("combobox").getAttribute("placeholder")).toBe("Search notes");
  expect(screen.getByText("Loading")).toBeTruthy();
  await calls[0]!.resolve(result(note("1"), note("2")));
  expect(rows()).toEqual(["Note 1", "Note 2"]);
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "ArrowDown" });
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Enter" });
  expect(onRunExtensionItem).toHaveBeenCalledExactlyOnceWith({
    extensionId: "test/notes",
    contributionId: "notes",
    id: "2",
    path: [],
  });
  expect(screen.queryByRole("combobox")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(rows()).toEqual(["Note 1", "Note 2"]);
  expect(screen.queryByText("Loading")).toBeNull();
  await calls[1]!.resolve(result(note("3"), note("1")));
  expect(rows()).toEqual(["Note 3", "Note 1"]);
});

test("typing narrows the listed results until the extension answers", async () => {
  const { calls, onQueryExtension } = queue();
  render(<Picker tab={NOTES_TAB} onQueryExtension={onQueryExtension} />);
  await calls[0]!.resolve(result(note("1", "Plan the trip"), note("2", "Groceries")));
  type("p");
  type("trip plan");
  expect(rows()).toEqual(["Plan the trip"]);
  await waitFor(() => expect(calls).toHaveLength(2));
  expect(calls[1]!.request.query).toBe("trip plan");
  await calls[1]!.resolve(result(note("3", "Unrelated title")));
  expect(rows()).toEqual(["Unrelated title"]);

  type("other");
  expect(screen.getByText("Loading")).toBeTruthy();
  await waitFor(() => expect(calls).toHaveLength(3));
  await calls[2]!.resolve({ groups: [] });
  expect(screen.getByText("No matching notes")).toBeTruthy();
});

test("typing right after reopening narrows the cached results", async () => {
  const { calls, onQueryExtension } = queue();
  render(<Picker tab={NOTES_TAB} onQueryExtension={onQueryExtension} />);
  await calls[0]!.resolve(result(note("1", "Plan the trip"), note("2", "Groceries")));
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  type("trip");
  expect(rows()).toEqual(["Plan the trip"]);
  await waitFor(() => expect(calls).toHaveLength(3));
  await calls[2]!.resolve(result(note("1", "Plan the trip"), note("3", "Pack for the trip")));
  // Results of the last query do not match, but the full list does.
  type("groceries");
  expect(rows()).toEqual(["Groceries"]);
});

test("pending queries prefer the last response and fall back to the full paginated list", async () => {
  const { calls, onQueryExtension } = queue();
  render(<Picker tab={NOTES_TAB} onQueryExtension={onQueryExtension} />);
  await calls[0]!.resolve({ ...result(note("1", "Project plan")), cursor: "2" });
  await calls[1]!.resolve(result(note("2", "Project notes")));
  type("plan");
  await waitFor(() => expect(calls).toHaveLength(3));
  await calls[2]!.resolve(result(note("3", "Project details")));

  type("project");
  expect(rows()).toEqual(["Project details"]);
  type("notes");
  expect(rows()).toEqual(["Project notes"]);
  expect(calls).toHaveLength(3);
});

test("a query that a newer one replaced loads again, and a failed one says so", async () => {
  const { calls, onQueryExtension } = queue();
  render(<Picker tab={NOTES_TAB} onQueryExtension={onQueryExtension} />);
  type("a");
  await waitFor(() => expect(calls).toHaveLength(2));
  // Back to the first query before the host has answered that it was replaced.
  type("");
  expect(calls).toHaveLength(3);
  expect(calls[2]!.request.query).toBe("");
  await calls[0]!.resolve(null);
  await calls[1]!.resolve(null);
  expect(screen.getByText("Loading")).toBeTruthy();
  type("a");
  await waitFor(() => expect(calls).toHaveLength(4));
  await calls[2]!.resolve(null);
  await calls[3]!.reject();
  expect(screen.getByText("Could not load results")).toBeTruthy();
});

test("the end of the list loads the next page into the groups it continues", async () => {
  const { calls, onQueryExtension } = queue();
  render(<Picker tab={NOTES_TAB} onQueryExtension={onQueryExtension} />);
  await calls[0]!.resolve({ groups: [{ name: "Work", items: [note("1")] }], cursor: "2" });
  expect(calls[1]!.request.cursor).toBe("2");
  await calls[1]!.resolve({
    groups: [
      { name: "Work", items: [note("1"), note("2")] },
      { name: "Home", items: [note("3")] },
    ],
  });
  expect(groups()).toEqual(["Work", "Home"]);
  expect(rows()).toEqual(["Note 1", "Note 2", "Note 3"]);
  expect(calls).toHaveLength(2);
});

test("an empty page loads the next one, and a failed page keeps the list without retrying", async () => {
  const { calls, onQueryExtension } = queue();
  render(<Picker tab={NOTES_TAB} onQueryExtension={onQueryExtension} />);
  await calls[0]!.resolve({ groups: [], cursor: "2" });
  expect(screen.getByText("Loading")).toBeTruthy();
  expect(calls[1]!.request.cursor).toBe("2");
  await calls[1]!.resolve({ ...result(note("1")), cursor: "3" });
  expect(calls[2]!.request.cursor).toBe("3");
  await calls[2]!.reject();
  expect(rows()).toEqual(["Note 1"]);
  expect(screen.getByText("Could not load results")).toBeTruthy();
  expect(calls).toHaveLength(3);
});

test("cursors that repeat stop loading pages", async () => {
  const { calls, onQueryExtension } = queue();
  render(<Picker tab={NOTES_TAB} onQueryExtension={onQueryExtension} />);
  await calls[0]!.resolve({ groups: [], cursor: "1" });
  await calls[1]!.resolve({ groups: [], cursor: "2" });
  await calls[2]!.resolve({ groups: [], cursor: "1" });
  expect(calls).toHaveLength(3);
  expect(screen.getByText("No matching notes")).toBeTruthy();
});

test("a highlighted last result out of view does not load the next page", async () => {
  const { calls, onQueryExtension } = queue();
  render(<Picker tab={NOTES_TAB} onQueryExtension={onQueryExtension} />);
  const items = Array.from({ length: 40 }, (_, i) => note(String(i)));
  await calls[0]!.resolve({ groups: [{ items }], cursor: "2" });
  // The highlighted row stays rendered, but jsdom never scrolls to it.
  const input = screen.getByRole("combobox");
  fireEvent.keyDown(input, { key: "ArrowUp" });
  await act(async () => fireEvent.scroll(screen.getByRole("listbox")));
  await waitFor(() => expect(rows().at(-1)).toBe("Note 39"));
  expect(rows().length).toBeLessThan(40);
  expect(calls).toHaveLength(1);
});

test("options stay open and refresh, and the way back shows the new value", async () => {
  let value = "Name";
  const onQueryExtension = vi.fn(async ({ path }: DesktopExtensionSearchQueryRequest) =>
    path.length
      ? result(...["Name", "Date"].map((title) => ({ id: title, title, checked: title === value })))
      : result({ id: "sort", title: "Sort", value, submenu: { placeholder: "Choose an order" } }),
  );
  const onRunExtensionItem = vi.fn(async ({ id }: { id: string }) => {
    value = id;
  });
  render(
    <Picker
      tab={NOTES_TAB}
      onQueryExtension={onQueryExtension}
      onRunExtensionItem={onRunExtensionItem}
    />,
  );
  fireEvent.click(await screen.findByText("Sort"));
  const input = screen.getByRole("combobox");
  expect(input.getAttribute("placeholder")).toBe("Choose an order");
  fireEvent.click(await screen.findByText("Date"));
  expect(onRunExtensionItem).toHaveBeenCalledWith(
    expect.objectContaining({ id: "Date", path: ["sort"] }),
  );
  await waitFor(() => expect(onQueryExtension).toHaveBeenCalledTimes(3));
  fireEvent.keyDown(input, { key: "Escape" });
  await waitFor(() => expect(rows()).toEqual(["SortDate"]));
});

test("a selection that finishes late reloads the list on screen", async () => {
  const { calls, onQueryExtension } = queue();
  let finish = () => {};
  const onRunExtensionItem = () => new Promise<void>((resolve) => (finish = resolve));
  render(
    <Picker
      tab={NOTES_TAB}
      onQueryExtension={onQueryExtension}
      onRunExtensionItem={onRunExtensionItem}
    />,
  );
  await calls[0]!.resolve(result({ id: "sort", title: "Sort", value: "Name", submenu: {} }));
  fireEvent.click(screen.getByText("Sort"));
  await calls[1]!.resolve(result({ id: "Date", title: "Date", checked: false }));
  fireEvent.click(screen.getByText("Date"));
  fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
  expect(rows()).toEqual(["SortName"]);
  expect(calls).toHaveLength(2);
  await act(async () => finish());
  expect(calls[2]!.request).toMatchObject({ path: [], query: "" });
  await calls[2]!.resolve(result({ id: "sort", title: "Sort", value: "Date", submenu: {} }));
  expect(rows()).toEqual(["SortDate"]);
});

test("an answer from before a selection does not replace its reload", async () => {
  const { calls, onQueryExtension } = queue();
  render(
    <Picker
      tab={NOTES_TAB}
      onQueryExtension={onQueryExtension}
      onRunExtensionItem={async () => {}}
    />,
  );
  const option = (value: string) =>
    result({ id: "archived", title: "Archived", value, checked: value === "Shown" });
  await calls[0]!.resolve(option("Hidden"));
  type("a");
  await waitFor(() => expect(calls).toHaveLength(2));
  await act(async () => void fireEvent.click(screen.getByText("Archived")));
  await calls[1]!.resolve(option("Hidden"));
  await waitFor(() => expect(calls).toHaveLength(3));
  await calls[2]!.resolve(option("Shown"));
  expect(rows()).toEqual(["ArchivedShown"]);
});

test("without its authorization, an extension only offers to connect in its own tab", () => {
  const onQueryExtension = vi.fn();
  const onInvokeExtensionAction = vi.fn(async () => {});
  render(
    <Picker
      extensions={[extension([notes], false)]}
      onQueryExtension={onQueryExtension}
      onInvokeExtensionAction={onInvokeExtensionAction}
    />,
  );
  expect(groups()).not.toContain("Notes");
  fireEvent.click(screen.getByRole("tab", { name: "Notes" }));
  fireEvent.click(screen.getByRole("option", { name: "Connect Notebook" }));
  expect(onInvokeExtensionAction).toHaveBeenCalledExactlyOnceWith({
    id: "test/notes",
    actionId: "sign-in",
    params: { authorizationId: "account" },
  });
  expect(onQueryExtension).not.toHaveBeenCalled();
});

test("declared items join a built-in tab and match without asking the extension", () => {
  const onQueryExtension = vi.fn();
  const commands: DesktopExtensionSearch = {
    id: "commands",
    name: "Note Commands",
    tab: "actions",
    items: [
      { id: "create", title: "新建笔记", searchText: "新建笔记 Create Note", suggested: true },
      { id: "archive", title: "归档笔记", searchText: "归档笔记 Archive Note" },
    ],
  };
  render(<Picker extensions={[extension([commands])]} onQueryExtension={onQueryExtension} />);
  const listed = () =>
    within(screen.getByRole("group", { name: "Note Commands" }))
      .getAllByRole("option")
      .map((row) => row.textContent);
  expect(screen.queryByRole("tab", { name: "Note Commands" })).toBeNull();
  expect(listed()).toEqual(["新建笔记"]);
  fireEvent.click(screen.getByRole("tab", { name: "Actions" }));
  expect(groups().at(-1)).toBe("Note Commands");
  expect(listed()).toEqual(["新建笔记", "归档笔记"]);
  type("note archive");
  expect(rows()).toEqual(["归档笔记"]);
  expect(onQueryExtension).not.toHaveBeenCalled();
});

test("removing the extension behind the open tab falls back to All", () => {
  const { rerender } = render(<Picker tab={NOTES_TAB} />);
  rerender(<Picker extensions={[extension([notes], true, { enabled: false })]} />);
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("All");
});
