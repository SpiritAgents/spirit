import type { SettingsSidebarTab } from "@/components/thread-sidebar";
import type { AppearancePreference } from "@/lib/appearance";

export const settingsPageTitleKey: Record<SettingsSidebarTab, string> = {
  general: "settings.general",
  models: "settings.models",
  agents: "settings.agents",
  tab: "settings.tab",
  mcps: "settings.mcps",
  hooks: "settings.hooks",
  skills: "settings.skills",
  rules: "settings.rules",
  dreams: "settings.dreams",
  appearance: "settings.appearance",
  networks: "settings.remoteControl",
  developer: "settings.developer",
};

export const appearanceSelectOptions: Array<{ value: AppearancePreference; labelKey: string }> = [
  { value: "system", labelKey: "settings.appearanceSystem" },
  { value: "light", labelKey: "settings.appearanceLight" },
  { value: "dark", labelKey: "settings.appearanceDark" },
];
