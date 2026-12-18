import type { ReactNode } from "react";

import { DESKTOP_INSET_SURFACE_FLUSH } from "../chrome.js";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../dropdown-menu.js";
import type { SelectionAnchorRect } from "./use-text-selection-action-menu.js";
import { scaleRootFixedAnchorStyle } from "./scale-root-fixed-anchor-style.js";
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

  const triggerStyle = scaleRootFixedAnchorStyle({
    left: anchor.x,
    top: anchor.y,
    width: anchor.width,
    height: anchor.height,
  });

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange} modal={false}>
      <DropdownMenuTrigger asChild>
        <span aria-hidden tabIndex={-1} style={triggerStyle} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="center"
        side="top"
        sideOffset={8}
        className={cn("p-0", DESKTOP_INSET_SURFACE_FLUSH)}
        onOpenAutoFocus={(event) => event.preventDefault()}
        onPointerDownOutside={(event) => event.preventDefault()}
        onFocusOutside={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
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
