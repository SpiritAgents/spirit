import type { BigIntStats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { writeJsonAtomic } from "./atomic-file.js";
import { clonePlainJsonValue } from "./clone-plain-json.js";
import { configFilePath } from "./data-paths.js";
import { validateExtensionProviderConfigShell } from "./provider-config.js";
import {
  assertSpiritConfigSchemaVersion,
  emptyModelRef,
  SPIRIT_CONFIG_SCHEMA_VERSION,
  type SpiritConfigFile,
} from "./schema.js";
import { withSpiritConfigWriteLock } from "./write-lock.js";

const MAX_CONFIG_CACHE_ENTRIES = 64;

/** Top-level sections validated by `validateExtensionProviderConfigShell`. */
const VALIDATED_CORE_CONFIG_SECTIONS: ReadonlySet<string> = new Set([
  "schemaVersion",
  "providers",
  "activeModel",
  "secondaryLanguageModel",
  "imageGenerationModel",
  "videoGenerationModel",
]);

interface CachedConfigEntry {
  statKey: string;
  config: SpiritConfigFile;
}

const configReadCache = new Map<string, CachedConfigEntry>();

function statCacheKey(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

function setCachedConfigEntry(cacheKey: string, statKey: string, config: SpiritConfigFile): void {
  configReadCache.delete(cacheKey);
  if (configReadCache.size >= MAX_CONFIG_CACHE_ENTRIES) {
    const oldest = configReadCache.keys().next().value;
    if (oldest !== undefined) {
      configReadCache.delete(oldest);
    }
  }
  configReadCache.set(cacheKey, { statKey, config });
}

function validateConfigInPlace(raw: unknown): SpiritConfigFile {
  assertSpiritConfigSchemaVersion(raw);
  return validateExtensionProviderConfigShell(raw, { cloneProfiles: false });
}

export interface ConfigStore {
  read(): Promise<SpiritConfigFile>;
  write(
    config: SpiritConfigFile,
    options?: { preserveSections?: readonly string[] },
  ): Promise<void>;
  update(mutate: (current: SpiritConfigFile) => SpiritConfigFile): Promise<SpiritConfigFile>;
  readSection<T>(section: string, normalize: (value: unknown) => T): Promise<T>;
  updateSection<T>(
    section: string,
    normalize: (value: unknown) => T,
    mutate: (current: T) => T,
  ): Promise<T>;
}

export function createConfigStore(options: { dataDir: string }): ConfigStore {
  const filePath = configFilePath(options.dataDir);
  const cacheKey = path.resolve(filePath);

  const readSnapshot = async (): Promise<SpiritConfigFile> => {
    let info: BigIntStats;
    try {
      info = await stat(filePath, { bigint: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        configReadCache.delete(cacheKey);
        return emptyConfig();
      }
      throw error;
    }

    const statKey = statCacheKey(info);
    const cached = configReadCache.get(cacheKey);
    if (cached && cached.statKey === statKey) {
      return cached.config;
    }

    let rawText: string;
    try {
      rawText = await readFile(filePath, "utf8");
    } catch (error) {
      configReadCache.delete(cacheKey);
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return emptyConfig();
      }
      throw error;
    }

    try {
      const validated = validateConfigInPlace(JSON.parse(rawText));
      setCachedConfigEntry(cacheKey, statKey, validated);
      return validated;
    } catch (error) {
      configReadCache.delete(cacheKey);
      throw error;
    }
  };

  const persistValidated = async (validated: SpiritConfigFile): Promise<void> => {
    configReadCache.delete(cacheKey);
    try {
      await writeJsonAtomic(filePath, validated);
    } finally {
      configReadCache.delete(cacheKey);
    }
  };

  const read = async (): Promise<SpiritConfigFile> => clonePlainJsonValue(await readSnapshot());

  const update = async (
    mutate: (current: SpiritConfigFile) => SpiritConfigFile,
  ): Promise<SpiritConfigFile> =>
    withSpiritConfigWriteLock(options.dataDir, async () => {
      const updated = mutate(clonePlainJsonValue(await readSnapshot()));
      const validated = validateConfigInPlace(updated);
      await persistValidated(validated);
      return validated;
    });

  const updateSection = async <T>(
    section: string,
    normalize: (value: unknown) => T,
    mutate: (current: T) => T,
  ): Promise<T> => {
    if (VALIDATED_CORE_CONFIG_SECTIONS.has(section)) {
      let projected!: T;
      await update((current) => {
        projected = mutate(normalize(current[section]));
        return { ...current, [section]: projected };
      });
      return projected;
    }

    return withSpiritConfigWriteLock(options.dataDir, async () => {
      const current = await readSnapshot();
      const projected = mutate(normalize(clonePlainJsonValue(current[section])));
      const next: SpiritConfigFile = { ...current };
      if (section === "__proto__") {
        Object.defineProperty(next, section, {
          value: projected,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        next[section] = projected;
      }
      await persistValidated(next);
      return projected;
    });
  };

  return {
    read,
    async write(config, options = {}) {
      await update((current) => {
        const next = { ...config };
        for (const section of options.preserveSections ?? []) {
          if (current[section] !== undefined) next[section] = current[section];
        }
        return next;
      });
    },
    update,
    async readSection(section, normalize) {
      const snapshot = await readSnapshot();
      return normalize(clonePlainJsonValue(snapshot[section]));
    },
    updateSection,
  };
}

function emptyConfig(): SpiritConfigFile {
  return {
    schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
    providers: [],
    activeModel: emptyModelRef(),
  };
}
