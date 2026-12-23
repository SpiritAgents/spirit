import type { TFunction } from "i18next";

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

export type SettingsSearchResult = SettingsSearchTarget & {
  id: string;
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

/** Every page followed by its settings, in the order the settings menu shows them. */
export function listSettingsSearchResults(
  source: SettingsItemSource,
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
    ...listExtensionSettingsPages(source.snapshot?.extensionsList).flatMap(
      ({ id, label, settings }) =>
        pageResults(
          { kind: "extension", id },
          label,
          ExtensionSettingsIcon,
          settings.map(extensionSettingsItem),
        ),
    ),
  ];
}

/** Keeps results whose title contains every word of the query; an empty query keeps them all. */
export function filterSettingsSearchResults<T extends SettingsSearchResult>(
  results: readonly T[],
  query: string,
): T[] {
  const words = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  return results.filter(({ title }) => {
    const text = normalizeSearchText(title);
    return words.every((word) => text.includes(word));
  });
}
