import { ChevronLeft } from "@spiritagent/icons/chevron-left";

import { Command as CommandPrimitive } from "cmdk";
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

export function Command({ className, ...props }: ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      data-slot="command"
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
  onEscapeKeyDown,
  ...props
}: ComponentProps<typeof Dialog> & {
  title?: string;
  description?: string;
  className?: string;
  onEscapeKeyDown?: ComponentProps<typeof DialogContent>["onEscapeKeyDown"];
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        className={cn("overflow-hidden p-0 sm:max-w-[min(41rem,calc(100%-2rem))]", className)}
        showCloseButton={false}
        {...(onEscapeKeyDown === undefined ? {} : { onEscapeKeyDown })}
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
}: ComponentProps<typeof CommandPrimitive.Input> & {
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
      <CommandPrimitive.Input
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

export function CommandList({ className, ...props }: ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      className={cn(
        "no-scrollbar max-h-[min(28rem,calc(100dvh-6rem))] scroll-py-1 overflow-x-hidden overflow-y-auto overscroll-y-contain pt-1 outline-none",
        className,
      )}
      {...props}
    />
  );
}

export function CommandEmpty({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn("py-6 text-center text-sm", className)}
      {...props}
    />
  );
}

export function CommandGroup({
  className,
  ...props
}: ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "overflow-hidden py-[3px] text-foreground **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-normal **:[[cmdk-group-heading]]:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

export function CommandItem({ className, ...props }: ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        DESKTOP_INSET_SURFACE,
        DESKTOP_INSET_SURFACE_FLUSH,
        instantHoverMotionClass,
        DESKTOP_SUGGESTION_ITEM,
        "relative min-h-[35px] min-w-0 cursor-pointer rounded-lg px-3 py-1.5 text-sm outline-hidden select-none",
        "data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50",
        "data-selected:before:bg-overlay-hover data-selected:text-foreground",
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        className,
      )}
      {...props}
    />
  );
}
