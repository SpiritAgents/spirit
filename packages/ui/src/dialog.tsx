import { X } from "@spiritagent/icons/x";

import { Dialog as DialogPrimitive } from "radix-ui";
import { createContext, useContext, type ComponentProps, type ReactNode } from "react";

import { Button } from "./button.js";
import { DESKTOP_OVERLAY_EDGE, DESKTOP_OVERLAY_SHADOW_LG } from "./chrome.js";
import { cn } from "./cn.js";
import { modalContentMotion, modalOverlayMotion } from "./overlay-motion.js";
import { useUiPortalContainer } from "./portal.js";

export type DialogLabels = {
  close: string;
};

const DEFAULT_DIALOG_LABELS: DialogLabels = {
  close: "Close",
};

const DialogLabelsContext = createContext<DialogLabels>(DEFAULT_DIALOG_LABELS);

export function DialogLabelsProvider({
  value,
  children,
}: {
  value: DialogLabels;
  children: ReactNode;
}) {
  return <DialogLabelsContext.Provider value={value}>{children}</DialogLabelsContext.Provider>;
}

export function useDialogLabels(): DialogLabels {
  return useContext(DialogLabelsContext);
}

export const dialogOverlayClassName = cn(
  "fixed inset-0 z-50 bg-dialog-overlay",
  modalOverlayMotion,
);

export const dialogContentClassName = cn(
  "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-2xl bg-popover p-4 text-popover-foreground sm:max-w-sm",
  DESKTOP_OVERLAY_EDGE,
  DESKTOP_OVERLAY_SHADOW_LG,
  modalContentMotion,
);

export function Dialog(props: ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

export function DialogPortal({
  container,
  ...props
}: ComponentProps<typeof DialogPrimitive.Portal>) {
  const portalContainer = useUiPortalContainer();
  return (
    <DialogPrimitive.Portal
      data-slot="dialog-portal"
      container={container ?? portalContainer}
      {...props}
    />
  );
}

export function DialogClose(props: ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

export function DialogOverlay({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(dialogOverlayClassName, className)}
      {...props}
    />
  );
}

export function DialogContent({
  className,
  children,
  showCloseButton = true,
  closeLabel,
  overlayClassName,
  forceMount,
  ...props
}: ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean;
  closeLabel?: string;
  overlayClassName?: string;
}) {
  const { close: defaultCloseLabel } = useDialogLabels();
  const resolvedCloseLabel = closeLabel ?? defaultCloseLabel;

  return (
    <DialogPortal {...(forceMount === undefined ? {} : { forceMount })}>
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        {...(forceMount === undefined ? {} : { forceMount })}
        className={cn(dialogContentClassName, className)}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <DialogClose asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="absolute top-2 end-2 text-muted-foreground"
              title={resolvedCloseLabel}
            >
              <X className="size-3.5" aria-hidden strokeWidth={1.75} />
              <span className="sr-only">{resolvedCloseLabel}</span>
            </Button>
          </DialogClose>
        ) : null}
      </DialogPrimitive.Content>
    </DialogPortal>
  );
}

export function DialogHeader({ className, ...props }: ComponentProps<"div">) {
  return (
    <div data-slot="dialog-header" className={cn("flex flex-col gap-2", className)} {...props} />
  );
}

export function DialogFooter({
  className,
  layout = "actions",
  inset = false,
  showCloseButton = false,
  closeLabel,
  children,
  ...props
}: ComponentProps<"div"> & {
  layout?: "actions" | "split";
  inset?: boolean;
  showCloseButton?: boolean;
  closeLabel?: string;
}) {
  const { close: defaultCloseLabel } = useDialogLabels();
  const resolvedCloseLabel = closeLabel ?? defaultCloseLabel;

  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex rounded-b-[inherit] border-t border-outline-border bg-muted/50",
        inset ? "mx-0 mb-0 gap-3 px-6 py-4" : "-mx-4 -mb-4 gap-2 p-4",
        layout === "split"
          ? "flex-col sm:flex-row sm:items-center sm:justify-between"
          : "flex-col-reverse sm:flex-row sm:justify-end",
        className,
      )}
      {...props}
    >
      {children}
      {showCloseButton ? (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">{resolvedCloseLabel}</Button>
        </DialogPrimitive.Close>
      ) : null}
    </div>
  );
}

export function DialogFooterActions({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer-actions"
      className={cn(
        "flex shrink-0 flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-end",
        className,
      )}
      {...props}
    />
  );
}

export const dialogTitleClassName = "font-heading text-base font-normal leading-none";
export const dialogDescriptionClassName =
  "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-2 *:[a]:hover:text-chrome-emphasis/80";

export function DialogTitle({ className, ...props }: ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(dialogTitleClassName, className)}
      {...props}
    />
  );
}

export function DialogDescription({
  className,
  ...props
}: ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(dialogDescriptionClassName, className)}
      {...props}
    />
  );
}
