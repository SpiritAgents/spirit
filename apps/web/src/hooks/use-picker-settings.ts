import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { SettingsItemSource } from "@/components/settings/settings-items";
import {
  filterSettingsSearchResults,
  listSettingsSearchResults,
} from "@/components/settings/settings-search";

import { PICKER_PREVIEW_LIMIT, type PickerMode } from "./use-picker-files";

export function usePickerSettings(source: SettingsItemSource, mode: PickerMode, query: string) {
  const { snapshot, providerInstances, providerCatalog } = source;
  const { t, i18n } = useTranslation();
  const settings = useMemo(() => {
    if (mode === "off") return [];
    const results = listSettingsSearchResults(
      { snapshot, providerInstances, providerCatalog },
      t,
      i18n.language,
    ).map((result) => ({
      ...result,
      kind: "setting" as const,
      value: `setting:${result.id}`,
      label: result.title,
    }));
    return mode === "preview" ? results.slice(0, PICKER_PREVIEW_LIMIT) : results;
  }, [mode, snapshot, providerInstances, providerCatalog, t, i18n.language]);

  return useMemo(() => filterSettingsSearchResults(settings, query), [settings, query]);
}
