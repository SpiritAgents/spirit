import {
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuShortcut,
  MenuSubContent,
} from "@ui-sdk/react/menu";
import type { ComponentProps } from "react";

import {
  DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM,
  DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
  DESKTOP_OVERLAY_LIST_ITEM_DESTRUCTIVE,
  DESKTOP_OVERLAY_LIST_ITEM_DESTRUCTIVE_FOCUS,
  DESKTOP_OVERLAY_MENU_SEPARATOR,
  DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH,
} from "./chrome.js";
import { cn } from "./cn.js";
import { useDirection } from "./direction.js";
import { anchoredOverlayMotion } from "./overlay-motion.js";
import { useUiPortalContainer } from "./portal.js";

type MenuKind = "context-menu" | "dropdown-menu" | "menubar";

type Styled<Props> = Omit<Props, "className"> & { className?: string };

export type MenuSurfaceProps = Styled<ComponentProps<typeof MenuContent>>;

export function MenuSurface({
  kind,
  className,
  ...props
}: MenuSurfaceProps & { kind: MenuKind | "dropdown-menu-sub" }) {
  const Content = kind === "dropdown-menu-sub" ? MenuSubContent : MenuContent;
  return (
    <Content
      container={useUiPortalContainer()}
      dir={useDirection()}
      className={cn(
        DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
        DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH,
        "z-50 px-1 py-[3px]",
        kind === "context-menu" &&
          "max-h-[var(--available-height)] overflow-x-hidden overflow-y-auto",
        (kind === "dropdown-menu" || kind === "menubar") && "overflow-hidden",
        anchoredOverlayMotion(kind === "dropdown-menu-sub" ? "dropdown-menu" : kind),
        className,
      )}
      {...props}
    />
  );
}

type MenuActionProps = Styled<Omit<ComponentProps<typeof MenuItem>, "destructive">> & {
  inset?: boolean;
  variant?: "default" | "destructive";
};

export function MenuAction({ className, inset, variant = "default", ...props }: MenuActionProps) {
  return (
    <MenuItem
      data-inset={inset}
      data-variant={variant}
      destructive={variant === "destructive"}
      className={cn(
        DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM,
        inset && "ps-8",
        variant === "destructive" && DESKTOP_OVERLAY_LIST_ITEM_DESTRUCTIVE,
        variant === "destructive" && DESKTOP_OVERLAY_LIST_ITEM_DESTRUCTIVE_FOCUS,
        className,
      )}
      {...props}
    />
  );
}

export function MenuDivider({ className, ...props }: Styled<ComponentProps<typeof MenuSeparator>>) {
  return <MenuSeparator className={cn(DESKTOP_OVERLAY_MENU_SEPARATOR, className)} {...props} />;
}

export function MenuKeyHint({ className, ...props }: ComponentProps<"span">) {
  return (
    <MenuShortcut
      dir="ltr"
      className={cn("ms-auto text-[11px] tracking-wide text-muted-foreground", className)}
      {...props}
    />
  );
}
