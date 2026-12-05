import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  mergeEnabledExtensionSystemPrompts,
  type LlmExtensionSystemPrompt,
} from "@spiritagent/agent-core";
import {
  buildExtensionDumpFromEntry,
  buildHostExtensionManifestFromDump,
  extensionExposesModelContext,
  installSourceForSourceId,
  localizeExtensionText,
  summarizeDeclaredExtensionContributionPoints,
  type HostExtensionDesktopViewDefinition,
  type HostExtensionDesktopTabDefinition,
  type HostExtensionManager,
  type HostInstalledExtension,
  type HostExtensionManifest,
  type HostMarketplaceCatalogItem,
  type MarketplaceCatalogItem,
} from "@spiritagent/extensions";

import { extensionAutomationTriggerKind } from "@spiritagent/automations/trigger-provider";

import type {
  DesktopExtensionCssLayer,
  DesktopExtensionDesktopView,
  DesktopExtensionDesktopTab,
  DesktopExtensionListItem,
  DesktopMarketplaceCatalogEntry,
} from "../types.js";

function mapDesktopAuthorizations(
  manifest: HostExtensionManifest,
  configurations?: Record<string, boolean | undefined>,
): import("../types.js").DesktopExtensionAuthorization[] | undefined {
  const authorizations = manifest.contributes?.authorizations;
  if (!authorizations?.length) {
    return undefined;
  }
  return authorizations.map((authorization) => ({
    id: authorization.id,
    displayName: authorization.displayName,
    action: authorization.action,
    ...(configurations?.[authorization.id] === undefined
      ? {}
      : { configured: configurations[authorization.id] }),
  }));
}

function mapDesktopAutomationTriggers(
  manifest: HostExtensionManifest,
  configurations?: Record<string, boolean | undefined>,
): import("../types.js").DesktopExtensionAutomationTrigger[] | undefined {
  const triggers = manifest.contributes?.automationTriggers;
  if (!triggers?.length) {
    return undefined;
  }
  return triggers.map((trigger) => ({
    kind: extensionAutomationTriggerKind(manifest.sourceId, manifest.name, trigger.id),
    extensionId: manifest.id,
    contributionId: trigger.id,
    name: trigger.name,
    description: trigger.description,
    icon: trigger.icon,
    configuration: trigger.configuration ?? "none",
    inputSchema: trigger.inputSchema,
    ...(trigger.authorization
      ? {
          authorization: {
            id: trigger.authorization,
            action:
              manifest.contributes?.authorizations?.find(
                (authorization) => authorization.id === trigger.authorization,
              )?.action ?? "",
            ...(configurations?.[trigger.authorization] === undefined
              ? {}
              : { configured: configurations[trigger.authorization] }),
          },
        }
      : {}),
  }));
}

