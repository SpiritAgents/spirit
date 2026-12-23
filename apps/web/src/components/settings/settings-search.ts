import type { TFunction } from "i18next";

import i18n from "@/lib/i18n";

import {
  extensionSettingsItem,
  listExtensionSettingsPages,
  listSettingsItems,
  type SettingsItem,
  type SettingsItemSource,
} from "./settings-items";

import { ExtensionSettingsIcon, settingsTabGroups, type SettingsPageIcon } from "./settings-pages";
import type { SettingsSidebarTab } from "@/components/thread-sidebar/types";

export type SettingsSearchTarget = {
  page: { kind: "tab"; id: SettingsSidebarTab } | { kind: "extension"; id: string };
  /** Null targets the page itself. */
  anchor: string | null;
};

type SettingsEntry = SettingsSearchTarget & {
  id: string;
  title: string;
  icon: SettingsPageIcon;
  /** Set on settings; absent on pages. */
  pageTitle?: string;
};

export type SettingsSearchResult = SettingsEntry & {
  /** Normalized title in the UI language and in English. */
  searchText: string;
};

function normalizeSearchText(value: string): string {
  return value.normalize("NFKC").toLowerCase();
}

function pageEntries(
  page: SettingsSearchTarget["page"],
  title: string,
  icon: SettingsPageIcon,
  items: readonly SettingsItem[],
): SettingsEntry[] {
  const id = (anchor: string | null) => JSON.stringify([page.kind, page.id, anchor]);
  return [
    { id: id(null), page, anchor: null, title, icon },
    ...items.map(({ anchor, label }) => ({
      id: id(anchor),
      page,
      anchor,
      title: label,
      icon,
      pageTitle: title,
    })),
  ];
}

function listSettingsEntries(
  source: SettingsItemSource,
  t: TFunction,
  language: string,
): SettingsEntry[] {
  return [
    ...settingsTabGroups.flatMap(({ tabs }) =>
      tabs.flatMap(({ id, labelKey, icon }) =>
        pageEntries(
          { kind: "tab", id },
          t(labelKey),
          icon,
          listSettingsItems(id, source, t, language),
        ),
      ),
    ),
    ...listExtensionSettingsPages(source.snapshot?.extensionsList).flatMap(
      ({ id, label, settings }) =>
        pageEntries(
          { kind: "extension", id },
          label,
          ExtensionSettingsIcon,
          settings.map(extensionSettingsItem),
        ),
    ),
  ];
}

/** Every page followed by its settings, in the order the settings menu shows them. */
export function listSettingsSearchResults(
  source: SettingsItemSource,
  t: TFunction,
  language: string,
): SettingsSearchResult[] {
  // The order does not depend on the language, so both lists line up.
  const english = listSettingsEntries(source, i18n.getFixedT("en-US"), "en-US");
  return listSettingsEntries(source, t, language).map((entry, index) => ({
    ...entry,
    searchText: normalizeSearchText(`${entry.title} ${english[index]!.title}`),
  }));
}

/** Keeps results that contain every word of the query; an empty query keeps them all. */
export function filterSettingsSearchResults<T extends SettingsSearchResult>(
  results: readonly T[],
  query: string,
): T[] {
  const words = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  return results.filter(({ searchText }) => words.every((word) => searchText.includes(word)));
}
