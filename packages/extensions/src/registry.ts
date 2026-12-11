import { readFile } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic } from "@spiritagent/config/atomic-file";

import type { HostExtensionRegistryEntry, HostInstalledExtension } from "./manifest/types.js";

const registryMutationQueues = new Map<string, Promise<unknown>>();

/**
 * Thrown when `<dataDir>/extensions/extensions.json` exists on disk but cannot be read or parsed
 * as a valid extension registry document. Failing loudly prevents subsequent installs from
 * overwriting the file with an empty or partial registry and silently wiping metadata for other
 * installed extensions.
 */
export class CorruptExtensionRegistryError extends Error {
  readonly filePath: string;

  constructor(filePath: string, reason: string, options?: { cause?: unknown }) {
    super(`Extension registry at ${filePath} is corrupt: ${reason}`, options);
    this.name = "CorruptExtensionRegistryError";
    this.filePath = filePath;
  }
}

export async function loadExtensionRegistry(
  filePath: string,
): Promise<Map<string, HostExtensionRegistryEntry>> {
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return new Map();
    }
    throw new CorruptExtensionRegistryError(
      filePath,
      error instanceof Error ? error.message : String(error),
      { cause: error },
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new CorruptExtensionRegistryError(
      filePath,
      error instanceof Error ? error.message : "invalid JSON",
      { cause: error },
    );
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new CorruptExtensionRegistryError(filePath, "expected a top-level JSON object");
  }

  const rawEntries = (parsed as { entries?: unknown }).entries;
  if (!Array.isArray(rawEntries)) {
    throw new CorruptExtensionRegistryError(filePath, 'expected an "entries" array');
  }

  const map = new Map<string, HostExtensionRegistryEntry>();
  for (const [index, entry] of rawEntries.entries()) {
    if (
      typeof entry !== "object" ||
      entry === null ||
      Array.isArray(entry) ||
      typeof (entry as Record<string, unknown>).id !== "string" ||
      typeof (entry as Record<string, unknown>).relativePath !== "string" ||
      typeof (entry as Record<string, unknown>).installedAtUnixMs !== "number" ||
      !Number.isFinite((entry as Record<string, unknown>).installedAtUnixMs)
    ) {
      throw new CorruptExtensionRegistryError(
        filePath,
        `entries[${index}] is missing required string id/relativePath or numeric installedAtUnixMs`,
      );
    }
    const record = entry as Record<string, unknown>;
    if (
      record.secretSlots !== undefined &&
      (!Array.isArray(record.secretSlots) ||
        record.secretSlots.some((slot) => typeof slot !== "string"))
    ) {
      throw new CorruptExtensionRegistryError(
        filePath,
        `entries[${index}].secretSlots must be an array of strings`,
      );
    }
    const typed = entry as HostExtensionRegistryEntry;
    map.set(typed.id, typed);
  }
  return map;
}

export async function writeExtensionRegistry(
  filePath: string,
  entries: readonly HostExtensionRegistryEntry[],
): Promise<void> {
  await writeFileAtomic(filePath, serializeRegistry(entries));
}

/**
 * Serializes read-modify-write updates per registry file so concurrent installs and removals
 * re-read the latest `extensions.json` instead of clobbering each other with stale snapshots.
 */
export async function updateExtensionRegistry(
  filePath: string,
  mutator: (entries: Map<string, HostExtensionRegistryEntry>) => void,
): Promise<void> {
  const key = path.resolve(filePath);
  const previous = registryMutationQueues.get(key) ?? Promise.resolve();
  const next = previous
    .catch(() => undefined)
    .then(async () => {
      const entries = await loadExtensionRegistry(filePath);
      mutator(entries);
      await writeExtensionRegistry(filePath, Array.from(entries.values()));
    });
  registryMutationQueues.set(key, next);
  try {
    await next;
  } finally {
    if (registryMutationQueues.get(key) === next) {
      registryMutationQueues.delete(key);
    }
  }
}

export function serializeRegistry(entries: readonly HostExtensionRegistryEntry[]): string {
  const sorted = [...entries].sort((left, right) => left.id.localeCompare(right.id, "en"));
  return `${JSON.stringify({ entries: sorted }, null, 2)}\n`;
}

export function toExtensionRegistryEntry(
  item: Pick<
    HostInstalledExtension,
    "id" | "relativePath" | "installedAtUnixMs" | "archiveFileName" | "contentHash"
  >,
): HostExtensionRegistryEntry {
  return {
    id: item.id,
    relativePath: item.relativePath,
    installedAtUnixMs: item.installedAtUnixMs,
    ...(item.archiveFileName ? { archiveFileName: item.archiveFileName } : {}),
    ...(item.contentHash ? { contentHash: item.contentHash } : {}),
  };
}
