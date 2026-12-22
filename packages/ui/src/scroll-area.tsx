import {
  ScrollArea as ScrollAreaPrimitive,
  ScrollAreaContent,
  ScrollAreaViewport,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaCorner,
  type ScrollAreaType,
} from "@ui-sdk/react/scroll-area";
import { useDirection } from "./direction.js";
import { forwardRef, type ComponentProps, type CSSProperties } from "react";

import { cn } from "./cn.js";

type ScrollAreaScrollbarMode = "vertical" | "horizontal" | "both";
export type ScrollAreaOverscrollMode = "auto" | "contain" | "contain-x" | "contain-y";

function resolveScrollAreaOverscrollClass(
  overscroll: ScrollAreaOverscrollMode,
  scrollbars: ScrollAreaScrollbarMode,
): string | undefined {
  if (overscroll === "auto") {
    return undefined;
  }
  if (overscroll === "contain-x") {
    return "overscroll-x-contain";
  }
  if (overscroll === "contain-y") {
    return "overscroll-y-contain";
  }
  if (scrollbars === "horizontal") {
    return "overscroll-x-contain";
  }
  if (scrollbars === "both") {
    return "overscroll-contain";
  }
  return "overscroll-y-contain";
}

export const ScrollArea = forwardRef<
  HTMLDivElement,
  ComponentProps<"div"> & {
    type?: ScrollAreaType;
    scrollHideDelay?: number;
    viewportRef?: React.Ref<HTMLDivElement>;
    scrollbars?: ScrollAreaScrollbarMode;
    /**
     * Controls `overscroll-behavior` on the scroll viewport. Top-level panes and horizontal
     * strips opt into `"contain"` so Chromium latches repeated macOS elastic rubber-band
     * gestures at scroll boundaries instead of chaining to the `overflow: hidden` root;
     * nested vertical scrollers keep `"auto"` so scroll chaining to their parent pane works.
     */
    overscroll?: ScrollAreaOverscrollMode;
    viewportClassName?: string;
    viewportStyle?: CSSProperties;
    viewportTabIndex?: number;
  }
>(function ScrollArea(
  {
    className,
    children,
    type = "hover",
    scrollHideDelay = 500,
    scrollbars = "vertical",
    overscroll = "auto",
    viewportRef,
    viewportClassName,
    viewportStyle,
    viewportTabIndex,
    ...props
  },
  ref,
) {
  const direction = useDirection();
  const viewportChildClass =
    scrollbars === "horizontal"
      ? "[&>div]:!block [&>div]:!min-h-0 [&>div]:min-w-0 [&>div]:!w-max"
      : scrollbars === "both"
        ? "[&>div]:!block [&>div]:!min-h-0 [&>div]:min-w-0 [&>div]:!w-max [&>div]:min-h-full"
        : "[&>div]:!block [&>div]:!min-h-0 [&>div]:min-w-0 [&>div]:w-full";
  const overscrollClass = resolveScrollAreaOverscrollClass(overscroll, scrollbars);

  return (
    <ScrollAreaPrimitive
      ref={ref}
      data-slot="scroll-area"
      dir={direction}
      type={type}
      scrollHideDelay={scrollHideDelay}
      className={cn("relative min-w-0 overflow-hidden", className)}
      {...props}
    >
      <ScrollAreaViewport
        ref={viewportRef}
        data-slot="scroll-area-viewport"
        tabIndex={viewportTabIndex}
        className={cn(
          "size-full min-h-0 min-w-0 rounded-[inherit] [display:block] outline-none",
          scrollbars === "vertical" && "overflow-x-hidden!",
          scrollbars === "horizontal" && "overflow-y-hidden!",
          viewportChildClass,
          overscrollClass,
          viewportClassName,
        )}
        style={viewportStyle}
      >
        <ScrollAreaContent>{children}</ScrollAreaContent>
      </ScrollAreaViewport>
      {scrollbars === "vertical" || scrollbars === "both" ? <ScrollBar /> : null}
      {scrollbars === "horizontal" || scrollbars === "both" ? (
        <ScrollBar orientation="horizontal" />
      ) : null}
      <ScrollAreaCorner className="bg-transparent" />
    </ScrollAreaPrimitive>
  );
});

export const ScrollBar = forwardRef<
  HTMLDivElement,
  ComponentProps<"div"> & { orientation?: "vertical" | "horizontal" }
>(function ScrollBar({ className, orientation = "vertical", ...props }, ref) {
  return (
    <ScrollAreaScrollbar
      ref={ref}
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={cn(
        "opacity-0 data-visible:opacity-100 touch-none select-none p-px transition-[opacity,color,background-color,border-color] duration-150",
        orientation === "vertical" && "h-full w-1.5 border-s border-s-transparent",
        orientation === "horizontal" && "h-1.5 border-t border-t-transparent",
        className,
      )}
      {...props}
    >
      <ScrollAreaThumb className="relative rounded-full bg-foreground/12 data-[orientation=horizontal]:h-full dark:bg-foreground/10" />
    </ScrollAreaScrollbar>
  );
});
