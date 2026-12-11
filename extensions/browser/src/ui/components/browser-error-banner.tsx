import { useTranslation } from "react-i18next";
import { AlertCircle, X } from "lucide-react";
import { Button } from "@spiritagent/ui/button";

export interface BrowserErrorBannerProps {
  message: string;
  onDismiss: () => void;
}

export function BrowserErrorBanner({ message, onDismiss }: BrowserErrorBannerProps) {
  const { t } = useTranslation();

  return (
    <div
      role="alert"
      className="flex shrink-0 items-center justify-between gap-2 border-b border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
    >
      <div className="flex min-w-0 items-center gap-1.5">
        <AlertCircle className="size-3.5 shrink-0" aria-hidden strokeWidth={1.75} />
        <span className="truncate">{message}</span>
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-6 shrink-0 text-destructive hover:bg-destructive/15 hover:text-destructive"
        aria-label={t("ui.dismissError")}
        onClick={onDismiss}
      >
        <X className="size-3.5" aria-hidden strokeWidth={1.75} />
      </Button>
    </div>
  );
}
