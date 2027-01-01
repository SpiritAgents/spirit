import { Buffer } from "node:buffer";
import { existsSync, watch, type Dirent, type FSWatcher } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { unzipSync } from "fflate";
import { EXTENSION_DUMP_FILE_NAME, parseExtensionDumpText } from "@spiritagent/extension-toolkit";
import { SPIRIT_DIR_NAME } from "@spiritagent/instructions/storage";

import { clearBuiltInExtensionRemoved, noteBuiltInExtensionRemoved } from "./built-in/state.js";
import { resolveExtensionContextLocale } from "./localization.js";
import {
  assertSafeRelativePath,
  normalizeArchivePath,
  readInstalledExtensionDump,
  readInstalledExtensionSecretState,
  readPreparedExtensionManifestDirectory,
} from "./manifest/parse.js";
import {
  composeExtensionId,
  installSourceForSourceId,
  type HostInstalledExtension,
  type ImportExtensionArchiveRequest,
  type InstallPreparedExtensionDirectoryRequest,
} from "./manifest/types.js";
import { removePersonalRegistryEntry } from "./marketplace/personal.js";
import {
  BUILT_IN_MARKETPLACE_SOURCE_ID,
  PERSONAL_MARKETPLACE_SOURCE_ID,
} from "./marketplace/types.js";
import { loadExtensionRegistry, updateExtensionRegistry } from "./registry.js";
import { deleteExtensionSecretSlots } from "./settings-secrets.js";
import {
  EXTENSION_STATE_DIR_NAME,
  loadToggleState,
  resolveExtensionPaths,
  saveToggleState,
  SUPPORTED_EXTENSION_HOST_KINDS,
  type ExtensionManagementContext,
  type ExtensionPaths,
} from "./storage.js";

const TEMP_DIR_PREFIX = "spirit-extension-";
const MAX_CONCURRENT_MANIFEST_READS = 16;
const MAX_WATCHED_EXTENSION_DIRS = 32;
/** Safety TTL when an OS watcher is active; mutations and watcher events invalidate immediately. */
const WATCHED_CACHE_TTL_MS = 30_000;
/** Recursive watchers may miss in-place edits without reporting an error. */
const DUMP_CHECK_INTERVAL_MS = 1_000;
/** Short fallback TTL if OS-native fs.watch is unavailable on the host filesystem. */
const UNWATCHED_CACHE_TTL_MS = 2_000;

interface ExtensionManifestIndexCacheEntry {
  headerKey: string;
  extensions: readonly HostInstalledExtension[];
  byId: ReadonlyMap<string, HostInstalledExtension>;
  dumpSignatures: Array<{ path: string; sig: string }>;
  checkedAtMs: number;
  checking?: Promise<boolean>;
  cachedAtMs: number;
}

interface DirectoryWatcherEntry {
  watcher: FSWatcher;
  dirIno: number | undefined;
}

const extensionManifestIndexCache = new Map<string, ExtensionManifestIndexCacheEntry>();
const extensionIndexByArray = new WeakMap<
  readonly HostInstalledExtension[],
  ReadonlyMap<string, HostInstalledExtension>
>();
const inFlightExtensionScans = new Map<string, Promise<readonly HostInstalledExtension[]>>();
const ensuredDirectories = new Set<string>();
const dirWatchers = new Map<string, DirectoryWatcherEntry>();
const dirGenerations = new Map<string, number>();
let globalInvalidationCounter = 0;

function getDirectoryGeneration(normalizedDir: string): number {
  return dirGenerations.get(normalizedDir) ?? 0;
}

function bumpDirectoryGeneration(normalizedDir: string): void {
  dirGenerations.set(normalizedDir, getDirectoryGeneration(normalizedDir) + 1);
}

function closeDirectoryWatcher(normalizedDir: string): void {
  const entry = dirWatchers.get(normalizedDir);
  if (entry) {
    dirWatchers.delete(normalizedDir);
    try {
      entry.watcher.close();
    } catch {
      // Ignore errors when closing an already-closed watcher.
    }
  }
}

function isExtensionStateEventPath(filename: string | Buffer | null | undefined): boolean {
  if (!filename) {
    return false;
  }
  const normalized = String(filename).replace(/\\/gu, "/");
  return (
    normalized === EXTENSION_STATE_DIR_NAME || normalized.startsWith(`${EXTENSION_STATE_DIR_NAME}/`)
  );
}

