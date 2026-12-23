import { Check } from "@spiritagent/icons/check";
import { ChevronRight } from "@spiritagent/icons/chevron-right";
import type { ReactNode } from "react";

import {
  DESKTOP_OVERLAY_LIST_ITEM_SECONDARY,
  DESKTOP_PICKER_ITEM_FOREGROUND,
  DESKTOP_PICKER_ITEM_TONE,
} from "@/lib/desktop-chrome";
import { DESKTOP_LIST_ITEM_PRIMARY_CLASS } from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";

export const QUICK_PICKER_ICON_CLASS = cn("size-3.5 shrink-0", DESKTOP_PICKER_ITEM_FOREGROUND);

type QuickPickerRowProps = {
  icon?: ReactNode;
  title: string;
  /** Where the result lives, such as a thread's workspace or a setting's page. */
  parent?: string | null;
  detail?: string;
  /** Current value, shown at the end of the row. */
  value?: string;
  submenu?: boolean;
  checked?: boolean;
};

export function QuickPickerRow({
  icon,
  title,
  parent,
  detail,
  value,
  submenu,
  checked,
}: QuickPickerRowProps) {
  const heading = (
    <span
      className={cn(
        "min-w-0 truncate",
        DESKTOP_PICKER_ITEM_FOREGROUND,
        DESKTOP_LIST_ITEM_PRIMARY_CLASS,
      )}
      title={detail ? title : undefined}
    >
      {title}
    </span>
  );
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
      {detail?.trim() ? (
        <>
          {icon ? <span className="flex h-5 shrink-0 items-center self-start">{icon}</span> : null}
          <div className="flex min-w-0 flex-1 flex-col">
            {heading}
            <span className={DESKTOP_OVERLAY_LIST_ITEM_SECONDARY} title={detail}>
              {detail}
            </span>
          </div>
        </>
      ) : (
        <>
          {icon}
          {heading}
        </>
      )}
      {parent ? (
        // Titles can fill the row, so the parent keeps its width and the title truncates.
        <span className="max-w-2/5 shrink-0 truncate text-xs text-muted-foreground">{parent}</span>
      ) : null}
      {value || submenu || checked !== undefined ? (
        <span className="ms-auto flex min-w-0 max-w-2/5 shrink-0 items-center gap-2">
          {value ? (
            <span
              className={cn(
                "min-w-0 truncate text-xs text-muted-foreground",
                DESKTOP_PICKER_ITEM_TONE,
              )}
            >
              {value}
            </span>
          ) : null}
          {submenu ? (
            <ChevronRight
              className={cn(
                "size-3.5 shrink-0 text-popover-foreground rtl:scale-x-[-1]",
                DESKTOP_PICKER_ITEM_TONE,
              )}
              aria-hidden
              strokeWidth={1.75}
            />
          ) : null}
          {checked !== undefined ? (
            <Check
              className={cn("size-4 shrink-0 text-popover-foreground", !checked && "opacity-0")}
              aria-hidden
              strokeWidth={1.75}
            />
          ) : null}
        </span>
      ) : null}
    </div>
  );
}
