import {
  AlertDialog as AlertDialogRoot,
  AlertDialogBackdrop,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from "@ui-sdk/react/alert-dialog";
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
  onCloseComplete?: () => void;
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
  onCloseComplete,
  title,
  description,
  confirmLabel,
  cancelLabel,
  variant = "destructive",
  busy = false,
  onConfirm,
}: AlertDialogProps) {
  const portalContainer = useUiPortalContainer();
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const actionButtonRef = useRef<HTMLButtonElement>(null);

  return (
    <AlertDialogRoot
      container={portalContainer}
      open={open}
      dismissible={!busy}
      onOpenChange={(nextOpen) => onOpenChange(nextOpen)}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) onCloseComplete?.();
      }}
    >
      <AlertDialogBackdrop className={dialogOverlayClassName} />
      <AlertDialogContent
        className={cn(
          dialogContentClassName,
          "text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:max-w-md",
        )}
        initialFocus={() => (variant === "destructive" ? cancelButtonRef : actionButtonRef).current}
        onKeyDown={(event) => {
          if (!shouldSubmitAlertDialogPrimary(event.currentTarget, event, variant, busy)) {
            return;
          }
          event.preventDefault();
          void onConfirm();
        }}
      >
        <DialogHeader data-slot="alert-dialog-header">
          <AlertDialogTitle className={dialogTitleClassName}>{title}</AlertDialogTitle>
          {description ? (
            <AlertDialogDescription className={dialogDescriptionClassName}>
              {description}
            </AlertDialogDescription>
          ) : (
            <AlertDialogDescription className="sr-only">{title}</AlertDialogDescription>
          )}
        </DialogHeader>
        <DialogFooter>
          <AlertDialogClose
            ref={cancelButtonRef}
            disabled={busy}
            render={<Button type="button" variant="outline" size="sm" />}
          >
            {cancelLabel}
          </AlertDialogClose>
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
      </AlertDialogContent>
    </AlertDialogRoot>
  );
}