function invalidateBucketsForDirectory(normalizedDir: string, closeWatcher: boolean): void {
  bumpDirectoryGeneration(normalizedDir);
  const prefix = `${normalizedDir}\0`;
  for (const key of extensionManifestIndexCache.keys()) {
    if (key.startsWith(prefix)) {
      extensionManifestIndexCache.delete(key);
    }
  }
  for (const key of inFlightExtensionScans.keys()) {
    if (key.startsWith(prefix)) {
      inFlightExtensionScans.delete(key);
    }
  }
  if (closeWatcher) {
    closeDirectoryWatcher(normalizedDir);
  }
}

function ensureDirectoryWatcher(normalizedDir: string, dirIno: number | undefined): boolean {
  const existing = dirWatchers.get(normalizedDir);
  if (existing) {
    if (existing.dirIno === dirIno) {
      // Refresh LRU order.
      dirWatchers.delete(normalizedDir);
      dirWatchers.set(normalizedDir, existing);
      return true;
    }
    // Directory was recreated with a new inode; replace the stale handle.
    closeDirectoryWatcher(normalizedDir);
  }

  try {
    let entry: DirectoryWatcherEntry;
    const watcher = watch(
      normalizedDir,
      { persistent: false, recursive: true },
      (_eventType, filename) => {
        if (dirWatchers.get(normalizedDir) !== entry) {
          return;
        }
        if (isExtensionStateEventPath(filename)) {
          return;
        }
        invalidateBucketsForDirectory(normalizedDir, false);
      },
    );
    entry = { watcher, dirIno };
    watcher.on("error", () => {
      if (dirWatchers.get(normalizedDir) === entry) {
        // Registration can also fail asynchronously. Keep in-flight scans usable under
        // the same short TTL as a synchronous watch failure.
        closeDirectoryWatcher(normalizedDir);
      }
    });
    watcher.on("close", () => {
      if (dirWatchers.get(normalizedDir) === entry) {
        dirWatchers.delete(normalizedDir);
      }
    });
    dirWatchers.set(normalizedDir, entry);

    while (dirWatchers.size > MAX_WATCHED_EXTENSION_DIRS) {
      const oldestDir = dirWatchers.keys().next().value;
      if (!oldestDir || oldestDir === normalizedDir) {
        break;
      }
      invalidateBucketsForDirectory(oldestDir, true);
    }
    return true;
  } catch {
    return false;
  }
}

export function invalidateExtensionManifestCache(extensionsDir?: string): void {
  if (!extensionsDir) {
    globalInvalidationCounter += 1;
    extensionManifestIndexCache.clear();
    inFlightExtensionScans.clear();
    ensuredDirectories.clear();
    dirGenerations.clear();
    for (const dir of dirWatchers.keys()) {
      closeDirectoryWatcher(dir);
    }
    return;
  }
  const normalized = path.resolve(extensionsDir);
  invalidateBucketsForDirectory(normalized, true);
}

export function findInstalledExtensionById(
  installed: readonly HostInstalledExtension[],
  id: string,
): HostInstalledExtension | undefined {
  const byId = extensionIndexByArray.get(installed);
  if (byId) {
    return byId.get(id);
  }
  return installed.find((item) => item.id === id);
}

