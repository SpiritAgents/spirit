import type { TFunction } from "i18next";

import i18n from "@/lib/i18n";
import { matchesSearchWords, normalizeSearchText, searchWords } from "@/lib/search-words";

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

function listSettingsEntries(
  source: SettingsItemSource,
  t: TFunction,
  language: string,
  limit: number,
): SettingsEntry[] {
  const entries: SettingsEntry[] = [];
  if (limit <= 0) return entries;

  function appendPage(
    page: SettingsSearchTarget["page"],
    title: string,
    icon: SettingsPageIcon,
    items: readonly SettingsItem[],
  ) {
    const id = (anchor: string | null) => JSON.stringify([page.kind, page.id, anchor]);
    entries.push({ id: id(null), page, anchor: null, title, icon });
    for (const { anchor, label } of items) {
      if (entries.length >= limit) break;
      entries.push({ id: id(anchor), page, anchor, title: label, icon, pageTitle: title });
    }
  }

  for (const { tabs } of settingsTabGroups) {
    for (const { id, labelKey, icon } of tabs) {
      appendPage(
        { kind: "tab", id },
        t(labelKey),
        icon,
        listSettingsItems(id, source, t, language),
      );
      if (entries.length >= limit) return entries;
    }
  }
  for (const { id, label, settings } of listExtensionSettingsPages(
    source.snapshot?.extensionsList,
  )) {
    appendPage(
      { kind: "extension", id },
      label,
      ExtensionSettingsIcon,
      settings.map(extensionSettingsItem),
    );
    if (entries.length >= limit) break;
  }
  return entries;
}

/** Each page followed by its settings in menu order. A preview skips all later pages. */
export function listSettingsSearchResults(
  source: SettingsItemSource,
  t: TFunction,
  language: string,
  limit = Number.POSITIVE_INFINITY,
): SettingsSearchResult[] {
  // The order does not depend on the language, so both lists line up.
  const english = listSettingsEntries(source, i18n.getFixedT("en-US"), "en-US", limit);
  return listSettingsEntries(source, t, language, limit).map((entry, index) => ({
    ...entry,
    searchText: normalizeSearchText(`${entry.title} ${english[index]!.title}`),
  }));
}

/** Keeps results that contain every word of the query; an empty query keeps them all. */
export function filterSettingsSearchResults<T extends SettingsSearchResult>(
  results: readonly T[],
  query: string,
): T[] {
  const words = searchWords(query);
  return results.filter(({ searchText }) => matchesSearchWords(searchText, words));
}
