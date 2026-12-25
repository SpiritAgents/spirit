import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import path from "node:path";

import type {
  HostExtensionConnectForm,
  HostExtensionManager,
  HostExtensionProviderContribution,
  HostInstalledExtension,
} from "@spiritagent/extensions";
import { assertResolvedViewFilePathReal } from "@spiritagent/extensions/ui-protocol";
import type {
  ResolvedModelCapability,
  ProviderModelCapabilityBinding,
  ProviderConfigSchema,
  ProviderCredentialSlotDeclaration,
  ProviderManifestCapability,
} from "@spiritagent/provider";

export const DEFAULT_CATALOG_TTL_MS = 24 * 60 * 60 * 1000;

const DURATION_UNITS_MS: Record<string, number> = {
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

const ICON_MIME_BY_EXT: Record<string, string> = {
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/**
 * Parses a manifest `catalogTtl` duration (`"30s"`, `"15m"`, `"24h"`, `"7d"`, or numeric seconds)
 * into milliseconds, defaulting to 24 hours when omitted or invalid.
 */
export function parseCatalogTtlMs(raw?: string | number): number {
  if (raw === undefined) {
    return DEFAULT_CATALOG_TTL_MS;
  }
  if (typeof raw === "number") {
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw * 1_000) : DEFAULT_CATALOG_TTL_MS;
  }
  const match = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d)$/iu.exec(raw.trim());
  if (!match) {
    return DEFAULT_CATALOG_TTL_MS;
  }
  const value = Number(match[1]);
  const unit = DURATION_UNITS_MS[match[2]!.toLowerCase()];
  if (!Number.isFinite(value) || value <= 0 || unit === undefined) {
    return DEFAULT_CATALOG_TTL_MS;
  }
  return Math.round(value * unit);
}

/** Static, zero-activation summary of one installed `contributes.providers[]` entry. */
export interface ProviderContributionSummary {
  extensionId: string;
  providerId: string;
  displayName: string;
  /** English / defaultLocale display name used in model-visible system prompts. */
  defaultDisplayName: string;
  iconDataUrl?: string;
  iconMonochrome: boolean;
  featured: boolean;
  capabilities: ProviderManifestCapability[];
  modelCapabilities?: ResolvedModelCapability[];
  models: { catalog: boolean; manual: boolean };
  credentialSlots: ProviderCredentialSlotDeclaration[];
  configSchema?: ProviderConfigSchema;
  connectForm: HostExtensionConnectForm;
  authorization?: string;
  setupView?: string;
  catalogTtlMs: number;
}

/**
 * Reads an extension-local icon asset confined via `assertResolvedViewFilePathReal` and encodes it
 * as a base64 data URL (e.g. `data:image/svg+xml;base64,...`). Rejects symlink/path escapes.
 */
export async function readConfinedProviderIconDataUrl(
  extensionDirectoryPath: string,
  relativeIconPath: string,
): Promise<string> {
  const candidatePath = path.join(extensionDirectoryPath, ...relativeIconPath.split("/"));
  const safePath = await assertResolvedViewFilePathReal(candidatePath, extensionDirectoryPath);
  const ext = path.extname(safePath).toLowerCase();
  const mime = ICON_MIME_BY_EXT[ext];
  if (!mime) {
    throw new Error(`Unsupported provider icon format: ${ext || "(none)"}`);
  }
  const bytes = await readFile(safePath);
  return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
}

const MAX_PROVIDER_ICON_CACHE_ENTRIES = 256;

const providerIconDataUrlCache = new Map<string, string>();
const inFlightProviderIconReads = new Map<string, Promise<string | undefined>>();

/**
 * Returns true only when an explicit English locale was requested, guaranteeing that the primary
 * extension list/get call overrides any non-English manager default locale.
 */
export function isExplicitEnglishProviderLocale(locale?: string): boolean {
  if (!locale) {
    return false;
  }
  const normalized = locale.trim().toLowerCase();
  return normalized === "en" || normalized.startsWith("en-") || normalized.startsWith("en_");
}

function setCachedProviderIconDataUrl(key: string, dataUrl: string): void {
  providerIconDataUrlCache.delete(key);
  if (providerIconDataUrlCache.size >= MAX_PROVIDER_ICON_CACHE_ENTRIES) {
    const oldestKey = providerIconDataUrlCache.keys().next().value;
    if (oldestKey !== undefined) {
      providerIconDataUrlCache.delete(oldestKey);
    }
  }
  providerIconDataUrlCache.set(key, dataUrl);
}

async function tryInlineProviderIcon(
  extensionDirectoryPath: string,
  relativeIconPath: string,
  installedAtUnixMs: number,
): Promise<string | undefined> {
  const cacheKey = `${extensionDirectoryPath}\0${relativeIconPath}\0${installedAtUnixMs}`;
  const cached = providerIconDataUrlCache.get(cacheKey);
  if (cached !== undefined) {
    providerIconDataUrlCache.delete(cacheKey);
    providerIconDataUrlCache.set(cacheKey, cached);
    return cached;
  }

  const inFlight = inFlightProviderIconReads.get(cacheKey);
  if (inFlight !== undefined) {
    return inFlight;
  }

  const readTask = (async () => {
    try {
      const dataUrl = await readConfinedProviderIconDataUrl(
        extensionDirectoryPath,
        relativeIconPath,
      );
      setCachedProviderIconDataUrl(cacheKey, dataUrl);
      return dataUrl;
    } catch {
      return undefined;
    }
  })().finally(() => {
    if (inFlightProviderIconReads.get(cacheKey) === readTask) {
      inFlightProviderIconReads.delete(cacheKey);
    }
  });
  inFlightProviderIconReads.set(cacheKey, readTask);
  return readTask;
}

