import { Compose } from "@spiritagent/icons/compose";
import { createElement, type ComponentType } from "react";
import { Languages, Palette, Terminal } from "lucide-react";
import { useTranslation } from "react-i18next";

import { QUICK_PICKER_ICON_CLASS, QuickPickerRow } from "@/components/quick-picker-row";
import type { ActionPickerItem } from "@/lib/action-picker";
import { resolveTaskIcon } from "@/lib/task-icon";
import { SLASH_ACTION_ICONS } from "@spiritagent/ui/composer";

type ActionPickerRowProps = {
  item: ActionPickerItem;
  /** Current value of a menu, or whether an option is the current one. */
  current?: string | boolean;
};

type ActionIcon = ComponentType<{
  className?: string;
  strokeWidth: number | string;
  "aria-hidden"?: boolean;
}>;

function actionIcon(item: ActionPickerItem): ActionIcon | undefined {
  switch (item.kind) {
    case "new-thread":
      return Compose;
    case "appearance-menu":
      return Palette;
    case "locale-menu":
      return Languages;
    case "task-menu":
      return Terminal;
    case "appearance-option":
    case "locale-option":
      return undefined;
    case "task-option": {
      const resolution = resolveTaskIcon(item.iconId);
      return resolution.kind === "none" ? undefined : resolution.component;
    }
    default:
      return SLASH_ACTION_ICONS[item.kind];
  }
}

export function ActionPickerRow({ item, current }: ActionPickerRowProps) {
  const { t } = useTranslation();
  const icon = actionIcon(item);
  return (
    <QuickPickerRow
      icon={
        icon &&
        createElement(icon, {
          className: QUICK_PICKER_ICON_CLASS,
          "aria-hidden": true,
          strokeWidth: 1.75,
        })
      }
      title={"labelKey" in item ? t(item.labelKey) : "label" in item ? item.label : item.name}
      detail={"detail" in item ? item.detail : undefined}
      value={typeof current === "string" ? current : undefined}
      submenu={"view" in item}
      checked={typeof current === "boolean" ? current : undefined}
    />
  );
}