async function readPathSignature(
  filePath: string,
): Promise<{ sig: string; ino: number | undefined; missing?: boolean }> {
  try {
    const info = await stat(filePath);
    return {
      sig: `${info.ino}:${info.mtimeMs}:${info.ctimeMs}:${info.size}:${info.mode}`,
      ino: info.ino,
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { sig: "-1", ino: undefined, missing: code === "ENOENT" || code === "ENOTDIR" };
  }
}

async function readExtensionHeaderSignature(
  paths: ExtensionPaths,
): Promise<{ headerKey: string; dirMissing: boolean; dirIno: number | undefined }> {
  const [registry, state, dir] = await Promise.all([
    readPathSignature(paths.extensionsIndexFile),
    readPathSignature(paths.extensionsStateFile),
    readPathSignature(paths.extensionsDir),
  ]);
  return {
    headerKey: `${registry.sig}\0${state.sig}\0${dir.sig}`,
    dirMissing: dir.missing === true,
    dirIno: dir.ino,
  };
}

function evictEnsuredDirectoriesUnder(rootDir: string): void {
  const normalizedRoot = path.resolve(rootDir);
  const prefix = `${normalizedRoot}${path.sep}`;
  for (const dir of ensuredDirectories) {
    if (dir === normalizedRoot || dir.startsWith(prefix)) {
      ensuredDirectories.delete(dir);
    }
  }
}

export async function ensureExtensionDirectories(paths: ExtensionPaths): Promise<void> {
  const targets = new Set([
    path.resolve(paths.extensionsDir),
    path.resolve(paths.extensionStateDir),
    path.resolve(path.dirname(paths.extensionsIndexFile)),
  ]);
  await Promise.all(
    Array.from(targets, async (dir) => {
      await mkdir(dir, { recursive: true });
      ensuredDirectories.add(dir);
    }),
  );
}

async function ensureExtensionDirectoriesCached(paths: ExtensionPaths): Promise<void> {
  const targets = [
    path.resolve(paths.extensionsDir),
    path.resolve(paths.extensionStateDir),
    path.resolve(path.dirname(paths.extensionsIndexFile)),
  ];
  const missing: string[] = [];
  for (const dir of new Set(targets)) {
    if (!ensuredDirectories.has(dir)) {
      missing.push(dir);
    }
  }
  if (missing.length === 0) {
    return;
  }
  await Promise.all(
    missing.map(async (dir) => {
      await mkdir(dir, { recursive: true });
      ensuredDirectories.add(dir);
    }),
  );
}

async function mapWithConcurrency<TItem, TResult>(
  items: readonly TItem[],
  limit: number,
  worker: (item: TItem) => Promise<TResult>,
): Promise<TResult[]> {
  if (items.length === 0) {
    return [];
  }
  const results = Array.from<TResult>({ length: items.length });
  let nextIndex = 0;
  const workerCount = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      for (;;) {
        const index = nextIndex;
        nextIndex += 1;
        if (index >= items.length) {
          return;
        }
        results[index] = await worker(items[index]!);
      }
    }),
  );
  return results;
}

interface ExtensionCandidateDescriptor {
  sourceName: string;
  name: string;
  relativePath: string;
  directoryPath: string;
  dumpPath: string;
}

