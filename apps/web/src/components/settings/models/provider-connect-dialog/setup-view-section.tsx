import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { DialogFooter, DialogFooterActions } from "@spiritagent/ui/dialog";

type SetupViewSectionProps = {
  submitting: boolean;
  syncingModels: boolean;
  errorMessage: string;
  onCancel: () => void;
  onRetry: () => void;
};

export function SetupViewSection({
  submitting,
  syncingModels,
  errorMessage,
  onCancel,
  onRetry,
}: SetupViewSectionProps) {
  const { t } = useTranslation();
  const isPending = submitting || syncingModels;

  return (
    <>
      <div className="space-y-4 py-2 text-sm">
        {isPending ? (
          <div className="flex items-center gap-2 text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" strokeWidth={1.75} />
            <span>
              {syncingModels ? t("settings.providerLoadingModels") : `${t("common.loading")}…`}
            </span>
          </div>
        ) : null}
        {errorMessage ? (
          <p role="alert" className="text-xs leading-5 text-destructive">
            {errorMessage}
          </p>
        ) : null}
      </div>
      <DialogFooter>
        <DialogFooterActions>
          <Button type="button" variant="outline" size="sm" disabled={isPending} onClick={onCancel}>
            {t("common.cancel")}
          </Button>
          {errorMessage && !isPending ? (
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
