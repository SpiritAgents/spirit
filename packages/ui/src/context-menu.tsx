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
import { isMacNavigatorPlatform } from "./platform.js";
import { useUiPortalContainer } from "./portal.js";

type ContextMenuKeyboardEventLike = {
  defaultPrevented: boolean;
  repeat: boolean;
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
};

const NATIVE_ENTER_ACTIVATION_SELECTOR =
  "button, summary, a[href], input[type='button'], input[type='submit'], input[type='reset']";

function isMacControlEnterShortcut(event: ContextMenuKeyboardEventLike): boolean {
  if (event.defaultPrevented || event.repeat || event.isComposing || event.keyCode === 229) {
    return false;
  }
  return (
    event.key === "Enter" &&
    event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !event.shiftKey &&
    isMacNavigatorPlatform()
  );
}

function isKeyboardContextMenuShortcut(event: KeyboardEvent<HTMLElement>): boolean {
  const nativeEvent = event.nativeEvent;
  if (
    event.defaultPrevented ||
    event.repeat ||
    nativeEvent.isComposing ||
    nativeEvent.keyCode === 229
  ) {
    return false;
  }
  if (event.key === "ContextMenu") {
    return !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
  }
  if (event.key === "F10") {
    return event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
  }
  return isMacControlEnterShortcut({
    defaultPrevented: event.defaultPrevented,
    repeat: event.repeat,
    key: event.key,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
    isComposing: nativeEvent.isComposing,
    keyCode: nativeEvent.keyCode,
  });
}

const NON_EDITABLE_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

function isEditableContextMenuTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false;
  }
  if (target instanceof HTMLInputElement) {
    return !NON_EDITABLE_INPUT_TYPES.has(target.type.toLowerCase());
  }
  return target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable;
}

const macControlEnterGuardRegistry = new WeakMap<
  Document,
  { count: number; listener: (event: globalThis.KeyboardEvent) => void }
>();

/**
 * Prevents Blink's default Enter activation (`click`) on native buttons, links, and summaries
 * when macOS users press Control+Return (the system contextual-menu shortcut) outside a
 * `ContextMenuTrigger`. Runs in the document bubble phase after React handlers, so
 * `ContextMenuTrigger` handles targets with custom context menus first and leaves non-menu
 * controls silent instead of misfiring their primary click action.
 */
export function installMacControlEnterActivationGuard(
  targetDocument: Document | undefined = typeof document === "undefined" ? undefined : document,
): () => void {
  if (!targetDocument) {
    return () => {};
  }
  const existing = macControlEnterGuardRegistry.get(targetDocument);
  if (existing) {
    existing.count += 1;
  } else {
    const listener = (event: globalThis.KeyboardEvent) => {
      if (!isMacControlEnterShortcut(event)) {
        return;
      }
      const target = event.target;
      if (!(target instanceof Element) || isEditableContextMenuTarget(target)) {
        return;
      }
      if (target.closest(NATIVE_ENTER_ACTIVATION_SELECTOR) !== null) {
        event.preventDefault();
      }
    };
    targetDocument.addEventListener("keydown", listener);
    macControlEnterGuardRegistry.set(targetDocument, { count: 1, listener });
  }

  let disposed = false;
  return () => {
    if (disposed) {
      return;
    }
    disposed = true;
    const entry = macControlEnterGuardRegistry.get(targetDocument);
    if (!entry) {
      return;
    }
    entry.count -= 1;
    if (entry.count <= 0) {
      targetDocument.removeEventListener("keydown", entry.listener);
      macControlEnterGuardRegistry.delete(targetDocument);
    }
  };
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
    const view =
      target.ownerDocument.defaultView ?? (typeof window !== "undefined" ? window : null);
    const computedDir = view ? view.getComputedStyle(target).direction : "";
    const isRtl =
      computedDir === "rtl" || computedDir === "ltr"
        ? computedDir === "rtl"
        : target.ownerDocument.documentElement.dir === "rtl";
    const inset = Math.min(rect.width / 2, 24);
    const clientX = Math.round(isRtl ? rect.right - inset : rect.left + inset);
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
          "z-50 max-h-[var(--radix-context-menu-content-available-height)] overflow-x-hidden overflow-y-auto px-1 py-[3px]",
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
        inset && "ps-8",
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
