/** @vitest-environment jsdom */

import "./setup";

import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

vi.mock("@/components/dream-graph-card", () => ({ DreamGraphCard: () => null }));
vi.mock("@/hooks/useAppearance", () => ({
  useAppearance: () => ({ appearance: "light", setAppearance: vi.fn() }),
}));

import type { SettingsRevealRequest } from "@/components/settings/settings-anchor";
import { listSettingsItems, type SettingsItemSource } from "@/components/settings/settings-items";
import { listSettingsSearchResults } from "@/components/settings/settings-search";
import { SettingsView } from "@/components/settings/settings-view";
import type { SettingsViewProps } from "@/components/settings/types";
import { ThreadSidebar } from "@/components/thread-sidebar";
import { settingsTabGroups } from "@/components/settings/settings-pages";
import { shouldTriggerSettingsEscapeShortcut } from "@/lib/desktop-keyboard-shortcut-eligibility";
import i18n, { changeLanguage } from "@/lib/i18n";
import type { DesktopSnapshot, ProviderInspectedInstanceDto } from "@spiritagent/api/types";
import { UiTestProviders } from "./ui-test-providers";

const EXTENSION = {
  id: "demo/notes",
  displayName: "Notes",
  enabled: true,
  desktopSettingsPage: { title: "Notes" },
  settingsSchema: [{ key: "folder", type: "string", title: "Notes Folder" }],
};

const source: SettingsItemSource = {
  snapshot: {
    workspaceBinding: "none",
    config: { providers: [] },
    dreams: { collector: { state: "idle" } },
    git: {},
    lsp: { providers: [{ id: "ts", displayName: "TypeScript", languages: [], status: "ready" }] },
    skillsList: [{ id: "s1", name: "review-helper", description: "", shortLabel: "a/b/SKILL.md" }],
    rulesList: [{ id: "r1", shortLabel: "rules/style.md" }],
    mcpServers: [{ name: "docs-server", scope: "user", enabled: false }],
    hooksList: [
      { id: "h1", scope: "user", event: "sessionStart", command: "run" },
      { id: "h2", scope: "workspace", event: "sessionEnd", command: "run" },
    ],
    remoteControl: {
      config: {},
      status: {},
      devices: [{ id: "d1", name: "Phone", customName: true }],
    },
    extensionsList: [EXTENSION],
  } as unknown as DesktopSnapshot,
  providerInstances: [
    { id: "p1", provider: "demo", label: "Demo Provider", status: "ready", models: [] },
  ] as unknown as ProviderInspectedInstanceDto[],
  providerCatalog: [],
};

beforeEach(() => {
  (window as unknown as { spiritDesktop?: object }).spiritDesktop = {
    platform: "darwin",
    flushRendererStorage: () => true,
  };
});

afterEach(() => {
  delete (window as unknown as { spiritDesktop?: object }).spiritDesktop;
});

test("a settings preview follows the visible page order and keeps bilingual matches", async () => {
  await act(() => changeLanguage("zh-Hans-CN"));
  try {
    const list = (limit?: number) =>
      listSettingsSearchResults(source, i18n.t, i18n.language, limit);
    const all = list();
    const nextPage = all.findIndex(({ page }) => page.id === "appearance");
    expect(nextPage).toBeGreaterThan(3);
    for (const limit of [0, 1, 3, nextPage, nextPage + 1, all.length - 1, all.length + 1]) {
      expect(list(limit)).toEqual(all.slice(0, limit));
    }
  } finally {
    await act(() => changeLanguage("en-US"));
  }
});

function view(props: Partial<SettingsViewProps>) {
  const settings = {
    activeModel: { providerId: "", name: "" },
    uiLocale: "en-US",
    translucency: "off",
    webHostEnabled: false,
    webHostHost: "127.0.0.1",
    webHostPort: 7788,
  };
  return (
    <UiTestProviders>
      <SettingsView
        {...({
          ...source,
          settings,
          apiReady: true,
          font: "system",
          onListDreamsOverview: async () => [],
          ...props,
        } as unknown as SettingsViewProps)}
      />
    </UiTestProviders>
  );
}

test.each(settingsTabGroups.flatMap(({ tabs }) => tabs.map(({ id }) => id)))(
  "every searchable setting has a row on the %s page",
  (tab) => {
    const { container } = render(view({ tab }));
    const rendered = Array.from(
      container.querySelectorAll<HTMLElement>("[data-settings-item]"),
      (row) => row.dataset.settingsItem,
    );
    const items = listSettingsItems(tab, source, i18n.t, i18n.language);
    expect(items.length).toBeGreaterThan(0);
    expect(rendered.toSorted()).toEqual(items.map(({ anchor }) => anchor).toSorted());
  },
);