export async function listInstalledExtensions(
  context: ExtensionManagementContext,
): Promise<readonly HostInstalledExtension[]> {
  const paths = resolveExtensionPaths(context);
  await ensureExtensionDirectoriesCached(paths);

  const normalizedDir = path.resolve(paths.extensionsDir);
  const locale = resolveExtensionContextLocale(context.locale);
  const normalizedLocale = locale ?? "";
  const bucketKey = `${normalizedDir}\0${normalizedLocale}`;

  let { headerKey, dirMissing, dirIno } = await readExtensionHeaderSignature(paths);
  if (dirMissing) {
    invalidateBucketsForDirectory(normalizedDir, true);
    evictEnsuredDirectoriesUnder(normalizedDir);
    await ensureExtensionDirectories(paths);
    ({ headerKey, dirIno } = await readExtensionHeaderSignature(paths));
  }

  const now = Date.now();
  const cached = extensionManifestIndexCache.get(bucketKey);
  if (cached && cached.headerKey === headerKey) {
    const watcherEntry = dirWatchers.get(normalizedDir);
    const hasMatchingWatcher = watcherEntry !== undefined && watcherEntry.dirIno === dirIno;
    const ttl = hasMatchingWatcher ? WATCHED_CACHE_TTL_MS : UNWATCHED_CACHE_TTL_MS;
    if (now - cached.cachedAtMs < ttl) {
      if (now - cached.checkedAtMs < DUMP_CHECK_INTERVAL_MS) return cached.extensions;
      cached.checking ??= mapWithConcurrency(
        cached.dumpSignatures,
        MAX_CONCURRENT_MANIFEST_READS,
        async (dump) => (await readPathSignature(dump.path)).sig === dump.sig,
      ).then((matches) => matches.every(Boolean));
      const unchanged = await cached.checking;
      // A watcher event or another caller may have invalidated all locales while checking.
      if (extensionManifestIndexCache.get(bucketKey) !== cached) {
        return listInstalledExtensions(context);
      }
      if (unchanged) {
        delete cached.checking;
        cached.checkedAtMs = now;
        return cached.extensions;
      }
      invalidateBucketsForDirectory(normalizedDir, false);
    }
  }

  // Attach the watcher BEFORE scanning so mutations during an in-flight read bump the
  // generation counter and prevent stale scan results from populating the cache.
  ensureDirectoryWatcher(normalizedDir, dirIno);
  const scanGlobalGen = globalInvalidationCounter;
  const scanDirGen = getDirectoryGeneration(normalizedDir);
  const scanKey = `${bucketKey}\0${headerKey}\0${scanGlobalGen}\0${scanDirGen}`;
  const inFlight = inFlightExtensionScans.get(scanKey);
  if (inFlight) {
    return inFlight;
  }

  const scanPromise = (async (): Promise<readonly HostInstalledExtension[]> => {
    const [registryEntries, toggleState, sourceEntries] = await Promise.all([
      loadExtensionRegistry(paths.extensionsIndexFile),
      loadToggleState(paths.extensionsStateFile),
      readdir(paths.extensionsDir, { withFileTypes: true }),
    ]);
    const enabledOverrides = toggleState.enabledOverrides ?? {};

    // Install layout: extensions/<sourceId>/<name>/ — same-name
    // extensions from different sources coexist without overwriting each other.
    const sourceDirs = sourceEntries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right, "en"));

    const candidatesBySource = await Promise.all(
      sourceDirs.map(async (sourceName): Promise<ExtensionCandidateDescriptor[]> => {
        const sourceDir = path.join(paths.extensionsDir, sourceName);
        let nameEntries: Dirent[];
        try {
          nameEntries = await readdir(sourceDir, { withFileTypes: true });
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          if (code === "ENOENT" || code === "ENOTDIR") {
            return [];
          }
          throw error;
        }
        return nameEntries
          .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
          .map((entry) => entry.name)
          .sort((left, right) => left.localeCompare(right, "en"))
          .map((name) => {
            const directoryPath = path.join(sourceDir, name);
            return {
              sourceName,
              name,
              relativePath: `${sourceName}/${name}`,
              directoryPath,
              dumpPath: path.join(directoryPath, SPIRIT_DIR_NAME, EXTENSION_DUMP_FILE_NAME),
            };
          });
      }),
    );

    const candidates = candidatesBySource.flat();
    const dumpSignatures: ExtensionManifestIndexCacheEntry["dumpSignatures"] = [];

    interface CandidateLoadOutcome {
      extension: HostInstalledExtension;
      errorLog?: { message: string; error: unknown };
    }

    const loadedOutcomes = await mapWithConcurrency(
      candidates,
      MAX_CONCURRENT_MANIFEST_READS,
      async (candidate): Promise<CandidateLoadOutcome | undefined> => {
        const dump = await readPathSignature(candidate.dumpPath);
        dumpSignatures.push({ path: candidate.dumpPath, sig: dump.sig });
        if (dump.missing) return undefined;

        try {
          const manifest = await readInstalledExtensionDump(
            candidate.dumpPath,
            candidate.directoryPath,
            locale,
          );
          const registryEntry = registryEntries.get(manifest.id);
          const installedAtUnixMs =
            registryEntry?.installedAtUnixMs ??
            Math.trunc((await stat(candidate.directoryPath)).mtimeMs);

          return {
            extension: {
              id: manifest.id,
              sourceId: manifest.sourceId,
              relativePath: candidate.relativePath,
              manifest,
              directoryPath: candidate.directoryPath,
              manifestPath: candidate.dumpPath,
              installedAtUnixMs,
              enabled: enabledOverrides[manifest.id] ?? true,
              ...(registryEntry?.archiveFileName
                ? { archiveFileName: registryEntry.archiveFileName }
                : {}),
              ...(registryEntry?.contentHash ? { contentHash: registryEntry.contentHash } : {}),
              installSource: installSourceForSourceId(manifest.sourceId),
            },
          };
        } catch (error) {
          const loadError = error instanceof Error ? error.message : String(error);
          const fallbackId = composeExtensionId(candidate.sourceName, candidate.name);
          const registryEntry = registryEntries.get(fallbackId);
          const installedAtUnixMs =
            registryEntry?.installedAtUnixMs ??
            Math.trunc((await stat(candidate.directoryPath)).mtimeMs);

          return {
            errorLog: {
              message: `[extension:${fallbackId}] failed to load installed manifest`,
              error,
            },
            extension: {
              id: fallbackId,
              sourceId: candidate.sourceName,
              relativePath: candidate.relativePath,
              manifest: {
                schemaVersion: 1,
                id: fallbackId,
                sourceId: candidate.sourceName,
                name: candidate.name,
                displayName: candidate.name,
                version: "0.0.0",
                description: loadError,
                supportedHosts: [...SUPPORTED_EXTENSION_HOST_KINDS],
                ...(registryEntry?.secretSlots?.length
                  ? { secretSlots: [...registryEntry.secretSlots] }
                  : {}),
              },
              directoryPath: candidate.directoryPath,
              manifestPath: candidate.dumpPath,
              installedAtUnixMs,
              enabled: false,
              loadError,
              ...(registryEntry?.archiveFileName
                ? { archiveFileName: registryEntry.archiveFileName }
                : {}),
              ...(registryEntry?.contentHash ? { contentHash: registryEntry.contentHash } : {}),
              installSource: installSourceForSourceId(candidate.sourceName),
            },
          };
        }
      },
    );

    const installed: HostInstalledExtension[] = [];
    for (const outcome of loadedOutcomes) {
      if (!outcome) {
        continue;
      }
      if (outcome.errorLog) {
        context.logger?.error(outcome.errorLog.message, outcome.errorLog.error);
      }
      installed.push(outcome.extension);
    }

    installed.sort((left, right) => {
      const byName = left.manifest.displayName.localeCompare(
        right.manifest.displayName,
        locale ?? "en-US",
      );
      if (byName !== 0) {
        return byName;
      }
      return left.id.localeCompare(right.id, "en");
    });

    const frozen = Object.freeze(installed);
    const byId = new Map<string, HostInstalledExtension>(
      frozen.map((item) => [item.id, item] as const),
    );
    extensionIndexByArray.set(frozen, byId);

    if (
      globalInvalidationCounter === scanGlobalGen &&
      getDirectoryGeneration(normalizedDir) === scanDirGen
    ) {
      const cachedAtMs = Date.now();
      extensionManifestIndexCache.set(bucketKey, {
        headerKey,
        extensions: frozen,
        byId,
        dumpSignatures,
        checkedAtMs: cachedAtMs,
        cachedAtMs,
      });
    }
    return frozen;
  })();

  inFlightExtensionScans.set(scanKey, scanPromise);
  try {
    return await scanPromise;
  } finally {
    if (inFlightExtensionScans.get(scanKey) === scanPromise) {
      inFlightExtensionScans.delete(scanKey);
    }
  }
}

