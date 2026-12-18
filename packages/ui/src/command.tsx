import { Search } from "@spiritagent/icons/search";
import { ChevronLeft } from "@spiritagent/icons/chevron-left";
import { Check } from "@spiritagent/icons/check";

import { Command as CommandPrimitive } from "cmdk";
import type { ComponentProps } from "react";

import { Button } from "./button.js";
import { DESKTOP_INSET_SURFACE } from "./chrome.js";
import { cn } from "./cn.js";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./dialog.js";

export function Command({ className, ...props }: ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(
        "flex h-full w-full flex-col overflow-hidden rounded-xl bg-popover px-1 py-[3px] text-popover-foreground",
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
        className={cn("overflow-hidden rounded-xl p-0", className)}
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
      className="-mx-1 -mt-[3px] flex h-11 items-center gap-2 border-b border-border/60 px-3"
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
      ) : (
        <Search className="size-4 shrink-0 opacity-50" aria-hidden strokeWidth={1.75} />
      )}
      <CommandPrimitive.Input
        data-slot="command-input"
        className={cn(
          "h-11 w-full cursor-text bg-transparent text-sm outline-hidden placeholder:text-foreground-subtle disabled:cursor-default disabled:opacity-50",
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
        "no-scrollbar max-h-72 scroll-py-1 overflow-x-hidden overflow-y-auto overscroll-y-contain pt-[3px] outline-none",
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

export function CommandItem({
  className,
  children,
  ...props
}: ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        DESKTOP_INSET_SURFACE,
        "group/command-item relative flex cursor-default items-center gap-2 rounded-sm px-2 py-[7px] text-sm outline-hidden select-none in-data-[slot=dialog-content]:rounded-lg data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:before:bg-overlay-hover data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-selected:*:[svg]:text-popover-foreground",
        className,
      )}
      {...props}
    >
      {children}
      <Check
        className="ms-auto opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=true]/command-item:opacity-100"
        strokeWidth={1.75}
      />
    </CommandPrimitive.Item>
  );
}
