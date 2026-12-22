import {
  HoverCard as HoverCardRoot,
  HoverCardContent as Content,
  HoverCardTrigger as Trigger,
  type HoverCardContentProps,
  type HoverCardProps,
} from "@ui-sdk/react/hover-card";
import type { ComponentProps } from "react";

import { DESKTOP_OVERLAY_EDGE, DESKTOP_OVERLAY_LIST_SHELL } from "./chrome.js";
import { cn } from "./cn.js";
import { anchoredOverlayMotion } from "./overlay-motion.js";
import { useUiPortalContainer } from "./portal.js";
import { asChildProps } from "./slot.js";

export function HoverCard(props: HoverCardProps) {
  return <HoverCardRoot container={useUiPortalContainer()} {...props} />;
}

export function HoverCardTrigger({
  asChild,
  children,
  ...props
}: ComponentProps<"a"> & { asChild?: boolean }) {
  return <Trigger {...props} {...asChildProps(asChild, children)} />;
}

export function HoverCardContent({
  className,
  align = "center",
  sideOffset = 4,
  ...props
}: ComponentProps<"div"> & HoverCardContentProps) {
  return (
    <Content
      align={align}
      sideOffset={sideOffset}
      className={cn(
        DESKTOP_OVERLAY_LIST_SHELL,
        DESKTOP_OVERLAY_EDGE,
        "z-50 bg-popover p-3 text-xs text-popover-foreground",
        anchoredOverlayMotion("hover-card"),
        className,
      )}
      {...props}
    />
  );
}
