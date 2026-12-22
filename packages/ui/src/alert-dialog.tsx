import { AlertDialog as AlertDialogPrimitive } from "radix-ui";
import { useRef, type KeyboardEvent, type ReactNode } from "react";

import { Button } from "./button.js";
import { cn } from "./cn.js";
import {
  DialogFooter,
  DialogHeader,
  dialogContentClassName,
  dialogDescriptionClassName,
  dialogOverlayClassName,
  dialogTitleClassName,
} from "./dialog.js";
import { Spinner } from "./spinner.js";
import { useUiPortalContainer } from "./portal.js";

const ALERT_DIALOG_INTERACTIVE_SELECTOR = "button, a, input, textarea, select, [contenteditable]";

function shouldSubmitAlertDialogPrimary(
  content: HTMLElement,
  event: KeyboardEvent<HTMLDivElement>,
  variant: "destructive" | "default",
  busy: boolean,
): boolean {
  if (
    variant === "destructive" ||
    event.key !== "Enter" ||
    event.repeat ||
    event.defaultPrevented ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey ||
    event.shiftKey ||
    busy
  ) {
    return false;
  }
  if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
    return false;
  }
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === content) {
    return true;
  }
  if (!content.contains(active)) {
    return false;
  }
  return active.closest(ALERT_DIALOG_INTERACTIVE_SELECTOR) === null;
}

export type AlertDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel: ReactNode;
  cancelLabel: ReactNode;
  variant?: "destructive" | "default";
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
};

export function AlertDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
  title,
  description,
  confirmLabel,
  cancelLabel,
  variant = "destructive",
  busy = false,
  onConfirm,
}: AlertDialogProps) {
  const portalContainer = useUiPortalContainer();
  const actionButtonRef = useRef<HTMLButtonElement>(null);

  return (
    <AlertDialogPrimitive.Root
      data-slot="alert-dialog"
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && busy) {
          return;
        }
        onOpenChange(nextOpen);
      }}
    >
      <AlertDialogPrimitive.Portal container={portalContainer}>
        <AlertDialogPrimitive.Overlay
          data-slot="alert-dialog-overlay"
          className={dialogOverlayClassName}
        />
        <AlertDialogPrimitive.Content
          data-slot="alert-dialog-content"
          className={cn(
            dialogContentClassName,
            "text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:max-w-md",
          )}
          onCloseAutoFocus={onCloseAutoFocus}
          onOpenAutoFocus={(event) => {
            if (variant === "destructive") {
              // Keep Radix's WAI-ARIA Alert Dialog default: focus Cancel first for destructive actions.
              return;
            }
            const actionButton = actionButtonRef.current;
            if (actionButton && !actionButton.disabled) {
              event.preventDefault();
              actionButton.focus({ preventScroll: true });
            }
          }}
          onKeyDown={(event) => {
            if (!shouldSubmitAlertDialogPrimary(event.currentTarget, event, variant, busy)) {
              return;
            }
            event.preventDefault();
            void onConfirm();
          }}
        >
          <DialogHeader data-slot="alert-dialog-header">
            <AlertDialogPrimitive.Title className={dialogTitleClassName}>
              {title}
            </AlertDialogPrimitive.Title>
            {description ? (
              <AlertDialogPrimitive.Description className={dialogDescriptionClassName}>
                {description}
              </AlertDialogPrimitive.Description>
            ) : (
              <AlertDialogPrimitive.Description className="sr-only">
                {title}
              </AlertDialogPrimitive.Description>
            )}
          </DialogHeader>
          <DialogFooter>
            <AlertDialogPrimitive.Cancel asChild>
              <Button type="button" variant="outline" size="sm" disabled={busy}>
                {cancelLabel}
              </Button>
            </AlertDialogPrimitive.Cancel>
            <Button
              ref={actionButtonRef}
              type="button"
              data-slot="alert-dialog-action"
              size="sm"
              variant={variant === "destructive" ? "destructive" : "default"}
              disabled={busy}
              onClick={() => {
                void onConfirm();
              }}
            >
              {busy ? <Spinner /> : null}
              {confirmLabel}
            </Button>
          </DialogFooter>
        </AlertDialogPrimitive.Content>
      </AlertDialogPrimitive.Portal>
    </AlertDialogPrimitive.Root>
  );
}