test.each([
  ["an enabled control", "general", "systemNotifications", "settings-system-notifications"],
  ["the row when its control is disabled", "networks", "listenPort", null],
  ["the row rather than its delete button", "skills", "skill:s1", null],
] as const)("revealing a setting focuses %s", (_, tab, anchor, controlId) => {
  const { rerender } = render(view({ tab: "models" }));
  const revealRequest: SettingsRevealRequest = { anchor };
  rerender(view({ tab, revealRequest }));
  if (controlId) expect(document.activeElement?.id).toBe(controlId);
  else expect((document.activeElement as HTMLElement).dataset.settingsItem).toBe(anchor);

  // Later renders with the same request must not steal focus back.
  (document.activeElement as HTMLElement).blur();
  rerender(view({ tab, revealRequest }));
  expect(document.activeElement).toBe(document.body);
});

function sidebar(props: Partial<Parameters<typeof ThreadSidebar>[0]>) {
  return (
    <UiTestProviders>
      <ThreadSidebar
        narrow={false}
        mode="settings"
        settingsTab="general"
        sessions={[]}
        activeSessionId={null}
        onSelectSession={vi.fn()}
        onNewThread={vi.fn()}
        onOpenSettings={vi.fn()}
        settingsItemSource={source}
        {...props}
      />
    </UiTestProviders>
  );
}

const optionTexts = () => screen.getAllByRole("option").map((option) => option.textContent);

test("search replaces the menu and opens a result only on Enter", () => {
  const onSettingsSearchSelect = vi.fn();
  const { rerender } = render(sidebar({ onSettingsSearchSelect }));
  const input = screen.getByRole("combobox");

  fireEvent.change(input, { target: { value: "NOTE" } });
  expect(screen.queryByRole("navigation")).toBeNull();
  expect(optionTexts()).toEqual(["Notes", "Notes FolderNotes"]);

  const active = () =>
    document.getElementById(input.getAttribute("aria-activedescendant") ?? "")?.textContent;
  expect(active()).toBe("Notes");
  fireEvent.keyDown(input, { key: "ArrowUp" });
  expect(active()).toBe("Notes FolderNotes");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(active()).toBe("Notes");
  fireEvent.keyDown(input, { key: "ArrowDown" });
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
  expect(onSettingsSearchSelect).not.toHaveBeenCalled();

  fireEvent.keyDown(input, { key: "Enter" });
  expect(onSettingsSearchSelect).toHaveBeenCalledWith({
    page: { kind: "extension", id: EXTENSION.id },
    anchor: "extension-setting:folder",
  });

  fireEvent.change(input, { target: { value: "" } });
  expect(screen.getByRole("navigation")).toBeTruthy();

  fireEvent.change(input, { target: { value: "nothing-here" } });
  expect(screen.getByRole("status").textContent).toBe(i18n.t("app.noMatches"));

  // Leaving settings discards the search.
  rerender(sidebar({ mode: "sessions" }));
  rerender(sidebar({}));
  expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("");
});

test("search matches English titles as well as the localized ones it shows", async () => {
  await act(() => changeLanguage("zh-Hans-CN"));
  try {
    render(sidebar({}));
    const input = screen.getByRole("combobox");
    const page = i18n.t("settings.appearance");
    const result = [i18n.t("settings.reduceMotion") + page];
    for (const query of ["Reduce Motion", i18n.t("settings.reduceMotion")]) {
      fireEvent.change(input, { target: { value: query } });
      expect(optionTexts()).toEqual(result);
    }
    fireEvent.change(input, { target: { value: "appearance" } });
    expect(optionTexts()).toEqual([page, page + page]);
  } finally {
    await act(() => changeLanguage("en-US"));
  }
});

test("opening settings focuses the search without giving up Escape to leave", () => {
  const leaves: boolean[] = [];
  const onKeyDown = (event: KeyboardEvent) =>
    leaves.push(shouldTriggerSettingsEscapeShortcut(event, { activeSurface: "settings" }));
  window.addEventListener("keydown", onKeyDown);

  const { rerender } = render(sidebar({ mode: "sessions" }));
  rerender(sidebar({}));
  const input = screen.getByRole("combobox");
  expect(document.activeElement).toBe(input);

  fireEvent.change(input, { target: { value: "font" } });
  fireEvent.keyDown(input, { key: "Escape", isComposing: true });
  fireEvent.keyDown(input, { key: "Escape" });
  window.removeEventListener("keydown", onKeyDown);
  expect(leaves).toEqual([false, true]);
});
