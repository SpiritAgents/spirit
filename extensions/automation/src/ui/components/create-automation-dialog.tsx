import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ValidatedAutomationCreateInput } from "@spiritagent/automations";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@spiritagent/ui/dialog";
import { AutomationForm, type AutomationEditor } from "./automation-form.js";

type CreateAutomationDialogProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  onCloseComplete?: () => void;
  editor: AutomationEditor;
  onSubmit(request: ValidatedAutomationCreateInput): void | Promise<void>;
};

export function CreateAutomationDialog({
  editor,
  open,
  onOpenChange,
  onCloseComplete,
  onSubmit,
}: CreateAutomationDialogProps) {
  const { t } = useTranslation();
  const [openSession, setOpenSession] = useState({ wasOpen: open, id: open ? 1 : 0 });
  if (openSession.wasOpen !== open) {
    setOpenSession({
      wasOpen: open,
      id: open ? openSession.id + 1 : openSession.id,
    });
  }
  const submittingSessionRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    // The host can revoke the overlay while the request is still pending.
    if (!open) submittingSessionRef.current = null;
  }, [open]);

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && submittingSessionRef.current === openSession.id) {
      return;
    }
    onOpenChange(nextOpen);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={handleOpenChange}
      onOpenChangeComplete={(nextOpen) => {
        if (!nextOpen) onCloseComplete?.();
      }}
    >
      <DialogContent
        className="flex max-h-[min(90vh,40rem,calc(100dvh-2*var(--spirit-page-chrome-height,0px)))] max-w-2xl flex-col gap-0 p-0 sm:max-w-2xl"
        showCloseButton
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{t("automations.dialogTitle")}</DialogTitle>
        </DialogHeader>
        <AutomationForm
          key={openSession.id}
          editor={editor}
          onCancel={() => handleOpenChange(false)}
          onCreate={async (input) => {
            submittingSessionRef.current = openSession.id;
            try {
              await onSubmit(input);
              if (submittingSessionRef.current === openSession.id) onOpenChange(false);
            } finally {
              if (submittingSessionRef.current === openSession.id) {
                submittingSessionRef.current = null;
              }
            }
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
