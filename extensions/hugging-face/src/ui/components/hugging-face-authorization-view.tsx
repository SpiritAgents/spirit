import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "lucide-react";
import {
  deriveOAuthAuthorizationViewModel,
  type OAuthAuthorizationState,
} from "@spiritagent/oauth/ui";
import { Button } from "@spiritagent/ui/button";
import { DialogFooter, DialogFooterActions } from "@spiritagent/ui/dialog";
import { Spinner } from "@spiritagent/ui/spinner";

export function HuggingFaceAuthorizationView({
  state,
  close,
  openExternal,
}: {
  state: OAuthAuthorizationState;
  close(result?: unknown): void;
  openExternal(url: string): Promise<void>;
}) {
  const { t } = useTranslation();
  const [externalError, setExternalError] = useState<string>();
  const viewModel = deriveOAuthAuthorizationViewModel(state, externalError);
  const waitingUrl = viewModel.phase === "waiting" ? viewModel.authorizationUrl : undefined;

  return (
    <div className="grid gap-4 p-4">
      <div className="flex min-h-[10rem] flex-col items-center justify-center py-2 text-center">
        {waitingUrl ? (
          <div className="flex flex-col items-center gap-4">
            <div className="flex items-center gap-2 text-sm text-foreground">
              <Spinner className="text-muted-foreground" />
              <span>{t("huggingFace.waiting")}</span>
            </div>
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              className="size-8"
              aria-label={t("huggingFace.openAuthorizationPage")}
              onClick={() => {
                void openExternal(waitingUrl).catch((error) => setExternalError(String(error)));
              }}
            >
              <ExternalLink className="size-4 rtl:scale-x-[-1]" aria-hidden strokeWidth={1.75} />
            </Button>
          </div>
        ) : viewModel.phase === "loading" ? (
          <Spinner className="size-8 text-muted-foreground" />
        ) : viewModel.phase === "connected" ? (
          <p className="text-sm">
            {viewModel.accountLabel
              ? t("huggingFace.connectedAs", { username: viewModel.accountLabel })
              : t("huggingFace.connected")}
          </p>
        ) : null}
      </div>
      {viewModel.errorMessage ? (
        <p role="alert" className="text-center text-sm text-destructive">
          {viewModel.errorMessage}
        </p>
      ) : null}
      {/* The page viewport is the dialog width, not the Desktop viewport. Keep the native desktop layout. */}
      <DialogFooter className="flex-row justify-end">
        <DialogFooterActions className="flex-row items-center justify-end">
          {viewModel.canDisconnect ? (
            <Button
              type="button"
              variant="destructive"
              size="sm"
              onClick={() => close({ disconnect: true })}
            >
              {t("huggingFace.disconnect")}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => close({ dismissed: true })}
          >
            {t("common.cancel")}
          </Button>
        </DialogFooterActions>
      </DialogFooter>
    </div>
  );
}
