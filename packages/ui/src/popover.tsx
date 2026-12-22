import {
  Popover as PopoverRoot,
  PopoverContent as Content,
  PopoverTrigger as Trigger,
  type PopoverContentProps,
  type PopoverProps,
} from "@ui-sdk/react/popover";
import type { ComponentProps } from "react";

import { DESKTOP_OVERLAY_EDGE, DESKTOP_OVERLAY_SHADOW_LG } from "./chrome.js";
import { cn } from "./cn.js";
import { anchoredOverlayMotion } from "./overlay-motion.js";
import { useUiPortalContainer } from "./portal.js";
import { asChildProps } from "./slot.js";

export function Popover(props: PopoverProps) {
  return <PopoverRoot container={useUiPortalContainer()} {...props} />;
}

export function PopoverTrigger({
  asChild,
  children,
  ...props
}: ComponentProps<"button"> & { asChild?: boolean }) {
  return <Trigger {...props} {...asChildProps(asChild, children)} />;
}

export function PopoverContent({
  className,
  align = "center",
  sideOffset = 4,
  ...props
}: ComponentProps<"div"> & PopoverContentProps) {
  return (
    <Content
      align={align}
      sideOffset={sideOffset}
      className={cn(
        DESKTOP_OVERLAY_EDGE,
        DESKTOP_OVERLAY_SHADOW_LG,
        "z-50 w-80 rounded-xl bg-popover p-0 text-sm text-popover-foreground outline-none backdrop-blur-sm",
        anchoredOverlayMotion("popover"),
        className,
      )}
      {...props}
    />
  );
}
