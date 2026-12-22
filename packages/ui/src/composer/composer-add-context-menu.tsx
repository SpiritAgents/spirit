import { Paperclip } from "@spiritagent/icons/paperclip";
import { Plus } from "@spiritagent/icons/plus";
import { useState } from "react";

import { AtSign, Slash } from "lucide-react";

import { Button } from "../button.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../dropdown-menu.js";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip.js";
import {
  DESKTOP_COMPOSER_GHOST_HOVER,
  DESKTOP_OVERLAY_LIST_LIST_PADDING,
  instantHoverMotionClass,
} from "../chrome.js";
import { useComposerLabels } from "./labels.js";
import { cn } from "../cn.js";

type ComposerAddContextMenuProps = {
  disabled?: boolean;
  canPickLocalFile?: boolean;
  onPickLocalFile(): void | Promise<void>;
  onInsertMention(): void;
  onInsertAction(): void;
};

// The modal menu keeps the editor inert until selection finishes. Run the action
// once focus can move, before the menu decides whether to return it to its trigger.
function afterSelection(action: () => void) {
  return () => queueMicrotask(action);
}

const menuItemClassName = "gap-2 py-[5px] text-start";

export function ComposerAddContextMenu({
  disabled = false,
  canPickLocalFile = false,
  onPickLocalFile,
  onInsertMention,
  onInsertAction,
}: ComposerAddContextMenuProps) {
  const labels = useComposerLabels();
  const [menuOpen, setMenuOpen] = useState(false);
  const suppressTooltip = menuOpen || disabled;

  return (
    <DropdownMenu modal onOpenChange={setMenuOpen}>
      <Tooltip
        open={suppressTooltip ? false : undefined}
        delayDuration={300}
        disableHoverableContent
      >
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={labels.addContext}
              disabled={disabled}
              className={cn(
                DESKTOP_COMPOSER_GHOST_HOVER,
                "size-7 shrink-0 rounded-full p-0 text-muted-foreground shadow-none",
                "hover:text-chrome-emphasis aria-expanded:text-chrome-emphasis",
                instantHoverMotionClass,
              )}
            >
              <Plus className="size-3.5" aria-hidden strokeWidth={1.75} />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {labels.addContext}
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent
        align="start"
        side="top"
        sideOffset={10}
        className={cn(
          "flex w-max max-w-[min(15rem,calc(100vw-1.25rem))] flex-col",
          DESKTOP_OVERLAY_LIST_LIST_PADDING,
        )}
      >
        <DropdownMenuItem
          disabled={!canPickLocalFile}
          className={menuItemClassName}
          onSelect={afterSelection(onPickLocalFile)}
        >
          <Paperclip className="size-3.5" aria-hidden strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">{labels.files}</span>
        </DropdownMenuItem>
        <DropdownMenuItem className={menuItemClassName} onSelect={afterSelection(onInsertMention)}>
          <AtSign className="size-3.5" aria-hidden strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">{labels.mentions}</span>
        </DropdownMenuItem>
        <DropdownMenuItem className={menuItemClassName} onSelect={afterSelection(onInsertAction)}>
          <Slash className="size-3.5 scale-75 -rotate-[25deg]" aria-hidden strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">{labels.actions}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
