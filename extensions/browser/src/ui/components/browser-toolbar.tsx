import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowRight, PenTool, RefreshCw } from "lucide-react";
import { Button } from "@spiritagent/ui/button";
import { Input } from "@spiritagent/ui/input";
import { cn } from "@spiritagent/ui/cn";

export interface BrowserToolbarProps {
  showNewTab: boolean;
  canGoForward: boolean;
  hasLastVisitedUrl: boolean;
  addressDraft: string;
  isPickerActive: boolean;
  onGoBack: () => void;
  onGoForward: () => void;
  onReload: () => void;
  onAddressDraftChange: (value: string) => void;
  onSubmitAddress: () => void;
  onTogglePicker: () => void;
}

export function BrowserToolbar({
  showNewTab,
  canGoForward,
  hasLastVisitedUrl,
  addressDraft,
  isPickerActive,
  onGoBack,
  onGoForward,
  onReload,
  onAddressDraftChange,
  onSubmitAddress,
  onTogglePicker,
}: BrowserToolbarProps) {
  const { t } = useTranslation();

  return (
    <div className="flex shrink-0 items-center gap-0.5 border-b border-border/50 px-1.5 py-1.5">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-7 shrink-0"
        aria-label={t("ui.back")}
        disabled={showNewTab}
        onClick={onGoBack}
      >
        <ArrowLeft className="size-3.5 rtl:scale-x-[-1]" aria-hidden strokeWidth={1.75} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-7 shrink-0"
        aria-label={t("ui.forward")}
        disabled={showNewTab ? !hasLastVisitedUrl : !canGoForward}
        onClick={onGoForward}
      >
        <ArrowRight className="size-3.5 rtl:scale-x-[-1]" aria-hidden strokeWidth={1.75} />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        className="size-7 shrink-0"
        aria-label={t("ui.reload")}
        disabled={showNewTab}
        onClick={onReload}
      >
        <RefreshCw className="size-3.5" aria-hidden strokeWidth={1.75} />
      </Button>
      <Input
        dir="ltr"
        value={addressDraft}
        aria-label={t("ui.addressBar")}
        placeholder={t("ui.addressBarPlaceholder")}
        className={cn(
          "h-7 min-w-0 flex-1 border-0 bg-transparent px-2 text-xs shadow-none",
          "focus-visible:border-0 focus-visible:ring-0 dark:bg-transparent",
        )}
        onChange={(event) => onAddressDraftChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onSubmitAddress();
          }
        }}
      />
      {!showNewTab ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className={cn("size-7 shrink-0", isPickerActive && "bg-accent text-accent-foreground")}
          aria-label={t("ui.pickerToggle")}
          aria-pressed={isPickerActive}
          onClick={onTogglePicker}
        >
          <PenTool className="size-3.5" aria-hidden strokeWidth={1.75} />
        </Button>
      ) : null}
    </div>
  );
}
