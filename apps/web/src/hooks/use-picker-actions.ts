import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import {
  ACTION_PICKER_GROUP_LABEL_KEYS,
  buildActionPickerItems,
  groupActionPickerRootItems,
  type ActionPickerItem,
  type ActionPickerTaskItem,
  type ActionPickerView,
} from "@/lib/action-picker";
import type { PickerSection } from "@/lib/picker-entries";

import type { PickerMode } from "./use-picker-files";

export type PickerActionSource = {
  taskItems?: readonly ActionPickerTaskItem[];
  isItemDisabled?(item: ActionPickerItem): boolean;
  shouldIncludeItem?(item: ActionPickerItem): boolean;
};

/** Root actions come in their own groups, unless `label` puts them all in one. */
export function usePickerActions(
  { taskItems, isItemDisabled, shouldIncludeItem }: PickerActionSource,
  mode: PickerMode,
  query: string,
  view: ActionPickerView,
  label?: string,
): PickerSection[] {
  const { t } = useTranslation();
  return useMemo(() => {
    if (mode === "off") return [];
    const toSection = (items: readonly ActionPickerItem[], label?: string): PickerSection => ({
      label,
      entries: items.map((item) => ({
        kind: "action",
        value: item.id,
        label: "labelKey" in item ? t(item.labelKey) : "label" in item ? item.label : item.name,
        disabled: isItemDisabled?.(item),
        detail: item.kind === "task-option" ? item.detail : undefined,
        item,
      })),
    });
    const items = buildActionPickerItems(query, t, view, taskItems).filter(
      (item) =>
        (mode !== "preview" || item.kind === "new-thread") && (shouldIncludeItem?.(item) ?? true),
    );
    return label || view !== "root"
      ? [toSection(items, label)]
      : groupActionPickerRootItems(items).map(({ group, items }) =>
          toSection(items, t(ACTION_PICKER_GROUP_LABEL_KEYS[group])),
        );
  }, [mode, query, view, label, taskItems, isItemDisabled, shouldIncludeItem, t]);
}
