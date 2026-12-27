/** @vitest-environment jsdom */

import "./setup";
import { QuickPickerFixture, type PickerProps } from "./quick-picker-fixture";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";

import i18n from "@/lib/i18n";

function picker(overrides: Partial<PickerProps> = {}) {
  return <QuickPickerFixture tab="files" {...overrides} />;
}

function search(value: string) {
  fireEvent.change(screen.getByRole("combobox"), { target: { value } });
}

test.each([
  ["/notes.md", "/"],
  ["C:/notes.md", "C:/"],
])("a recent file at %s stays distinct from the workspace root", (path, root) => {
  const onOpenExternalFile = vi.fn();
  render(picker({ recentFiles: [path, "notes.md"], onOpenExternalFile }));
  screen.getByRole("option", { name: "notes.md" });
  fireEvent.click(screen.getByText(root));
  expect(onOpenExternalFile).toHaveBeenCalledExactlyOnceWith(path);
});

test("same-named files show their parent and still open by full path", () => {
  const onOpenWorkspaceFile = vi.fn();
  render(
    picker({
      searchWorkspaceFiles: () => ["notes.md", "docs/drafts/notes.md"],
      onOpenWorkspaceFile,
    }),
  );
  screen.getByRole("option", { name: "notes.md" });
  fireEvent.click(screen.getByText("docs/drafts"));
  expect(onOpenWorkspaceFile).toHaveBeenCalledExactlyOnceWith("docs/drafts/notes.md");
});

test("only project workspaces wait for indexing before reporting an empty search", async () => {
  const { rerender } = render(picker({ indexReady: false }));
  await screen.findByText(i18n.t("workspace.filePickerIndexing"));

  rerender(picker({ workspaceBinding: "none", workspaceRoot: "", indexReady: false }));
  await screen.findByText(i18n.t("workspace.filePickerEmpty"));
  search("/does/not/exist.txt");
  await screen.findByText(i18n.t("workspace.filePickerAbsolutePathNotFound"));
});

test("a late missing-file result cannot hide a re-entered path", async () => {
  const first = Promise.withResolvers<{ exists: boolean; isFile: boolean }>();
  const second = Promise.withResolvers<{ exists: boolean; isFile: boolean }>();
  const statHostTextFile = vi
    .fn<PickerProps["statHostTextFile"]>()
    .mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise);
  const onOpenExternalFile = vi.fn();
  render(
    picker({ workspaceBinding: "none", workspaceRoot: "", statHostTextFile, onOpenExternalFile }),
  );

  const path = "/notes/report.txt";
  search(path);
  search("");
  await act(async () => first.resolve({ exists: false, isFile: false }));
  search(path);
  expect(statHostTextFile).toHaveBeenCalledTimes(2);
  screen.getByRole("option", { name: /report\.txt/ });

  await act(async () => second.resolve({ exists: true, isFile: true }));
  fireEvent.click(screen.getByRole("option", { name: /report\.txt/ }));
  expect(onOpenExternalFile).toHaveBeenCalledWith(path);
});

test("reopening clears an in-flight query and validates recents once per open", async () => {
  const stat = Promise.withResolvers<{ exists: boolean; isFile: boolean }>();
  const statHostTextFile = vi.fn(() => stat.promise);
  const first = vi.fn();
  const next = vi.fn();
  const { rerender } = render(picker({ statHostTextFile, onValidateRecentFiles: first }));
  search("/notes/report.txt");
  expect(statHostTextFile).toHaveBeenCalledOnce();
  rerender(picker({ statHostTextFile, onValidateRecentFiles: next }));
  expect(first).toHaveBeenCalledOnce();
  expect(next).not.toHaveBeenCalled();

  rerender(picker({ tab: null, statHostTextFile, onValidateRecentFiles: next }));
  await act(async () => stat.resolve({ exists: false, isFile: false }));
  rerender(picker({ statHostTextFile, onValidateRecentFiles: next }));
  expect(next).toHaveBeenCalledOnce();
  expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("");
});

const files = Array.from({ length: 80 }, (_, index) => `src/module-${index}.ts`);

function sizeFileList(count: number, rowHeight = 35) {
  const list = screen.getByRole("listbox");
  Object.defineProperties(list, {
    clientHeight: { value: 280 },
    scrollHeight: { value: count * rowHeight + 4 },
    scrollTo: {
      value: ({ top }: ScrollToOptions) => {
        list.scrollTop = top ?? 0;
      },
    },
  });
  return list;
}

function activeFile(input: HTMLElement) {
  return document.getElementById(input.getAttribute("aria-activedescendant")!);
}

test("keyboard navigation uses measured row heights on the first open", () => {
  const original = HTMLElement.prototype.getBoundingClientRect;
  const rect = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockImplementation(function (this: HTMLElement) {
      return this.firstElementChild?.getAttribute("role") === "option"
        ? new DOMRect(0, 0, 320, 44)
        : original.call(this);
    });
  try {
    render(picker({ recentFiles: files }));
    const list = sizeFileList(files.length, 44);
    fireEvent.scroll(list);
    const input = screen.getByRole("combobox");
    fireEvent.keyDown(input, { key: "PageDown" });
    expect(activeFile(input)?.contains(screen.getByText("module-10.ts"))).toBe(true);
    expect(list.scrollTop).toBeLessThanOrEqual(4 + 10 * 44);
    expect(list.scrollTop + list.clientHeight).toBeGreaterThanOrEqual(4 + 11 * 44);
  } finally {
    rect.mockRestore();
  }
});

