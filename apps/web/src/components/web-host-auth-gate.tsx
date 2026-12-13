import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { useId, useState, type FormEvent } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@spiritagent/ui/card";
import { Input } from "@spiritagent/ui/input";

export type WebHostAuthGateProps = {
  busy: boolean;
  onSubmitToken: (rawInput: string) => boolean | void;
};

export function WebHostAuthGate({ busy, onSubmitToken }: WebHostAuthGateProps) {
  const { t } = useTranslation();
  const tokenInputId = useId();
  const tokenErrorId = useId();
  const [tokenInput, setTokenInput] = useState("");
  const [tokenError, setTokenError] = useState("");

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) {
      return;
    }
    const accepted = onSubmitToken(tokenInput) !== false;
    if (!accepted) {
      setTokenError(t("app.deviceAuthTokenInvalid"));
      return;
    }
    setTokenError("");
    setTokenInput("");
  };

  return (
    <div className="flex h-full min-h-0 items-center justify-center bg-background px-4 text-foreground">
      <Card className="w-full max-w-sm rounded-lg">
        <CardHeader>
          <CardTitle>{t("app.deviceAuthRequiredTitle")}</CardTitle>
          <CardDescription>{t("app.deviceAuthRequiredDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="space-y-3" onSubmit={handleSubmit} noValidate>
            <div className="space-y-1.5">
              <label htmlFor={tokenInputId} className="block text-xs font-medium text-foreground">
                {t("app.deviceAuthTokenLabel")}
              </label>
              <Input
                id={tokenInputId}
                type="password"
                value={tokenInput}
                onChange={(event) => {
                  setTokenInput(event.target.value);
                  if (tokenError) {
                    setTokenError("");
                  }
                }}
                placeholder={t("app.deviceAuthTokenPlaceholder")}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
                aria-invalid={tokenError ? true : undefined}
                aria-describedby={tokenError ? tokenErrorId : undefined}
              />
              {tokenError ? (
                <p id={tokenErrorId} role="alert" className="text-xs text-destructive">
                  {tokenError}
                </p>
              ) : null}
            </div>
            <Button
              type="submit"
              className="w-full"
              disabled={busy || tokenInput.trim().length === 0}
            >
              {busy ? (
                <LoaderCircle className="size-4 animate-spin" aria-hidden strokeWidth={1.75} />
              ) : null}
              {t("app.connectWithToken")}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
