import { Check } from "@spiritagent/icons/check";
import { ChevronDown } from "@spiritagent/icons/chevron-down";
import {
  Select as SelectRoot,
  SelectContent as Popup,
  SelectItem as Option,
  SelectItemIndicator,
  SelectTrigger as Trigger,
  type SelectProps,
} from "@ui-sdk/react/select";
import type { ComponentProps, ReactNode } from "react";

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
import { ScrollArea } from "./scroll-area.js";

export { SelectValue } from "@ui-sdk/react/select";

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
      <ScrollArea
        type="always"
        className={DESKTOP_SELECT_SCROLL_AREA}
        onWheel={stopOverlayScrollPropagation}
        onTouchMove={stopOverlayScrollPropagation}
      >
        <div className={DESKTOP_OVERLAY_LIST_LIST_PADDING}>{children}</div>
      </ScrollArea>
    </Popup>
  );
}

export function SelectItem({
  className,
  children,
  ...props
}: WithChildren<ComponentProps<typeof Option<string>>>) {
  return (
    <Option
      className={cn(
        DESKTOP_SELECT_ITEM,
        "data-highlighted:before:bg-overlay-hover data-highlighted:text-accent-foreground",
        className,
      )}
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
