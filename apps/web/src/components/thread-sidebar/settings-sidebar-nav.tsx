import type { SpiritIconComponent } from "@spiritagent/icons";
import { Gear } from "@spiritagent/icons/gear";
import {
  ArrowLeft,
  ArrowRightToLine,
  Blocks,
  BookText,
  Bot,
  Code2,
  Layers,
  MoonStar,
  Network,
  Palette,
  Plug,
  Sparkles,
  type LucideIcon,
} from "lucide-react";
import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { Button, buttonVariants } from "@spiritagent/ui/button";
import { cn } from "@spiritagent/ui/cn";
import { RovingFocusGroup, RovingFocusItem } from "@spiritagent/ui/roving-focus-group";
import { isViteDev } from "@/lib/vite-dev";

import {
  sidebarInteractionMotionClass,
  sidebarItemDefaultTextClass,
  sidebarItemHoverClass,
  sidebarItemSelectedClass,
  sidebarNavButtonVariant,
} from "@spiritagent/ui/chrome/sidebar-styles";
import type { SettingsSidebarTab } from "./types";

type SettingsTabItem = {
  id: SettingsSidebarTab;
  labelKey: string;
  icon: LucideIcon | SpiritIconComponent;
};

const settingsPrimaryTabs: SettingsTabItem[] = [
  {
    id: "general",
    labelKey: "settings.general",
    icon: Gear,
  },
  {
    id: "appearance",
    labelKey: "settings.appearance",
    icon: Palette,
  },
];

const settingsCapabilityTabs: SettingsTabItem[] = [
  {
    id: "models",
    labelKey: "settings.models",
    icon: Layers,
  },
  {
    id: "agents",
    labelKey: "settings.agents",
    icon: Bot,
  },
  {
    id: "tab",
    labelKey: "settings.tab",
    icon: ArrowRightToLine,
  },
  {
    id: "skills",
    labelKey: "settings.skills",
    icon: Sparkles,
  },
  {
    id: "rules",
    labelKey: "settings.rules",
    icon: BookText,
  },
  {
    id: "mcps",
    labelKey: "settings.mcps",
    icon: Plug,
  },
  {
    id: "hooks",
    labelKey: "settings.hooks",
    icon: Code2,
  },
  {
    id: "dreams",
    labelKey: "settings.dreams",
    icon: MoonStar,
  },
];

const settingsConnectTabs: SettingsTabItem[] = [
  {
    id: "networks",
    labelKey: "settings.remoteControl",
    icon: Network,
  },
  ...(isViteDev
    ? [
        {
          id: "developer" as const,
          labelKey: "settings.developer",
          icon: Code2,
        },
      ]
    : []),
];

const settingsTabGroups = [
  { key: "settings-primary", tabs: settingsPrimaryTabs },
  { key: "settings-capability", tabs: settingsCapabilityTabs },
  { key: "settings-connect", tabs: settingsConnectTabs },
] as const;

type SettingsSidebarHeaderProps = {
  narrow: boolean;
  translucency?: boolean;
  onBackToSessions?: () => void;
};

export function SettingsSidebarHeader({
  narrow,
  translucency,
  onBackToSessions,
}: SettingsSidebarHeaderProps) {
  const { t } = useTranslation();

  return (
    <div className={cn("flex flex-col gap-2 px-1.5 pt-2.5", narrow && "items-center")}>
      <Button
        type="button"
        variant="ghost"
        size={narrow ? "icon" : "sm"}
        className={cn(
          "text-xs",
          sidebarItemDefaultTextClass,
          sidebarInteractionMotionClass,
          sidebarItemHoverClass(translucency),
          narrow ? "size-8" : "h-8 w-full justify-start gap-2",
        )}
        onClick={onBackToSessions}
      >
        <ArrowLeft className="size-3.5 rtl:scale-x-[-1]" aria-hidden strokeWidth={1.75} />
        <span className={cn(narrow && "sr-only")}>{t("common.back")}</span>
      </Button>
    </div>
  );
}

