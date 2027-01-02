import { ChevronLeft } from "@spiritagent/icons/chevron-left";

import * as Primitive from "@ui-sdk/react/command";
import type { ComponentProps } from "react";

import { Button } from "./button.js";
import {
  DESKTOP_INSET_SURFACE,
  DESKTOP_INSET_SURFACE_FLUSH,
  DESKTOP_SUGGESTION_ITEM,
  instantHoverMotionClass,
} from "./chrome.js";
import { cn } from "./cn.js";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./dialog.js";
import { useWheelHoverRef } from "./hooks/use-wheel-hover-ref.js";
import { cancelClippedHover } from "./rendering/list-wheel-hover.js";

export function Command({
  className,
  onValueChange,
  ...props
}: Omit<ComponentProps<typeof Primitive.Command>, "className"> & { className?: string }) {
  return (
    <Primitive.Command
      data-slot="command"
      onValueChange={(value, details) => {
        if (cancelClippedHover(details)) return;
        onValueChange?.(value, details);
      }}
      className={cn(
        "flex h-full w-full flex-col overflow-hidden px-1 pb-1.5 text-popover-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function CommandDialog({
  title,
  description,
  className,
  children,
  ...props
}: ComponentProps<typeof Dialog> & {
  title?: string;
  description?: string;
  className?: string;
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        animated={false}
        className={cn("overflow-hidden p-0 sm:max-w-[min(41rem,calc(100%-2rem))]", className)}
        showCloseButton={false}
      >
        {title || description ? (
          <DialogHeader className="sr-only">
            {title ? <DialogTitle>{title}</DialogTitle> : null}
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </DialogHeader>
        ) : null}
        {children}
      </DialogContent>
    </Dialog>
  );
}

export function CommandInput({
  className,
  showBack = false,
  onBack,
  backLabel = "Back",
  ...props
}: Omit<ComponentProps<typeof Primitive.CommandInput>, "className"> & { className?: string } & {
  showBack?: boolean;
  onBack?: () => void;
  backLabel?: string;
}) {
  return (
    <div
      data-slot="command-input-wrapper"
      className="-mx-1 flex h-[50px] shrink-0 items-center gap-2 border-b border-border/60 px-4"
    >
      {showBack ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="-ms-1 size-7 shrink-0 text-muted-foreground"
          aria-label={backLabel}
          onClick={onBack}
        >
          <ChevronLeft className="size-4 rtl:scale-x-[-1]" strokeWidth={1.75} />
        </Button>
      ) : null}
      <Primitive.CommandInput
        aria-label={props.placeholder}
        data-slot="command-input"
        className={cn(
          "h-full w-full cursor-text bg-transparent text-base outline-hidden placeholder:text-foreground-subtle disabled:cursor-default disabled:opacity-50",
          className,
        )}
        {...props}
      />
    </div>
  );
}

export function CommandList({
  className,
  ref,
  ...props
}: Omit<ComponentProps<typeof Primitive.CommandList>, "className"> & { className?: string }) {
  const listRef = useWheelHoverRef(ref, "[role=option]");
  return (
    <Primitive.CommandList
      ref={listRef}
      data-slot="command-list"
      className={cn(
        // The SDK also reveals hovered rows. Scroll padding would move the
        // next row under a stationary pointer at the edge of the list.
        "no-scrollbar max-h-[min(28rem,calc(100dvh-6rem))] overflow-x-hidden overflow-y-auto overscroll-y-contain pt-1 outline-none",
        className,
      )}
      {...props}
    />
  );
}

export function CommandEmpty({
  className,
  ...props
}: Omit<ComponentProps<typeof Primitive.CommandEmpty>, "className"> & { className?: string }) {
  return (
    <Primitive.CommandEmpty
      data-slot="command-empty"
      className={cn("flex h-full items-center justify-center px-3 text-center text-sm", className)}
      {...props}
    />
  );
}

const commandRowPadding = "px-3";
export const commandGroupLabelClassName = cn(
  commandRowPadding,
  "py-1.5 text-xs font-normal text-muted-foreground",
);

export function CommandGroup({
  heading,
  className,
  children,
  ...props
}: ComponentProps<"div"> & { heading?: React.ReactNode }) {
  return (
    <Primitive.CommandGroup
      className={cn("overflow-hidden py-[3px] text-foreground", className)}
      {...props}
    >
      {heading && (
        <Primitive.CommandGroupLabel className={commandGroupLabelClassName}>
          {heading}
        </Primitive.CommandGroupLabel>
      )}
      {children}
    </Primitive.CommandGroup>
  );
}

export function CommandItem({
  className,
  ...props
}: Omit<ComponentProps<typeof Primitive.CommandItem>, "className"> & { className?: string }) {
  return (
    <Primitive.CommandItem
      data-slot="command-item"
      className={cn(
        DESKTOP_INSET_SURFACE,
        DESKTOP_INSET_SURFACE_FLUSH,
        instantHoverMotionClass,
        DESKTOP_SUGGESTION_ITEM,
        commandRowPadding,
        "relative min-h-[35px] min-w-0 cursor-pointer rounded-lg py-1.5 text-sm outline-hidden select-none",
        "data-disabled:pointer-events-none data-disabled:opacity-50",
        "data-highlighted:before:bg-overlay-hover data-highlighted:text-foreground",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}
