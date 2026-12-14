import { Plus } from "@spiritagent/icons/plus";
import { useCallback, useRef, useState } from "react";

import { AtSign, File } from "lucide-react";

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
  DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
  DESKTOP_OVERLAY_LIST_ITEM,
  DESKTOP_OVERLAY_LIST_LIST_GAP,
  DESKTOP_OVERLAY_LIST_LIST_PADDING,
  DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH,
  instantHoverMotionClass,
} from "../chrome.js";
import { FONT_WEIGHT_MEDIUM } from "../typography.js";
import { useComposerLabels } from "./labels.js";
import { cn } from "../cn.js";

type ComposerAddContextMenuProps = {
  disabled?: boolean;
  canPickLocalFile?: boolean;
  onPickLocalFile(): void | Promise<void>;
  onInsertMention(): void;
  onInsertCommand(): void;
};

type PendingAddContextAction = "files" | "mentions" | "commands";

function SlashBadge() {
  return (
    <span
      className={cn(
        "inline-flex size-4 shrink-0 items-center justify-center rounded-sm bg-muted/65 text-[10px]",
        FONT_WEIGHT_MEDIUM,
      )}
    >
      /
    </span>
  );
}

export function ComposerAddContextMenu({
  disabled = false,
  canPickLocalFile = false,
  onPickLocalFile,
  onInsertMention,
  onInsertCommand,
}: ComposerAddContextMenuProps) {
  const labels = useComposerLabels();
  const [menuOpen, setMenuOpen] = useState(false);
  const pendingActionRef = useRef<PendingAddContextAction | null>(null);
  const skipCloseAutoFocusRef = useRef(false);
  const suppressTooltip = menuOpen || disabled;

  const handleMenuOpenChange = useCallback(
    (open: boolean) => {
      setMenuOpen(open);
      if (open) {
        skipCloseAutoFocusRef.current = false;
        return;
      }
      const action = pendingActionRef.current;
      if (!action) {
        return;
      }
      pendingActionRef.current = null;
      skipCloseAutoFocusRef.current = true;
      switch (action) {
        case "files":
          void onPickLocalFile();
          break;
        case "mentions":
          onInsertMention();
          break;
        case "commands":
          onInsertCommand();
          break;
      }
    },
    [onInsertCommand, onInsertMention, onPickLocalFile],
  );

  return (
    <DropdownMenu modal onOpenChange={handleMenuOpenChange}>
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
        onCloseAutoFocus={(event) => {
          if (skipCloseAutoFocusRef.current) {
            skipCloseAutoFocusRef.current = false;
            event.preventDefault();
          }
        }}
        className={cn(
          "flex w-max max-w-[min(15rem,calc(100vw-1.25rem))] flex-col",
          DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH,
          DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
          DESKTOP_OVERLAY_LIST_LIST_PADDING,
          DESKTOP_OVERLAY_LIST_LIST_GAP,
        )}
      >
        <DropdownMenuItem
          disabled={!canPickLocalFile}
          className={cn(
            "flex w-full cursor-pointer select-none items-center gap-2 rounded-sm text-start outline-none",
            DESKTOP_OVERLAY_LIST_ITEM,
            "text-popover-foreground",
          )}
          onSelect={() => {
            pendingActionRef.current = "files";
          }}
        >
          <File className="size-4 shrink-0" aria-hidden strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">{labels.files}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          className={cn(
            "flex w-full cursor-pointer select-none items-center gap-2 rounded-sm text-start outline-none",
            DESKTOP_OVERLAY_LIST_ITEM,
            "text-popover-foreground",
          )}
          onSelect={() => {
            pendingActionRef.current = "mentions";
          }}
        >
          <AtSign className="size-4 shrink-0" aria-hidden strokeWidth={1.75} />
          <span className="min-w-0 flex-1 truncate">{labels.mentions}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          className={cn(
            "flex w-full cursor-pointer select-none items-center gap-2 rounded-sm text-start outline-none",
            DESKTOP_OVERLAY_LIST_ITEM,
            "text-popover-foreground",
          )}
          onSelect={() => {
            pendingActionRef.current = "commands";
          }}
        >
          <SlashBadge />
          <span className="min-w-0 flex-1 truncate">{labels.commands}</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
