import type { TFunction } from "i18next";

import {
  extensionSettingsItem,
  listSettingsItems,
  type SettingsItem,
  type SettingsItemSource,
} from "@/components/settings/settings-items";

import { ExtensionSettingsIcon, settingsTabGroups, type SettingsPageIcon } from "./settings-pages";
import type { SettingsSidebarTab } from "./types";

export type SettingsSearchTarget = {
  page: { kind: "tab"; id: SettingsSidebarTab } | { kind: "extension"; id: string };
  /** Null targets the page itself. */
  anchor: string | null;
};

export type SettingsSearchResult = SettingsSearchTarget & {
  title: string;
  icon: SettingsPageIcon;
  /** Set on settings; absent on pages. */
  pageTitle?: string;
};

function normalizeSearchText(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase();
}

function pageResults(
  page: SettingsSearchTarget["page"],
  title: string,
  icon: SettingsPageIcon,
  items: readonly SettingsItem[],
): SettingsSearchResult[] {
  return [
    { page, anchor: null, title, icon },
    ...items.map(({ anchor, label }) => ({ page, anchor, title: label, icon, pageTitle: title })),
  ];
}

/** Every page followed by its settings, in the order the settings menu shows them. */
export function listSettingsSearchResults(
  source: SettingsItemSource,
  extensionPages: readonly { id: string; label: string }[],
  t: TFunction,
  language: string,
): SettingsSearchResult[] {
  return [
    ...settingsTabGroups.flatMap(({ tabs }) =>
      tabs.flatMap(({ id, labelKey, icon }) =>
        pageResults(
          { kind: "tab", id },
          t(labelKey),
          icon,
          listSettingsItems(id, source, t, language),
        ),
      ),
    ),
    ...extensionPages.flatMap(({ id, label }) =>
      pageResults(
        { kind: "extension", id },
        label,
        ExtensionSettingsIcon,
        (source.snapshot?.extensionsList.find((item) => item.id === id)?.settingsSchema ?? []).map(
          extensionSettingsItem,
        ),
      ),
    ),
  ];
}

/** Keeps results whose title contains every word of the query. */
export function filterSettingsSearchResults(
  results: readonly SettingsSearchResult[],
  query: string,
): SettingsSearchResult[] {
  const words = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  return results.filter(({ title }) => {
    const text = normalizeSearchText(title);
    return words.every((word) => text.includes(word));
  });
}
