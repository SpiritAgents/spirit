import type { SpiritIconComponent } from "@spiritagent/icons";
import { Gear } from "@spiritagent/icons/gear";
import {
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

import { isViteDev } from "@/lib/vite-dev";

import type { SettingsSidebarTab } from "@/components/thread-sidebar/types";

export type SettingsPageIcon = LucideIcon | SpiritIconComponent;

type SettingsTabItem = {
  id: SettingsSidebarTab;
  labelKey: string;
  icon: SettingsPageIcon;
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

export const settingsTabGroups = [
  { key: "settings-primary", tabs: settingsPrimaryTabs },
  { key: "settings-capability", tabs: settingsCapabilityTabs },
  { key: "settings-connect", tabs: settingsConnectTabs },
] as const;

export const ExtensionSettingsIcon = Blocks;
