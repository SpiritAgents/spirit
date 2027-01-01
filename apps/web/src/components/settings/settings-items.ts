import type { TFunction } from "i18next";
import { formatTitleFromId } from "@spiritagent/api/display-title";
import { WELL_KNOWN_CASING_OVERRIDES } from "@spiritagent/api/well-known-casing";
import type {
  DesktopExtensionListItem,
  DesktopExtensionSettingDefinition,
  DesktopHookListItem,
  DesktopLspProviderSnapshot,
  DesktopRuleListItem,
  DesktopSkillListItem,
  DesktopSnapshot,
  ProviderContributionSummaryDto,
  ProviderInspectedInstanceDto,
} from "@spiritagent/api/types";
import type { RemoteControlDeviceSnapshot } from "@spiritagent/remote-control";
import { formatSkillTitle } from "@spiritagent/ui/composer";

import type { SettingsSidebarTab } from "@/components/thread-sidebar/types";
import { desktopShellPlatform, isElectronChrome, isStatusTraySupported } from "@/lib/desktop-shell";
import { providerInstanceLabel, toProviderEntryMetas } from "@/lib/provider-model-profiles";
import { formatRemoteControlDeviceName } from "@/lib/remote-control-device-presentation";
import { isViteDev } from "@/lib/vite-dev";

/** A titled entry on a settings page. Pages render it and the sidebar search indexes it. */
export type SettingsItem = {
  /** Unique within its page; locates the rendered row. */
  anchor: string;
  label: string;
};

type SettingsItemDefinition = {
  tab: SettingsSidebarTab;
  labelKey: string | (() => string);
  available?: () => boolean;
};

/** Listed in page order. */
const settingsItems = {
  uiLocale: { tab: "general", labelKey: "settings.uiLocale" },
  systemNotifications: {
    tab: "general",
    labelKey: "settings.systemNotifications",
    available: isElectronChrome,
  },
  trayIcon: {
    tab: "general",
    labelKey: () => `settings.trayIcon.${desktopShellPlatform()}`,
    available: isStatusTraySupported,
  },
  composerPredictions: { tab: "general", labelKey: "settings.composerPredictions" },
  appearance: { tab: "appearance", labelKey: "settings.appearance" },
  translucency: { tab: "appearance", labelKey: "settings.translucency" },
  reduceMotion: { tab: "appearance", labelKey: "settings.reduceMotion" },
  font: { tab: "appearance", labelKey: "settings.font" },
  webFetch: { tab: "agents", labelKey: "settings.webFetch" },
  lspEnabled: { tab: "agents", labelKey: "settings.lspEnabled" },
  commitAttribution: { tab: "agents", labelKey: "settings.commitAttribution" },
  prAttribution: { tab: "agents", labelKey: "settings.prAttribution" },
  dreams: { tab: "dreams", labelKey: "settings.dreams" },
  dreamDebugMode: { tab: "dreams", labelKey: "settings.debugMode" },
  dreamCollectorStatus: { tab: "dreams", labelKey: "settings.collectorStatus" },
  remoteControl: { tab: "networks", labelKey: "settings.remoteControl" },
  listenAddress: { tab: "networks", labelKey: "settings.listenAddress" },
  listenPort: { tab: "networks", labelKey: "settings.listenPort" },
  compactionDemo: {
    tab: "developer",
    labelKey: "settings.compactionDemoTitle",
    available: () => isViteDev,
  },
  longConversationListDemo: {
    tab: "developer",
    labelKey: "settings.longConversationListDemoTitle",
    available: () => isViteDev,
  },
  approvalPreviewDemo: {
    tab: "developer",
    labelKey: "settings.approvalPreviewDemoTitle",
    available: () => isViteDev,
  },
  toolCardPreviewDemo: {
    tab: "developer",
    labelKey: "settings.toolCardPreviewDemoTitle",
    available: () => isViteDev,
  },
} satisfies Record<string, SettingsItemDefinition>;

export type SettingsItemId = keyof typeof settingsItems;

export function settingsItem(id: SettingsItemId, t: TFunction): SettingsItem {
  const { labelKey }: SettingsItemDefinition = settingsItems[id];
  return { anchor: id, label: t(typeof labelKey === "string" ? labelKey : labelKey()) };
}

export function isSettingsItemAvailable(id: SettingsItemId): boolean {
  const { available }: SettingsItemDefinition = settingsItems[id];
  return available?.() ?? true;
}

export function lspProviderSettingsItem(
  provider: Pick<DesktopLspProviderSnapshot, "id" | "displayName">,
): SettingsItem {
  return { anchor: `lsp:${provider.id}`, label: provider.displayName };
}

