import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  buildExtensionDumpFromEntry,
  buildHostExtensionManifestFromDump,
  installSourceForSourceId,
  localizeExtensionText,
  summarizeDeclaredExtensionContributionPoints,
  type HostExtensionDesktopTabIcon,
  type HostExtensionDesktopViewDefinition,
  type HostExtensionDesktopTabDefinition,
  type HostExtensionManager,
  type HostInstalledExtension,
  type HostExtensionManifest,
  type HostMarketplaceCatalogItem,
  type MarketplaceCatalogItem,
} from "@spiritagent/extensions";
import { assertResolvedViewFilePathReal } from "@spiritagent/extensions/ui-protocol";

import { extensionAutomationTriggerKind } from "@spiritagent/automations/trigger-provider";

import type {
  DesktopExtensionCssLayer,
  DesktopExtensionCustomContribution,
  DesktopExtensionCustomContributionItem,
  DesktopExtensionDesktopTabRuntimeIcon,
  DesktopExtensionDesktopView,
  DesktopExtensionDesktopTab,
  DesktopExtensionListItem,
  DesktopExtensionRegisteredContributionPoint,
  DesktopMarketplaceCatalogEntry,
} from "@spiritagent/api/types";

function mapDesktopAuthorizations(
  manifest: HostExtensionManifest,
  configurations?: Record<string, boolean | undefined>,
): import("@spiritagent/api/types").DesktopExtensionAuthorization[] | undefined {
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
): import("@spiritagent/api/types").DesktopExtensionAutomationTrigger[] | undefined {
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

interface ResolvedContributionPointOwner {
  ownerExtensionId: string;
  ownerExtensionDisplayName: string;
  point: DesktopExtensionRegisteredContributionPoint;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function iconMimeType(iconPath: string): string | undefined {
  const lower = iconPath.toLowerCase();
  if (lower.endsWith(".svg")) return "image/svg+xml";
  if (lower.endsWith(".png")) return "image/png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
  if (lower.endsWith(".webp")) return "image/webp";
  return undefined;
}

function parseOptionalContributionIcon(value: unknown): HostExtensionDesktopTabIcon | undefined {
  if (!isPlainRecord(value) || typeof value.type !== "string") {
    return undefined;
  }
  if (value.type === "spirit" && typeof value.name === "string" && value.name) {
    return { type: "spirit", name: value.name };
  }
  if (value.type === "file" && typeof value.path === "string" && value.path) {
    return {
      type: "file",
      path: value.path,
      ...(value.monochrome === true ? { monochrome: true } : {}),
    };
  }
  return undefined;
}

async function inlineContributionIcon(
  icon: HostExtensionDesktopTabIcon | undefined,
  directoryPath: string | undefined,
): Promise<DesktopExtensionDesktopTabRuntimeIcon | undefined> {
  if (!icon) {
    return undefined;
  }
  if (icon.type === "spirit") {
    return { type: "spirit", name: icon.name };
  }
  if (!directoryPath) {
    return undefined;
  }
  const mime = iconMimeType(icon.path);
  if (!mime) {
    return undefined;
  }
  const candidate = path.join(directoryPath, ...icon.path.split("/"));
  try {
    const safePath = await assertResolvedViewFilePathReal(candidate, directoryPath);
    const bytes = await readFile(safePath);
    return {
      type: "image",
      dataUrl: `data:${mime};base64,${bytes.toString("base64")}`,
      ...(icon.monochrome === true ? { monochrome: true } : {}),
    };
  } catch {
    return undefined;
  }
}

async function projectRegisteredContributionPoints(
  manifest: HostExtensionManifest,
  directoryPath: string | undefined,
): Promise<DesktopExtensionRegisteredContributionPoint[] | undefined> {
  const declared = manifest.contributionPoints;
  if (!declared?.length) {
    return undefined;
  }
  return Promise.all(
    declared.map(async (point) => {
      const icon = await inlineContributionIcon(point.icon, directoryPath);
      return {
        id: point.id,
        mode: point.mode,
        displayName: point.displayName,
        ...(point.description ? { description: point.description } : {}),
        ...(icon ? { icon } : {}),
      };
    }),
  );
}

function buildContributionPointOwnerIndex(
  owners: readonly {
    id: string;
    displayName: string;
    enabled: boolean;
    points: readonly DesktopExtensionRegisteredContributionPoint[] | undefined;
  }[],
): Map<string, ResolvedContributionPointOwner> {
  const sorted = [...owners].sort((left, right) => {
    if (left.enabled !== right.enabled) {
      return left.enabled ? -1 : 1;
    }
    return left.id.localeCompare(right.id, "en");
  });
  const index = new Map<string, ResolvedContributionPointOwner>();
  for (const owner of sorted) {
    for (const point of owner.points ?? []) {
      if (!index.has(point.id)) {
        index.set(point.id, {
          ownerExtensionId: owner.id,
          ownerExtensionDisplayName: owner.displayName,
          point,
        });
      }
    }
  }
  return index;
}

async function projectCustomContributionItem(
  entry: Record<string, unknown>,
  directoryPath: string | undefined,
): Promise<DesktopExtensionCustomContributionItem> {
  const rawDisplayName = Object.hasOwn(entry, "displayName") ? entry.displayName : undefined;
  const rawDescription = Object.hasOwn(entry, "description") ? entry.description : undefined;
  const rawIcon = Object.hasOwn(entry, "icon") ? entry.icon : undefined;
  const displayName =
    typeof rawDisplayName === "string" && rawDisplayName.trim() ? rawDisplayName.trim() : undefined;
  const description =
    typeof rawDescription === "string" && rawDescription.trim() ? rawDescription.trim() : undefined;
  const icon = await inlineContributionIcon(parseOptionalContributionIcon(rawIcon), directoryPath);
  return {
    ...(displayName ? { displayName } : {}),
    ...(description ? { description } : {}),
    ...(icon ? { icon } : {}),
  };
}

async function projectCustomContributions(
  manifest: HostExtensionManifest,
  directoryPath: string | undefined,
  ownerIndex: ReadonlyMap<string, ResolvedContributionPointOwner>,
): Promise<DesktopExtensionCustomContribution[] | undefined> {
  const custom = manifest.contributes?.custom;
  if (!custom) {
    return undefined;
  }
  const validEntries = Object.entries(custom).filter(([pointId, rawValue]) => {
    if (Array.isArray(rawValue) && rawValue.length === 0) {
      return false;
    }
    const owner = ownerIndex.get(pointId);
    if (owner && (owner.point.mode === "list") !== Array.isArray(rawValue)) {
      return false;
    }
    return true;
  });
  if (validEntries.length === 0) {
    return undefined;
  }
  return Promise.all(
    validEntries.map(async ([pointId, rawValue]) => {
      const owner = ownerIndex.get(pointId);
      const mode = owner ? owner.point.mode : Array.isArray(rawValue) ? "list" : "declarative";
      let items: DesktopExtensionCustomContributionItem[] | undefined;
      if (Array.isArray(rawValue)) {
        items = await Promise.all(
          rawValue.map((entry) => projectCustomContributionItem(entry, directoryPath)),
        );
      } else if (!owner && isPlainRecord(rawValue)) {
        const projected = await projectCustomContributionItem(rawValue, directoryPath);
        if (projected.displayName || projected.description || projected.icon) {
          items = [projected];
        }
      }
      return {
        pointId,
        mode,
        ...(owner
          ? {
              ownerExtensionId: owner.ownerExtensionId,
              ownerExtensionDisplayName: owner.ownerExtensionDisplayName,
              pointDisplayName: owner.point.displayName,
              ...(owner.point.description ? { pointDescription: owner.point.description } : {}),
              ...(owner.point.icon ? { pointIcon: owner.point.icon } : {}),
            }
          : {}),
        ...(items ? { items } : {}),
      };
    }),
  );
}

export async function buildDesktopExtensionListItems(
  manager: Pick<HostExtensionManager, "getAuthorizationConfigurations" | "getSettingsValues">,
  extensions: readonly HostInstalledExtension[],
  options?: {
    metadataOnly?: boolean;
    /** Reuse cached live authorization/settings state on pure locale switches without re-querying keyring or daemon RPCs. */
    previousItems?: readonly DesktopExtensionListItem[];
    /** Full installed extension set used to resolve declaring owners when projecting a subset. */
    ownerLookupExtensions?: readonly HostInstalledExtension[];
  },
): Promise<DesktopExtensionListItem[]> {
  const metadataOnly = options?.metadataOnly === true;
  const previousById = options?.previousItems
    ? new Map(options.previousItems.map((entry) => [entry.id, entry] as const))
    : undefined;
  const ownerPool = options?.ownerLookupExtensions ?? extensions;
  const registeredPointsById = new Map<
    string,
    DesktopExtensionRegisteredContributionPoint[] | undefined
  >();
  const allToPrecompute = new Map<string, HostInstalledExtension>();
  for (const ext of ownerPool) {
    allToPrecompute.set(ext.id, ext);
  }
  for (const ext of extensions) {
    allToPrecompute.set(ext.id, ext);
  }
  await Promise.all(
    [...allToPrecompute.values()].map(async (ext) => {
      registeredPointsById.set(
        ext.id,
        await projectRegisteredContributionPoints(ext.manifest, ext.directoryPath),
      );
    }),
  );
  const ownerIndex = buildContributionPointOwnerIndex(
    ownerPool.map((ext) => ({
      id: ext.id,
      displayName: ext.manifest.displayName,
      enabled: ext.enabled,
      points: registeredPointsById.get(ext.id),
    })),
  );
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
      const [instructionContributions, customContributions] = await Promise.all([
        summarizeDeclaredExtensionContributionPoints(item),
        projectCustomContributions(item.manifest, item.directoryPath, ownerIndex),
      ]);
      const registeredContributionPoints = registeredPointsById.get(item.id);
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
        ...(registeredContributionPoints?.length ? { registeredContributionPoints } : {}),
        ...(customContributions?.length ? { customContributions } : {}),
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
  installedExtensions: readonly import("@spiritagent/api/types").DesktopExtensionListItem[] = [],
  options: {
    locale?: string;
    /** Reuse cached data-URL icons keyed by `<sourceId>/<name>@<version>` on pure locale switches. */
    cachedIconUrls?: ReadonlyMap<string, string>;
  } = {},
): Promise<DesktopMarketplaceCatalogEntry[]> {
  const installedById = new Map(installedExtensions.map((extension) => [extension.id, extension]));
  const preparedItems = await Promise.all(
    items.map(async (item) => {
      const { entry, source } = item;
      const id = `${source.id}/${entry.name}`;
      const manifest = await buildHostExtensionManifestFromDump(
        buildExtensionDumpFromEntry(entry, source.id),
        item.contentDir,
        options,
      );
      const registeredContributionPoints = await projectRegisteredContributionPoints(
        manifest,
        item.contentDir,
      );
      return { item, id, manifest, registeredContributionPoints };
    }),
  );
  const ownerIndex = buildContributionPointOwnerIndex([
    ...installedExtensions.map((ext) => ({
      id: ext.id,
      displayName: ext.displayName,
      enabled: ext.enabled,
      points: ext.registeredContributionPoints,
    })),
    ...preparedItems
      .filter((prepared) => !installedById.has(prepared.id))
      .map((prepared) => ({
        id: prepared.id,
        displayName: prepared.manifest.displayName,
        enabled: false,
        points: prepared.registeredContributionPoints,
      })),
  ]);
  return Promise.all(
    preparedItems.map(async ({ item, id, manifest, registeredContributionPoints }) => {
      const { entry, source } = item;
      const [summary, customContributions] = await Promise.all([
        summarizeDeclaredExtensionContributionPoints({
          id,
          sourceId: source.id,
          relativePath: id,
          manifest,
          directoryPath: item.contentDir ?? "",
          manifestPath: "",
          installedAtUnixMs: 0,
          enabled: true,
          installSource: installSourceForSourceId(source.id),
        }),
        projectCustomContributions(manifest, item.contentDir, ownerIndex),
      ]);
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
        id,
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
        ...(registeredContributionPoints?.length ? { registeredContributionPoints } : {}),
        ...(customContributions?.length ? { customContributions } : {}),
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
