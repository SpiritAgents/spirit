import { observingFetch } from "./stream-diagnostics.js";
import { randomUUID } from "node:crypto";
import type { BigIntStats } from "node:fs";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { getLlmFetch } from "@spiritagent/agent-core";
import { configFilePath, SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import type { KeyringStore } from "@spiritagent/config/credentials";
import {
  validateExtensionProviderConfigShell,
  type ExtensionSpiritConfigFile,
} from "@spiritagent/config/provider-config";
import type { HostInstalledExtension } from "@spiritagent/extensions";
import type { ProviderAssetsAccessor, ProviderLogger } from "@spiritagent/provider";
import {
  ProviderAuthorizationOrchestrator,
  ProviderHostRegistry,
  type InspectedProviderInstance,
  type ProviderCatalogChangedEvent,
  type ProviderExtensionHost,
} from "@spiritagent/provider-host";
import {
  GENERATED_IMAGES_DIR,
  GENERATED_VIDEOS_DIR,
  generatedDirForKind,
  isRelativePathEscape,
  type GeneratedMediaKind,
} from "@spiritagent/workspace";
import {
  nativeMediaPath,
  openAuthorizedImageFile,
  openGeneratedMediaFile,
} from "@spiritagent/workspace/generated-media";

import type { DaemonExtensionRuntime } from "./extension-runtime.js";

export const GENERATED_ASSETS_DIR_NAME = "generated-assets";
const ATTACHMENTS_DIR_NAME = "attachments";
const CLIPBOARD_PASTE_DIR_NAME = "clipboard-paste";
const MANAGED_ASSET_ROOT_NAMES = [
  GENERATED_IMAGES_DIR,
  GENERATED_VIDEOS_DIR,
  GENERATED_ASSETS_DIR_NAME,
  ATTACHMENTS_DIR_NAME,
  CLIPBOARD_PASTE_DIR_NAME,
] as const;
const ALLOWLIST_HANDLE_PREFIX = "spirit-asset-handle:";

export type AllowedRequestAssetTarget =
  | { filePath: string; mimeType?: string; filename?: string }
  | { bytes: Uint8Array; mimeType?: string; filename?: string };

export interface HostProviderAssetsAccessor extends ProviderAssetsAccessor {
  allowRequestAsset(target: AllowedRequestAssetTarget): { id: string; release: () => void };
  resolveGeneratedAsset(
    id: string,
    kind: GeneratedMediaKind,
  ): Promise<{ file: string; mimeType: string }>;
  readReferenceImage(
    reference: string,
    approved: string,
    signal?: AbortSignal,
  ): Promise<{ bytes: Uint8Array; mimeType: string; filename: string }>;
}

const MIME_TO_EXT: ReadonlyMap<string, string> = new Map([
  ["image/png", ".png"],
  ["image/jpeg", ".jpg"],
  ["image/jpg", ".jpg"],
  ["image/webp", ".webp"],
  ["image/gif", ".gif"],
  ["video/mp4", ".mp4"],
  ["video/webm", ".webm"],
  ["audio/mpeg", ".mp3"],
  ["audio/wav", ".wav"],
  ["application/pdf", ".pdf"],
]);

const EXT_TO_MIME: ReadonlyMap<string, string> = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".mp4", "video/mp4"],
  [".webm", "video/webm"],
  [".mp3", "audio/mpeg"],
  [".wav", "audio/wav"],
  [".pdf", "application/pdf"],
]);

export function extensionForAsset(mimeType: string, filename?: string): string {
  const normalizedMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const mappedExt = MIME_TO_EXT.get(normalizedMime);
  if (mappedExt !== undefined) {
    return mappedExt;
  }
  if (filename) {
    const ext = path.extname(filename).toLowerCase();
    if (ext && /^[.a-z0-9]{1,8}$/u.test(ext)) {
      return ext;
    }
  }
  return ".bin";
}

export function inferMimeType(filePath: string, fallback?: string): string {
  if (fallback?.trim()) {
    return fallback.trim();
  }
  const ext = path.extname(filePath).toLowerCase();
  return EXT_TO_MIME.get(ext) ?? "application/octet-stream";
}

