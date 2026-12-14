import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { useEffect, useRef, useState } from "react";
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
import { DesktopFormInput } from "@spiritagent/ui/desktop-form-field";
import { Label } from "@spiritagent/ui/label";

/** Mirrors the host's deterministic git classification (for the conditional Git Ref field). */
export function isGitMarketplaceLocator(input: string): boolean {
  const trimmed = input.trim();
  return (
    trimmed.includes("/_git/") ||
    trimmed.endsWith(".git") ||
    trimmed.startsWith("git@") ||
    trimmed.startsWith("ssh://")
  );
}

type MarketplaceAddSourceDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  onSubmit: (request: { locator: string; ref?: string }) => Promise<void>;
};

export function MarketplaceAddSourceDialog({
  open,
  onOpenChange,
  busy,
  onSubmit,
}: MarketplaceAddSourceDialogProps) {
  const { t } = useTranslation();
  const [source, setSource] = useState("");
  const [gitRef, setGitRef] = useState("");
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isBusy = busy || submitting;
  const gitLike = isGitMarketplaceLocator(source);

  const resetAndClose = () => {
    setSource("");
    setGitRef("");
    setError("");
    onOpenChange(false);
  };

  const handleRequestClose = () => {
    if (isBusy) {
      return;
    }
    resetAndClose();
  };

  const submit = () => {
    if (isBusy) {
      return;
    }
    const locator = source.trim();
    if (!locator) {
      setError(t("marketplace.addSourceSourceRequired"));
      return;
    }
    setSubmitting(true);
    setError("");
    void (async () => {
      try {
        await onSubmit({ locator, ...(gitRef.trim() ? { ref: gitRef.trim() } : {}) });
        if (mountedRef.current) {
          resetAndClose();
        }
      } catch (submitError) {
        if (mountedRef.current) {
          setError(submitError instanceof Error ? submitError.message : String(submitError));
        }
      } finally {
        if (mountedRef.current) {
          setSubmitting(false);
        }
      }
    })();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          handleRequestClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton>
        <DialogHeader>
          <DialogTitle>{t("marketplace.addMarketplace")}</DialogTitle>
          <DialogDescription>{t("marketplace.addMarketplaceDescription")}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="marketplace-source">{t("marketplace.addSourceSourceLabel")}</Label>
            <DesktopFormInput
              id="marketplace-source"
              value={source}
              disabled={isBusy}
              aria-invalid={error ? true : undefined}
              onChange={(event) => {
                setSource(event.target.value);
                setError("");
              }}
              placeholder={t("marketplace.addSourceSourcePlaceholder")}
              autoFocus
              onKeyDown={(event) => {
                if (
                  event.defaultPrevented ||
                  event.nativeEvent.isComposing ||
                  event.nativeEvent.keyCode === 229 ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.altKey ||
                  event.shiftKey
                ) {
                  return;
                }
                if (event.key === "Enter") {
                  event.preventDefault();
                  submit();
                }
              }}
            />
          </div>
          {gitLike ? (
            <div className="grid gap-1.5">
              <Label htmlFor="marketplace-git-ref">{t("marketplace.addSourceGitRefLabel")}</Label>
              <DesktopFormInput
                id="marketplace-git-ref"
                value={gitRef}
                disabled={isBusy}
                onChange={(event) => setGitRef(event.target.value)}
                placeholder={t("marketplace.addSourceGitRefPlaceholder")}
                onKeyDown={(event) => {
                  if (
                    event.defaultPrevented ||
                    event.nativeEvent.isComposing ||
                    event.nativeEvent.keyCode === 229 ||
                    event.ctrlKey ||
                    event.metaKey ||
                    event.altKey ||
                    event.shiftKey
                  ) {
                    return;
                  }
                  if (event.key === "Enter") {
                    event.preventDefault();
                    submit();
                  }
                }}
              />
            </div>
          ) : null}
          {error ? (
            <p role="alert" data-spirit-selectable="text" className="text-xs text-muted-foreground">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <DialogFooterActions>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleRequestClose}
              disabled={isBusy}
            >
              {t("common.cancel")}
            </Button>
            <Button type="button" size="sm" onClick={submit} disabled={isBusy}>
              {isBusy ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden strokeWidth={1.75} />
              ) : null}
              {t("marketplace.addMarketplace")}
            </Button>
          </DialogFooterActions>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