export async function requireInstalledExtension(
  context: ExtensionManagementContext,
  id: string,
): Promise<HostInstalledExtension> {
  const normalizedId = id.trim();
  if (!normalizedId) {
    throw new Error("The extension id must not be empty.");
  }

  const installed = await listInstalledExtensions(context);
  const target = findInstalledExtensionById(installed, normalizedId);
  if (!target) {
    throw new Error(`Extension not found: ${normalizedId}`);
  }
  return target;
}

export async function requireEnabledExtension(
  context: ExtensionManagementContext,
  id: string,
): Promise<HostInstalledExtension> {
  const target = await requireInstalledExtension(context, id);
  if (target.loadError) {
    throw new Error(`The extension failed to load: ${target.id} (${target.loadError})`);
  }
  if (!target.enabled) {
    throw new Error(`The extension is disabled: ${target.id}`);
  }
  return target;
}

export async function importExtensionArchive(
  context: ExtensionManagementContext,
  request: ImportExtensionArchiveRequest,
): Promise<HostInstalledExtension> {
  const paths = resolveExtensionPaths(context);
  await ensureExtensionDirectories(paths);

  const archiveBuffer = Buffer.from(request.archiveBase64, "base64");
  if (archiveBuffer.length === 0) {
    throw new Error("The extension ZIP is empty.");
  }

  const extracted = unzipSync(new Uint8Array(archiveBuffer));
  const normalizedExtracted = new Map(
    Object.entries(extracted).map(([entryName, content]) => [
      normalizeArchivePath(entryName),
      content,
    ]),
  );
  // ZIP layout = install directory layout: content plus `.spirit/extension.json`.
  const dumpEntryName = resolveManifestArchivePath(Object.keys(extracted));
  const contentRoot = archiveContentRootForDumpPath(dumpEntryName);
  const dumpRaw = Buffer.from(normalizedExtracted.get(dumpEntryName) ?? []).toString("utf8");
  parseExtensionDumpText(dumpRaw);

  const tempDirectory = await mkdtemp(path.join(os.tmpdir(), TEMP_DIR_PREFIX));
  const stagingDirectory = path.join(tempDirectory, "content");

  try {
    await mkdir(stagingDirectory, { recursive: true });

    for (const [entryName, content] of normalizedExtracted) {
      const relativePath = resolveArchiveRelativePath(entryName, contentRoot);
      if (!relativePath) {
        continue;
      }

      const targetFilePath = path.join(stagingDirectory, ...relativePath.split("/"));
      await mkdir(path.dirname(targetFilePath), { recursive: true });
      await writeFile(targetFilePath, Buffer.from(content));
    }

    // ZIP import is a self-declared side channel: route through the Personal
    // registry (index upsert + install from the Personal source).
    // `await` is required: the finally block deletes the staging directory.
    const { importPreparedDirectoryToPersonal } = await import("./marketplace/import-zip.js");
    return await importPreparedDirectoryToPersonal(context, {
      preparedDirectoryPath: stagingDirectory,
      ...(request.fileName?.trim() ? { fileName: request.fileName.trim() } : {}),
    });
  } finally {
    await rm(tempDirectory, { recursive: true, force: true });
  }
}

