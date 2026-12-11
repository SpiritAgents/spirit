import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { Check, Copy, ExternalLink, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { DialogFooter, DialogFooterActions } from "@spiritagent/ui/dialog";

import { resolveAuthFailedMessage } from "./form-utils";
import type { ConnectAuthStepState } from "./types";

type ProviderAuthSectionProps = {
  authStep: ConnectAuthStepState | null;
  authRunning: boolean;
  syncingModels: boolean;
  errorMessage: string;
  onOpenExternal: (url: string) => void;
  onCancel: () => void;
  onRetry: () => void;
};

export function ProviderAuthSection({
  authStep,
  authRunning,
  syncingModels,
  errorMessage,
  onOpenExternal,
  onCancel,
  onRetry,
}: ProviderAuthSectionProps) {
  const { t } = useTranslation();
  const [copiedCode, setCopiedCode] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const handleCopyCode = (userCode: string) => {
    void navigator.clipboard?.writeText(userCode);
    setCopiedCode(true);
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      setCopiedCode(false);
    }, 1800);
  };

  return (
    <>
      <div className="space-y-4 py-2 text-sm">
        {syncingModels ? (
          <div className="flex items-center gap-2 text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
            <span>{t("settings.providerLoadingModels")}</span>
          </div>
        ) : authStep?.type === "open-url" ? (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-muted-foreground">
              <LoaderCircle className="size-4 shrink-0 animate-spin" strokeWidth={1.75} />
              <span>{authStep.message || t("settings.providerAuthWaiting")}</span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenExternal(authStep.url)}
            >
              <ExternalLink className="size-3.5" aria-hidden strokeWidth={1.75} />
              {t("settings.providerAuthOpenPage")}
            </Button>
          </div>
        ) : authStep?.type === "device-code" ? (
          <div className="space-y-3">
            <p className="text-xs leading-5 text-muted-foreground">
              {authStep.message || t("settings.providerAuthDeviceCodeInstructions")}
            </p>
            <div className="flex items-center justify-between gap-2 rounded-lg border border-dialog-panel-border bg-muted/40 px-3 py-2.5">
              <code className="font-mono text-base font-medium tracking-wider text-foreground">
                {authStep.userCode}
              </code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleCopyCode(authStep.userCode)}
              >
                {copiedCode ? (
                  <Check className="size-3.5" aria-hidden strokeWidth={1.75} />
                ) : (
                  <Copy className="size-3.5" aria-hidden strokeWidth={1.75} />
                )}
                {copiedCode ? t("settings.copied") : t("settings.providerAuthCopyCode")}
              </Button>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs text-muted-foreground">
                {authStep.verificationUrl}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => onOpenExternal(authStep.verificationUrl)}
              >
                <ExternalLink className="size-3.5" aria-hidden strokeWidth={1.75} />
                {t("settings.providerAuthOpenPage")}
              </Button>
            </div>
            {authRunning ? (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <LoaderCircle className="size-3.5 animate-spin" strokeWidth={1.75} />
                <span>{t("settings.providerAuthWaiting")}</span>
              </div>
            ) : null}
          </div>
        ) : authStep?.type === "completed" ? (
          <div className="flex items-center gap-2 text-foreground">
            <Check className="size-4 text-emerald-500" aria-hidden strokeWidth={1.75} />
            <span>
              {authStep.accountLabel
                ? t("settings.providerAuthCompletedAs", { account: authStep.accountLabel })
                : t("settings.providerAuthCompleted")}
            </span>
          </div>
        ) : authStep?.type === "failed" ? (
          <p role="alert" className="text-xs leading-5 text-destructive">
            {resolveAuthFailedMessage(authStep, t)}
          </p>
        ) : (
          <div className="flex items-center gap-2 text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
            <span>{t("settings.providerAuthWaiting")}</span>
          </div>
        )}

        {errorMessage ? (
          <p role="alert" className="text-xs leading-5 text-destructive">
            {errorMessage}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <DialogFooterActions>
          <Button type="button" variant="outline" size="sm" onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          {!syncingModels && (authStep?.type === "failed" || errorMessage) ? (
            <Button type="button" size="sm" onClick={onRetry}>
              <RotateCw className="size-3.5" aria-hidden strokeWidth={1.75} />
              {t("settings.providerAuthRetry")}
            </Button>
          ) : null}
        </DialogFooterActions>
      </DialogFooter>
    </>
  );
}