function isPathInsideDirectory(candidate: string, directory: string): boolean {
  return !isRelativePathEscape(path.relative(directory, candidate));
}

/** A generated path may not be redirected to an ordinary attachment or a different output. */
export async function openGeneratedAttachment(
  dataDir: string,
  canonicalDataDir: string,
  referencePath: string,
  approvedPath: string,
  kind: GeneratedMediaKind,
): ReturnType<typeof openGeneratedMediaFile> {
  const reference = nativeMediaPath(referencePath);
  const approved = nativeMediaPath(approvedPath);
  const inStore = (file: string, root: string) =>
    isPathInsideDirectory(file, path.join(root, GENERATED_IMAGES_DIR)) ||
    isPathInsideDirectory(file, path.join(root, GENERATED_VIDEOS_DIR));
  const fromStore =
    path.isAbsolute(reference) &&
    (inStore(reference, canonicalDataDir) || inStore(reference, dataDir));
  if (!fromStore && !inStore(approved, canonicalDataDir)) return undefined;
  const name = path.basename(approved);
  const directory = generatedDirForKind(kind);
  if (
    approved !== path.join(canonicalDataDir, directory, name) ||
    (fromStore && reference !== approved && reference !== path.join(dataDir, directory, name))
  )
    throw new Error("Invalid authorized media path.");
  const media = await openGeneratedMediaFile(canonicalDataDir, kind, name);
  if (!media) throw new Error(`Reference media must be supported ${kind} files.`);
  return media;
}