type SettingsSidebarNavProps = {
  narrow: boolean;
  disabled?: boolean;
  translucency?: boolean;
  settingsTab: SettingsSidebarTab;
  extensionSettingsId: string | null;
  extensionSettingsItems: Array<{
    id: string;
    label: string;
  }>;
  onSettingsTabChange?: (tab: SettingsSidebarTab) => void;
  onExtensionSettingsChange?: (extensionId: string) => void;
};

export function SettingsSidebarNav({
  narrow,
  disabled,
  translucency,
  settingsTab,
  extensionSettingsId,
  extensionSettingsItems,
  onSettingsTabChange,
  onExtensionSettingsChange,
}: SettingsSidebarNavProps) {
  const { t } = useTranslation();

  useEffect(() => {
    if (settingsTab === "developer" && !isViteDev) {
      onSettingsTabChange?.("models");
    }
  }, [settingsTab, onSettingsTabChange]);

  const activeTabStopId = extensionSettingsId
    ? `extension:${extensionSettingsId}`
    : `tab:${settingsTab}`;

  return (
    <RovingFocusGroup asChild orientation="vertical" loop defaultCurrentTabStopId={activeTabStopId}>
      <nav
        className="flex min-w-0 flex-col gap-0.5 p-1.5"
        aria-label={t("threadSidebar.settingsTabsAria")}
      >
        {settingsTabGroups.map((group, groupIndex) => (
          <div
            key={group.key}
            className={cn("flex min-w-0 flex-col gap-0.5", groupIndex > 0 && "mt-3")}
          >
            {group.tabs.map((tab) => {
              const selected = extensionSettingsId === null && tab.id === settingsTab;
              const Icon = tab.icon;
              return (
                <RovingFocusItem
                  asChild
                  key={tab.id}
                  tabStopId={`tab:${tab.id}`}
                  active={selected}
                  focusable={!disabled}
                >
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onSettingsTabChange?.(tab.id)}
                    aria-current={selected ? "page" : undefined}
                    title={narrow ? t(tab.labelKey) : undefined}
                    className={cn(
                      buttonVariants({
                        variant: sidebarNavButtonVariant(translucency, selected),
                        size: narrow ? "icon" : "sm",
                      }),
                      "text-xs",
                      sidebarItemDefaultTextClass,
                      sidebarInteractionMotionClass,
                      selected
                        ? sidebarItemSelectedClass(translucency)
                        : sidebarItemHoverClass(translucency),
                      narrow ? "size-8 shrink-0" : "h-8 w-full justify-start gap-2",
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden strokeWidth={1.75} />
                    <span className={cn("min-w-0 truncate", narrow && "sr-only")}>
                      {t(tab.labelKey)}
                    </span>
                  </button>
                </RovingFocusItem>
              );
            })}
          </div>
        ))}
        {extensionSettingsItems.length > 0 ? (
          <>
            <div className="h-2" aria-hidden />
            {narrow ? null : (
              <p className="px-2.5 pb-1 text-[0.65rem] text-chrome-secondary-label">
                {t("threadSidebar.extensionSettings")}
              </p>
            )}
            {extensionSettingsItems.map((item) => {
              const selected = item.id === extensionSettingsId;
              return (
                <RovingFocusItem
                  asChild
                  key={item.id}
                  tabStopId={`extension:${item.id}`}
                  active={selected}
                  focusable={!disabled}
                >
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onExtensionSettingsChange?.(item.id)}
                    aria-current={selected ? "page" : undefined}
                    title={narrow ? item.label : undefined}
                    className={cn(
                      buttonVariants({
                        variant: sidebarNavButtonVariant(translucency, selected),
                        size: narrow ? "icon" : "sm",
                      }),
                      "text-xs",
                      sidebarItemDefaultTextClass,
                      sidebarInteractionMotionClass,
                      selected
                        ? sidebarItemSelectedClass(translucency)
                        : sidebarItemHoverClass(translucency),
                      narrow ? "size-8 shrink-0" : "h-8 w-full justify-start gap-2",
                    )}
                  >
                    <Blocks className="size-3.5" aria-hidden strokeWidth={1.75} />
                    <span className={cn("min-w-0 truncate", narrow && "sr-only")}>
                      {item.label}
                    </span>
                  </button>
                </RovingFocusItem>
              );
            })}
          </>
        ) : null}
      </nav>
    </RovingFocusGroup>
  );
}
