import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  MARKETPLACE_INDEX_FILE_NAME,
  MARKETPLACE_SPIRIT_DIR_NAME,
  parseMarketplaceIndexText,
  type MarketplaceExtensionEntry,
  type MarketplaceIndex,
} from "@spiritagent/extension-toolkit";

import {
  buildHostExtensionManifestFromDump,
  composeExtensionId,
  listInstalledExtensions,
  type HostExtensionManager,
  type HostInstalledExtension,
  type HostMarketplaceCatalogItem,
} from "../extensions.js";
import {
  buildExtensionDumpFromEntry,
  installMarketplaceExtensionEntry,
} from "../marketplace/install.js";
import {
  BUILT_IN_MARKETPLACE_SOURCE_ID,
  type MarketplaceRegistryRoot,
  type MarketplaceSourceRecord,
} from "../marketplace/types.js";
import { resolveExtensionPaths, type ExtensionHostKind } from "../storage.js";
import { loadBuiltInState } from "./state.js";

/**
 * The built-in registry root shipped inside the extensions package:
 * `dist/resources/built-in/<workspaceDataFolderName>/marketplace.json`
 * + `dist/resources/built-in/extensions/<name>/`.
 * Same format as any remote registry; only the artifact backend differs
 * (local copy of prebuilt content).
 */
export function resolveBuiltInRegistryRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, "../../dist/resources/built-in");
}

export function builtInMarketplaceSourceRecord(
  index?: MarketplaceIndex,
  registryRoot?: string,
): MarketplaceSourceRecord {
  return {
    id: BUILT_IN_MARKETPLACE_SOURCE_ID,
    name: index?.name ?? BUILT_IN_MARKETPLACE_SOURCE_ID,
    displayName: index?.displayName ?? "Built-in",
    kind: "local",
    locator: registryRoot ?? resolveBuiltInRegistryRoot(),
    addedAtUnixMs: 0,
  };
}

const builtInIndexCache = new Map<string, { raw: string; index: MarketplaceIndex }>();

export async function readBuiltInMarketplaceIndex(
  registryRoot?: string,
): Promise<MarketplaceIndex> {
  const indexPath = path.join(
    registryRoot ?? resolveBuiltInRegistryRoot(),
    MARKETPLACE_SPIRIT_DIR_NAME,
    MARKETPLACE_INDEX_FILE_NAME,
  );
  const raw = await readFile(indexPath, "utf8");
  const cached = builtInIndexCache.get(indexPath);
  if (cached && cached.raw === raw) {
    return cached.index;
  }
  const index = parseMarketplaceIndexText(raw);
  builtInIndexCache.set(indexPath, { raw, index });
  return index;
}

function builtInRegistryRoot(registryRoot?: string): MarketplaceRegistryRoot {
  return { kind: "path", path: registryRoot ?? resolveBuiltInRegistryRoot() };
}

/** Registry-root-relative content directory of a built-in entry (local source). */
function builtInEntryContentDir(entry: MarketplaceExtensionEntry, registryRoot?: string): string {
  const relative = typeof entry.source === "string" ? entry.source : `extensions/${entry.name}`;
  return path.join(registryRoot ?? resolveBuiltInRegistryRoot(), ...relative.split("/"));
}

export interface EnsureBuiltInExtensionsRequest {
  spiritDataDir: string;
  hostKind?: ExtensionHostKind;
  manager: Pick<HostExtensionManager, "list">;
  /** Test-only override for the built-in registry root. */
  registryRoot?: string;
}

export interface ListMarketplaceCatalogRequest {
  spiritDataDir: string;
  hostKind?: ExtensionHostKind;
  locale?: string;
  /** Test-only override for the built-in registry root. */
  registryRoot?: string;
}

export interface InstallBuiltInExtensionRequest {
  spiritDataDir: string;
  hostKind?: ExtensionHostKind;
  extensionId: string;
  /** Test-only override for the built-in registry root. */
  registryRoot?: string;
}

