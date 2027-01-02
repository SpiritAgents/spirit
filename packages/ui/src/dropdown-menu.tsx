import { ChevronRight } from "@spiritagent/icons/chevron-right";
import { Check } from "@spiritagent/icons/check";
import {
  createMenuController,
  Menu,
  MenuCheckboxItem,
  MenuItemIndicator,
  MenuSub,
  MenuSubTrigger,
  MenuTrigger,
  type MenuController,
  type MenuProps,
} from "@ui-sdk/react/menu";
import {
  createContext,
  useContext,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import { DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM, DESKTOP_OVERLAY_LIST_SUB_TRIGGER } from "./chrome.js";
import { cn } from "./cn.js";
import { MenuSurface, renderWheelHoverMenuItem, type MenuSurfaceProps } from "./menu-parts.js";
import { asChildProps } from "./slot.js";

export function DropdownMenu(props: MenuProps) {
  return <Menu modal {...props} />;
}

export function DropdownMenuTrigger({
  asChild,
  children,
  ...props
}: Omit<ComponentProps<typeof MenuTrigger>, "children"> & {
  asChild?: boolean;
  children?: ReactNode;
}) {
  return <MenuTrigger {...props} {...asChildProps(asChild, children)} />;
}

export function DropdownMenuContent(props: MenuSurfaceProps) {
  return <MenuSurface kind="dropdown-menu" align="center" {...props} />;
}

export {
  MenuAction as DropdownMenuItem,
  MenuDivider as DropdownMenuSeparator,
  MenuKeyHint as DropdownMenuShortcut,
} from "./menu-parts.js";

export function DropdownMenuCheckboxItem({
  className,
  children,
  render,
  onPointerMove,
  ...props
}: Omit<ComponentProps<typeof MenuCheckboxItem>, "className" | "children"> & {
  className?: string;
  children?: ReactNode;
}) {
  return (
    <MenuCheckboxItem
      className={cn(DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM, "pe-8", className)}
      render={renderWheelHoverMenuItem(render, onPointerMove)}
      {...props}
    >
      <span className="absolute end-2 flex size-3.5 items-center justify-center">
        <MenuItemIndicator>
          <Check className="size-3.5" strokeWidth={1.75} />
        </MenuItemIndicator>
      </span>
      {children}
    </MenuCheckboxItem>
  );
}

const SubmenuContext = createContext<MenuController | null>(null);

export function DropdownMenuSub({ controller, ...props }: ComponentProps<typeof MenuSub>) {
  const [localController] = useState(() => createMenuController());
  const menu = controller ?? localController;
  return (
    <SubmenuContext value={menu}>
      <MenuSub controller={menu} {...props} />
    </SubmenuContext>
  );
}

export function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  onPointerLeave,
  onPointerMove,
  ...props
}: Omit<ComponentProps<typeof MenuSubTrigger>, "className" | "children"> & {
  className?: string;
  children?: ReactNode;
  inset?: boolean;
}) {
  const menu = useContext(SubmenuContext);
  const lastX = useRef<number | null>(null);
  return (
    <MenuSubTrigger
      data-inset={inset}
      onPointerMove={(event) => {
        lastX.current = event.clientX;
        onPointerMove?.(event);
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        const { currentTarget: trigger, relatedTarget: next } = event;
        if (!menu?.isOpen() || lastX.current === null || !(next instanceof Element)) return;
        if (!next.closest('[role^="menuitem"]')) return;
        if (next.closest('[role="menu"]') !== trigger.closest('[role="menu"]')) return;

        // The submenu's pointer grace period swallows a fast click on a sibling
        // in a modal menu. Keep it only while moving toward the actual popup.
        const popup = trigger.ownerDocument.getElementById(
          trigger.getAttribute("aria-controls") ?? "",
        );
        const towardPopup =
          popup?.dataset.side === "left"
            ? event.clientX < lastX.current
            : event.clientX > lastX.current;
        if (!towardPopup) menu.close({ reason: "submenu-switch", event: event.nativeEvent });
      }}
      className={cn(
        DESKTOP_OVERLAY_LIST_DROPDOWN_ITEM,
        DESKTOP_OVERLAY_LIST_SUB_TRIGGER,
        "data-open:before:bg-overlay-hover data-open:text-accent-foreground data-open:[&_svg]:text-inherit data-open:[&_[data-slot$='-shortcut']]:text-inherit",
        inset && "ps-8",
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRight className="ms-auto size-3.5 rtl:scale-x-[-1]" strokeWidth={1.75} />
    </MenuSubTrigger>
  );
}

export function DropdownMenuSubContent(props: MenuSurfaceProps) {
  return <MenuSurface kind="dropdown-menu-sub" {...props} />;
}
