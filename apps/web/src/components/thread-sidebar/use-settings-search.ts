import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { SettingsItemSource } from "@/components/settings/settings-items";

import {
  filterSettingsSearchResults,
  listSettingsSearchResults,
  type SettingsSearchTarget,
} from "./settings-search";

export function useSettingsSearch({
  enabled,
  source,
  extensionSettingsItems,
  onSelect,
}: {
  enabled: boolean;
  source: SettingsItemSource | undefined;
  extensionSettingsItems: readonly { id: string; label: string }[];
  onSelect?: (target: SettingsSearchTarget) => void;
}) {
  const { t, i18n } = useTranslation();
  const listId = useId();
  const [query, setQueryState] = useState("");
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const setQuery = (next: string) => {
    setQueryState(next);
    setHighlightedIndex(0);
  };
  if (!enabled && query) {
    setQuery("");
  }

  const active = enabled && query.trim().length > 0;
  const allResults = useMemo(
    () =>
      active && source
        ? listSettingsSearchResults(source, extensionSettingsItems, t, i18n.language)
        : [],
    [active, source, extensionSettingsItems, t, i18n.language],
  );
  const items = useMemo(() => filterSettingsSearchResults(allResults, query), [allResults, query]);

  return {
    active,
    listId,
    query,
    setQuery,
    items,
    selectedIndex: Math.min(highlightedIndex, Math.max(0, items.length - 1)),
    onSelectedIndexChange: setHighlightedIndex,
    onSelect: (index: number) => {
      const item = items[index];
      if (item) onSelect?.({ page: item.page, anchor: item.anchor });
    },
  };
}

export type SettingsSearch = ReturnType<typeof useSettingsSearch>;
