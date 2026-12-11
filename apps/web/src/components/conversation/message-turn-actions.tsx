import { Check } from "@spiritagent/icons/check";
import { Copy } from "@spiritagent/icons/copy";
import { LoaderCircle } from "@spiritagent/icons/loader-circle";
import { GitFork, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@spiritagent/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { DESKTOP_INSTANT_HOVER_OVERLAY } from "@/lib/desktop-chrome";
import { formatRelativeTime } from "@spiritagent/ui/rendering/format-relative-time";
import { MESSAGE_TURN_ACTION_HIDDEN_CLASSES } from "@/lib/message-turn-actions-ui";
import { cn } from "@spiritagent/ui/cn";
import type { ConversationMessageSnapshot } from "@spiritagent/api/types";

export function MessageTurnActions({
  showCopy,
  onCopy,
  showFork,
  forkBusy,
  forkEnabled,
  onFork,
  showContinueButton,
  continueTarget,
  continueBusy,
  onContinue,
  turnActionsAlwaysVisible,
  turnActionsHoverRevealed = false,
  completedAt,
}: {
  showCopy: boolean;
  onCopy: () => boolean | Promise<boolean> | void;
  showFork: boolean;
  forkBusy: boolean;
  forkEnabled: boolean;
  onFork: () => void;
  showContinueButton: boolean;
  continueTarget?: ConversationMessageSnapshot;
  continueBusy: boolean;
  onContinue: (message: ConversationMessageSnapshot) => void;
  turnActionsAlwaysVisible: boolean;
  turnActionsHoverRevealed?: boolean;
  completedAt?: string;
}) {
  const { t, i18n } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [, setRelativeTimeTick] = useState(0);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const hasCompletedAt =
    typeof completedAt === "string" && Number.isFinite(Date.parse(completedAt));

  useEffect(() => {
    return () => {
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!hasCompletedAt || !turnActionsHoverRevealed) {
      return;
    }
    const intervalId = setInterval(() => {
      setRelativeTimeTick((tick) => tick + 1);
    }, 30_000);
    return () => {
      clearInterval(intervalId);
    };
  }, [hasCompletedAt, turnActionsHoverRevealed]);

  const showContinue = showContinueButton && Boolean(continueTarget);
  const hasActionButtons = showCopy || showFork || showContinue;
  if (!hasActionButtons && !hasCompletedAt) {
    return null;
  }

  const turnActionsHidden = !turnActionsAlwaysVisible && !turnActionsHoverRevealed;

  const turnActionButtonClass = cn(
    "shrink-0 text-muted-foreground hover:!text-muted-foreground focus-visible:!text-muted-foreground",
    DESKTOP_INSTANT_HOVER_OVERLAY,
    "!transition-none",
  );
  const hoverRevealActionButtonClass = cn(
    turnActionButtonClass,
    turnActionsHidden && MESSAGE_TURN_ACTION_HIDDEN_CLASSES,
  );

  const handleCopyClick = () => {
    void Promise.resolve(onCopy()).then((ok) => {
      if (ok === false) {
        return;
      }
      setCopied(true);
      if (copyResetTimerRef.current !== null) {
        clearTimeout(copyResetTimerRef.current);
      }
      copyResetTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyResetTimerRef.current = null;
      }, 1500);
    });
  };

  return (
    <div
      className={cn("flex items-center justify-start gap-0.5 pt-1", hasActionButtons && "-ml-1.5")}
    >
      {showCopy ? (
        <Tooltip delayDuration={300} disableHoverableContent>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={hoverRevealActionButtonClass}
              aria-label={copied ? t("common.copied") : t("common.copy")}
              onClick={handleCopyClick}
            >
              {copied ? (
                <Check className="size-3 text-muted-foreground" aria-hidden strokeWidth={1.75} />
              ) : (
                <Copy className="size-3 text-muted-foreground" aria-hidden strokeWidth={1.75} />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {copied ? t("common.copied") : t("common.copy")}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {showFork ? (
        <Tooltip delayDuration={300} disableHoverableContent>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={hoverRevealActionButtonClass}
              aria-label={t("app.forkThread")}
              onClick={onFork}
              disabled={forkBusy || !forkEnabled}
            >
              {forkBusy ? (
                <LoaderCircle
                  className="size-3 animate-spin text-muted-foreground"
                  aria-hidden
                  strokeWidth={1.75}
                />
              ) : (
                <GitFork className="size-3 text-muted-foreground" aria-hidden strokeWidth={1.75} />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t("app.forkThread")}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {showContinue && continueTarget ? (
        <Tooltip delayDuration={300} disableHoverableContent>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              className={turnActionButtonClass}
              aria-label={t("app.continue")}
              onClick={() => onContinue(continueTarget)}
              disabled={continueBusy}
            >
              {continueBusy ? (
                <LoaderCircle
                  className="size-3 animate-spin text-muted-foreground"
                  aria-hidden
                  strokeWidth={1.75}
                />
              ) : (
                <Play className="size-3 text-muted-foreground" aria-hidden strokeWidth={1.75} />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}>
            {t("app.continue")}
          </TooltipContent>
        </Tooltip>
      ) : null}
      {hasCompletedAt && completedAt ? (
        <span
          className={cn(
            "select-none text-xs leading-none tabular-nums text-muted-foreground",
            hasActionButtons && "ml-1",
            !turnActionsHoverRevealed && "pointer-events-none opacity-0",
          )}
        >
          {formatRelativeTime(completedAt, i18n.language, {
            justNowLabel: t("common.justNow"),
            style: "narrow",
          })}
        </span>
      ) : null}
    </div>
  );
}
