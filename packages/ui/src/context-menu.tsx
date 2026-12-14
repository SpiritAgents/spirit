import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import { Fragment, type ComponentProps, type ReactNode } from "react";

import {
  DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM,
  DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
  DESKTOP_OVERLAY_LIST_ITEM_DESTRUCTIVE,
  DESKTOP_OVERLAY_LIST_ITEM_DESTRUCTIVE_FOCUS,
  DESKTOP_OVERLAY_MENU_SEPARATOR,
  DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH,
} from "./chrome.js";
import { cn } from "./cn.js";
import { radixAnchoredOverlayMotion } from "./overlay-motion.js";
import { useUiPortalContainer } from "./portal.js";

export function ContextMenu(props: ComponentProps<typeof ContextMenuPrimitive.Root>) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

export function ContextMenuTrigger({
  className,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      className={cn("select-none", className)}
      {...props}
    />
  );
}

export function ContextMenuContent({
  className,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.Content>) {
  const portalContainer = useUiPortalContainer();
  return (
    <ContextMenuPrimitive.Portal container={portalContainer}>
      <ContextMenuPrimitive.Content
        data-slot="context-menu-content"
        className={cn(
          DESKTOP_OVERLAY_LIST_DROPDOWN_SURFACE,
          DESKTOP_OVERLAY_SHORT_MENU_MIN_WIDTH,
          "z-50 max-h-[var(--radix-context-menu-content-available-height)] overflow-x-hidden overflow-y-auto p-1",
          radixAnchoredOverlayMotion("context-menu"),
          className,
        )}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  );
}

export function ContextMenuItem({
  className,
  inset,
  variant = "default",
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.Item> & {
  inset?: boolean;
  variant?: "default" | "destructive";
}) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      data-inset={inset}
      data-variant={variant}
      className={cn(
        DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM,
        "gap-1.5 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
        inset && "pl-8",
        variant === "destructive" &&
          cn(DESKTOP_OVERLAY_LIST_ITEM_DESTRUCTIVE, DESKTOP_OVERLAY_LIST_ITEM_DESTRUCTIVE_FOCUS),
        className,
      )}
      {...props}
    />
  );
}

export function ContextMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.Separator>) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn(DESKTOP_OVERLAY_MENU_SEPARATOR, className)}
      {...props}
    />
  );
}

export type ContextMenuSectionItem = {
  section: string;
  item: ReactNode;
};

export function ContextMenuSectionItems({ items }: { items: ContextMenuSectionItem[] }) {
  let previousSection: string | undefined;
  return items.map((entry, index) => {
    const showSeparator = previousSection !== undefined && entry.section !== previousSection;
    previousSection = entry.section;
    return (
      <Fragment key={`${entry.section}-${index}`}>
        {showSeparator ? <ContextMenuSeparator /> : null}
        {entry.item}
      </Fragment>
    );
  });
}