export function skillSettingsItem(skill: Pick<DesktopSkillListItem, "id" | "name">): SettingsItem {
  return { anchor: `skill:${skill.id}`, label: formatSkillTitle(skill.name) };
}

export function ruleSettingsItem(
  rule: Pick<DesktopRuleListItem, "id" | "shortLabel">,
): SettingsItem {
  return { anchor: `rule:${rule.id}`, label: rule.shortLabel.split(/[\\/]/).at(-1) ?? "" };
}

export function mcpServerSettingsItem(
  server: Pick<DesktopSnapshot["mcpServers"][number], "name" | "scope">,
): SettingsItem {
  return {
    anchor: `mcp:${server.scope}:${server.name}`,
    label: formatTitleFromId(server.name, { casingOverrides: WELL_KNOWN_CASING_OVERRIDES }),
  };
}

export function hookSettingsItem(hook: Pick<DesktopHookListItem, "id" | "event">): SettingsItem {
  return { anchor: `hook:${hook.id}`, label: hook.event };
}

export function visibleSettingsHooks(
  snapshot: Pick<DesktopSnapshot, "hooksList" | "workspaceBinding"> | null,
): DesktopHookListItem[] {
  const hooks = snapshot?.hooksList ?? [];
  return snapshot?.workspaceBinding === "none"
    ? hooks.filter((hook) => hook.scope === "user")
    : hooks;
}

export function deviceSettingsItem(
  device: Pick<RemoteControlDeviceSnapshot, "id" | "name" | "lastUserAgent" | "customName">,
  language: string,
): SettingsItem {
  return { anchor: `device:${device.id}`, label: formatRemoteControlDeviceName(device, language) };
}

export function providerSettingsAnchor(instanceId: string): string {
  return `provider:${instanceId}`;
}

/** Enabled extensions with a settings page of their own. */
export function listExtensionSettingsPages(
  extensions: readonly DesktopExtensionListItem[] | undefined,
) {
  return (extensions ?? [])
    .filter((item) => item.enabled && item.desktopSettingsPage)
    .map((item) => ({
      id: item.id,
      label: item.desktopSettingsPage?.title ?? item.displayName,
      settings: item.settingsSchema ?? [],
    }));
}

export function extensionSettingsItem(
  setting: Pick<DesktopExtensionSettingDefinition, "key" | "title">,
): SettingsItem {
  return { anchor: `extension-setting:${setting.key}`, label: setting.title };
}

export type SettingsItemSnapshot = Pick<
  DesktopSnapshot,
  | "workspaceBinding"
  | "extensionsList"
  | "hooksList"
  | "lsp"
  | "mcpServers"
  | "remoteControl"
  | "rulesList"
  | "skillsList"
>;

export type SettingsItemSource = {
  snapshot: SettingsItemSnapshot | null;
  providerInstances: readonly ProviderInspectedInstanceDto[];
  providerCatalog: readonly ProviderContributionSummaryDto[];
};

function listDynamicSettingsItems(
  tab: SettingsSidebarTab,
  { snapshot, providerInstances, providerCatalog }: SettingsItemSource,
  language: string,
): SettingsItem[] {
  switch (tab) {
    case "models": {
      const metas = toProviderEntryMetas(providerInstances, providerCatalog);
      return providerInstances.map((instance, index) => ({
        anchor: providerSettingsAnchor(instance.id),
        label: providerInstanceLabel(instance, metas[index]?.displayName),
      }));
    }
    case "agents":
      return (snapshot?.lsp?.providers ?? []).map(lspProviderSettingsItem);
    case "skills":
      return (snapshot?.skillsList ?? []).map(skillSettingsItem);
    case "rules":
      return (snapshot?.rulesList ?? []).map(ruleSettingsItem);
    case "mcps":
      return (snapshot?.mcpServers ?? []).map(mcpServerSettingsItem);
    case "hooks":
      return visibleSettingsHooks(snapshot).map(hookSettingsItem);
    case "networks":
      return (snapshot?.remoteControl?.devices ?? []).map((device) =>
        deviceSettingsItem(device, language),
      );
    default:
      return [];
  }
}

export function listSettingsItems(
  tab: SettingsSidebarTab,
  source: SettingsItemSource,
  t: TFunction,
  language: string,
): SettingsItem[] {
  const ids = Object.keys(settingsItems) as SettingsItemId[];
  return [
    ...ids
      .filter((id) => settingsItems[id].tab === tab && isSettingsItemAvailable(id))
      .map((id) => settingsItem(id, t)),
    ...listDynamicSettingsItems(tab, source, language),
  ];
}
