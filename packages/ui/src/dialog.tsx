import { X } from "@spiritagent/icons/x";

import {
  Dialog as DialogRoot,
  DialogBackdrop,
  DialogClose as Close,
  DialogContent as Content,
  DialogDescription as Description,
  DialogTitle as Title,
  type DialogContentProps,
  type DialogProps,
} from "@ui-sdk/react/dialog";
import { createContext, useContext, type ComponentProps, type ReactNode } from "react";

import { Button } from "./button.js";
import { DESKTOP_OVERLAY_EDGE, DESKTOP_OVERLAY_SHADOW_LG } from "./chrome.js";
import { cn } from "./cn.js";
import { modalContentMotion, modalOverlayMotion } from "./overlay-motion.js";
import { useUiPortalContainer } from "./portal.js";
import { asChildProps } from "./slot.js";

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

const overlayBase = "fixed inset-0 z-50 bg-dialog-overlay";
export const dialogOverlayClassName = cn(overlayBase, modalOverlayMotion);

const contentBase = cn(
  "fixed top-1/2 left-1/2 z-50 grid w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-2xl bg-popover p-4 text-popover-foreground sm:max-w-sm",
  DESKTOP_OVERLAY_EDGE,
  DESKTOP_OVERLAY_SHADOW_LG,
);
export const dialogContentClassName = cn(contentBase, modalContentMotion);

export function Dialog(props: DialogProps) {
  return <DialogRoot container={useUiPortalContainer()} {...props} />;
}

export function DialogClose({
  asChild,
  children,
  ...props
}: Omit<ComponentProps<typeof Close>, "children"> & { asChild?: boolean; children?: ReactNode }) {
  return <Close {...props} {...asChildProps(asChild, children)} />;
}

export function DialogOverlay({
  className,
  animated = true,
  ...props
}: ComponentProps<"div"> & { animated?: boolean }) {
  return (
    <DialogBackdrop
      className={cn(animated ? dialogOverlayClassName : overlayBase, className)}
      {...props}
    />
  );
}

export function DialogContent({
  className,
  children,
  animated = true,
  showCloseButton = true,
  showCloseButtonTitle = true,
  closeLabel,
  overlayClassName,
  ...props
}: ComponentProps<"div"> &
  DialogContentProps & {
    animated?: boolean;
    showCloseButton?: boolean;
    showCloseButtonTitle?: boolean;
    closeLabel?: string;
    overlayClassName?: string;
  }) {
  const { close: defaultCloseLabel } = useDialogLabels();
  const resolvedCloseLabel = closeLabel ?? defaultCloseLabel;

  return (
    <>
      <DialogOverlay animated={animated} className={overlayClassName} />
      <Content
        className={cn(animated ? dialogContentClassName : contentBase, className)}
        {...props}
      >
        {children}
        {showCloseButton ? (
          <DialogClose asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="absolute top-2 end-2 text-muted-foreground"
              title={showCloseButtonTitle ? resolvedCloseLabel : undefined}
            >
              <X className="size-3.5" aria-hidden strokeWidth={1.75} />
              <span className="sr-only">{resolvedCloseLabel}</span>
            </Button>
          </DialogClose>
        ) : null}
      </Content>
    </>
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
        <DialogClose asChild>
          <Button variant="outline">{resolvedCloseLabel}</Button>
        </DialogClose>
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

export function DialogTitle({ className, ...props }: ComponentProps<"h2">) {
  return <Title className={cn(dialogTitleClassName, className)} {...props} />;
}

export function DialogDescription({ className, ...props }: ComponentProps<"p">) {
  return <Description className={cn(dialogDescriptionClassName, className)} {...props} />;
}