/** A same-named contribution cannot take the place of the declared owner. Publish
 * only the options this adapter actually forwards, and fail closed on an invalid binding. */
export function resolveProviderModelCapability(
  id: string,
  binding: ProviderModelCapabilityBinding,
  owner: HostInstalledExtension | undefined,
): ResolvedModelCapability | undefined {
  if (!owner?.enabled || owner.id !== binding.extensionId) return undefined;
  const definition = owner.manifest.contributes?.modelCapabilities?.find((item) => item.id === id);
  if (!definition) return undefined;
  const { optionsSchema, referenceImages, ...base } = definition;
  const properties = optionsSchema?.properties ?? {};
  if (
    binding.options.some((key) => !Object.hasOwn(properties, key)) ||
    optionsSchema?.required?.some((key) => !binding.options.includes(key)) ||
    (binding.maxReferenceImages && !referenceImages)
  )
    return undefined;
  return {
    ...base,
    extensionId: owner.id,
    ...(optionsSchema
      ? {
          optionsSchema: {
            ...optionsSchema,
            additionalProperties: false,
            properties: Object.fromEntries(binding.options.map((key) => [key, properties[key]!])),
          },
        }
      : {}),
    ...(binding.maxReferenceImages && referenceImages
      ? {
          referenceImages: {
            argument: referenceImages.argument,
            maxItems: Math.min(referenceImages.maxItems, binding.maxReferenceImages),
          },
        }
      : {}),
  };
}

export async function buildProviderContributionSummary(
  extension: HostInstalledExtension,
  contribution: HostExtensionProviderContribution,
  defaultDisplayName: string,
  installed: ReadonlyMap<string, HostInstalledExtension>,
): Promise<ProviderContributionSummary> {
  const modelCapabilities = Object.entries(contribution.modelCapabilities ?? {}).flatMap(
    ([id, binding]) =>
      resolveProviderModelCapability(id, binding, installed.get(binding.extensionId)) ?? [],
  );
  const iconDataUrl = await tryInlineProviderIcon(
    extension.directoryPath,
    contribution.icon.path,
    extension.installedAtUnixMs,
  );
  return {
    extensionId: extension.id,
    providerId: contribution.id,
    displayName: contribution.displayName,
    defaultDisplayName,
    ...(iconDataUrl !== undefined ? { iconDataUrl } : {}),
    iconMonochrome: Boolean(contribution.icon.monochrome),
    featured: Boolean(contribution.featured),
    capabilities: [...contribution.capabilities],
    ...(modelCapabilities.length ? { modelCapabilities } : {}),
    models: {
      catalog: contribution.models.catalog,
      manual: contribution.models.manual,
    },
    credentialSlots: contribution.credentialSlots.map((slot) => ({ ...slot })),
    ...(contribution.configSchema !== undefined ? { configSchema: contribution.configSchema } : {}),
    connectForm: contribution.connectForm,
    ...(contribution.authorization !== undefined
      ? { authorization: contribution.authorization }
      : {}),
    ...(contribution.setupView !== undefined ? { setupView: contribution.setupView } : {}),
    catalogTtlMs: parseCatalogTtlMs(contribution.catalogTtl),
  };
}

export interface ListProviderContributionsOptions {
  locale?: string;
  includeDisabled?: boolean;
}

/**
 * Lists all `contributes.providers[]` entries from installed enabled extensions with ZERO
 * extension JavaScript activation. Localizes display strings for `locale`, preserves the stable
 * English / defaultLocale `defaultDisplayName`, and inlines confined SVG icons as data URLs.
 */
export async function listProviderContributions(
  manager: Pick<HostExtensionManager, "list">,
  options: ListProviderContributionsOptions = {},
): Promise<ProviderContributionSummary[]> {
  const skipDefaultLocaleList = isExplicitEnglishProviderLocale(options.locale);
  const [localizedList, defaultLocaleList] = skipDefaultLocaleList
    ? [await manager.list({ locale: options.locale! }), undefined]
    : await Promise.all([
        manager.list(options.locale ? { locale: options.locale } : undefined),
        manager.list({ locale: "en" }),
      ]);

  const defaultDisplayNames = new Map<string, string>();
  if (defaultLocaleList !== undefined) {
    for (const ext of defaultLocaleList) {
      for (const provider of ext.manifest.contributes?.providers ?? []) {
        defaultDisplayNames.set(`${ext.id}\0${provider.id}`, provider.displayName);
      }
    }
  }

  const installed = new Map(localizedList.map((ext) => [ext.id, ext]));
  const tasks: Promise<ProviderContributionSummary>[] = [];
  for (const ext of localizedList) {
    if (!options.includeDisabled && !ext.enabled) {
      continue;
    }
    for (const contribution of ext.manifest.contributes?.providers ?? []) {
      const defaultDisplayName =
        defaultDisplayNames.get(`${ext.id}\0${contribution.id}`) ?? contribution.displayName;
      tasks.push(
        buildProviderContributionSummary(ext, contribution, defaultDisplayName, installed),
      );
    }
  }

  const summaries = await Promise.all(tasks);
  return summaries.sort((left, right) => {
    if (left.featured !== right.featured) {
      return left.featured ? -1 : 1;
    }
    const nameDiff = left.defaultDisplayName.localeCompare(right.defaultDisplayName, "en");
    if (nameDiff !== 0) {
      return nameDiff;
    }
    const extDiff = left.extensionId.localeCompare(right.extensionId, "en");
    if (extDiff !== 0) {
      return extDiff;
    }
    return left.providerId.localeCompare(right.providerId, "en");
  });
}
