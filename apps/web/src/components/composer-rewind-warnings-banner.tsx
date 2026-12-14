import { X } from "@spiritagent/icons/x";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import type { DesktopSnapshot } from "@spiritagent/api/types";

export type RewindWarningItem = NonNullable<
  DesktopSnapshot["conversation"]["rewindWarnings"]
>[number];

export type ComposerRewindWarningsBannerProps = {
  warnings: readonly RewindWarningItem[];
  sessionKey: string;
};

export function ComposerRewindWarningsBanner({
  warnings,
  sessionKey,
}: ComposerRewindWarningsBannerProps) {
  const { t } = useTranslation();
  const bannerKey =
    warnings.length > 0
      ? `${sessionKey}\u0000${warnings.map((item) => `${item.path}\u0000${item.message}`).join("\u0001")}`
      : "";
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);
  if (dismissedKey !== null && dismissedKey !== bannerKey) {
    setDismissedKey(null);
  }

  if (warnings.length === 0 || dismissedKey === bannerKey) {
    return null;
  }

  return (
    <div
      role="status"
      data-spirit-surface="composer-rewind-warnings"
      className="rounded-md border border-amber-500/35 bg-amber-500/10 px-2.5 py-2 text-xs leading-relaxed text-amber-900 dark:text-amber-100"
    >
      <div className="flex items-start justify-between gap-2">
        <p className="min-w-0 flex-1">{t("app.rewindComplete", { count: warnings.length })}</p>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={t("common.close")}
          className="-mr-1 -mt-0.5 shrink-0 text-amber-900/80 hover:bg-amber-500/15 hover:text-amber-900 focus-visible:ring-2 focus-visible:ring-ring/50 dark:text-amber-100/80 dark:hover:text-amber-100"
          onClick={() => setDismissedKey(bannerKey)}
        >
          <X className="size-3.5" aria-hidden strokeWidth={1.75} />
        </Button>
      </div>
      <ul className="mt-1 max-h-32 space-y-0.5 overflow-y-auto overscroll-contain">
        {warnings.map((warning, index) => {
          const entryText = `${warning.path}: ${warning.message}`;
          return (
            <li
              key={`${warning.path}:${warning.message}:${index}`}
              className="truncate"
              title={entryText}
            >
              {entryText}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
