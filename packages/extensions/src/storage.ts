import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  unwatchFile,
  watch,
  watchFile,
  type FSWatcher,
} from "node:fs";
import { mkdir, open, readFile, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { writeFileAtomic, writeJsonAtomic } from "@spiritagent/config/atomic-file";
import {
  deleteKeyringPassword,
  getCachedKeyringPassword,
  getKeyringPassword,
  invalidateKeyringPasswordCache,
  setKeyringPassword,
} from "@spiritagent/config/keyring-secret";
import { loadToggleState, saveToggleState } from "@spiritagent/config/toggle-state";
import { EXTENSION_HOST_KINDS, type ExtensionHostKind } from "@spiritagent/extension-toolkit";

export { loadToggleState, saveToggleState };

export const EXTENSIONS_DIR_NAME = "extensions";
export const EXTENSIONS_INDEX_FILE_NAME = "extensions.json";
export const EXTENSIONS_STATE_FILE_NAME = "extensions-state.json";
export const EXTENSION_STATE_DIR_NAME = "extension-state";
export const SUPPORTED_EXTENSION_HOST_KINDS = EXTENSION_HOST_KINDS;

export type { ExtensionHostKind };
export type ExtensionSettingValue = string | number | boolean | null;

export interface ExtensionStateStore {
  loadSettings(extensionId: string): Promise<Record<string, ExtensionSettingValue>>;
  saveSettings(extensionId: string, values: Record<string, ExtensionSettingValue>): Promise<void>;
  loadSecret?(extensionId: string, key: string): Promise<string | undefined>;
  /**
   * Authoritative secret read bypassing any short-TTL in-process read cache. Used by
   * transactional read-modify-write wrappers (`createAtomicExtensionStateStore`) under a lock.
   */
  loadSecretAuthoritative?(extensionId: string, key: string): Promise<string | undefined>;
  saveSecret?(extensionId: string, key: string, value: string): Promise<void>;
  deleteSecret?(extensionId: string, key: string): Promise<void>;
  updateSecret?(
    extensionId: string,
    key: string,
    updater: (current: string | undefined) => string | undefined | Promise<string | undefined>,
  ): Promise<string | undefined>;
  hasSecret?(extensionId: string, key: string): Promise<boolean>;
  dispose?(): void;
}

const KEYRING_SERVICE = "Spirit";

function extensionSecretAccount(extensionId: string, key: string): string {
  return `extension::${extensionId}::secret::${key}`;
}

export interface ExtensionManagementContext {
  spiritDataDir: string;
  stateStore?: ExtensionStateStore;
  /** Current UI locale; a callback keeps long-lived managers reactive to language changes. */
  locale?: string | (() => string);
  /** Optional diagnostic logger for corrupt installed manifests and lifecycle errors. */
  logger?: Pick<Console, "error" | "log">;
}

export interface ExtensionPaths {
  extensionsDir: string;
  extensionsIndexFile: string;
  extensionsStateFile: string;
  extensionStateDir: string;
}

export function resolveExtensionPaths(
  context: Pick<ExtensionManagementContext, "spiritDataDir">,
): ExtensionPaths {
  const root = path.join(context.spiritDataDir, EXTENSIONS_DIR_NAME);
  return {
    extensionsDir: root,
    extensionsIndexFile: path.join(root, EXTENSIONS_INDEX_FILE_NAME),
    extensionsStateFile: path.join(root, EXTENSIONS_STATE_FILE_NAME),
    extensionStateDir: path.join(root, EXTENSION_STATE_DIR_NAME),
  };
}

export function createFileExtensionStateStore(
  context: ExtensionManagementContext,
): ExtensionStateStore {
  const paths = resolveExtensionPaths(context);
  return {
    async loadSettings(extensionId) {
      const filePath = extensionSettingsFilePath(paths, extensionId);
      if (!existsSync(filePath)) {
        return {};
      }
      try {
        const raw = await readFile(filePath, "utf8");
        const parsed = JSON.parse(raw) as Record<string, ExtensionSettingValue>;
        return isExtensionSettingsRecord(parsed) ? parsed : {};
      } catch {
        return {};
      }
    },
    async saveSettings(extensionId, values) {
      await writeJsonAtomic(extensionSettingsFilePath(paths, extensionId), values);
    },
  };
}

export function createKeyringExtensionStateStore(
  context: ExtensionManagementContext,
  onSecretsChanged?: (extensionId: string) => void,
): ExtensionStateStore {
  const fileStore = createFileExtensionStateStore(context);
  const useCachedReads = onSecretsChanged !== undefined;
  const revisions = createExtensionSecretRevisionChannel(
    context,
    onSecretsChanged
      ? (extensionId) => {
          invalidateKeyringPasswordCache(KEYRING_SERVICE);
          onSecretsChanged(extensionId);
        }
      : undefined,
  );
  const readSecret = (extensionId: string, key: string): string | undefined => {
    const account = extensionSecretAccount(extensionId, key);
    return useCachedReads
      ? getCachedKeyringPassword(KEYRING_SERVICE, account)
      : getKeyringPassword(KEYRING_SERVICE, account);
  };
  return {
    loadSettings: (extensionId) => fileStore.loadSettings(extensionId),
    saveSettings: (extensionId, values) => fileStore.saveSettings(extensionId, values),
    async loadSecret(extensionId, key) {
      return readSecret(extensionId, key);
    },
    async loadSecretAuthoritative(extensionId, key) {
      return getKeyringPassword(KEYRING_SERVICE, extensionSecretAccount(extensionId, key));
    },
    async saveSecret(extensionId, key, value) {
      setKeyringPassword(KEYRING_SERVICE, extensionSecretAccount(extensionId, key), value);
      onSecretsChanged?.(extensionId);
      await revisions.publish(extensionId);
    },
    async deleteSecret(extensionId, key) {
      deleteKeyringPassword(KEYRING_SERVICE, extensionSecretAccount(extensionId, key));
      onSecretsChanged?.(extensionId);
      await revisions.publish(extensionId);
    },
    async hasSecret(extensionId, key) {
      const value = readSecret(extensionId, key);
      return value !== undefined && value.length > 0;
    },
    dispose() {
      revisions.dispose();
    },
  };
}

const SECRET_REVISION_FILE_SUFFIX = ".secrets-revision.json";
const SECRET_REVISION_FALLBACK_POLL_INTERVAL_MS = 2_000;

export interface ExtensionSecretRevisionChannelOptions {
  /** Test hook to override OS-native directory watching (e.g. to verify fallback polling). */
  watchDirectory?: typeof watch;
  fallbackPollIntervalMs?: number;
}

export function createExtensionSecretRevisionChannel(
  context: ExtensionManagementContext,
  onSecretsChanged?: (extensionId: string) => void,
  options: ExtensionSecretRevisionChannelOptions = {},
) {
  const directory = resolveExtensionPaths(context).extensionStateDir;
  const origin = randomUUID();
  const latestRevisions = new Map<string, string>();
  let disposed = false;
  let watcher: FSWatcher | undefined;
  let stopFallbackPoll: (() => void) | undefined;
  let startupSyncTimer: ReturnType<typeof setTimeout> | undefined;

  if (onSecretsChanged) {
    mkdirSync(directory, { recursive: true });
    // Seed pre-existing revision files so startup catch-up only notifies for writes
    // that arrive after this channel is created.
    try {
      for (const name of readdirSync(directory)) {
        if (!name.endsWith(SECRET_REVISION_FILE_SUFFIX)) {
          continue;
        }
        const revisionPath = path.join(directory, name);
        try {
          const revision = JSON.parse(readFileSync(revisionPath, "utf8")) as {
            revision?: unknown;
          };
          if (typeof revision.revision === "string") {
            latestRevisions.set(revisionPath, revision.revision);
          }
        } catch {
          // Ignore partially written or unreadable pre-existing revision files.
        }
      }
    } catch {
      // Directory may have been removed concurrently.
    }
    const directoryBaseName = path.basename(directory);
    let scanningAll = false;
    let rescanAllRequested = false;
    const inFlightFiles = new Set<string>();
    const pendingFiles = new Set<string>();

    const readRevisionFile = async (fileName: string): Promise<void> => {
      if (disposed || !fileName.endsWith(SECRET_REVISION_FILE_SUFFIX)) {
        return;
      }
      const baseName = path.basename(fileName);
      if (inFlightFiles.has(baseName)) {
        pendingFiles.add(baseName);
        return;
      }
      inFlightFiles.add(baseName);
      try {
        for (;;) {
          if (disposed) {
            return;
          }
          pendingFiles.delete(baseName);
          const revisionPath = path.join(directory, baseName);
          try {
            const revision = JSON.parse(await readFile(revisionPath, "utf8")) as {
              origin: string;
              revision: string;
              extensionId: string;
            };
            if (disposed) {
              return;
            }
            if (
              revision.origin !== origin &&
              latestRevisions.get(revisionPath) !== revision.revision
            ) {
              latestRevisions.set(revisionPath, revision.revision);
              onSecretsChanged(revision.extensionId);
            }
          } catch {
            // A peer may replace or remove the revision file before this notification is read.
          }
          if (!pendingFiles.has(baseName) || disposed) {
            return;
          }
        }
      } finally {
        inFlightFiles.delete(baseName);
      }
    };

    const scanAll = async (): Promise<void> => {
      if (disposed) {
        return;
      }
      if (scanningAll) {
        rescanAllRequested = true;
        return;
      }
      scanningAll = true;
      try {
        for (;;) {
          if (disposed) {
            return;
          }
          rescanAllRequested = false;
          try {
            const names = await readdir(directory);
            const revisionFiles = names.filter((name) =>
              name.endsWith(SECRET_REVISION_FILE_SUFFIX),
            );
            await Promise.all(revisionFiles.map((name) => readRevisionFile(name)));
          } catch {
            // The data directory may be removed while the host is shutting down.
          }
          if (!rescanAllRequested || disposed) {
            return;
          }
        }
      } finally {
        scanningAll = false;
      }
    };

    const startFallbackPoll = () => {
      if (disposed || stopFallbackPoll) {
        return;
      }
      const interval = options.fallbackPollIntervalMs ?? SECRET_REVISION_FALLBACK_POLL_INTERVAL_MS;
      const pollListener = () => {
        if (!disposed) {
          void scanAll();
        }
      };
      watchFile(directory, { persistent: false, interval }, pollListener);
      stopFallbackPoll = () => {
        unwatchFile(directory, pollListener);
      };
      // Catch up immediately for writes that landed while transitioning into fallback polling.
      void scanAll();
    };

    const watchDirectory = options.watchDirectory ?? watch;
    try {
      watcher = watchDirectory(directory, { persistent: false }, (_eventType, filename) => {
        if (disposed) {
          return;
        }
        const resolvedName = typeof filename === "string" ? filename : undefined;
        if (resolvedName && resolvedName.length > 0) {
          if (resolvedName.endsWith(SECRET_REVISION_FILE_SUFFIX)) {
            void readRevisionFile(resolvedName);
            return;
          }
          const atomicTmpMarker = `${SECRET_REVISION_FILE_SUFFIX}.`;
          const markerIdx = resolvedName.indexOf(atomicTmpMarker);
          if (markerIdx !== -1) {
            void readRevisionFile(
              resolvedName.slice(0, markerIdx + SECRET_REVISION_FILE_SUFFIX.length),
            );
            return;
          }
          if (resolvedName === directoryBaseName) {
            void scanAll();
          }
          return;
        }
        void scanAll();
      });
      watcher.on("error", () => {
        const current = watcher;
        watcher = undefined;
        try {
          current?.close();
        } catch {
          // Ignore errors when closing a failed watcher.
        }
        if (!disposed && existsSync(directory)) {
          startFallbackPoll();
        }
      });
      // One-shot startup catch-up covers writes landing during macOS FSEvents async stream attach.
      startupSyncTimer = setTimeout(() => {
        startupSyncTimer = undefined;
        if (!disposed) {
          void scanAll();
        }
      }, 50);
      startupSyncTimer.unref();
    } catch {
      startFallbackPoll();
    }
  }

  return {
    async publish(extensionId: string) {
      const revisionPath = path.join(
        directory,
        `${encodeExtensionStorageName(extensionId)}${SECRET_REVISION_FILE_SUFFIX}`,
      );
      await writeFileAtomic(
        revisionPath,
        JSON.stringify({ origin, revision: randomUUID(), extensionId }),
      );
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      if (startupSyncTimer) {
        clearTimeout(startupSyncTimer);
        startupSyncTimer = undefined;
      }
      if (watcher) {
        const current = watcher;
        watcher = undefined;
        try {
          current.close();
        } catch {
          // Ignore errors when closing an already-closed watcher.
        }
      }
      if (stopFallbackPoll) {
        const stop = stopFallbackPoll;
        stopFallbackPoll = undefined;
        stop();
      }
      latestRevisions.clear();
    },
  };
}

const EXTENSION_SECRET_LOCK_TIMEOUT_MS = 65_000;
const EXTENSION_SECRET_STALE_LOCK_MS = 120_000;
const activeExtensionSecretLockTokens = new Set<string>();

/**
 * Serializes Secret writers that share a Spirit data directory, including writers in other processes.
 * The lock contains only process metadata; credentials never leave the state store.
 */
export async function withExtensionSecretLock<T>(
  context: ExtensionManagementContext,
  extensionId: string,
  key: string,
  work: () => Promise<T>,
): Promise<T> {
  const directory = resolveExtensionPaths(context).extensionStateDir;
  await mkdir(directory, { recursive: true });
  const lockName = `${encodeExtensionStorageName(extensionId)}-${Buffer.from(key, "utf8").toString("base64url")}.lock`;
  const lockPath = path.join(directory, lockName);
  const owner = await acquireExtensionSecretLock(lockPath, true);
  try {
    return await work();
  } finally {
    await releaseExtensionSecretLock(owner);
  }
}

interface ExtensionSecretLockOwner {
  path: string;
  token: string;
  handle: Awaited<ReturnType<typeof open>>;
}

async function acquireExtensionSecretLock(
  lockPath: string,
  allowRecovery: boolean,
): Promise<ExtensionSecretLockOwner> {
  const deadline = Date.now() + EXTENSION_SECRET_LOCK_TIMEOUT_MS;
  for (;;) {
    let handle: Awaited<ReturnType<typeof open>>;
    const token = randomUUID();
    try {
      handle = await open(lockPath, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (await isStaleExtensionSecretLock(lockPath)) {
        if (!allowRecovery) {
          await rm(lockPath, { force: true });
          continue;
        }
        // Only one recovery owner may remove a stale lock. Normal acquirers still
        // use O_EXCL, so a recovery that loses the race cannot enter the work section.
        const recovery = await acquireExtensionSecretLock(`${lockPath}.recovery`, false);
        try {
          if (
            (await isExtensionSecretLockOwner(recovery)) &&
            (await isStaleExtensionSecretLock(lockPath))
          ) {
            await rm(lockPath, { force: true });
          }
        } finally {
          await releaseExtensionSecretLock(recovery);
        }
      }
      if (Date.now() >= deadline) {
        throw new Error("Timed out waiting for an extension Secret write lock.");
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
      continue;
    }
    const owner = { path: lockPath, token, handle };
    try {
      activeExtensionSecretLockTokens.add(token);
      await handle.writeFile(JSON.stringify({ pid: process.pid, createdAt: Date.now(), token }));
      if (await isExtensionSecretLockOwner(owner)) return owner;
      await releaseExtensionSecretLock(owner);
    } catch (error) {
      await releaseExtensionSecretLock(owner);
      throw error;
    }
  }
}

async function isExtensionSecretLockOwner(owner: ExtensionSecretLockOwner): Promise<boolean> {
  try {
    const current = JSON.parse(await readFile(owner.path, "utf8")) as { token?: string };
    return current.token === owner.token;
  } catch {
    return false;
  }
}

async function releaseExtensionSecretLock(owner: ExtensionSecretLockOwner): Promise<void> {
  await owner.handle.close().finally(() => {
    activeExtensionSecretLockTokens.delete(owner.token);
  });
  if (await isExtensionSecretLockOwner(owner)) {
    await rm(owner.path, { force: true });
  }
}

/** Adds the same cross-process write boundary to file, keyring, and host-provided state stores. */
export function createAtomicExtensionStateStore(
  context: ExtensionManagementContext,
  store: ExtensionStateStore,
): ExtensionStateStore {
  const lock = <T>(extensionId: string, key: string, work: () => Promise<T>): Promise<T> =>
    withExtensionSecretLock(context, extensionId, key, work);
  const requireReader = () => {
    if (store.loadSecretAuthoritative) {
      return store.loadSecretAuthoritative.bind(store);
    }
    if (!store.loadSecret) {
      throw new Error("The current host does not implement extension Secret storage.");
    }
    return store.loadSecret.bind(store);
  };
  return {
    loadSettings: (extensionId) => store.loadSettings(extensionId),
    saveSettings: (extensionId, values) => store.saveSettings(extensionId, values),
    ...(store.loadSecret
      ? { loadSecret: (extensionId: string, key: string) => store.loadSecret!(extensionId, key) }
      : {}),
    ...(store.loadSecretAuthoritative
      ? {
          loadSecretAuthoritative: (extensionId: string, key: string) =>
            store.loadSecretAuthoritative!(extensionId, key),
        }
      : {}),
    ...(store.saveSecret
      ? {
          saveSecret: async (extensionId: string, key: string, value: string) => {
            await lock(extensionId, key, async () => {
              const current = await requireReader()(extensionId, key);
              if (current === value) return;
              await store.saveSecret!(extensionId, key, value);
            });
          },
        }
      : {}),
    ...(store.deleteSecret
      ? {
          deleteSecret: async (extensionId: string, key: string) => {
            await lock(extensionId, key, async () => {
              const current = await requireReader()(extensionId, key);
              if (current === undefined) return;
              await store.deleteSecret!(extensionId, key);
            });
          },
        }
      : {}),
    async updateSecret(extensionId, key, updater) {
      return lock(extensionId, key, async () => {
        const read = requireReader();
        const current = await read(extensionId, key);
        const next = await updater(current);
        if (next === current) return current;
        if (next === undefined) {
          if (current !== undefined) {
            if (!store.deleteSecret) {
              throw new Error("The current host does not implement extension Secret deletion.");
            }
            await store.deleteSecret(extensionId, key);
          }
          return undefined;
        }
        if (!store.saveSecret) {
          throw new Error("The current host does not implement extension Secret storage.");
        }
        await store.saveSecret(extensionId, key, next);
        return next;
      });
    },
    ...(store.hasSecret
      ? { hasSecret: (extensionId: string, key: string) => store.hasSecret!(extensionId, key) }
      : {}),
    ...(store.dispose ? { dispose: () => store.dispose!() } : {}),
  };
}

async function isStaleExtensionSecretLock(lockPath: string): Promise<boolean> {
  let info: Awaited<ReturnType<typeof stat>>;
  try {
    info = await stat(lockPath);
  } catch {
    return true;
  }
  try {
    const owner = JSON.parse(await readFile(lockPath, "utf8")) as { pid?: number; token?: string };
    if (owner.pid) {
      if (owner.pid === process.pid) {
        return !owner.token || !activeExtensionSecretLockTokens.has(owner.token);
      }
      try {
        process.kill(owner.pid, 0);
        return false;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EPERM") return false;
        return true;
      }
    }
    return Date.now() - info.mtimeMs > EXTENSION_SECRET_STALE_LOCK_MS;
  } catch {
    // A writer can be observed between creating the lock and writing its owner metadata.
    return Date.now() - info.mtimeMs > EXTENSION_SECRET_STALE_LOCK_MS;
  }
}

function extensionSettingsFilePath(paths: ExtensionPaths, extensionId: string): string {
  return path.join(paths.extensionStateDir, `${encodeExtensionStorageName(extensionId)}.json`);
}

function encodeExtensionStorageName(extensionId: string): string {
  return `ext-${Buffer.from(extensionId, "utf8").toString("base64url")}`;
}

function isExtensionSettingsRecord(
  value: Record<string, ExtensionSettingValue> | unknown,
): value is Record<string, ExtensionSettingValue> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  return Object.values(value).every(
    (entry) =>
      entry === null ||
      typeof entry === "string" ||
      typeof entry === "number" ||
      typeof entry === "boolean",
  );
}
