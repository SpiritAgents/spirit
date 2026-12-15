import type { JsonObject, JsonValue } from "@spiritagent/agent-core";
import {
  localizeExtensionText,
  summarizeDeclaredExtensionContributionPoints,
  type HostExtensionContributionPointDefinition,
  type HostExtensionCustomContributionValue,
  type HostInstalledExtension,
  type MarketplaceCatalogItem,
  type MarketplaceSourceRecord,
} from "@spiritagent/extensions";

/**
 * Daemon RPC serializers for installed extensions and marketplace catalog items.
 */

interface ExtensionManifestLike {
  name: string;
  displayName: string;
  icon?: string;
  version: string;
  description?: string;
  author?: { name: string; email?: string; url?: string };
  keywords?: string[];
  main?: string;
  supportedHosts: Array<"cli" | "desktop">;
  activationEvents?: string[];
  requestedCapabilities?: string[];
  contributionPoints?: HostExtensionContributionPointDefinition[];
  contributes?: {
    ui?: { css?: Array<{ path: string; media?: string }> };
    cli?: {
      hooks?: Array<{
        slot: string;
        variant?: string;
        tokens?: { foreground?: string; border?: string; accent?: string };
        prefix?: string;
        suffix?: string;
      }>;
    };
    custom?: Record<string, HostExtensionCustomContributionValue>;
  };
  settingsSchema?: Array<{
    key: string;
    type: string;
    title: string;
    description?: string;
    placeholder?: string;
    required?: boolean;
    defaultValue?: string | boolean | number;
    options?: Array<{ value: string; label: string; description?: string }>;
  }>;
}

function serializeExtensionContributes(
  item: ExtensionManifestLike["contributes"],
): JsonObject | Record<string, never> {
  if (!item) {
    return {};
  }
  const contributes = {
    ...(item.ui?.css?.length
      ? {
          ui: {
            css: item.ui.css.map((entry) => ({
              path: entry.path,
              ...(entry.media ? { media: entry.media } : {}),
            })),
          },
        }
      : {}),
    ...(item.cli?.hooks?.length
      ? {
          cli: {
            hooks: item.cli.hooks.map((hook) => ({
              slot: hook.slot,
              ...(hook.variant ? { variant: hook.variant } : {}),
              ...(hook.tokens
                ? {
                    tokens: {
                      ...(hook.tokens.foreground ? { foreground: hook.tokens.foreground } : {}),
                      ...(hook.tokens.border ? { border: hook.tokens.border } : {}),
                      ...(hook.tokens.accent ? { accent: hook.tokens.accent } : {}),
                    },
                  }
                : {}),
              ...(hook.prefix ? { prefix: hook.prefix } : {}),
              ...(hook.suffix ? { suffix: hook.suffix } : {}),
            })),
          },
        }
      : {}),
    ...(item.custom ? (item.custom as Record<string, JsonValue>) : {}),
  };
  return Object.keys(contributes).length > 0 ? { contributes } : {};
}

export function serializeHostExtension(item: {
  id: string;
  manifest: ExtensionManifestLike;
  installedAtUnixMs: number;
  enabled: boolean;
  archiveFileName?: string;
  installSource?: "built-in" | "archive" | "marketplace";
}): Record<string, unknown> {
  return {
    id: item.id,
    displayName: item.manifest.displayName,
    enabled: item.enabled,
    ...(item.manifest.icon ? { icon: item.manifest.icon } : {}),
    version: item.manifest.version,
    ...(item.manifest.description ? { description: item.manifest.description } : {}),
    ...(item.manifest.author
      ? {
          author: {
            name: item.manifest.author.name,
            ...(item.manifest.author.email ? { email: item.manifest.author.email } : {}),
            ...(item.manifest.author.url ? { url: item.manifest.author.url } : {}),
          },
        }
      : {}),
    ...(item.manifest.keywords?.length ? { keywords: [...item.manifest.keywords] } : {}),
    ...(item.manifest.main ? { main: item.manifest.main } : {}),
    supportedHosts: [...item.manifest.supportedHosts],
    ...(item.manifest.activationEvents?.length
      ? { activationEvents: [...item.manifest.activationEvents] }
      : {}),
    ...(item.manifest.requestedCapabilities?.length
      ? { requestedCapabilities: [...item.manifest.requestedCapabilities] }
      : {}),
    ...(item.manifest.contributionPoints?.length
      ? {
          contributionPoints: item.manifest.contributionPoints.map((point) => ({
            id: point.id,
            mode: point.mode,
            displayName: point.displayName,
            ...(point.description ? { description: point.description } : {}),
            ...(point.icon ? { icon: { ...point.icon } } : {}),
          })),
        }
      : {}),
    ...serializeExtensionContributes(item.manifest.contributes),
    ...(item.manifest.settingsSchema?.length
      ? {
          settingsSchema: item.manifest.settingsSchema.map((setting) => ({
            key: setting.key,
            type: setting.type,
            title: setting.title,
            ...(setting.description ? { description: setting.description } : {}),
            ...(setting.placeholder ? { placeholder: setting.placeholder } : {}),
            ...(setting.required !== undefined ? { required: setting.required } : {}),
            ...(setting.defaultValue !== undefined ? { defaultValue: setting.defaultValue } : {}),
            ...(setting.options?.length
              ? {
                  options: setting.options.map((option) => ({
                    value: option.value,
                    label: option.label,
                    ...(option.description ? { description: option.description } : {}),
                  })),
                }
              : {}),
          })),
        }
      : {}),
    ...(item.archiveFileName ? { archiveFileName: item.archiveFileName } : {}),
    ...(item.installSource ? { installSource: item.installSource } : {}),
    installedAtUnixMs: item.installedAtUnixMs,
  };
}

