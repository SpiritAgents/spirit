import {
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuShortcut,
  MenuSubContent,
} from "@ui-sdk/react/menu";
import { renderElement, type RenderProp } from "@ui-sdk/react/primitive";
import type { ComponentProps, PointerEvent as ReactPointerEvent } from "react";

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
import { useWheelHoverRef } from "./hooks/use-wheel-hover-ref.js";
import { anchoredOverlayMotion } from "./overlay-motion.js";
import { useUiPortalContainer } from "./portal.js";
import {
  distinctWheelHoverPointerEvent,
  isHighlightedOption,
} from "./rendering/list-wheel-hover.js";

type MenuKind = "context-menu" | "dropdown-menu" | "menubar";

type Styled<Props> = Omit<Props, "className"> & { className?: string };

export type MenuSurfaceProps = Styled<ComponentProps<typeof MenuContent>>;

// Exclude submenu triggers so wheel scrolling past them does not start the
// submenu hover-open timer or perturb safe-area geometry.
const MENU_WHEEL_HOVER_ITEM_SELECTOR =
  "[role=menuitem]:not([aria-haspopup=menu]), [role=menuitemcheckbox], [role=menuitemradio]";

export function renderWheelHoverMenuItem<State>(
  render?: RenderProp<State>,
  onPointerMove?: ComponentProps<"div">["onPointerMove"],
): RenderProp<State> {
  return (props, state) => {
    const { onPointerMove: hover, ...item } = props as ComponentProps<"div">;
    function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
      onPointerMove?.(event);
      if (event.defaultPrevented || event.pointerType === "touch") return;
      hover?.(distinctWheelHoverPointerEvent(event));
    }
    return renderElement("div", { ...item, onPointerMove: handlePointerMove }, render, state);
  };
}

export function MenuSurface({
  kind,
  className,
  ref,
  ...props
}: MenuSurfaceProps & { kind: MenuKind | "dropdown-menu-sub" }) {
  const Content = kind === "dropdown-menu-sub" ? MenuSubContent : MenuContent;
  const surfaceRef = useWheelHoverRef(ref, MENU_WHEEL_HOVER_ITEM_SELECTOR, isHighlightedOption);
  return (
    <Content
      ref={surfaceRef}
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

export function MenuAction({
  className,
  inset,
  variant = "default",
  render,
  onPointerMove,
  ...props
}: MenuActionProps) {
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
      render={renderWheelHoverMenuItem(render, onPointerMove)}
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
