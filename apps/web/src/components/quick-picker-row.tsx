import type { SpiritIconComponent } from "@spiritagent/icons";
import type { LucideIcon } from "lucide-react";

import { DESKTOP_PICKER_ITEM_FOREGROUND } from "@/lib/desktop-chrome";
import { DESKTOP_LIST_ITEM_PRIMARY_CLASS } from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";

type QuickPickerRowProps = {
  icon: LucideIcon | SpiritIconComponent;
  title: string;
  /** Where the result lives, such as a thread's workspace or a setting's page. */
  parent?: string | null;
};

export function QuickPickerRow({ icon: Icon, title, parent }: QuickPickerRowProps) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
      <Icon
        className={cn("size-3.5 shrink-0", DESKTOP_PICKER_ITEM_FOREGROUND)}
        aria-hidden
        strokeWidth={1.75}
      />
      <span
        className={cn(
          "min-w-0 truncate",
          DESKTOP_PICKER_ITEM_FOREGROUND,
          DESKTOP_LIST_ITEM_PRIMARY_CLASS,
        )}
      >
        {title}
      </span>
      {parent ? (
        // Titles can fill the row, so the parent keeps its width and the title truncates.
        <span className="max-w-2/5 shrink-0 truncate text-xs text-muted-foreground">{parent}</span>
      ) : null}
    </div>
  );
}
