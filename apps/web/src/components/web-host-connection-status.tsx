import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { CircleAlert, WifiOff } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@spiritagent/ui/card";

export function WebHostReconnectBanner({
  busy,
  onReconnect,
}: {
  busy: boolean;
  onReconnect: () => void;
}) {
  const { t } = useTranslation();

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex shrink-0 items-center justify-between gap-3 border-b border-amber-500/30 bg-amber-500/10 px-4 py-1.5 text-xs text-foreground"
    >
      <div className="flex min-w-0 items-center gap-2">
        <WifiOff
          className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
          strokeWidth={1.75}
          aria-hidden
        />
        <span className="truncate">{t("app.webHostReconnecting")}</span>
      </div>
      <Button
        type="button"
        size="xs"
        variant="outline"
        className="shrink-0"
        disabled={busy}
        onClick={onReconnect}
      >
        {busy ? (
          <LoaderCircle
            className="size-3.5 animate-spin motion-reduce:animate-none"
            strokeWidth={1.75}
            aria-hidden
          />
        ) : null}
        {t("app.reconnect")}
      </Button>
    </div>
  );
}

export function HostConnectionErrorScreen({
  error,
  busy,
  onRetry,
}: {
  error: string;
  busy: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex h-full min-h-0 flex-1 items-center justify-center bg-background px-4 text-foreground">
      <Card role="alert" className="w-full max-w-sm rounded-lg">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CircleAlert
              className="size-4 shrink-0 text-destructive"
              strokeWidth={1.75}
              aria-hidden
            />
            <span>{t("app.hostConnectionFailedTitle")}</span>
          </CardTitle>
          <CardDescription>{t("app.hostConnectionFailedDescription")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs break-words text-destructive">
            {error}
          </p>
          <Button type="button" className="w-full" disabled={busy} onClick={onRetry}>
            {busy ? (
              <LoaderCircle
                className="size-4 animate-spin motion-reduce:animate-none"
                strokeWidth={1.75}
                aria-hidden
              />
            ) : null}
            {t("app.retryConnection")}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
