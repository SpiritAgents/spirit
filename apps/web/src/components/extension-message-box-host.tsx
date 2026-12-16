import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogFooterActions,
  DialogHeader,
  DialogTitle,
} from "@spiritagent/ui/dialog";
import type {
  DesktopPendingExtensionHostRequest,
  ReplyExtensionHostRequest,
} from "@spiritagent/api/types";

function isSafeBrowserExternalUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

export function ExtensionMessageBoxHost({
  pendingRequests,
  onReply,
}: {
  pendingRequests?: readonly DesktopPendingExtensionHostRequest[];
  onReply?: (request: ReplyExtensionHostRequest) => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const handledExternalRef = useRef(new Set<string>());
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  const hasReply = Boolean(onReply);
  const replyExternal = useEffectEvent((request: ReplyExtensionHostRequest) => {
    if (!onReply) {
      return;
    }
    void onReply(request).catch(() => undefined);
  });

  useEffect(() => {
    const activeExternalIds = new Set<string>();
    if (pendingRequests) {
      for (const entry of pendingRequests) {
        if (entry.kind === "openExternal" && entry.url) {
          activeExternalIds.add(entry.requestId);
        }
      }
    }
    for (const handledId of handledExternalRef.current) {
      if (!activeExternalIds.has(handledId)) {
        handledExternalRef.current.delete(handledId);
      }
    }
    if (!pendingRequests?.length || !hasReply) {
      return;
    }
    for (const entry of pendingRequests) {
      if (entry.kind !== "openExternal" || !entry.url) {
        continue;
      }
      if (handledExternalRef.current.has(entry.requestId)) {
        continue;
      }
      handledExternalRef.current.add(entry.requestId);
      if (typeof window !== "undefined" && isSafeBrowserExternalUrl(entry.url)) {
        window.open(entry.url, "_blank", "noopener,noreferrer");
        replyExternal({ requestId: entry.requestId, ok: true });
      } else {
        replyExternal({
          requestId: entry.requestId,
          ok: false,
          error: "Blocked invalid external URL.",
        });
      }
    }
  }, [pendingRequests, hasReply]);

  const activeMessageBox = pendingRequests?.find(
    (entry) => entry.kind === "showMessageBox" && entry.messageBox !== undefined,
  );
  const [displayed, setDisplayed] = useState(activeMessageBox);
  const [open, setOpen] = useState(activeMessageBox !== undefined);

  if (activeMessageBox !== undefined) {
    if (displayed?.requestId !== activeMessageBox.requestId) {
      setDisplayed(activeMessageBox);
    }
    if (!open) {
      setOpen(true);
    }
  } else if (open) {
    setOpen(false);
  }

  const box = displayed?.messageBox;
  const buttons = box?.buttons?.length ? box.buttons : [t("common.ok")];
  const defaultId =
    box?.defaultId !== undefined && box.defaultId >= 0 && box.defaultId < buttons.length
      ? box.defaultId
      : 0;
  const cancelId =
    box?.cancelId !== undefined && box.cancelId >= 0 && box.cancelId < buttons.length
      ? box.cancelId
      : buttons.length > 1
        ? buttons.length - 1
        : 0;

  const replyWithIndex = (responseIndex: number) => {
    if (!displayed || !onReply || submittingId === displayed.requestId) {
      return;
    }
    const requestId = displayed.requestId;
    setSubmittingId(requestId);
    void onReply({
      requestId,
      ok: true,
      result: { response: responseIndex },
    })
      .catch(() => undefined)
      .finally(() => {
        setSubmittingId((current) => (current === requestId ? null : current));
      });
  };

  const isSubmitting = displayed !== undefined && submittingId === displayed.requestId;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isSubmitting) {
          replyWithIndex(cancelId);
        }
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={!isSubmitting}
        onEscapeKeyDown={(event) => {
          if (isSubmitting) {
            event.preventDefault();
          }
        }}
        onPointerDownOutside={(event) => {
          if (isSubmitting) {
            event.preventDefault();
          }
        }}
      >
        {box ? (
          <>
            <DialogHeader>
              <DialogTitle>{box.title}</DialogTitle>
              <DialogDescription>{box.message}</DialogDescription>
            </DialogHeader>
            {box.detail ? (
              <p className="whitespace-pre-wrap text-sm text-muted-foreground">{box.detail}</p>
            ) : null}
            <DialogFooter>
              <DialogFooterActions>
                {buttons.map((label, index) => (
                  <Button
                    key={`${displayed.requestId}:${index}`}
                    type="button"
                    size="sm"
                    variant={index === defaultId ? "default" : "outline"}
                    disabled={isSubmitting}
                    onClick={() => replyWithIndex(index)}
                  >
                    {label}
                  </Button>
                ))}
              </DialogFooterActions>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