export async function serializeListedHostExtension(
  item: HostInstalledExtension,
): Promise<Record<string, unknown>> {
  const summary = await summarizeDeclaredExtensionContributionPoints(item);
  return {
    ...serializeHostExtension(item),
    ...(summary ? { instructionContributions: summary } : {}),
  };
}

export function serializeMarketplaceSource(record: MarketplaceSourceRecord): JsonObject {
  return {
    id: record.id,
    name: record.name,
    displayName: record.displayName,
    kind: record.kind,
    locator: record.locator,
    ...(record.ref ? { ref: record.ref } : {}),
    addedAtUnixMs: record.addedAtUnixMs,
    internal: record.id === "built-in" || record.id === "personal",
  };
}

/** Multi-source catalog row: registry entry fields plus install state. */
export function serializeMarketplaceCatalogItem(
  item: MarketplaceCatalogItem,
  locale?: string,
): Record<string, unknown> {
  const { entry } = item;
  return {
    id: `${item.source.id}/${entry.name}`,
    sourceId: item.source.id,
    sourceName: item.source.name,
    name: entry.name,
    displayName: localizeExtensionText(entry, entry.displayName, locale),
    description: localizeExtensionText(entry, entry.description, locale),
    version: entry.version,
    ...(entry.author
      ? {
          author: {
            name: entry.author.name,
            ...(entry.author.email ? { email: entry.author.email } : {}),
            ...(entry.author.url ? { url: entry.author.url } : {}),
          },
        }
      : {}),
    ...(entry.category ? { category: entry.category } : {}),
    ...(entry.keywords?.length
      ? {
          keywords: entry.keywords.map((keyword) => localizeExtensionText(entry, keyword, locale)),
        }
      : {}),
    ...(entry.homepage ? { homepage: entry.homepage } : {}),
    ...(entry.featured !== undefined ? { featured: entry.featured } : {}),
    ...(item.iconUrl ? { iconUrl: item.iconUrl } : {}),
    supportedHosts: [...entry.manifest.supportedHosts],
    ...(entry.manifest.activationEvents?.length
      ? { activationEvents: [...entry.manifest.activationEvents] }
      : {}),
    ...(entry.manifest.requestedCapabilities?.length
      ? { requestedCapabilities: [...entry.manifest.requestedCapabilities] }
      : {}),
    ...(entry.manifest.contributionPoints?.length
      ? {
          contributionPoints: entry.manifest.contributionPoints.map((point) => ({
            id: point.id,
            mode: point.mode,
            displayName: localizeExtensionText(entry, point.displayName, locale),
            ...(point.description
              ? { description: localizeExtensionText(entry, point.description, locale) }
              : {}),
            ...(point.icon ? { icon: { ...point.icon } } : {}),
          })),
        }
      : {}),
    ...(entry.manifest.contributes ? { contributes: entry.manifest.contributes } : {}),
    ...(entry.manifest.settingsSchema?.length
      ? { settingsSchema: entry.manifest.settingsSchema }
      : {}),
    installed: item.installed,
    ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
    ...(item.installedVersion ? { installedVersion: item.installedVersion } : {}),
    updateAvailable: item.updateAvailable,
  };
}

export type { JsonValue };
