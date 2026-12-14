import { ContextMenu as ContextMenuPrimitive } from "radix-ui";
import { Fragment, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";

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

function isKeyboardContextMenuShortcut(event: KeyboardEvent<HTMLElement>): boolean {
  if (event.defaultPrevented || event.repeat || event.nativeEvent.isComposing) {
    return false;
  }
  if (event.key === "ContextMenu") {
    return !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  }
  return event.key === "F10" && event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
}

function isEditableContextMenuTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable
  );
}

export function ContextMenu(props: ComponentProps<typeof ContextMenuPrimitive.Root>) {
  return <ContextMenuPrimitive.Root data-slot="context-menu" {...props} />;
}

export function ContextMenuTrigger({
  className,
  disabled,
  onKeyDown,
  ...props
}: ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    onKeyDown?.(event as never);
    if (disabled || !isKeyboardContextMenuShortcut(event)) {
      return;
    }
    const target = event.target instanceof HTMLElement ? event.target : event.currentTarget;
    if (isEditableContextMenuTarget(target)) {
      return;
    }
    event.preventDefault();
    const rect = target.getBoundingClientRect();
    const clientX = Math.round(rect.left + Math.min(rect.width / 2, 24));
    const clientY = Math.round(rect.bottom);
    target.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
      }),
    );
  };

  return (
    <ContextMenuPrimitive.Trigger
      data-slot="context-menu-trigger"
      disabled={disabled}
      onKeyDown={handleKeyDown}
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
