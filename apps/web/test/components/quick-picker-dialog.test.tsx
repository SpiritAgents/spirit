/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { expect, test, vi } from "vitest";
import i18n, { changeLanguage } from "@/lib/i18n";
import { QuickPickerFixture, type PickerProps } from "./quick-picker-fixture";

function Picker({ tab: initial = "all", ...props }: Partial<PickerProps>) {
  const [tab, setTab] = useState(initial);
  return <QuickPickerFixture tab={tab} onTabChange={setTab} {...props} />;
}

const recentFiles = ["a.ts", "b.ts", "c.ts", "d.ts"];
const sessions = [
  ["Newest", "/repos/alpha"],
  ["Loose", "/home/user"],
  ["Isolated", "/repos/beta.worktrees/quick-fix"],
  ["Oldest", "/repos/alpha/"],
].map(([displayName, workspaceRoot], index) => ({
  sessionId: `session-${index}`,
  displayName,
  workspaceRoot,
  modifiedAtUnixMs: 100 - index,
  transcriptPath: "",
}));
function select(name: string) {
  fireEvent.click(screen.getByRole("tab", { name }));
}
function group(name: string) {
  return within(screen.getByRole("group", { name }));
}

test("switching from a recent file to All starts at the first action", () => {
  const onSelect = vi.fn();
  const onOpenWorkspaceFile = vi.fn();
  render(
    <Picker
      tab="files"
      recentFiles={recentFiles}
      onSelect={onSelect}
      onOpenWorkspaceFile={onOpenWorkspaceFile}
    />,
  );
  const input = screen.getByRole("combobox");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  select("All");
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: "new-thread" }));
  expect(onOpenWorkspaceFile).not.toHaveBeenCalled();
});

test("All previews New Thread and the first three entries of the Files tab", () => {
  const searchWorkspaceFiles = () => ["a.ts", "indexed-1.ts", "indexed-2.ts", "indexed-3.ts"];
  const show = (recent: string[]) => (
    <Picker recentFiles={recent} searchWorkspaceFiles={searchWorkspaceFiles} />
  );
  const rows = (name: string) =>
    group(name)
      .getAllByRole("option")
      .map((row) => row.textContent);
  const { rerender } = render(show(recentFiles));
  expect(rows("Actions")).toEqual(["New Thread"]);
  expect(rows("Files")).toEqual(["a.ts", "b.ts", "c.ts"]);
  rerender(show(["b.ts", "a.ts"]));
  expect(rows("Files")).toEqual(["b.ts", "a.ts", "indexed-1.ts"]);
  rerender(show([]));
  expect(rows("Files")).toEqual(["a.ts", "indexed-1.ts", "indexed-2.ts"]);
});

test("Files reuses the preview search until its query or index changes", () => {
  const search = vi.fn(() => ["first.ts", "second.ts", "third.ts", "fourth.ts"]);
  const show = (recentFiles: string[], searchWorkspaceFiles = search) => (
    <Picker recentFiles={recentFiles} searchWorkspaceFiles={searchWorkspaceFiles} />
  );
  const { rerender } = render(show(["recent.ts"]));
  expect(group("Files").queryByText("fourth.ts")).toBeNull();
  select("Files");
  expect(screen.getByText("fourth.ts")).toBeTruthy();

  rerender(show(["updated.ts"]));
  expect(screen.getAllByRole("option")[0]!.textContent).toBe("updated.ts");
  expect(search).toHaveBeenCalledExactlyOnceWith("@");

  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: "first" } });
  fireEvent.change(input, { target: { value: "first " } });
  expect(search).toHaveBeenCalledTimes(2);
  expect(search).toHaveBeenLastCalledWith("@first");

  const refreshed = vi.fn(() => ["first-new.ts"]);
  rerender(show([], refreshed));
  expect(refreshed).toHaveBeenCalledExactlyOnceWith("@first");
  expect(screen.getByText("first-new.ts")).toBeTruthy();
  expect(screen.queryByText("first.ts")).toBeNull();
});

test("Tab and Shift+Tab cycle through scopes while retaining the focused query and root grouping", () => {
  render(<Picker tab="threads" searchWorkspaceFiles={() => ["appearance.ts"]} />);
  const input = screen.getByRole("combobox", { name: "Search threads" }) as HTMLInputElement;
  fireEvent.change(input, { target: { value: "appearance" } });
  const cycle = (shiftKey = false) => fireEvent.keyDown(input, { key: "Tab", shiftKey });
  cycle();
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("All");
  expect(group("Actions").getByText("Appearance")).toBeTruthy();
  expect(group("Files").getByText("appearance.ts")).toBeTruthy();
  expect(group("Settings").getAllByText("Appearance").length).toBeGreaterThan(0);
  expect(screen.getAllByRole("group")).toHaveLength(3);
  cycle();
  expect(input.placeholder).toBe("Search actions");
  expect(screen.queryByText("appearance.ts")).toBeNull();
  cycle();
  expect(input.placeholder).toBe("Search files");
  cycle(true);
  cycle(true);
  cycle(true);
  expect(input.placeholder).toBe("Search threads");
  expect(input.value).toBe("appearance");
  expect(document.activeElement).toBe(input);
  select("Actions");
  expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Actions");
  expect(document.activeElement).toBe(input);
});

