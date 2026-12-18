import { Compose } from "@spiritagent/icons/compose";
import { Gear } from "@spiritagent/icons/gear";
import { Blocks } from "lucide-react";
import { useTranslation } from "react-i18next";

import { ExtensionTabIcon } from "@/components/extension-tab-icon";
import { extensionPageKey } from "@/lib/extension-navigation";
import type { ThreadSidebarProps } from "./types";
import { SettingsShortcutKbd } from "@/components/layout/desktop-shortcut-kbds";
import { Button } from "@spiritagent/ui/button";
import { DESKTOP_INSET_SURFACE_FLUSH } from "@spiritagent/ui/chrome";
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

const newThreadShortcutLabel = shortcutLabel("N");
const settingsShortcutLabelText = settingsShortcutLabel();

type SessionsSidebarHeaderProps = {
  narrow: boolean;
  translucency?: boolean;
  disabled?: boolean;
  newThreadBusy: boolean;
  newThreadNavActive: boolean;
  activeExtensionPage?: ThreadSidebarProps["activeExtensionPage"];
  marketplaceActive: boolean;
  onNewThread: () => void;
  extensionPages: NonNullable<ThreadSidebarProps["extensionPages"]>;
  onOpenExtensionPage?: ThreadSidebarProps["onOpenExtensionPage"];
  onOpenMarketplace?: () => void;
};

export function SessionsSidebarHeader({
  narrow,
  translucency,
  disabled,
  newThreadBusy,
  newThreadNavActive,
  activeExtensionPage,
  marketplaceActive,
  onNewThread,
  extensionPages,
  onOpenExtensionPage,
  onOpenMarketplace,
}: SessionsSidebarHeaderProps) {
  const { t } = useTranslation();
  const split = useOptionalConversationSplit();
  const newThreadDragEnabled =
    Boolean(split) && !disabled && !(newThreadBusy && !newThreadNavActive);

  return (
    <div
      className={cn(
        "flex min-h-0 max-h-1/2 flex-col gap-0 overflow-y-auto px-1.5 pt-[7px] pb-[3px] *:shrink-0",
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
          "[--spirit-inset-surface-y:3px]",
          narrow ? "w-8 h-[38px] shrink-0" : "group h-[38px] w-full justify-start gap-2",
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
      {onOpenExtensionPage &&
        extensionPages.map((page) => {
          const key = extensionPageKey(page);
          const active = activeExtensionPage && extensionPageKey(activeExtensionPage) === key;
          return (
            <Button
              key={key}
              type="button"
              variant={sidebarNavButtonVariant(translucency, active)}
              size={narrow ? "icon" : "sm"}
              title={narrow ? page.name : undefined}
              aria-current={active ? "page" : undefined}
              className={cn(
                "shrink-0 text-xs",
                sidebarItemDefaultTextClass,
                sidebarInteractionMotionClass,
                active
                  ? sidebarItemSelectedClass(translucency)
                  : sidebarItemHoverClass(translucency),
                "[--spirit-inset-surface-y:3px]",
                narrow ? "w-8 h-[38px]" : "h-[38px] w-full justify-start gap-2",
              )}
              disabled={disabled}
              onClick={() => onOpenExtensionPage(page)}
            >
              <ExtensionTabIcon
                extensionId={page.extensionId}
                icon={page.icon}
                className="size-3.5"
              />
              <span className={narrow ? "sr-only" : "truncate"}>{page.name}</span>
            </Button>
          );
        })}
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
          "[--spirit-inset-surface-y:3px]",
          narrow ? "w-8 h-[38px] shrink-0" : "h-[38px] w-full justify-start gap-2",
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
                DESKTOP_INSET_SURFACE_FLUSH,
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
            DESKTOP_INSET_SURFACE_FLUSH,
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