test("keyboard navigation opens results outside the initial window and keeps the active file mounted", async () => {
  const onOpenWorkspaceFile = vi.fn();
  render(picker({ searchWorkspaceFiles: () => files, onOpenWorkspaceFile }));
  const input = screen.getByRole("combobox");
  const list = sizeFileList(files.length);
  expect(screen.queryByText("module-20.ts")).toBeNull();
  for (let i = 0; i < 2; i++) fireEvent.keyDown(input, { key: "PageDown" });
  const active = await screen.findByText("module-20.ts");
  expect(activeFile(input)?.contains(active)).toBe(true);
  expect(list.scrollTop).toBeGreaterThan(0);
  list.scrollTop = 0;
  fireEvent.scroll(list);
  expect(active.isConnected).toBe(true);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenWorkspaceFile).toHaveBeenCalledExactlyOnceWith(files[20]);
});

test("refreshing recent files keeps the keyboard target visible when its position changes", async () => {
  const onOpenWorkspaceFile = vi.fn();
  const show = (recentFiles: string[]) => picker({ recentFiles, onOpenWorkspaceFile });
  const { rerender } = render(show(files));
  const input = screen.getByRole("combobox");
  const list = sizeFileList(files.length);
  fireEvent.keyDown(input, { key: "ArrowDown", metaKey: true });
  await screen.findByText("module-79.ts");

  const reordered = [...files.slice(40), ...files.slice(0, 40)];
  rerender(show(reordered));
  const target = await screen.findByText("module-79.ts");
  expect(activeFile(input)?.contains(target)).toBe(true);
  const start = reordered.indexOf(files[79]) * 35 + 4;
  expect(list.scrollTop).toBeLessThanOrEqual(start);
  expect(list.scrollTop + list.clientHeight).toBeGreaterThanOrEqual(start + 35);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenWorkspaceFile).toHaveBeenCalledExactlyOnceWith(files[79]);
});

test("a new search after paging shows and opens the first result in the new list", async () => {
  const matches = Array.from({ length: 80 }, (_, index) => `src/match-${index}.ts`);
  const onOpenWorkspaceFile = vi.fn();
  render(
    picker({
      searchWorkspaceFiles: (query) => (query === "@" ? files : matches),
      onOpenWorkspaceFile,
    }),
  );
  const input = screen.getByRole("combobox");
  const list = sizeFileList(files.length);
  fireEvent.keyDown(input, { key: "PageDown" });
  fireEvent.keyDown(input, { key: "PageDown" });
  expect(list.scrollTop).toBeGreaterThan(0);
  search("match");
  const first = await screen.findByText("match-0.ts");
  expect(activeFile(input)?.contains(first)).toBe(true);
  expect(list.scrollTop).toBe(0);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenWorkspaceFile).toHaveBeenCalledExactlyOnceWith(matches[0]);
});

test("clearing a match at the end of the list reveals and opens the first file", () => {
  const onOpenWorkspaceFile = vi.fn();
  render(picker({ recentFiles: files, onOpenWorkspaceFile }));
  const input = screen.getByRole("combobox");
  const list = sizeFileList(files.length);
  search("79");
  expect(activeFile(input)?.contains(screen.getByText("module-79.ts"))).toBe(true);
  search("");
  expect(activeFile(input)?.contains(screen.getByText("module-0.ts"))).toBe(true);
  expect(list.scrollTop).toBe(0);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenWorkspaceFile).toHaveBeenCalledExactlyOnceWith(files[0]);
});

test("a new search reveals the first file even when the top match stays the same", () => {
  render(picker({ recentFiles: files }));
  const input = screen.getByRole("combobox");
  const list = sizeFileList(files.length);
  list.scrollTop = 1400;
  fireEvent.scroll(list);
  search("module");
  expect(activeFile(input)?.contains(screen.getByText("module-0.ts"))).toBe(true);
  expect(list.scrollTop).toBe(0);
});

test("wheel scrolling tracks a stationary pointer until the next keyboard command", () => {
  const onOpenWorkspaceFile = vi.fn();
  render(picker({ recentFiles: files, onOpenWorkspaceFile }));
  const input = screen.getByRole("combobox");
  const list = sizeFileList(files.length);
  const original = document.elementFromPoint;
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    fireEvent.keyDown(input, { key: "ArrowDown" });
    let hit = screen.getByText("module-3.ts");
    document.elementFromPoint = () => hit;
    fireEvent.wheel(list, { clientX: 48, clientY: 124, deltaY: 1 });
    act(() => vi.advanceTimersToNextFrame());
    expect(activeFile(input)?.contains(hit)).toBe(true);

    hit = screen.getByText("module-4.ts");
    fireEvent.scroll(list);
    act(() => vi.advanceTimersToNextFrame());
    expect(activeFile(input)?.contains(hit)).toBe(true);

    fireEvent.wheel(list, { clientX: 48, clientY: 124, deltaY: -1 });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.scroll(list);
    act(() => vi.advanceTimersToNextFrame());
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onOpenWorkspaceFile).toHaveBeenCalledExactlyOnceWith(files[3]);
  } finally {
    vi.useRealTimers();
    document.elementFromPoint = original;
  }
});