/**
 * Serialization for built-in ensures, at two scopes:
 * - In-process (promise queue): Desktop pump ticks and IPC commands that
 *   bypass runSerialized both ensure, and interleaved recopy renames fail
 *   with ENOENT/ENOTEMPTY (observed: three overlapping ensures in one Desktop
 *   main process). The queue also lets each ensure re-list installed state,
 *   so two racing ensures over a not-yet-installed entry take fresh-install
 *   then skip/recopy, rather than the second one failing on "already exists".
 * - Cross-process (mkdir lock): all hosts share `<dataDir>/extensions/` and
 *   both seed at startup. mkdir is atomic across processes; the pid file lets
 *   a waiter break the lock when the holder crashed mid-ensure. On timeout the
 *   ensure proceeds anyway: the recopy is idempotent and a wedged lock must
 *   not block host startup.
 */
let ensureBuiltInQueue: Promise<unknown> = Promise.resolve();

function withBuiltInEnsureLock<T>(spiritDataDir: string, action: () => Promise<T>): Promise<T> {
  const run = ensureBuiltInQueue.then(async () => {
    const release = await acquireBuiltInEnsureLock(builtInEnsureLockDir(spiritDataDir));
    try {
      return await action();
    } finally {
      await release();
    }
  });
  ensureBuiltInQueue = run.catch(() => undefined);
  return run;
}

export async function ensureBuiltInExtensions(
  request: EnsureBuiltInExtensionsRequest,
): Promise<readonly HostInstalledExtension[]> {
  return withBuiltInEnsureLock(request.spiritDataDir, () => ensureBuiltInExtensionsInner(request));
}

const BUILT_IN_ENSURE_LOCK_RETRY_MS = 25;
const BUILT_IN_ENSURE_LOCK_TIMEOUT_MS = 10_000;

function builtInEnsureLockDir(spiritDataDir: string): string {
  // Outside extensions/: a lock dir inside the install tree would be scanned
  // as a source directory when listing installed extensions.
  return path.join(spiritDataDir, ".locks", "built-in-ensure");
}

async function acquireBuiltInEnsureLock(lockDir: string): Promise<() => Promise<void>> {
  await mkdir(path.dirname(lockDir), { recursive: true });
  const deadline = Date.now() + BUILT_IN_ENSURE_LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      // Non-recursive mkdir is the atomic acquire: it throws EEXIST while held.
      await mkdir(lockDir);
      await writeFile(path.join(lockDir, "pid"), String(process.pid), "utf8");
      return async () => {
        await rm(lockDir, { recursive: true, force: true });
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") {
        throw error;
      }
      const holderPid = await readBuiltInEnsureLockHolder(lockDir);
      if (holderPid !== undefined && !isProcessAlive(holderPid)) {
        // The holder crashed between acquire and release; break the stale lock.
        await rm(lockDir, { recursive: true, force: true });
        continue;
      }
      if (Date.now() >= deadline) {
        return async () => {};
      }
      await new Promise((resolve) => setTimeout(resolve, BUILT_IN_ENSURE_LOCK_RETRY_MS));
    }
  }
}

async function readBuiltInEnsureLockHolder(lockDir: string): Promise<number | undefined> {
  try {
    const raw = await readFile(path.join(lockDir, "pid"), "utf8");
    const pid = Number.parseInt(raw.trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    // The holder creates the lock dir first and writes the pid file after; a
    // missing pid file means the holder is mid-acquire, not stale.
    return undefined;
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: alive but owned by another user; ESRCH: gone.
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

const BUILT_IN_SHARED_DIR_NAME = ".shared";
const BUILT_IN_SHARED_HASH_FILE = ".content-hash";
const WINDOWS_TRANSIENT_RENAME_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

async function renameWithWindowsRetry(from: string, to: string): Promise<void> {
  const maxAttempts = process.platform === "win32" ? 5 : 1;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (attempt >= maxAttempts || !code || !WINDOWS_TRANSIENT_RENAME_CODES.has(code)) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, attempt * 25));
    }
  }
}

