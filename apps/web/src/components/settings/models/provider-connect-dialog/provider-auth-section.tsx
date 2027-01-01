import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { Check, Copy, ExternalLink, RotateCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { DesktopFormInput } from "@spiritagent/ui/desktop-form-field";
import { DialogFooter, DialogFooterActions } from "@spiritagent/ui/dialog";
import { IndeterminateProgress } from "@spiritagent/ui/indeterminate-progress";
import { Label } from "@spiritagent/ui/label";

import { isLocalLoopbackHost } from "@/lib/provider-model-profiles";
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
  onInstall: (requestId: string) => void;
  onSubmitCode: (code: string) => void;
};

export function ProviderAuthSection({
  authStep,
  authRunning,
  syncingModels,
  errorMessage,
  onOpenExternal,
  onCancel,
  onRetry,
  onInstall,
  onSubmitCode,
}: ProviderAuthSectionProps) {
  const { t } = useTranslation();
  const codeInput = useRef<HTMLInputElement>(null);
  const [hasCode, setHasCode] = useState(false);
  const [copiedCode, setCopiedCode] = useState(false);
  const sendCode = () => {
    const input = codeInput.current;
    if (!input || !input.value.trim()) return;
    onSubmitCode(input.value.trim());
    input.value = "";
    setHasCode(false);
  };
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
        ) : authStep?.type === "install-required" ? (
          <div className="grid min-h-11 content-center gap-1">
            <p>
              {t(
                authStep.error
                  ? "settings.providerInstallFailed"
                  : "settings.providerInstallRequired",
                { name: authStep.name },
              )}
            </p>
            {authStep.error ? (
              <p role="alert" className="text-xs text-destructive wrap-anywhere">
                {authStep.error}
              </p>
            ) : null}
            <p className="text-[13px] text-muted-foreground">
              {t(
                isLocalLoopbackHost()
                  ? "settings.providerInstallTerminal"
                  : "settings.providerInstallRemote",
                { command: authStep.command },
              )}
            </p>
          </div>
        ) : authStep?.type === "installing" ? (
          <div className="grid min-h-11 content-center gap-2.5">
            <p role="status">{t("settings.providerInstalling", { name: authStep.name })}</p>
            <IndeterminateProgress
              aria-label={t("settings.providerInstalling", { name: authStep.name })}
            />
          </div>
        ) : authStep?.type === "authorization-code" ? (
          <div className="space-y-3">
            <p className="text-muted-foreground">
              {authStep.message || t("settings.providerAuthCodeInstructions")}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => onOpenExternal(authStep.url)}
            >
              <ExternalLink className="size-3.5" aria-hidden strokeWidth={1.75} />
              {t("settings.providerAuthOpenPage")}
            </Button>
            <div className="grid gap-1.5">
              <Label htmlFor="provider-authorization-code">{t("settings.providerAuthCode")}</Label>
              <DesktopFormInput
                ref={codeInput}
                id="provider-authorization-code"
                autoComplete="one-time-code"
                type="password"
                onChange={(event) => setHasCode(Boolean(event.target.value.trim()))}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    sendCode();
                  }
                }}
              />
            </div>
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
            <span>
              {(authStep?.type === "waiting" && authStep.message) ||
                t("settings.providerAuthWaiting")}
            </span>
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
          {!syncingModels && authStep?.type === "install-required" ? (
            <Button type="button" size="sm" onClick={() => onInstall(authStep.requestId)}>
              {t(authStep.error ? "settings.providerReinstall" : "settings.providerInstall")}
            </Button>
          ) : null}
          {!syncingModels && authStep?.type === "authorization-code" ? (
            <Button type="button" size="sm" onClick={sendCode} disabled={!hasCode}>
              {t("app.continue")}
            </Button>
          ) : null}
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
