import type { ReactNode } from "react";

import { DESKTOP_INSET_SURFACE_FLUSH } from "../chrome.js";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem } from "../dropdown-menu.js";
import type { SelectionAnchorRect } from "./use-text-selection-action-menu.js";
import { cn } from "../cn.js";

type TextSelectionActionMenuProps = {
  open: boolean;
  anchor: SelectionAnchorRect | null;
  onOpenChange(open: boolean): void;
  children: ReactNode;
};

export function TextSelectionActionMenu({
  open,
  anchor,
  onOpenChange,
  children,
}: TextSelectionActionMenuProps) {
  if (!anchor) {
    return null;
  }

  return (
    <DropdownMenu
      open={open}
      modal={false}
      onOpenChange={(next, details) => {
        // The selection owner dismisses the menu when the range collapses.
        if (details.reason === "outside-press" || details.reason === "focus-out") {
          details.cancel();
          return;
        }
        onOpenChange(next);
      }}
    >
      <DropdownMenuContent
        anchor={{ getBoundingClientRect: () => anchor }}
        finalFocus="none"
        align="center"
        side="top"
        sideOffset={8}
        className={cn("p-0", DESKTOP_INSET_SURFACE_FLUSH)}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type TextSelectionActionMenuItemProps = {
  label: string;
  onSelect(): void;
};

export function TextSelectionActionMenuItem({ label, onSelect }: TextSelectionActionMenuItemProps) {
  return (
    <DropdownMenuItem
      onSelect={onSelect}
      onMouseDown={(event) => event.preventDefault()}
      className="py-1.5"
    >
      {label}
    </DropdownMenuItem>
  );
}

export type TextSelectionActionMenuSegment = {
  label: string;
  onSelect(): void;
};

export function TextSelectionActionMenuSegmentedItems({
  segments,
}: {
  segments: readonly TextSelectionActionMenuSegment[];
}) {
  return (
    <div
      className={cn("flex items-stretch overflow-hidden rounded-sm", DESKTOP_INSET_SURFACE_FLUSH)}
    >
      {segments.map((segment, index) => (
        <DropdownMenuItem
          key={segment.label}
          onSelect={segment.onSelect}
          onMouseDown={(event) => event.preventDefault()}
          className={cn("w-auto rounded-none py-1.5", index > 0 && "border-border border-s")}
        >
          {segment.label}
        </DropdownMenuItem>
      ))}
    </div>
  );
}