async function resolveExistingRealPath(targetPath: string): Promise<string | undefined> {
  try {
    return await realpath(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function targetDirNameForMimeType(mimeType: string): string {
  const normalizedMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (normalizedMime.startsWith("image/")) {
    return GENERATED_IMAGES_DIR;
  }
  if (normalizedMime.startsWith("video/")) {
    return GENERATED_VIDEOS_DIR;
  }
  return GENERATED_ASSETS_DIR_NAME;
}

/**
 * Host-managed binary asset store injected into provider instances.
 * Reads are strictly confined via `realpath` to host-managed generated/attachment
 * directories plus per-request opaque allowlist handles. Generated images and videos
 * are persisted under `generated-images/` and `generated-videos/` by MIME type.
 */
export function createHostProviderAssetsAccessor(
  spiritDataDir: string,
): HostProviderAssetsAccessor {
  const resolvedDataDir = path.resolve(spiritDataDir);
  const generatedDir = path.join(resolvedDataDir, GENERATED_ASSETS_DIR_NAME);
  const allowedRoots = MANAGED_ASSET_ROOT_NAMES.map((dirName) =>
    path.join(resolvedDataDir, dirName),
  );
  const allowedHandles = new Map<string, AllowedRequestAssetTarget>();
  let cachedDataDirReal: string | undefined;
  const cachedRootReals = new Map<string, string>();

  async function getDataDirReal(): Promise<string | undefined> {
    if (cachedDataDirReal !== undefined) {
      return cachedDataDirReal;
    }
    const resolved = await resolveExistingRealPath(resolvedDataDir);
    if (resolved !== undefined) {
      cachedDataDirReal = resolved;
    }
    return resolved;
  }

  async function getRootReal(root: string): Promise<string | undefined> {
    const cached = cachedRootReals.get(root);
    if (cached !== undefined) {
      return cached;
    }
    const resolved = await resolveExistingRealPath(root);
    if (resolved !== undefined) {
      const dataDir = await getDataDirReal();
      if (!dataDir || resolved !== path.join(dataDir, path.basename(root))) {
        throw new Error("Provider asset directory escapes its managed root.");
      }
      cachedRootReals.set(root, resolved);
    }
    return resolved;
  }

  async function resolveConfinedPath(
    candidatePath: string,
    roots: readonly string[],
  ): Promise<string> {
    const resolvedCandidate = path.resolve(candidatePath);
    const dataDirReal = await getDataDirReal();
    const matchedRoots: string[] = [];
    for (let i = 0; i < roots.length; i += 1) {
      const root = roots[i]!;
      if (isPathInsideDirectory(resolvedCandidate, root)) {
        matchedRoots.push(root);
        continue;
      }
      if (dataDirReal && dataDirReal !== resolvedDataDir) {
        const rel = path.relative(resolvedDataDir, root);
        if (
          !rel.startsWith("..") &&
          !path.isAbsolute(rel) &&
          isPathInsideDirectory(resolvedCandidate, path.join(dataDirReal, rel))
        ) {
          matchedRoots.push(root);
        }
      }
    }
    if (matchedRoots.length === 0) {
      throw new Error(
        `Provider asset ref is outside allowed host asset directories: ${candidatePath}`,
      );
    }

    // Always resolve the candidate path fresh so symlinks created after cache warm-up cannot escape.
    const candidateReal = await realpath(resolvedCandidate);
    for (let i = 0; i < matchedRoots.length; i += 1) {
      const rootReal = await getRootReal(matchedRoots[i]!);
      if (rootReal && isPathInsideDirectory(candidateReal, rootReal)) {
        return candidateReal;
      }
    }
    if (matchedRoots.length < roots.length) {
      const remainingRoots = roots.filter((root) => !matchedRoots.includes(root));
      const remainingReals = await Promise.all(remainingRoots.map((root) => getRootReal(root)));
      for (let i = 0; i < remainingReals.length; i += 1) {
        const rootReal = remainingReals[i];
        if (rootReal && isPathInsideDirectory(candidateReal, rootReal)) {
          return candidateReal;
        }
      }
    }
    throw new Error(`Provider asset ref escapes allowed host asset directories: ${candidatePath}`);
  }

  async function resolveProviderAssetPath(targetId: string): Promise<string> {
    if (path.isAbsolute(targetId)) {
      return resolveConfinedPath(targetId, allowedRoots);
    }
    return resolveConfinedPath(path.join(generatedDir, targetId), [generatedDir]);
  }

  return {
    allowRequestAsset(target) {
      const id = `${ALLOWLIST_HANDLE_PREFIX}${randomUUID()}`;
      allowedHandles.set(id, target);
      return {
        id,
        release: () => {
          allowedHandles.delete(id);
        },
      };
    },

    async resolveGeneratedAsset(assetId, kind) {
      const id = nativeMediaPath(assetId);
      if (!path.isAbsolute(id)) throw new Error("Invalid generated asset ID.");
      const dataDir = await getDataDirReal();
      if (!dataDir) throw new Error("Missing provider asset store.");
      const directory = generatedDirForKind(kind);
      const name = path.basename(id);
      const file = path.join(dataDir, directory, name);
      if (id !== file && id !== path.join(resolvedDataDir, directory, name)) {
        throw new Error("Provider asset ref is outside allowed host asset directories.");
      }
      const media = await openGeneratedMediaFile(dataDir, kind, name);
      if (!media) throw new Error("Expected a generated file in the provider asset store.");
      await media.handle.close();
      return { file, mimeType: media.mimeType };
    },

    async readReferenceImage(reference, approved, signal) {
      const dataDir = await getDataDirReal();
      if (!dataDir || !path.isAbsolute(approved)) throw new Error("Invalid authorized image path.");
      const filename = path.basename(approved);
      const generated = await openGeneratedAttachment(
        resolvedDataDir,
        dataDir,
        reference,
        approved,
        "image",
      );
      const image = generated ?? (await openAuthorizedImageFile(approved));
      if (!image) throw new Error("Reference images must be supported image files.");
      try {
        const bytes = await image.handle.readFile({ signal });
        return { bytes, mimeType: image.mimeType, filename };
      } finally {
        await image.handle.close();
      }
    },

    async read(ref) {
      const targetId = ref.id?.trim();
      if (!targetId) {
        throw new Error("Provider asset ref is missing id.");
      }

      if (targetId.startsWith(ALLOWLIST_HANDLE_PREFIX)) {
        const entry = allowedHandles.get(targetId);
        if (!entry) {
          throw new Error(`Provider asset handle is invalid or expired: ${ref.id}`);
        }
        if ("bytes" in entry) {
          return {
            bytes: entry.bytes,
            mimeType: ref.mimeType?.trim() || entry.mimeType?.trim() || "application/octet-stream",
            filename: ref.filename?.trim() || entry.filename?.trim() || "asset.bin",
          };
        }
        const data = await readFile(entry.filePath);
        return {
          bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
          mimeType: inferMimeType(entry.filePath, ref.mimeType ?? entry.mimeType),
          filename: ref.filename?.trim() || entry.filename?.trim() || path.basename(entry.filePath),
        };
      }

      const resolvedPath = await resolveProviderAssetPath(targetId);
      const data = await readFile(resolvedPath);
      return {
        bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        mimeType: inferMimeType(resolvedPath, ref.mimeType),
        filename: ref.filename?.trim() || path.basename(resolvedPath),
      };
    },

    async save(data, mimeType, filename) {
      const targetDir = path.join(resolvedDataDir, targetDirNameForMimeType(mimeType));
      await mkdir(targetDir, { recursive: true });
      // A directory can be replaced between saves, even after a successful read.
      const targetRoot = await getRootReal(targetDir);
      if (!targetRoot || (await realpath(targetDir)) !== targetRoot) {
        throw new Error("Provider asset directory escapes its managed root.");
      }
      const ext = extensionForAsset(mimeType, filename);
      const generatedName = `${randomUUID()}${ext}`;
      const targetPath = path.join(targetRoot, generatedName);
      await writeFile(targetPath, data, { flag: "wx", mode: 0o600 });
      return {
        id: targetPath,
        mimeType,
        filename: filename?.trim() || generatedName,
      };
    },
  };
}

function wrapCustomAssetsAccessor(
  base: ProviderAssetsAccessor,
  spiritDataDir: string,
): HostProviderAssetsAccessor {
  if (
    "allowRequestAsset" in base &&
    typeof base.allowRequestAsset === "function" &&
    "resolveGeneratedAsset" in base &&
    typeof base.resolveGeneratedAsset === "function" &&
    "readReferenceImage" in base &&
    typeof base.readReferenceImage === "function"
  ) {
    return base as HostProviderAssetsAccessor;
  }
  const fallback = createHostProviderAssetsAccessor(spiritDataDir);
  return {
    ...fallback,
    read: (ref) =>
      ref.id?.trim().startsWith(ALLOWLIST_HANDLE_PREFIX) ? fallback.read(ref) : base.read(ref),
    save: (data, mimeType, filename) => base.save(data, mimeType, filename),
  };
}

function createProviderLogger(log?: (message: string) => void): ProviderLogger {
  if (!log) {
    return {
      debug() {},
      info() {},
      warn() {},
      error() {},
    };
  }
  const emit = (level: string, message: string, data?: Record<string, unknown>) => {
    const suffix = data && Object.keys(data).length > 0 ? ` ${JSON.stringify(data)}` : "";
    log(`[provider-host:${level}] ${message}${suffix}`);
  };
  return {
    debug: (message, data) => emit("debug", message, data),
    info: (message, data) => emit("info", message, data),
    warn: (message, data) => emit("warn", message, data),
    error: (message, data) => emit("error", message, data),
  };
}

const DEFAULT_BACKGROUND_REFRESH_COOLDOWN_MS = 60_000;
const DEFAULT_PERIODIC_CATALOG_CHECK_INTERVAL_MS = 5 * 60_000;
const RACY_STAT_WINDOW_MS = 25;

function statSignature(stats: BigIntStats): string {
  return `${stats.mtimeNs}:${stats.ctimeNs}:${stats.size}:${stats.ino}`;
}

function isSettledStat(stats: BigIntStats, nowMs = Date.now()): boolean {
  const mtimeMs = Number(stats.mtimeNs / 1_000_000n);
  return mtimeMs <= nowMs && nowMs - mtimeMs >= RACY_STAT_WINDOW_MS;
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }
  Object.freeze(value);
  for (const child of Object.values(value as Record<string, unknown>)) {
    deepFreeze(child);
  }
  return value;
}

export interface DaemonProviderRuntimeOptions {
  spiritDataDir: string;
  extensionRuntime: DaemonExtensionRuntime;
  fetch?: typeof globalThis.fetch;
  assets?: ProviderAssetsAccessor;
  log?: (message: string) => void;
  extensionHost?: ProviderExtensionHost;
  keyringStore?: KeyringStore;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  backgroundRefreshCooldownMs?: number;
  periodicCatalogCheckIntervalMs?: number;
}

export type SpiritConfigReadResult =
  | { kind: "missing" }
  | { kind: "extension"; config: ExtensionSpiritConfigFile };

/**
 * Owns the Daemon's single `ProviderHostRegistry` and `ProviderAuthorizationOrchestrator`
 * for a `spiritDataDir`, injecting Spirit's `getLlmFetch()` and host-managed assets store.
 */
export class DaemonProviderRuntime {
  readonly spiritDataDir: string;
  readonly extensionRuntime: DaemonExtensionRuntime;
  readonly assets: HostProviderAssetsAccessor;
  readonly registry: ProviderHostRegistry;
  readonly auth: ProviderAuthorizationOrchestrator;
  private readonly logFn: ((message: string) => void) | undefined;
  private readonly backgroundRefreshCooldownMs: number;
  private readonly periodicCatalogCheckIntervalMs: number;
  private readonly catalogChangedListeners = new Set<
    (event: ProviderCatalogChangedEvent) => void
  >();
  private readonly lastBackgroundRefreshAttemptMs = new Map<string, number>();
  private periodicCatalogTimer: ReturnType<typeof setInterval> | undefined;
  private cachedConfig: ExtensionSpiritConfigFile | undefined;
  private cachedConfigStatKey: string | undefined;
  private configCacheGeneration = 0;
  private revisionCounter = 0;
  private readonly unsubscribeExtensionState: (() => void) | undefined;
  private disposed = false;

  constructor(options: DaemonProviderRuntimeOptions) {
    this.spiritDataDir = options.spiritDataDir;
    this.extensionRuntime = options.extensionRuntime;
    this.logFn = options.log;
    this.backgroundRefreshCooldownMs =
      options.backgroundRefreshCooldownMs ?? DEFAULT_BACKGROUND_REFRESH_COOLDOWN_MS;
    this.periodicCatalogCheckIntervalMs =
      options.periodicCatalogCheckIntervalMs ?? DEFAULT_PERIODIC_CATALOG_CHECK_INTERVAL_MS;
    this.assets = options.assets
      ? wrapCustomAssetsAccessor(options.assets, options.spiritDataDir)
      : createHostProviderAssetsAccessor(options.spiritDataDir);
    this.registry = new ProviderHostRegistry({
      spiritDataDir: options.spiritDataDir,
      extensionManager: options.extensionRuntime.manager,
      fetch: observingFetch(
        options.fetch ?? (((input, init) => getLlmFetch()(input, init)) as typeof fetch),
      ),
      // Only the daemon may authorize a file or mint a request-scoped handle.
      assets: {
        read: (ref) => this.assets.read(ref),
        save: (data, mimeType, filename) => this.assets.save(data, mimeType, filename),
      },
      log: createProviderLogger(options.log),
      ...(options.now !== undefined ? { now: options.now } : {}),
      ...(options.extensionHost !== undefined ? { extensionHost: options.extensionHost } : {}),
      ...(options.keyringStore !== undefined ? { keyringStore: options.keyringStore } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      onCatalogChanged: (event) => {
        this.revisionCounter += 1;
        for (const listener of this.catalogChangedListeners) {
          try {
            listener(event);
          } catch {
            // Keep sibling listeners isolated.
          }
        }
      },
    });
    this.auth = new ProviderAuthorizationOrchestrator(this.registry);
    this.unsubscribeExtensionState = options.extensionRuntime.onStateChanged?.(() => {
      this.bumpStateRevision();
    });
  }

  /** Subscribes to effective catalog changes written to `<dataDir>/provider-models/`. */
  onCatalogChanged(listener: (event: ProviderCatalogChangedEvent) => void): () => void {
    this.catalogChangedListeners.add(listener);
    return () => {
      this.catalogChangedListeners.delete(listener);
    };
  }

  /** Monotonic revision bumped on catalog, credential, and extension refreshes. */
  get stateRevision(): number {
    return this.revisionCounter;
  }

  /** Marks derived provider/extension caches stale after extension or secret updates. */
  bumpStateRevision(): void {
    this.revisionCounter += 1;
  }

  /** Reads `config.json` (stat-cached with racy-stat guard) and classifies it as missing or validated extension-provider format. */
  async readConfig(): Promise<SpiritConfigReadResult> {
    const filePath = configFilePath(this.spiritDataDir);
    const preGeneration = this.configCacheGeneration;
    let preStat: BigIntStats;
    try {
      preStat = await stat(filePath, { bigint: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.cachedConfig = undefined;
        this.cachedConfigStatKey = undefined;
        return { kind: "missing" };
      }
      throw error;
    }
    const preKey = statSignature(preStat);
    if (
      this.cachedConfig &&
      this.cachedConfigStatKey === preKey &&
      this.configCacheGeneration === preGeneration
    ) {
      return { kind: "extension", config: this.cachedConfig };
    }
    let rawText: string;
    try {
      rawText = await readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        this.cachedConfig = undefined;
        this.cachedConfigStatKey = undefined;
        return { kind: "missing" };
      }
      throw error;
    }
    const raw = JSON.parse(rawText) as unknown;
    const config = validateExtensionProviderConfigShell(raw);
    const postStat = await stat(filePath, { bigint: true }).catch(() => undefined);
    if (
      postStat &&
      this.configCacheGeneration === preGeneration &&
      statSignature(postStat) === preKey &&
      isSettledStat(postStat)
    ) {
      this.cachedConfig = deepFreeze(config);
      this.cachedConfigStatKey = preKey;
    } else {
      this.cachedConfig = undefined;
      this.cachedConfigStatKey = undefined;
    }
    return {
      kind: "extension",
      config,
    };
  }

  /**
   * Returns the validated extension-provider config, or an empty shell when `config.json` is
   * missing or unreadable (safe for static inspection / MCP gating).
   */
  async readExtensionConfigOrEmpty(): Promise<ExtensionSpiritConfigFile> {
    try {
      const read = await this.readConfig();
      if (read.kind === "extension") {
        return read.config;
      }
    } catch {
      // Malformed/invalid config.json is surfaced by runtime creation; static inspection degrades to empty.
    }
    return {
      schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
      providers: [],
    };
  }

  /**
   * Precomputes a synchronous `isProviderInstanceConfigured(extensionId, providerId)` predicate
   * across all `requiresProviderInstance` MCP declarations in `extensions` with zero JS activation.
   */
  async buildProviderInstanceConfiguredPredicate(
    extensions: readonly HostInstalledExtension[],
  ): Promise<(extensionId: string, providerId: string) => boolean> {
    const config = await this.readExtensionConfigOrEmpty();
    const checked = new Map<string, boolean>();
    const pairs: Array<{ extensionId: string; providerId: string; key: string }> = [];
    for (const extension of extensions) {
      if (!extension.enabled) {
        continue;
      }
      for (const mcp of extension.manifest.contributes?.mcp ?? []) {
        if (!mcp.requiresProviderInstance) {
          continue;
        }
        const key = `${extension.id}\0${mcp.requiresProviderInstance}`;
        if (!checked.has(key)) {
          checked.set(key, false);
          pairs.push({
            extensionId: extension.id,
            providerId: mcp.requiresProviderInstance,
            key,
          });
        }
      }
    }
    await Promise.all(
      pairs.map(async ({ extensionId, providerId, key }) => {
        const ok = await this.registry.isProviderInstanceConfigured(
          config,
          extensionId,
          providerId,
        );
        checked.set(key, ok);
      }),
    );
    return (extensionId: string, providerId: string) =>
      checked.get(`${extensionId}\0${providerId}`) === true;
  }

  /** Clears any background refresh cooldown for an instance so updated credentials/config refresh immediately. */
  clearBackgroundRefreshCooldown(instanceId: string): void {
    this.lastBackgroundRefreshAttemptMs.delete(instanceId);
    this.configCacheGeneration += 1;
    this.cachedConfig = undefined;
    this.cachedConfigStatKey = undefined;
    this.revisionCounter += 1;
  }

  /** A Workbench can launch against a daemon that has outlived the previous app process. */
  scheduleConfiguredCatalogRefresh(startedAtUnixMs?: number): void {
    void this.refreshConfiguredCatalogsInBackground(startedAtUnixMs).catch((error: unknown) => {
      if (!this.disposed) {
        this.logFn?.(
          `[provider-host:warn] background catalog inspection failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
  }

  private async refreshConfiguredCatalogsInBackground(startedAtUnixMs?: number): Promise<void> {
    if (this.disposed) return;
    const read = await this.readConfig();
    if (read.kind !== "extension" || read.config.providers.length === 0) return;
    const instances = await this.registry.inspectInstances(read.config);
    this.scheduleBackgroundCatalogRefreshIfNeeded(read.config, instances, startedAtUnixMs);
  }

  /**
   * A launch bypasses the archive TTL and retry cooldown. Count any attempt since launch
   * so a cold daemon start, app handshake and concurrent inspections share the same work.
   */
  scheduleBackgroundCatalogRefreshIfNeeded(
    config: ExtensionSpiritConfigFile,
    instances: readonly InspectedProviderInstance[],
    startedAtUnixMs?: number,
  ): void {
    if (this.disposed) return;
    const now = this.registry.now();
    for (const instance of instances) {
      if (
        !instance.enabled ||
        instance.status !== "ready" ||
        !instance.credentialsConfigured ||
        !instance.catalog ||
        instance.catalog.refreshing
      ) {
        continue;
      }
      const lastAttempt = this.lastBackgroundRefreshAttemptMs.get(instance.id);
      if (startedAtUnixMs !== undefined) {
        if (lastAttempt !== undefined && lastAttempt >= startedAtUnixMs) continue;
      } else {
        if (instance.catalog.state !== "unloaded" && !instance.catalog.stale) continue;
        if (lastAttempt !== undefined && now - lastAttempt < this.backgroundRefreshCooldownMs)
          continue;
      }
      this.lastBackgroundRefreshAttemptMs.set(instance.id, now);
      void this.registry
        .refreshCatalog(config, instance.id, {
          force: startedAtUnixMs !== undefined,
          silent: true,
        })
        .catch((error: unknown) => {
          if (!this.disposed) {
            this.logFn?.(
              `[provider-host:warn] background catalog refresh failed for ${instance.id}: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        });
    }
  }

  /** Starts a periodic unref'd timer so long-running daemons refresh expired catalogs automatically. */
  startPeriodicCatalogRefresh(): void {
    if (this.disposed || this.periodicCatalogTimer || this.periodicCatalogCheckIntervalMs <= 0) {
      return;
    }
    this.periodicCatalogTimer = setInterval(() => {
      this.scheduleConfiguredCatalogRefresh();
    }, this.periodicCatalogCheckIntervalMs);
    this.periodicCatalogTimer.unref?.();
  }

  /** Disposes all live provider instances cached in this runtime; idempotent. */
  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    if (this.periodicCatalogTimer) {
      clearInterval(this.periodicCatalogTimer);
      this.periodicCatalogTimer = undefined;
    }
    this.unsubscribeExtensionState?.();
    this.catalogChangedListeners.clear();
    await this.registry.dispose();
  }
}
