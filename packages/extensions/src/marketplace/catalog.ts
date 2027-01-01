import {
  isMarketplaceVersionNewer,
  resolveRegistryRelativeUrl,
  type MarketplaceExtensionEntry,
} from "@spiritagent/extension-toolkit";
import path from "node:path";

import { composeExtensionId, listInstalledExtensions } from "../extensions.js";
import { localizeExtensionText, resolveExtensionContextLocale } from "../localization.js";
import {
  listAllMarketplaceSources,
  readMarketplaceIndexForSource,
  type MarketplaceHostContext,
} from "./resolve.js";
import {
  BUILT_IN_MARKETPLACE_SOURCE_ID,
  PERSONAL_MARKETPLACE_SOURCE_ID,
  type MarketplaceRegistryRoot,
  type MarketplaceSourceRecord,
} from "./types.js";

export interface MarketplaceCatalogItem {
  source: MarketplaceSourceRecord;
  entry: MarketplaceExtensionEntry;
  /** Renderable icon: absolute path (local/git registries) or https URL (index direct-links). */
  iconUrl?: string;
  /**
   * Locally readable content directory: the install dir for installed entries,
   * or the registry content dir for local/git sources. Undefined for remote
   * npm artifacts until installed.
   */
  contentDir?: string;
  installed: boolean;
  enabled?: boolean;
  installedVersion?: string;
  /** Registry-driven manual update available; always false for built-in and Personal. */
  updateAvailable: boolean;
}

function resolveIconUrl(
  registryRoot: MarketplaceRegistryRoot,
  icon: string | undefined,
): string | undefined {
  if (!icon) {
    return undefined;
  }
  if (registryRoot.kind === "path") {
    return path.join(registryRoot.path, ...icon.split("/"));
  }
  return resolveRegistryRelativeUrl(registryRoot.url, icon);
}

function resolveEntryContentDir(
  registryRoot: MarketplaceRegistryRoot,
  entry: MarketplaceExtensionEntry,
): string | undefined {
  if (registryRoot.kind !== "path" || typeof entry.source !== "string") {
    return undefined;
  }
  return path.join(registryRoot.path, ...entry.source.split("/"));
}

/**
 * Catalog order everywhere: featured entries first, then display name, then
 * the <sourceId>/<name> id as tie-break, both with en collation. Per-source
 * catalogs and the merged All catalog share it, so a single-source All view
 * matches the source's own tab. Hosts that merge per-source catalogs
 * themselves (e.g. the desktop snapshot) reuse this so the ordering rule
 * lives in exactly one place.
 */
export function compareMarketplaceDisplayOrder(
  left: { displayName: string; id: string; featured?: boolean | undefined },
  right: { displayName: string; id: string; featured?: boolean | undefined },
  locale = "en-US",
): number {
  return (
    Number(right.featured ?? false) - Number(left.featured ?? false) ||
    left.displayName.localeCompare(right.displayName, locale) ||
    left.id.localeCompare(right.id, "en")
  );
}

function sortMarketplaceCatalogItems(
  items: MarketplaceCatalogItem[],
  locale: string | undefined,
): MarketplaceCatalogItem[] {
  if (items.length < 2) return items;
  // Resolving a display name walks the entry's entire message catalog.
  const keyed = items.map((item) => ({
    item,
    displayName: localizeExtensionText(item.entry, item.entry.displayName, locale),
    id: composeExtensionId(item.source.id, item.entry.name),
    featured: item.entry.featured,
  }));
  keyed.sort((left, right) => compareMarketplaceDisplayOrder(left, right, locale));
  return keyed.map(({ item }) => item);
}

/**
 * Read one source's catalog: refresh the source, merge install state, and
 * compute per-entry update availability. Reading never crosses sources.
 * Rows come back sorted by display name; the registry file order is
 * authorship, not presentation.
 */
export async function readMarketplaceCatalogForSource(
  context: MarketplaceHostContext,
  source: MarketplaceSourceRecord,
): Promise<{ items: MarketplaceCatalogItem[]; warning?: string }> {
  const read = await readMarketplaceIndexForSource(context, source);
  const installed = await listInstalledExtensions(context);
  const installedByName = new Map(
    installed
      .filter((item) => item.sourceId === source.id)
      .map((item) => [item.manifest.name, item] as const),
  );

  const items = read.index.map((entry) => {
    const installedItem = installedByName.get(entry.name);
    const iconUrl = resolveIconUrl(read.registryRoot, entry.icon);
    const contentDir =
      installedItem?.directoryPath ?? resolveEntryContentDir(read.registryRoot, entry);
    const updateAvailable =
      installedItem !== undefined &&
      source.id !== BUILT_IN_MARKETPLACE_SOURCE_ID &&
      source.id !== PERSONAL_MARKETPLACE_SOURCE_ID &&
      isMarketplaceVersionNewer(entry.version, installedItem.manifest.version);
    return {
      source,
      entry,
      ...(iconUrl ? { iconUrl } : {}),
      ...(contentDir ? { contentDir } : {}),
      installed: installedItem !== undefined,
      ...(installedItem ? { enabled: installedItem.enabled } : {}),
      ...(installedItem ? { installedVersion: installedItem.manifest.version } : {}),
      updateAvailable,
    } satisfies MarketplaceCatalogItem;
  });

  const locale = resolveExtensionContextLocale(context.locale);
  return {
    items: sortMarketplaceCatalogItems(items, locale),
    ...(read.warning ? { warning: read.warning } : {}),
  };
}

/** Catalog rows for every configured source (built-in, Personal, user-added). */
export async function readMarketplaceCatalog(
  context: MarketplaceHostContext,
): Promise<{ items: MarketplaceCatalogItem[]; warnings: string[] }> {
  const sources = await listAllMarketplaceSources(context);
  const items: MarketplaceCatalogItem[] = [];
  const warnings: string[] = [];
  for (const source of sources) {
    try {
      const read = await readMarketplaceCatalogForSource(context, source);
      items.push(...read.items);
      if (read.warning) {
        warnings.push(read.warning);
      }
    } catch {
      // A source that cannot be read at all does not block the others.
      continue;
    }
  }
  // Per-source catalogs arrive sorted; the merge re-sorts so rows interleave
  // across sources instead of grouping by source.
  const locale = resolveExtensionContextLocale(context.locale);
  return { items: sortMarketplaceCatalogItems(items, locale), warnings };
}
