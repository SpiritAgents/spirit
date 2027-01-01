import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type {
  SettingsItemSnapshot,
  SettingsItemSource,
} from "@/components/settings/settings-items";

import {
  filterSettingsSearchResults,
  listSettingsSearchResults,
  type SettingsSearchTarget,
} from "@/components/settings/settings-search";

// Provider settings can arrive before the first snapshot. Keep the empty case
// distinct so a present workspace binding narrows all of the selected fields.
const EMPTY_SNAPSHOT: { [Key in keyof SettingsItemSnapshot]?: undefined } = {};

function useSettingsIndex(source: SettingsItemSource | undefined) {
  const { t, i18n } = useTranslation();
  const { providerInstances, providerCatalog, snapshot } = source ?? {};
  const {
    workspaceBinding,
    extensionsList,
    hooksList,
    lsp,
    mcpServers,
    remoteControl,
    rulesList,
    skillsList,
  } = snapshot ?? EMPTY_SNAPSHOT;
  return useMemo(() => {
    if (!providerInstances || !providerCatalog) return [];
    const settings =
      workspaceBinding === undefined
        ? null
        : {
            workspaceBinding,
            extensionsList,
            hooksList,
            lsp,
            mcpServers,
            remoteControl,
            rulesList,
            skillsList,
          };
    return listSettingsSearchResults(
      { snapshot: settings, providerInstances, providerCatalog },
      t,
      i18n.language,
    );
  }, [
    providerInstances,
    providerCatalog,
    workspaceBinding,
    extensionsList,
    hooksList,
    lsp,
    mcpServers,
    remoteControl,
    rulesList,
    skillsList,
    t,
    i18n.language,
  ]);
}

export function useSettingsSearch({
  enabled,
  source,
  onSelect,
}: {
  enabled: boolean;
  source: SettingsItemSource | undefined;
  onSelect?: (target: SettingsSearchTarget) => void;
}) {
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
  const allResults = useSettingsIndex(active ? source : undefined);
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