test("All navigates across groups and can open the last indexed match", async () => {
  const onOpenWorkspaceFile = vi.fn();
  const matches = Array.from({ length: 80 }, (_, i) => "new-" + i + ".ts");
  render(<Picker searchWorkspaceFiles={() => matches} onOpenWorkspaceFile={onOpenWorkspaceFile} />);
  const input = screen.getByRole("combobox");
  const list = screen.getByRole("listbox");
  Object.defineProperties(list, {
    clientHeight: { value: 280 },
    scrollHeight: { value: 3000 },
    scrollTo: {
      value: ({ top }: ScrollToOptions) => {
        list.scrollTop = top ?? 0;
      },
    },
  });
  fireEvent.change(input, { target: { value: "new" } });
  const active = () =>
    document.getElementById(input.getAttribute("aria-activedescendant")!)?.textContent;
  expect(active()).toContain("New Thread");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(active()).toContain(matches[0]);
  fireEvent.keyDown(input, { key: "ArrowDown", metaKey: true });
  await screen.findByText(matches[79]);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenWorkspaceFile).toHaveBeenCalledExactlyOnceWith(matches[79]);
});

test("a submenu entered from All returns to the combined results without losing the main query", () => {
  render(<Picker recentFiles={["Appearance.ts"]} />);
  const input = screen.getByRole("combobox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "appearance" } });
  fireEvent.click(group("Actions").getByText("Appearance"));
  expect(input.value).toBe("");
  expect(screen.queryByText("Appearance.ts")).toBeNull();
  fireEvent.keyDown(input, { key: "Escape" });
  expect(input.value).toBe("appearance");
  expect(group("Files").getByText("Appearance.ts")).toBeTruthy();
});

test("Threads lists every workspace by recent activity and opens the chosen thread", () => {
  const onOpenThread = vi.fn();
  render(<Picker tab="threads" sessions={sessions} onOpenThread={onOpenThread} />);
  const rows = () => screen.getAllByRole("option").map((row) => row.textContent);
  expect(rows()).toEqual(["Newestalpha", "Loose", "Isolatedbeta", "Oldestalpha"]);
  const input = screen.getByRole("combobox");
  fireEvent.change(input, { target: { value: " OLD" } });
  expect(rows()).toEqual(["Oldestalpha"]);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenThread).toHaveBeenCalledExactlyOnceWith("session-3");
});

test("Threads and Files match the words of a query in any order", () => {
  const session = { ...sessions[0]!, displayName: "Fix the quick picker" };
  render(<Picker tab="threads" sessions={[session]} recentFiles={["quick-picker.ts"]} />);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "picker quick" } });
  const rows = () => screen.getAllByRole("option").map((row) => row.textContent);
  expect(rows()).toEqual(["Fix the quick pickeralpha"]);
  select("Files");
  expect(rows()).toEqual(["quick-picker.ts"]);
});

test("All previews the three latest threads and searches the rest", () => {
  render(<Picker sessions={sessions} />);
  const titles = () =>
    group("Threads")
      .getAllByRole("option")
      .map((row) => row.textContent);
  expect(titles()).toEqual(["Newestalpha", "Loose", "Isolatedbeta"]);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "oldest" } });
  expect(titles()).toEqual(["Oldestalpha"]);
});

test("Settings lists every page with its settings and opens the chosen one", () => {
  const onOpenSetting = vi.fn();
  render(<Picker tab="settings" onOpenSetting={onOpenSetting} />);
  const rows = () => screen.getAllByRole("option").map((row) => row.textContent);
  expect(rows().slice(0, 3)).toEqual([
    "General",
    "UI LanguageGeneral",
    "Composer PredictionsGeneral",
  ]);
  const input = screen.getByRole("combobox", { name: "Search settings" });
  fireEvent.change(input, { target: { value: "motion" } });
  expect(rows()).toEqual(["Reduce MotionAppearance"]);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onOpenSetting).toHaveBeenCalledExactlyOnceWith({
    page: { kind: "tab", id: "appearance" },
    anchor: "reduceMotion",
  });
});

test("All previews the first three entries of the Settings tab and searches the rest", () => {
  render(<Picker />);
  const rows = () =>
    group("Settings")
      .getAllByRole("option")
      .map((row) => row.textContent);
  expect(rows()).toEqual(["General", "UI LanguageGeneral", "Composer PredictionsGeneral"]);
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "listen port" } });
  expect(rows()).toEqual(["Listen PortRemote Control"]);
});

test("Settings matches English titles in other languages", async () => {
  await act(() => changeLanguage("zh-Hans-CN"));
  try {
    render(<Picker tab="settings" />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "language" } });
    expect(screen.getAllByRole("option").map((row) => row.textContent)).toContain(
      i18n.t("settings.uiLocale") + i18n.t("settings.general"),
    );
  } finally {
    await act(() => changeLanguage("en-US"));
  }
});

test.each([
  { language: "en-US", order: ["Actions", "Files", "Settings", "Threads"] },
  { language: "ko", order: ["설정", "스레드", "작업", "파일"] },
  // Stroke order, the default for Traditional Chinese, would put 動作 first.
  { language: "zh-Hant-TW", order: ["檔案", "動作", "設定", "執行緒"] },
] as const)("sources sort by their $language labels", async ({ language, order }) => {
  await act(() => changeLanguage(language));
  try {
    render(<Picker sessions={sessions} recentFiles={recentFiles} />);
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual([i18n.t("quickPicker.all"), ...order]);
    const groups = screen.getAllByRole("group").map((entry) => entry.getAttribute("aria-label"));
    expect(groups).toEqual(order);
  } finally {
    await act(() => changeLanguage("en-US"));
  }
});
