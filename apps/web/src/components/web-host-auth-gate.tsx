import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@spiritagent/ui/card";

export function WebHostAuthGate({ busy, onRetry }: { busy: boolean; onRetry: () => void }) {
  const { t } = useTranslation();

  return (
    <div className="flex h-full min-h-0 items-center justify-center bg-background px-4 text-foreground">
      <Card className="w-full max-w-sm rounded-lg">
        <CardHeader>
          <CardTitle>{t("app.deviceAuthRequiredTitle")}</CardTitle>
          <CardDescription>{t("app.deviceAuthRequiredDescription")}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button type="button" className="w-full" disabled={busy} onClick={onRetry}>
            {busy ? <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} /> : null}
            {t("app.retryConnection")}
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