export async function buildDesktopExtensionListItems(
  manager: Pick<HostExtensionManager, "getAuthorizationConfigurations" | "getSettingsValues">,
  extensions: readonly HostInstalledExtension[],
  options?: {
    metadataOnly?: boolean;
    /** Reuse cached live authorization/settings state on pure locale switches without re-querying keyring or daemon RPCs. */
    previousItems?: readonly DesktopExtensionListItem[];
  },
): Promise<DesktopExtensionListItem[]> {
  const metadataOnly = options?.metadataOnly === true;
  const previousById = options?.previousItems
    ? new Map(options.previousItems.map((entry) => [entry.id, entry] as const))
    : undefined;
  return Promise.all(
    extensions.map(async (item) => {
      const catalogInstalled = isMarketplaceCatalogInstalled(item);
      const skipLiveState = metadataOnly || !catalogInstalled;
      const previous = previousById?.get(item.id);
      const declaredAuthIds = new Set<string>([
        ...(item.manifest.contributes?.authorizations?.map((entry) => entry.id) ?? []),
        ...(item.manifest.contributes?.automationTriggers
          ?.map((trigger) => trigger.authorization)
          .filter((id): id is string => Boolean(id)) ?? []),
      ]);
      const cachedAuthMap = previous?.authorizations
        ? Object.fromEntries(
            previous.authorizations
              .filter(
                (entry): entry is typeof entry & { configured: boolean } =>
                  typeof entry.configured === "boolean",
              )
              .map((entry) => [entry.id, entry.configured]),
          )
        : undefined;
      const cachedAuthorizations =
        cachedAuthMap &&
        declaredAuthIds.size > 0 &&
        [...declaredAuthIds].every((id) => id in cachedAuthMap)
          ? cachedAuthMap
          : undefined;
      const hasAuthNeed = declaredAuthIds.size > 0;
      const authorizationConfigurations =
        skipLiveState || !hasAuthNeed
          ? undefined
          : cachedAuthorizations !== undefined
            ? cachedAuthorizations
            : await manager.getAuthorizationConfigurations(item.id);
      const instructionContributions = await summarizeDeclaredExtensionContributionPoints(item);
      return {
        id: item.id,
        displayName: item.manifest.displayName,
        ...(item.manifest.icon ? { icon: item.manifest.icon } : {}),
        version: item.manifest.version,
        enabled: item.enabled,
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
        ...(item.manifest.main ? { main: item.manifest.main } : {}),
        supportedHosts: [...item.manifest.supportedHosts],
        ...(item.manifest.contributes?.authorizations?.length
          ? {
              authorizations: mapDesktopAuthorizations(item.manifest, authorizationConfigurations),
            }
          : {}),
        ...(item.manifest.contributes?.automationTriggers?.length
          ? {
              automationTriggers: mapDesktopAutomationTriggers(
                item.manifest,
                authorizationConfigurations,
              ),
            }
          : {}),
        ...(item.manifest.activationEvents?.length
          ? { activationEvents: [...item.manifest.activationEvents] }
          : {}),
        ...(item.manifest.requestedCapabilities?.length
          ? { requestedCapabilities: [...item.manifest.requestedCapabilities] }
          : {}),
        ...(item.manifest.contributes?.ui?.css?.length
          ? {
              desktopCss: item.manifest.contributes.ui.css.map((entry) => ({
                path: entry.path,
                ...(entry.media ? { media: entry.media } : {}),
              })),
            }
          : {}),
        ...(item.manifest.contributes?.ui?.settingsPage
          ? {
              desktopSettingsPage: item.manifest.contributes.ui.settingsPage.title
                ? { title: item.manifest.contributes.ui.settingsPage.title }
                : {},
            }
          : {}),
        ...(item.manifest.contributes?.ui?.views?.length
          ? { desktopViews: mapDesktopViews(item.manifest.contributes.ui.views) }
          : {}),
        ...(item.manifest.contributes?.ui?.linkHandlers?.length
          ? { desktopLinkHandlers: item.manifest.contributes.ui.linkHandlers }
          : {}),
        ...(item.manifest.contributes?.ui?.tabs?.length
          ? { desktopTabs: mapDesktopTabs(item.manifest.contributes.ui.tabs) }
          : {}),
        ...(item.manifest.contributes?.cli?.hooks?.length
          ? {
              cliHooks: item.manifest.contributes.cli.hooks.map((hook) => ({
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
            }
          : {}),
        ...(instructionContributions ? { instructionContributions } : {}),
        ...(item.manifest.settingsSchema?.length
          ? {
              settingsSchema: item.manifest.settingsSchema.map((setting) => ({
                key: setting.key,
                type: setting.type,
                title: setting.title,
                ...(setting.description ? { description: setting.description } : {}),
                ...(setting.placeholder ? { placeholder: setting.placeholder } : {}),
                ...(setting.required !== undefined ? { required: setting.required } : {}),
                ...(setting.defaultValue !== undefined
                  ? { defaultValue: setting.defaultValue }
                  : {}),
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
              ...(skipLiveState
                ? {}
                : {
                    settingsValues:
                      previous?.settingsValues !== undefined
                        ? previous.settingsValues
                        : await manager.getSettingsValues(item.id),
                  }),
            }
          : {}),
        ...(item.archiveFileName ? { archiveFileName: item.archiveFileName } : {}),
        ...(item.installSource ? { installSource: item.installSource } : {}),
        installed: catalogInstalled,
        ...(catalogInstalled ? { installedAtUnixMs: item.installedAtUnixMs } : {}),
      };
    }),
  );
}

function isMarketplaceCatalogInstalled(item: HostInstalledExtension): boolean {
  if (!("installed" in item)) {
    return true;
  }
  return (item as HostMarketplaceCatalogItem).installed;
}

/**
 * Map extension catalog rows to renderer entries. Icons from local/git
 * registries are read into data URLs (the renderer cannot fetch file paths);
 * index direct-links keep their https URL. Contribution summaries are computed
 * when the content is locally readable (installed, or a local/git registry).
 */
export async function buildDesktopMarketplaceCatalogEntries(
  items: readonly MarketplaceCatalogItem[],
  installedExtensions: readonly import("../types.js").DesktopExtensionListItem[] = [],
  options: {
    locale?: string;
    /** Reuse cached data-URL icons keyed by `<sourceId>/<name>@<version>` on pure locale switches. */
    cachedIconUrls?: ReadonlyMap<string, string>;
  } = {},
): Promise<DesktopMarketplaceCatalogEntry[]> {
  const installedById = new Map(installedExtensions.map((extension) => [extension.id, extension]));
  return Promise.all(
    items.map(async (item) => {
      const { entry, source } = item;
      const manifest = await buildHostExtensionManifestFromDump(
        buildExtensionDumpFromEntry(entry, source.id),
        item.contentDir,
        options,
      );

      const summary = await summarizeDeclaredExtensionContributionPoints({
        id: `${source.id}/${entry.name}`,
        sourceId: source.id,
        relativePath: `${source.id}/${entry.name}`,
        manifest,
        directoryPath: item.contentDir ?? "",
        manifestPath: "",
        installedAtUnixMs: 0,
        enabled: true,
        installSource: installSourceForSourceId(source.id),
      });
      const instructionContributions = summary
        ? {
            ...(summary.mcp?.length ? { mcp: summary.mcp } : {}),
            ...(summary.hooks?.length ? { hooks: summary.hooks } : {}),
            ...(summary.skills?.length ? { skills: summary.skills } : {}),
            ...(summary.rules ? { rules: summary.rules } : {}),
          }
        : undefined;

      const iconCacheKey = `${source.id}/${entry.name}@${entry.version}`;
      let iconUrl = options.cachedIconUrls?.get(iconCacheKey) ?? item.iconUrl;
      if (iconUrl && !/^https?:\/\//u.test(iconUrl) && !iconUrl.startsWith("data:")) {
        try {
          const bytes = await readFile(iconUrl);
          iconUrl = `data:image/svg+xml;base64,${bytes.toString("base64")}`;
        } catch {
          iconUrl = undefined;
        }
      }

      return {
        id: `${source.id}/${entry.name}`,
        sourceId: source.id,
        sourceName: source.name,
        name: entry.name,
        displayName: localizeExtensionText(entry, entry.displayName, options.locale),
        description: localizeExtensionText(entry, entry.description, options.locale),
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
              keywords: entry.keywords.map((keyword) =>
                localizeExtensionText(entry, keyword, options.locale),
              ),
            }
          : {}),
        ...(entry.homepage ? { homepage: entry.homepage } : {}),
        ...(entry.featured !== undefined ? { featured: entry.featured } : {}),
        artifactKind: typeof entry.source === "string" ? "local" : "npm",
        ...(iconUrl ? { iconUrl } : {}),
        supportedHosts: [...manifest.supportedHosts],
        ...(manifest.contributes?.authorizations?.length
          ? {
              authorizations: mapDesktopAuthorizations(
                manifest,
                Object.fromEntries(
                  (installedById.get(`${source.id}/${entry.name}`)?.authorizations ?? []).map(
                    (authorization) => [authorization.id, authorization.configured],
                  ),
                ),
              ),
            }
          : {}),
        ...(manifest.contributes?.automationTriggers?.length
          ? {
              automationTriggers: mapDesktopAutomationTriggers(
                manifest,
                Object.fromEntries(
                  (installedById.get(`${source.id}/${entry.name}`)?.authorizations ?? []).map(
                    (authorization) => [authorization.id, authorization.configured],
                  ),
                ),
              ),
            }
          : {}),
        ...(manifest.activationEvents?.length
          ? { activationEvents: [...manifest.activationEvents] }
          : {}),
        ...(manifest.requestedCapabilities?.length
          ? { requestedCapabilities: [...manifest.requestedCapabilities] }
          : {}),
        ...(manifest.contributes?.ui?.css?.length
          ? {
              desktopCss: manifest.contributes.ui.css.map((css) => ({
                path: css.path,
                ...(css.media ? { media: css.media } : {}),
              })),
            }
          : {}),
        ...(manifest.contributes?.ui?.settingsPage
          ? {
              desktopSettingsPage: manifest.contributes.ui.settingsPage.title
                ? { title: manifest.contributes.ui.settingsPage.title }
                : {},
            }
          : {}),
        ...(manifest.contributes?.ui?.views?.length
          ? { desktopViews: mapDesktopViews(manifest.contributes.ui.views) }
          : {}),
        ...(manifest.contributes?.ui?.linkHandlers?.length
          ? { desktopLinkHandlers: manifest.contributes.ui.linkHandlers }
          : {}),
        ...(manifest.contributes?.ui?.tabs?.length
          ? { desktopTabs: mapDesktopTabs(manifest.contributes.ui.tabs) }
          : {}),
        ...(manifest.contributes?.cli?.hooks?.length
          ? {
              cliHooks: manifest.contributes.cli.hooks.map((hook) => ({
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
            }
          : {}),
        ...(instructionContributions ? { instructionContributions } : {}),
        installed: item.installed,
        ...(item.enabled !== undefined ? { enabled: item.enabled } : {}),
        ...(item.installedVersion ? { installedVersion: item.installedVersion } : {}),
        updateAvailable: item.updateAvailable,
      } satisfies DesktopMarketplaceCatalogEntry;
    }),
  );
}

function mapDesktopTabs(
  tabs: readonly HostExtensionDesktopTabDefinition[],
): DesktopExtensionDesktopTab[] {
  return tabs.map((tab) => ({
    id: tab.id,
    name: tab.name,
    path: tab.path,
    icon: tab.icon,
    defaultScope: tab.defaultScope ?? "window-shared",
    ...(tab.authorization ? { authorization: tab.authorization } : {}),
  }));
}

function mapDesktopViews(
  views: readonly HostExtensionDesktopViewDefinition[],
): DesktopExtensionDesktopView[] {
  return views.map((view) => ({
    id: view.id,
    path: view.path,
    ...(view.title ? { title: view.title } : {}),
    ...(view.width === undefined ? {} : { width: view.width }),
    ...(view.height === undefined ? {} : { height: view.height }),
    ...(view.chrome ? { chrome: view.chrome } : {}),
  }));
}

export async function resolveEnabledExtensionViewFile(
  manager: HostExtensionManager,
  extensionId: string,
  viewId: string,
): Promise<{ filePath: string; extensionRoot: string } | null> {
  const listed = await manager.list();
  const item = listed.find((entry) => entry.id === extensionId && entry.enabled);
  const view = item?.manifest.contributes?.ui?.views?.find((entry) => entry.id === viewId);
  if (!item || !view) {
    return null;
  }
  return {
    filePath: path.join(item.directoryPath, ...view.path.split("/")),
    extensionRoot: item.directoryPath,
  };
}

export async function resolveEnabledExtensionTabFile(
  manager: HostExtensionManager,
  extensionId: string,
  contributionId: string,
): Promise<{ filePath: string; extensionRoot: string } | null> {
  const listed = await manager.list();
  const item = listed.find((entry) => entry.id === extensionId && entry.enabled);
  const tab = item?.manifest.contributes?.ui?.tabs?.find((entry) => entry.id === contributionId);
  if (!item || !tab) {
    return null;
  }
  return {
    filePath: path.join(item.directoryPath, ...tab.path.split("/")),
    extensionRoot: item.directoryPath,
  };
}

export async function resolveEnabledExtensionIconFile(
  manager: HostExtensionManager,
  extensionId: string,
  iconPath: string,
): Promise<{ filePath: string; extensionRoot: string } | null> {
  const listed = await manager.list();
  const item = listed.find((entry) => entry.id === extensionId && entry.enabled);
  const icons = [
    ...(item?.manifest.contributes?.ui?.tabs ?? []).map((tab) => tab.icon),
    ...(item?.manifest.contributes?.automationTriggers ?? []).map((trigger) => trigger.icon),
    ...(item?.manifest.contributes?.providers ?? []).map((provider) => provider.icon),
  ];
  const declared = icons.some((icon) => icon.type === "file" && icon.path === iconPath);
  if (!item || !declared) {
    return null;
  }
  return {
    filePath: path.join(item.directoryPath, ...iconPath.split("/")),
    extensionRoot: item.directoryPath,
  };
}

export async function collectDesktopExtensionCssLayers(
  extensions: readonly HostInstalledExtension[],
): Promise<DesktopExtensionCssLayer[]> {
  const layers: DesktopExtensionCssLayer[] = [];

  for (const item of extensions) {
    if (!item.enabled) {
      continue;
    }
    const cssEntries = item.manifest.contributes?.ui?.css ?? [];
    for (const entry of cssEntries) {
      const sourcePath = path.join(item.directoryPath, ...entry.path.split("/"));
      try {
        const cssText = await readFile(sourcePath, "utf8");
        if (!cssText.trim()) {
          continue;
        }
        layers.push({
          extensionId: item.id,
          extensionName: item.manifest.displayName,
          sourcePath: entry.path,
          cssText,
          ...(entry.media ? { media: entry.media } : {}),
        });
      } catch (error) {
        console.warn(`[desktop-host][extensions] read css failed: ${item.id}:${entry.path}`, error);
      }
    }
  }

  return layers;
}

export async function collectExtensionSystemPrompts(
  manager: HostExtensionManager,
  host: unknown,
): Promise<LlmExtensionSystemPrompt[]> {
  const [installed, collected] = await Promise.all([
    manager.list(),
    manager.collectSystemPromptContributions({
      host,
      logger: console,
    }),
  ]);
  return mergeEnabledExtensionSystemPrompts(
    installed
      .filter((item) => extensionExposesModelContext(item))
      .map((item) => ({
        extensionId: item.id,
        extensionName: item.manifest.displayName,
        enabled: item.enabled,
      })),
    collected.map((entry) => ({
      extensionId: entry.extensionId,
      extensionName: entry.extensionName,
      content: entry.content,
    })),
  );
}
