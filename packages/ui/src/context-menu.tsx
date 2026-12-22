import { Menu, MenuContextTrigger, type MenuProps } from "@ui-sdk/react/menu";
import { Fragment, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";

import { cn } from "./cn.js";
import { MenuDivider, MenuSurface, type MenuSurfaceProps } from "./menu-parts.js";
import { isMacNavigatorPlatform } from "./platform.js";
import { asChildProps } from "./slot.js";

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

export function ContextMenu(props: MenuProps) {
  return <Menu modal {...props} />;
}

export function ContextMenuTrigger({
  asChild,
  children,
  className,
  disabled,
  onKeyDown,
  ...props
}: Omit<ComponentProps<typeof MenuContextTrigger>, "className" | "children"> & {
  asChild?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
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
    // Dispatch on the focused row so delegated context handlers can pick the target.
    // A secondary press anchors the popup at the supplied point inside that row.
    target.dispatchEvent(
      new MouseEvent("contextmenu", {
        button: 2,
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
      }),
    );
  };

  return (
    <MenuContextTrigger
      disabled={disabled}
      onKeyDown={handleKeyDown}
      className={cn("select-none", className)}
      {...props}
      {...asChildProps(asChild, children)}
    />
  );
}

export function ContextMenuContent(props: MenuSurfaceProps) {
  return <MenuSurface kind="context-menu" side="right" sideOffset={2} {...props} />;
}

export {
  MenuAction as ContextMenuItem,
  MenuDivider as ContextMenuSeparator,
} from "./menu-parts.js";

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
        {showSeparator ? <MenuDivider /> : null}
        {entry.item}
      </Fragment>
    );
  });
}
