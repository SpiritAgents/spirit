import { Compose } from "@spiritagent/icons/compose";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { Languages, Palette, Terminal } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  DESKTOP_COMMAND_PALETTE_ITEM_FOREGROUND,
  DESKTOP_COMMAND_PALETTE_ITEM_TONE,
  DESKTOP_OVERLAY_LIST_ITEM_SECONDARY,
} from "@/lib/desktop-chrome";
import { cn } from "@spiritagent/ui/cn";
import {
  isAppearanceMenuAction,
  isLocaleOptionAction,
  isNewThreadAction,
  isSlashActionPaletteItem,
  isTaskMenuAction,
  isTaskOptionAction,
  isAppearanceOptionAction,
  type ActionPaletteItem,
} from "@/lib/action-palette";
import { SLASH_ACTION_ICONS, type SlashActionKind } from "@spiritagent/ui/composer";
import { resolveTaskIcon, type TaskIconResolution } from "@/lib/task-icon";

type ActionPickerRowProps = {
  item: ActionPaletteItem;
  currentValueLabel?: string;
};

const actionPickerIconClass = cn("size-3.5 shrink-0", DESKTOP_COMMAND_PALETTE_ITEM_FOREGROUND);
const actionPickerPrimaryTitleClass = cn(
  "min-w-0 truncate",
  DESKTOP_COMMAND_PALETTE_ITEM_FOREGROUND,
);

function SlashActionIcon({ kind }: { kind: SlashActionKind }) {
  const Icon = SLASH_ACTION_ICONS[kind];
  return <Icon className={actionPickerIconClass} aria-hidden strokeWidth={1.75} />;
}

function TaskOptionIcon({ resolution }: { resolution: TaskIconResolution }) {
  if (resolution.kind === "lucide" || resolution.kind === "spirit") {
    const Icon = resolution.component;
    return (
      <Icon className={cn("mt-[3px]", actionPickerIconClass)} aria-hidden strokeWidth={1.75} />
    );
  }
  return null;
}

export function ActionPickerRow({ item, currentValueLabel }: ActionPickerRowProps) {
  const { t } = useTranslation();

  if (isNewThreadAction(item)) {
    return (
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <Compose className={actionPickerIconClass} aria-hidden strokeWidth={1.75} />
        <span className={actionPickerPrimaryTitleClass}>{t(item.labelKey)}</span>
      </div>
    );
  }

  if (isAppearanceMenuAction(item) || isTaskMenuAction(item)) {
    const Icon =
      item.kind === "appearance-menu"
        ? Palette
        : item.kind === "locale-menu"
          ? Languages
          : Terminal;
    return (
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <Icon className={actionPickerIconClass} aria-hidden strokeWidth={1.75} />
        <span className={actionPickerPrimaryTitleClass}>{t(item.labelKey)}</span>
        <span
          className={cn(
            "ms-auto min-w-0 truncate text-xs text-muted-foreground",
            DESKTOP_COMMAND_PALETTE_ITEM_TONE,
          )}
        >
          {currentValueLabel}
        </span>
        <ChevronRight
          className={cn(
            "size-3.5 shrink-0 text-popover-foreground rtl:scale-x-[-1]",
            DESKTOP_COMMAND_PALETTE_ITEM_TONE,
          )}
          aria-hidden
          strokeWidth={1.75}
        />
      </div>
    );
  }

  if (isAppearanceOptionAction(item) || isLocaleOptionAction(item)) {
    return (
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        <span className={actionPickerPrimaryTitleClass}>{t(item.labelKey)}</span>
      </div>
    );
  }

  if (isTaskOptionAction(item)) {
    const resolution = resolveTaskIcon(item.iconId);
    return (
      <div className="flex min-w-0 flex-1 items-start gap-2 overflow-hidden">
        {resolution.kind !== "none" ? <TaskOptionIcon resolution={resolution} /> : null}
        <div className="min-w-0 flex-1">
          <div className={actionPickerPrimaryTitleClass} title={item.label}>
            {item.label}
          </div>
          {item.detail?.trim() ? (
            <div className={DESKTOP_OVERLAY_LIST_ITEM_SECONDARY} title={item.detail}>
              {item.detail}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  if (!isSlashActionPaletteItem(item)) {
    return null;
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
      <SlashActionIcon kind={item.kind} />
      <span className={actionPickerPrimaryTitleClass}>{item.name}</span>
    </div>
  );
}