export async function installPreparedExtensionDirectory(
  context: ExtensionManagementContext,
  request: InstallPreparedExtensionDirectoryRequest,
): Promise<HostInstalledExtension> {
  return installExtensionDirectory(context, request);
}

export async function createExtensionStage(sourceDirectory: string): Promise<string> {
  await mkdir(sourceDirectory, { recursive: true });
  return mkdtemp(path.join(sourceDirectory, ".stage-"));
}

export async function installExtensionDirectory(
  context: ExtensionManagementContext,
  request: InstallPreparedExtensionDirectoryRequest,
  stagedSourceId?: string,
): Promise<HostInstalledExtension> {
  const preparedDirectoryPath = request.preparedDirectoryPath.trim();
  if (!preparedDirectoryPath) {
    throw new Error("The prepared extension directory must not be empty.");
  }

  const paths = resolveExtensionPaths(context);
  await ensureExtensionDirectories(paths);

  const manifest = await readPreparedExtensionManifestDirectory(preparedDirectoryPath);
  if (stagedSourceId !== undefined && manifest.sourceId !== stagedSourceId) {
    throw new Error("The staged extension does not match the marketplace source.");
  }
  const relativePath = `${manifest.sourceId}/${manifest.name}`;
  const sourceDirectory = path.join(paths.extensionsDir, manifest.sourceId);
  const targetDirectory = path.join(paths.extensionsDir, relativePath);

  // Load registry BEFORE touching disk so a corrupt extensions.json fails loudly
  // instead of being overwritten with a partial map.
  const registryEntries = await loadExtensionRegistry(paths.extensionsIndexFile);
  const replaceExisting = request.replaceExisting === true;
  if (!replaceExisting && (existsSync(targetDirectory) || registryEntries.has(manifest.id))) {
    throw new Error(`The extension already exists; remove it before importing: ${manifest.id}`);
  }
  let previousSecretState: { id: string; secretSlots: string[] } | undefined;
  const existingDumpPath = path.join(targetDirectory, SPIRIT_DIR_NAME, EXTENSION_DUMP_FILE_NAME);
  if (replaceExisting && existsSync(existingDumpPath)) {
    try {
      previousSecretState = await readInstalledExtensionSecretState(existingDumpPath);
    } catch (error) {
      // Allow replaceExisting installs to self-heal a corrupt installed dump while still
      // cleaning up any secret slots recorded in extensions.json.
      context.logger?.error(
        `[extension:${manifest.id}] failed to read previous secret state before replacement`,
        error,
      );
      const recordedSlots = registryEntries.get(manifest.id)?.secretSlots;
      if (recordedSlots?.length) {
        previousSecretState = { id: manifest.id, secretSlots: [...recordedSlots] };
      }
    }
  }

  if (manifest.main) {
    const mainFilePath = path.join(preparedDirectoryPath, ...manifest.main.split("/"));
    if (!existsSync(mainFilePath)) {
      throw new Error(`The extension main file does not exist: ${manifest.main}`);
    }
  }

  if (manifest.icon) {
    const iconFilePath = path.join(preparedDirectoryPath, ...manifest.icon.split("/"));
    if (!existsSync(iconFilePath)) {
      throw new Error(`The extension icon file does not exist: ${manifest.icon}`);
    }
  }

  // Marketplace content already lives in a private stage under the target source.
  // Caller-owned prepared directories must stay intact, even on a failed update.
  const stagingRoot =
    stagedSourceId === undefined ? await createExtensionStage(sourceDirectory) : undefined;
  const stagedDirectory = stagingRoot
    ? path.join(stagingRoot, manifest.name)
    : preparedDirectoryPath;
  const backupDirectory = path.join(
    sourceDirectory,
    `.backup-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  );
  const hadExistingDirectory = replaceExisting && existsSync(targetDirectory);
  let renamedExisting = false;
  let movedIntoPlace = false;
  let updateApplied = false;

  try {
    if (stagingRoot) {
      await cp(preparedDirectoryPath, stagedDirectory, {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
    }

    if (hadExistingDirectory) {
      await rename(targetDirectory, backupDirectory);
      renamedExisting = true;
    }

    await rename(stagedDirectory, targetDirectory);
    movedIntoPlace = true;

    if (previousSecretState) {
      const removedSlots = previousSecretState.secretSlots.filter(
        (key) => !(manifest.secretSlots ?? []).includes(key),
      );
      // Keep the old package restorable until cleanup finishes so a failed
      // keyring operation can be retried from the old manifest.
      await deleteExtensionSecretSlots(context, previousSecretState.id, removedSlots);
    }
    updateApplied = true;
  } catch (error) {
    if (renamedExisting) {
      if (movedIntoPlace) {
        await rm(targetDirectory, { recursive: true, force: true });
      }
      if (existsSync(backupDirectory)) {
        await rename(backupDirectory, targetDirectory);
        renamedExisting = false;
      }
    } else if (!hadExistingDirectory) {
      await rm(targetDirectory, { recursive: true, force: true });
    }
    throw error;
  } finally {
    if (stagingRoot) {
      await rm(stagingRoot, { recursive: true, force: true });
    }
    if (updateApplied && renamedExisting && existsSync(backupDirectory)) {
      await rm(backupDirectory, { recursive: true, force: true });
    }
  }

  const previousInstalledAtUnixMs = registryEntries.get(manifest.id)?.installedAtUnixMs ?? 0;
  const installedAtUnixMs = Math.max(Date.now(), previousInstalledAtUnixMs + 1);
  const contentHash = request.contentHash?.trim() || undefined;
  try {
    await updateExtensionRegistry(paths.extensionsIndexFile, (entries) => {
      entries.set(manifest.id, {
        id: manifest.id,
        relativePath,
        installedAtUnixMs,
        ...(request.fileName?.trim() ? { archiveFileName: request.fileName.trim() } : {}),
        ...(contentHash ? { contentHash } : {}),
        ...(manifest.secretSlots?.length ? { secretSlots: [...manifest.secretSlots] } : {}),
      });
    });
  } finally {
    // Invalidate even if registry update fails after the extension directory was replaced on disk.
    invalidateExtensionManifestCache(paths.extensionsDir);
  }

  const toggleState = await loadToggleState(paths.extensionsStateFile);
  if (manifest.sourceId === BUILT_IN_MARKETPLACE_SOURCE_ID) {
    await clearBuiltInExtensionRemoved(context.spiritDataDir, manifest.id);
  }
  return {
    id: manifest.id,
    sourceId: manifest.sourceId,
    relativePath,
    manifest,
    directoryPath: targetDirectory,
    manifestPath: path.join(targetDirectory, SPIRIT_DIR_NAME, EXTENSION_DUMP_FILE_NAME),
    installedAtUnixMs,
    enabled: toggleState.enabledOverrides?.[manifest.id] ?? true,
    ...(request.fileName?.trim() ? { archiveFileName: request.fileName.trim() } : {}),
    ...(contentHash ? { contentHash } : {}),
    installSource: installSourceForSourceId(manifest.sourceId),
  };
}

export async function removeInstalledExtension(
  context: ExtensionManagementContext,
  id: string,
): Promise<void> {
  const normalizedId = id.trim();
  if (!normalizedId) {
    throw new Error("The extension id must not be empty.");
  }

  const paths = resolveExtensionPaths(context);
  await ensureExtensionDirectories(paths);
  const installed = await listInstalledExtensions(context);
  const target = findInstalledExtensionById(installed, normalizedId);
  if (!target) {
    throw new Error(`Extension not found: ${normalizedId}`);
  }

  const secretSlots = new Set(target.manifest.secretSlots ?? []);
  if (target.loadError && existsSync(target.manifestPath)) {
    try {
      const recovered = await readInstalledExtensionSecretState(target.manifestPath);
      for (const slot of recovered.secretSlots) {
        secretSlots.add(slot);
      }
    } catch {
      // Registry-recorded secretSlots (carried on the fallback manifest) still cover unparseable dumps.
    }
  }
  await deleteExtensionSecretSlots(context, target.id, [...secretSlots]);
  let mutatedDisk = false;
  try {
    mutatedDisk = true;
    await rm(target.directoryPath, { recursive: true, force: true });
    await updateExtensionRegistry(paths.extensionsIndexFile, (entries) => {
      entries.delete(normalizedId);
    });

    const toggleState = await loadToggleState(paths.extensionsStateFile);
    if (toggleState.enabledOverrides?.[normalizedId] !== undefined) {
      const enabledOverrides = { ...toggleState.enabledOverrides };
      delete enabledOverrides[normalizedId];
      await saveToggleState(paths.extensionsStateFile, { enabledOverrides });
    }

    if (target.sourceId === BUILT_IN_MARKETPLACE_SOURCE_ID) {
      await noteBuiltInExtensionRemoved(context.spiritDataDir, normalizedId);
    }

    // Personal entries are a ZIP-import byproduct whose lifecycle is bound to
    // the install state: uninstalling deletes the registry record along with its
    // content copy.
    if (target.sourceId === PERSONAL_MARKETPLACE_SOURCE_ID) {
      await removePersonalRegistryEntry(context.spiritDataDir, target.manifest.name);
    }
  } finally {
    if (mutatedDisk) {
      invalidateExtensionManifestCache(paths.extensionsDir);
    }
  }
}

export async function setExtensionEnabled(
  context: ExtensionManagementContext,
  id: string,
  enabled: boolean,
): Promise<void> {
  const normalizedId = id.trim();
  if (!normalizedId) {
    throw new Error("The extension id must not be empty.");
  }

  const paths = resolveExtensionPaths(context);
  await ensureExtensionDirectories(paths);
  const installed = await listInstalledExtensions(context);
  const target = findInstalledExtensionById(installed, normalizedId);
  if (!target) {
    throw new Error(`Extension not found: ${normalizedId}`);
  }
  if (enabled && target.loadError) {
    throw new Error(`Cannot enable extension ${normalizedId}: ${target.loadError}`);
  }

  const state = await loadToggleState(paths.extensionsStateFile);
  const enabledOverrides = { ...state.enabledOverrides };
  if (enabled) {
    delete enabledOverrides[normalizedId];
  } else {
    enabledOverrides[normalizedId] = false;
  }
  await saveToggleState(paths.extensionsStateFile, { enabledOverrides });
  invalidateExtensionManifestCache(paths.extensionsDir);
}

function resolveManifestArchivePath(entryNames: readonly string[]): string {
  const dumpSuffix = `${SPIRIT_DIR_NAME}/${EXTENSION_DUMP_FILE_NAME}`;
  const candidates = entryNames.filter((entryName) => {
    const normalized = normalizeArchivePath(entryName);
    return normalized.endsWith(`/${dumpSuffix}`) || normalized === dumpSuffix;
  });

  if (candidates.length === 0) {
    throw new Error(`The extension ZIP is missing ${SPIRIT_DIR_NAME}/${EXTENSION_DUMP_FILE_NAME}.`);
  }

  if (candidates.length > 1) {
    throw new Error(
      `The extension ZIP contains multiple ${SPIRIT_DIR_NAME}/${EXTENSION_DUMP_FILE_NAME}.`,
    );
  }

  const dumpPath = candidates[0];
  if (!dumpPath) {
    throw new Error(`The extension ZIP is missing ${SPIRIT_DIR_NAME}/${EXTENSION_DUMP_FILE_NAME}.`);
  }

  return normalizeArchivePath(dumpPath);
}

/**
 * Content root of a ZIP dump entry: the dump lives at
 * `<contentRoot>/.spirit/extension.json`, so the root is two levels up.
 */
function archiveContentRootForDumpPath(dumpEntryName: string): string {
  const normalized = normalizeArchivePath(dumpEntryName);
  const suffix = `${SPIRIT_DIR_NAME}/${EXTENSION_DUMP_FILE_NAME}`;
  if (normalized === suffix) {
    return "";
  }
  return normalized.slice(0, normalized.length - suffix.length - 1);
}

function resolveArchiveRelativePath(entryName: string, contentRoot: string): string | undefined {
  const normalizedEntryName = normalizeArchivePath(entryName);
  if (contentRoot && !normalizedEntryName.startsWith(`${contentRoot}/`)) {
    return undefined;
  }

  const relativePath = contentRoot
    ? normalizedEntryName.slice(contentRoot.length + 1)
    : normalizedEntryName;

  if (!relativePath || relativePath.endsWith("/")) {
    return undefined;
  }

  assertSafeRelativePath(relativePath, "archive entry");
  return relativePath;
}
