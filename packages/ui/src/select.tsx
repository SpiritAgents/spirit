import { Check } from "@spiritagent/icons/check";
import { ChevronDown } from "@spiritagent/icons/chevron-down";
import { renderElement } from "@ui-sdk/react/primitive";
import {
  Select as SelectRoot,
  SelectContent as Popup,
  SelectItem as Option,
  SelectItemIndicator,
  SelectTrigger as Trigger,
  type SelectProps,
} from "@ui-sdk/react/select";
import {
  useLayoutEffect,
  useRef,
  type ComponentProps,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import {
  DESKTOP_OVERLAY_LIST_LIST_PADDING,
  DESKTOP_SELECT_CONTENT,
  DESKTOP_SELECT_ITEM,
  DESKTOP_SELECT_SCROLL_AREA,
  DESKTOP_SELECT_TRIGGER,
  stopOverlayScrollPropagation,
} from "./chrome.js";
import { cn } from "./cn.js";
import { anchoredOverlayMotion } from "./overlay-motion.js";
import { useUiPortalContainer } from "./portal.js";
import {
  distinctWheelHoverPointerEvent,
  observeListWheelHover,
} from "./rendering/list-wheel-hover.js";
import { ScrollArea } from "./scroll-area.js";

export { SelectValue } from "@ui-sdk/react/select";

type SelectOptionProps = ComponentProps<typeof Option<string>>;

export function renderScrollableSelectOption(
  render?: SelectOptionProps["render"],
  onPointerMove?: SelectOptionProps["onPointerMove"],
): SelectOptionProps["render"] {
  return ({ onPointerMove: hover, ...option }, state) => {
    function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
      onPointerMove?.(event);
      if (event.defaultPrevented || event.pointerType === "touch") return;
      const move = distinctWheelHoverPointerEvent(event);
      const viewport = event.currentTarget.closest("[data-slot=scroll-area-viewport]");
      if (!viewport || state.highlighted) return hover?.(move);
      // Select reveals a clipped option synchronously or, after a catalog
      // change, on the next frame using whichever row is then highlighted.
      // Bracket that reveal so intervening user scrolling is preserved.
      let offset = viewport.scrollTop;
      const restore = () => {
        if (viewport.isConnected && viewport.scrollTop !== offset) viewport.scrollTop = offset;
      };
      requestAnimationFrame(() => {
        offset = viewport.scrollTop;
      });
      hover?.(move);
      restore();
      requestAnimationFrame(restore);
    }
    return renderElement("div", { ...option, onPointerMove: handlePointerMove }, render, state);
  };
}

export function Select({
  onValueChange,
  ...props
}: Omit<Extract<SelectProps<string>, { multiple?: false }>, "onValueChange"> & {
  onValueChange?(value: string): void;
}) {
  return (
    <SelectRoot<string>
      {...props}
      onValueChange={(value) => {
        if (value !== null) onValueChange?.(value);
      }}
    />
  );
}

type WithChildren<T> = Omit<T, "className" | "children"> & {
  className?: string;
  children?: ReactNode;
};

export function SelectTrigger({
  className,
  children,
  ...props
}: WithChildren<ComponentProps<typeof Trigger>>) {
  return (
    <Trigger className={cn(DESKTOP_SELECT_TRIGGER, className)} {...props}>
      {children}
      <ChevronDown aria-hidden className="size-4 shrink-0 opacity-60" strokeWidth={1.75} />
    </Trigger>
  );
}

function SelectScrollBody({ open, children }: { open: boolean; children: ReactNode }) {
  const viewportRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!open || !viewport) return;
    // Select's aria-selected marks the saved choice, which can differ from
    // the option currently under the pointer.
    return observeListWheelHover(viewport, "[role=option]", (item) =>
      item.hasAttribute("data-highlighted"),
    );
  }, [open]);

  return (
    <ScrollArea
      type="always"
      viewportRef={viewportRef}
      viewportTabIndex={-1}
      className={DESKTOP_SELECT_SCROLL_AREA}
      onWheel={stopOverlayScrollPropagation}
      onTouchMove={stopOverlayScrollPropagation}
    >
      <div className={DESKTOP_OVERLAY_LIST_LIST_PADDING}>{children}</div>
    </ScrollArea>
  );
}

export function SelectContent({
  className,
  children,
  ...props
}: WithChildren<ComponentProps<typeof Popup>>) {
  const container = useUiPortalContainer();
  return (
    <Popup
      container={container}
      className={cn(
        DESKTOP_SELECT_CONTENT,
        "min-w-(--anchor-width)",
        anchoredOverlayMotion("select"),
        className,
      )}
      {...props}
    >
      {({ open }) => <SelectScrollBody open={open}>{children}</SelectScrollBody>}
    </Popup>
  );
}

export function SelectItem({
  className,
  children,
  render,
  onPointerMove,
  ...props
}: WithChildren<ComponentProps<typeof Option<string>>>) {
  return (
    <Option
      className={cn(
        DESKTOP_SELECT_ITEM,
        "data-highlighted:before:bg-overlay-hover data-highlighted:text-accent-foreground",
        className,
      )}
      render={renderScrollableSelectOption(render, onPointerMove)}
      {...props}
    >
      <span className="absolute end-2 flex size-3.5 items-center justify-center">
        <SelectItemIndicator>
          <Check className="size-3.5" strokeWidth={1.75} />
        </SelectItemIndicator>
      </span>
      <span>{children}</span>
    </Option>
  );
}
