import { MessageCircle } from "lucide-react";

import { DESKTOP_PICKER_ITEM_FOREGROUND } from "@/lib/desktop-chrome";
import { DESKTOP_LIST_ITEM_PRIMARY_CLASS } from "@/lib/desktop-typography";
import { cn } from "@spiritagent/ui/cn";

type ThreadPickerRowProps = {
  title: string;
  workspace: string | null;
};

export function ThreadPickerRow({ title, workspace }: ThreadPickerRowProps) {
  return (
    <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
      <MessageCircle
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
      {workspace ? (
        // Titles can fill the row, so the workspace keeps its width and the title truncates.
        <span className="max-w-2/5 shrink-0 truncate text-xs text-muted-foreground">
          {workspace}
        </span>
      ) : null}
    </div>
  );
}