async function readTrimmedFileIfExists(filePath: string): Promise<string | undefined> {
  try {
    return (await readFile(filePath, "utf8")).trim() || undefined;
  } catch {
    return undefined;
  }
}

/**
 * Sync the deduplicated built-in shared runtime (`extensions/.shared/`) into
 * `<spiritDataDir>/extensions/built-in/.shared/` when its `.content-hash` changed.
 * Callers must hold `withBuiltInEnsureLock(spiritDataDir)` so concurrent ensures
 * and installs never race over the shared runtime directory.
 */
async function syncBuiltInSharedRuntimeInner(
  spiritDataDir: string,
  registryRoot?: string,
): Promise<void> {
  const root = registryRoot ?? resolveBuiltInRegistryRoot();
  const sourceSharedDir = path.join(root, "extensions", BUILT_IN_SHARED_DIR_NAME);
  if (!existsSync(sourceSharedDir)) {
    return;
  }
  const paths = resolveExtensionPaths({ spiritDataDir });
  const builtInDestDir = path.join(paths.extensionsDir, BUILT_IN_MARKETPLACE_SOURCE_ID);
  const targetSharedDir = path.join(builtInDestDir, BUILT_IN_SHARED_DIR_NAME);
  const sourceHash = await readTrimmedFileIfExists(
    path.join(sourceSharedDir, BUILT_IN_SHARED_HASH_FILE),
  );
  if (sourceHash) {
    const installedHash = await readTrimmedFileIfExists(
      path.join(targetSharedDir, BUILT_IN_SHARED_HASH_FILE),
    );
    if (installedHash === sourceHash) {
      return;
    }
  }
  await mkdir(builtInDestDir, { recursive: true });
  const stagingRoot = await mkdtemp(path.join(builtInDestDir, ".shared-staging-"));
  const stagedSharedDir = path.join(stagingRoot, BUILT_IN_SHARED_DIR_NAME);
  const backupDir = path.join(
    builtInDestDir,
    `.shared-backup-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
  );
  const hadExisting = existsSync(targetSharedDir);
  let renamedExisting = false;
  let movedIntoPlace = false;
  let swapApplied = false;

  try {
    await cp(sourceSharedDir, stagedSharedDir, { recursive: true });
    if (hadExisting) {
      await renameWithWindowsRetry(targetSharedDir, backupDir);
      renamedExisting = true;
    }
    await renameWithWindowsRetry(stagedSharedDir, targetSharedDir);
    movedIntoPlace = true;
    swapApplied = true;
  } catch (error) {
    if (renamedExisting) {
      if (movedIntoPlace) {
        await rm(targetSharedDir, { recursive: true, force: true });
      }
      if (existsSync(backupDir)) {
        await renameWithWindowsRetry(backupDir, targetSharedDir);
        renamedExisting = false;
      }
    } else if (!hadExisting) {
      await rm(targetSharedDir, { recursive: true, force: true });
    }
    throw error;
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
    if (swapApplied && renamedExisting && existsSync(backupDir)) {
      await rm(backupDir, { recursive: true, force: true });
    }
  }
}

/** Deterministic SHA-256 fingerprint over bundled directory files + entry metadata/icon. */
export async function computeBuiltInEntryContentHash(
  entry: MarketplaceExtensionEntry,
  registryRoot?: string,
): Promise<string> {
  const root = registryRoot ?? resolveBuiltInRegistryRoot();
  const contentDir = builtInEntryContentDir(entry, root);
  const { contentHash: _ignoredContentHash, ...entryWithoutHash } = entry;
  const hash = createHash("sha256");
  hash.update("entry\0");
  hash.update(JSON.stringify(entryWithoutHash));
  hash.update("\0");
  if (entry.icon) {
    const iconPath = path.join(root, ...entry.icon.split("/"));
    if (existsSync(iconPath)) {
      hash.update("icon\0");
      hash.update(await readFile(iconPath));
      hash.update("\0");
    }
  }
  const files = await collectRelativeFilePaths(contentDir);
  for (const relativePath of files) {
    hash.update("file\0");
    hash.update(relativePath);
    hash.update("\0");
    hash.update(await readFile(path.join(contentDir, ...relativePath.split("/"))));
    hash.update("\0");
  }
  return hash.digest("hex");
}

/**
 * Use the build-time precomputed `entry.contentHash` when present to avoid reading
 * and hashing all built-in extension files from disk on startup; fall back to live
 * directory hashing for registries without precomputed hashes.
 */
async function resolveBuiltInEntryContentHash(
  entry: MarketplaceExtensionEntry,
  registryRoot?: string,
): Promise<string> {
  if (entry.contentHash && entry.contentHash.trim().length > 0) {
    return entry.contentHash.trim();
  }
  return computeBuiltInEntryContentHash(entry, registryRoot);
}

async function collectRelativeFilePaths(rootDir: string, prefix = ""): Promise<string[]> {
  if (!existsSync(rootDir)) {
    return [];
  }
  const dirPath = prefix ? path.join(rootDir, ...prefix.split("/")) : rootDir;
  const entries = await readdir(dirPath, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name, "en"));
  const files: string[] = [];
  for (const entry of entries) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      files.push(...(await collectRelativeFilePaths(rootDir, relative)));
    } else if (entry.isFile()) {
      files.push(relative);
    }
  }
  return files;
}

/**
 * Install every `defaultInstalled` entry of the built-in registry, and
 * refresh already-installed built-ins only when version or contentHash
 * changed so unchanged ESM modules keep their `installedAtUnixMs` and avoid
 * unnecessary dispose/re-import cycles. Removal tombstones are honored for
 * seeding.
 */
async function ensureBuiltInExtensionsInner(
  request: EnsureBuiltInExtensionsRequest,
): Promise<readonly HostInstalledExtension[]> {
  const { spiritDataDir } = request;
  const state = await loadBuiltInState(spiritDataDir);
  const removed = new Set(state.removedExtensionIds.map((id) => id.toLowerCase()));
  const installed = await request.manager.list();
  const installedById = new Map(installed.map((item) => [item.id, item]));
  const installedDirectoryNames = await listInstalledBuiltInDirectoryNames(spiritDataDir);

  const index = await readBuiltInMarketplaceIndex(request.registryRoot);
  await syncBuiltInSharedRuntimeInner(spiritDataDir, request.registryRoot);
  const source = builtInMarketplaceSourceRecord(index, request.registryRoot);
  const registryRoot = builtInRegistryRoot(request.registryRoot);
  const seeded: HostInstalledExtension[] = [];

  for (const entry of index.extensions) {
    const id = composeExtensionId(source.id, entry.name);
    const installedItem = installedById.get(id);
    if (installedItem || installedDirectoryNames.has(entry.name)) {
      const contentHash = await resolveBuiltInEntryContentHash(entry, request.registryRoot);
      if (
        installedItem &&
        installedItem.manifest.version === entry.version &&
        installedItem.contentHash === contentHash
      ) {
        continue;
      }
      seeded.push(
        await installMarketplaceExtensionEntry(
          { spiritDataDir, ...(request.hostKind ? { hostKind: request.hostKind } : {}) },
          { source, registryRoot, entry, replaceExisting: true, contentHash },
        ),
      );
      continue;
    }
    if (entry.defaultInstalled === false || removed.has(id.toLowerCase())) {
      continue;
    }
    const contentHash = await resolveBuiltInEntryContentHash(entry, request.registryRoot);
    seeded.push(
      await installMarketplaceExtensionEntry(
        { spiritDataDir, ...(request.hostKind ? { hostKind: request.hostKind } : {}) },
        { source, registryRoot, entry, contentHash },
      ),
    );
  }

  return seeded;
}

async function listInstalledBuiltInDirectoryNames(spiritDataDir: string): Promise<Set<string>> {
  const paths = resolveExtensionPaths({ spiritDataDir });
  try {
    const entries = await readdir(path.join(paths.extensionsDir, BUILT_IN_MARKETPLACE_SOURCE_ID), {
      withFileTypes: true,
    });
    return new Set(
      entries
        .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
        .map((entry) => entry.name),
    );
  } catch {
    return new Set();
  }
}

export async function listMarketplaceCatalog(
  request: ListMarketplaceCatalogRequest,
): Promise<readonly HostMarketplaceCatalogItem[]> {
  const { spiritDataDir } = request;
  const installed = await listInstalledExtensions({
    spiritDataDir,
    ...(request.hostKind ? { hostKind: request.hostKind } : {}),
    ...(request.locale ? { locale: request.locale } : {}),
  });
  const installedById = new Map(installed.map((item) => [item.id, item]));
  const catalog: HostMarketplaceCatalogItem[] = [];
  const seen = new Set<string>();

  const index = await readBuiltInMarketplaceIndex(request.registryRoot);
  const source = builtInMarketplaceSourceRecord(index, request.registryRoot);

  for (const entry of index.extensions) {
    const id = composeExtensionId(source.id, entry.name);
    const installedItem = installedById.get(id);
    if (installedItem) {
      catalog.push({ ...installedItem, installed: true });
    } else {
      const contentDir = builtInEntryContentDir(entry, request.registryRoot);
      catalog.push({
        id,
        sourceId: source.id,
        relativePath: `${source.id}/${entry.name}`,
        manifest: await buildHostExtensionManifestFromDump(
          buildExtensionDumpFromEntry(entry, source.id),
          contentDir,
          { locale: request.locale },
        ),
        directoryPath: contentDir,
        manifestPath: path.join(contentDir, MARKETPLACE_SPIRIT_DIR_NAME, "extension.json"),
        installedAtUnixMs: 0,
        enabled: false,
        installSource: "built-in",
        installed: false,
      });
    }
    seen.add(id);
  }

  // Installed extensions from any other source still surface in the catalog.
  for (const item of installed) {
    if (seen.has(item.id)) {
      continue;
    }
    catalog.push({ ...item, installed: true });
  }

  return catalog.sort((left, right) =>
    left.manifest.displayName.localeCompare(right.manifest.displayName, request.locale ?? "en-US"),
  );
}

export async function installBuiltInExtension(
  request: InstallBuiltInExtensionRequest,
): Promise<HostInstalledExtension> {
  const extensionId = request.extensionId.trim();
  if (!extensionId) {
    throw new Error("The extension id must not be empty.");
  }

  const index = await readBuiltInMarketplaceIndex(request.registryRoot);
  const source = builtInMarketplaceSourceRecord(index, request.registryRoot);
  const entry = index.extensions.find(
    (candidate) =>
      composeExtensionId(source.id, candidate.name) === extensionId ||
      candidate.name === extensionId,
  );
  if (!entry) {
    throw new Error(`Unknown built-in extension: ${extensionId}`);
  }

  await withBuiltInEnsureLock(request.spiritDataDir, () =>
    syncBuiltInSharedRuntimeInner(request.spiritDataDir, request.registryRoot),
  );
  const contentHash = await resolveBuiltInEntryContentHash(entry, request.registryRoot);
  return installMarketplaceExtensionEntry(
    {
      spiritDataDir: request.spiritDataDir,
      ...(request.hostKind ? { hostKind: request.hostKind } : {}),
    },
    { source, registryRoot: builtInRegistryRoot(request.registryRoot), entry, contentHash },
  );
}
