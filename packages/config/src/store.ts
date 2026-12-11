import { readFile } from "node:fs/promises";

import { writeJsonAtomic } from "./atomic-file.js";
import { configFilePath } from "./data-paths.js";
import {
  emptyModelRef,
  SPIRIT_CONFIG_SCHEMA_VERSION,
  validateSpiritConfig,
  type SpiritConfigFile,
} from "./schema.js";
import { withSpiritConfigWriteLock } from "./write-lock.js";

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
  const read = async (): Promise<SpiritConfigFile> => {
    let rawText: string;
    try {
      rawText = await readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyConfig();
      throw error;
    }
    return validateSpiritConfig(JSON.parse(rawText));
  };
  const update = async (
    mutate: (current: SpiritConfigFile) => SpiritConfigFile,
  ): Promise<SpiritConfigFile> =>
    withSpiritConfigWriteLock(options.dataDir, async () => {
      const updated = mutate(await read());
      const validated = validateSpiritConfig(updated);
      await writeJsonAtomic(filePath, validated);
      return validated;
    });
  const updateSection = async <T>(
    section: string,
    normalize: (value: unknown) => T,
    mutate: (current: T) => T,
  ): Promise<T> => {
    let projected!: T;
    await update((current) => {
      projected = mutate(normalize(current[section]));
      return { ...current, [section]: projected };
    });
    return projected;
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
      return normalize((await read())[section]);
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
