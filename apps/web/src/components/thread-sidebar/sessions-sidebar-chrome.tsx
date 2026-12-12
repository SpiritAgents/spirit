import { Compose } from "@spiritagent/icons/compose";
import { Gear } from "@spiritagent/icons/gear";
import { Blocks, Clock } from "lucide-react";
import { useTranslation } from "react-i18next";

import { SettingsShortcutKbd } from "@/components/layout/desktop-shortcut-kbds";
import { Button } from "@spiritagent/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@spiritagent/ui/tooltip";
import { useOptionalConversationSplit } from "@/contexts/conversation-split-context";
import { settingsShortcutLabel, shortcutLabel } from "@/lib/desktop-shell";
import { setSidebarSessionDragData } from "@/lib/sidebar-session-drag";
import { cn } from "@spiritagent/ui/cn";

import {
  sidebarInteractionMotionClass,
  sidebarItemDefaultTextClass,
  sidebarItemHoverClass,
  sidebarItemSelectedClass,
  sidebarItemShortcutClass,
  sidebarNavButtonVariant,
} from "@spiritagent/ui/chrome/sidebar-styles";

/** Platform shortcut hints, computed at module load (the platform does not change at runtime). */
const newThreadShortcutLabel = shortcutLabel("N");
const settingsShortcutLabelText = settingsShortcutLabel();

type SessionsSidebarHeaderProps = {
  narrow: boolean;
  translucency?: boolean;
  disabled?: boolean;
  newThreadBusy: boolean;
  newThreadNavActive: boolean;
  automationsActive: boolean;
  marketplaceActive: boolean;
  onNewThread: () => void;
  onOpenAutomations?: () => void;
  onOpenMarketplace?: () => void;
};

export function SessionsSidebarHeader({
  narrow,
  translucency,
  disabled,
  newThreadBusy,
  newThreadNavActive,
  automationsActive,
  marketplaceActive,
  onNewThread,
  onOpenAutomations,
  onOpenMarketplace,
}: SessionsSidebarHeaderProps) {
  const { t } = useTranslation();
  const split = useOptionalConversationSplit();
  const newThreadDragEnabled =
    Boolean(split) && !disabled && !(newThreadBusy && !newThreadNavActive);

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 pb-1.5 px-1.5 pt-2.5",
        narrow && "shrink-0 items-center",
      )}
    >
      <Button
        type="button"
        variant={sidebarNavButtonVariant(translucency, newThreadNavActive)}
        size={narrow ? "icon" : "sm"}
        aria-current={newThreadNavActive ? "page" : undefined}
        draggable={newThreadDragEnabled}
        className={cn(
          "text-xs",
          sidebarItemDefaultTextClass,
          sidebarInteractionMotionClass,
          newThreadNavActive
            ? sidebarItemSelectedClass(translucency)
            : sidebarItemHoverClass(translucency),
          narrow ? "size-8 shrink-0" : "group h-8 w-full justify-start gap-2",
        )}
        disabled={disabled || (newThreadBusy && !newThreadNavActive)}
        onClick={onNewThread}
        onDragStart={(event) => {
          if (!split || !newThreadDragEnabled) {
            event.preventDefault();
            return;
          }
          const payload = { kind: "new" as const };
          setSidebarSessionDragData(event.dataTransfer, payload);
          split.startSidebarSessionDrag(payload);
        }}
        onDragEnd={() => split?.clearSidebarSessionDrag()}
      >
        <Compose className="size-3.5" aria-hidden strokeWidth={1.75} />
        <span className={cn(narrow && "sr-only")}>{t("threadSidebar.newThread")}</span>
        {!narrow && (
          <span className={sidebarItemShortcutClass} aria-hidden>
            {newThreadShortcutLabel}
          </span>
        )}
      </Button>
      {onOpenAutomations ? (
        <Button
          type="button"
          variant={sidebarNavButtonVariant(translucency, automationsActive)}
          size={narrow ? "icon" : "sm"}
          title={narrow ? t("threadSidebar.automations") : undefined}
          aria-current={automationsActive ? "page" : undefined}
          className={cn(
            "text-xs",
            sidebarItemDefaultTextClass,
            sidebarInteractionMotionClass,
            automationsActive
              ? sidebarItemSelectedClass(translucency)
              : sidebarItemHoverClass(translucency),
            narrow ? "size-8 shrink-0" : "h-8 w-full justify-start gap-2",
          )}
          disabled={disabled}
          onClick={onOpenAutomations}
        >
          <Clock className="size-3.5" aria-hidden strokeWidth={1.75} />
          <span className={cn(narrow && "sr-only")}>{t("threadSidebar.automations")}</span>
        </Button>
      ) : null}
      <Button
        type="button"
        variant={sidebarNavButtonVariant(translucency, marketplaceActive)}
        size={narrow ? "icon" : "sm"}
        title={narrow ? t("threadSidebar.extensions") : undefined}
        aria-current={marketplaceActive ? "page" : undefined}
        className={cn(
          "text-xs",
          sidebarItemDefaultTextClass,
          sidebarInteractionMotionClass,
          marketplaceActive
            ? sidebarItemSelectedClass(translucency)
            : sidebarItemHoverClass(translucency),
          narrow ? "size-8 shrink-0" : "h-8 w-full justify-start gap-2",
        )}
        disabled={disabled}
        onClick={onOpenMarketplace}
      >
        <Blocks className="size-3.5" aria-hidden strokeWidth={1.75} />
        <span className={cn(narrow && "sr-only")}>{t("threadSidebar.extensions")}</span>
      </Button>
    </div>
  );
}

type SessionsSidebarFooterProps = {
  narrow: boolean;
  translucency?: boolean;
  onOpenSettings: () => void;
};

export function SessionsSidebarFooter({
  narrow,
  translucency,
  onOpenSettings,
}: SessionsSidebarFooterProps) {
  const { t } = useTranslation();

  return (
    <div className={cn("shrink-0 px-2 pb-2", narrow && "mt-auto flex flex-col items-center")}>
      {narrow ? (
        <Tooltip delayDuration={300} disableHoverableContent>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(
                sidebarItemDefaultTextClass,
                sidebarInteractionMotionClass,
                sidebarItemHoverClass(translucency),
                "size-8",
              )}
              onClick={onOpenSettings}
              aria-label={t("settings.title")}
            >
              <Gear className="size-3.5" aria-hidden strokeWidth={1.75} />
              <span className="sr-only">{t("settings.title")}</span>
            </Button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t("settings.title")} <SettingsShortcutKbd />
          </TooltipContent>
        </Tooltip>
      ) : (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn(
            sidebarItemDefaultTextClass,
            sidebarInteractionMotionClass,
            sidebarItemHoverClass(translucency),
            "group h-8 w-full justify-start gap-2",
          )}
          onClick={onOpenSettings}
        >
          <Gear className="size-3.5" aria-hidden strokeWidth={1.75} />
          <span>{t("settings.title")}</span>
          <span className={sidebarItemShortcutClass} aria-hidden>
            {settingsShortcutLabelText}
          </span>
        </Button>
      )}
    </div>
  );
}
