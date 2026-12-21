import type { BigIntStats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

import { configFilePath, emptyModelRef, SPIRIT_CONFIG_SCHEMA_VERSION } from "@spiritagent/config";
import { writeJsonAtomic } from "@spiritagent/config/atomic-file";
import { withSpiritConfigWriteLock } from "@spiritagent/config/write-lock";
import type { SessionStore } from "@spiritagent/sessions/store/session-store";
import {
  parseGitCommonDirContent,
  parseGitDirFileContent,
  resolvePrimaryRepoRoot,
  resolveWorkspaceGroupingRoot,
} from "@spiritagent/workspace";

const MAX_RECENT_WORKSPACES = 20;
const CATALOG_SESSION_KINDS = ["default", "automation", "side-chat"] as const;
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

export interface WorkspaceCatalogEntry {
  path: string;
  label: string;
}

export type WorkspaceCatalogListener = (workspaces: WorkspaceCatalogEntry[]) => void;

export interface WorkspaceCatalogServiceOptions {
  spiritDataDir: string;
  store: Pick<SessionStore, "listSessions">;
  onChanged?: WorkspaceCatalogListener;
  log?: (message: string) => void;
  /** Override home directory resolution (primarily for tests). */
  getHomeDir?: () => string;
}

const WINDOWS_DRIVE_ROOT_PATTERN = /^[a-zA-Z]:\/+$/u;
const WINDOWS_DRIVE_PATH_PATTERN = /^[a-zA-Z]:[\\/]/u;

function stripTrailingSlashesPreservingRoot(posixPath: string): string {
  if (/^\/+$/u.test(posixPath)) {
    return "/";
  }
  if (WINDOWS_DRIVE_ROOT_PATTERN.test(posixPath)) {
    return `${posixPath.slice(0, 2)}/`;
  }
  return posixPath.replace(/\/+$/u, "");
}

export function normalizeWorkspaceCatalogKey(
  workspaceRoot: string,
  platform: NodeJS.Platform = process.platform,
): string {
  const resolved = WINDOWS_DRIVE_PATH_PATTERN.test(workspaceRoot)
    ? path.win32.resolve(workspaceRoot)
    : path.resolve(workspaceRoot);
  const normalized = stripTrailingSlashesPreservingRoot(resolved.replace(/\\/gu, "/"));
  if (platform === "win32" || platform === "darwin") {
    return normalized.toLowerCase();
  }
  return normalized;
}

export function deriveWorkspaceCatalogLabel(workspaceRoot: string): string {
  const normalized = stripTrailingSlashesPreservingRoot(workspaceRoot.replace(/\\/gu, "/"));
  if (normalized === "/" || WINDOWS_DRIVE_ROOT_PATTERN.test(normalized)) {
    return normalized;
  }
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) || normalized : normalized;
}

async function isLinkedGitWorktreeRoot(dirPath: string): Promise<boolean> {
  try {
    const dotGitPath = path.join(dirPath, ".git");
    const info = await stat(dotGitPath);
    if (!info.isFile()) {
      return false;
    }
    const content = await readFile(dotGitPath, "utf8");
    const gitDir = parseGitDirFileContent(content, dirPath);
    if (!gitDir) {
      return false;
    }
    const commonDirContent = await readFile(path.join(gitDir, "commondir"), "utf8");
    return Boolean(parseGitCommonDirContent(commonDirContent, gitDir));
  } catch {
    return false;
  }
}

async function resolveCatalogTargetRoot(resolvedInput: string): Promise<string> {
  const grouped = resolveWorkspaceGroupingRoot(resolvedInput);
  if (
    grouped &&
    normalizeWorkspaceCatalogKey(grouped) !== normalizeWorkspaceCatalogKey(resolvedInput)
  ) {
    return path.resolve(grouped);
  }
  if (await isLinkedGitWorktreeRoot(resolvedInput)) {
    const primaryRoot = await resolvePrimaryRepoRoot(resolvedInput).catch(
      () => grouped || resolvedInput,
    );
    return path.resolve(primaryRoot || grouped || resolvedInput);
  }
  return path.resolve(grouped || resolvedInput);
}

function normalizeRecentWorkspaceList(raw: unknown, homeKey: string): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim()) {
      continue;
    }
    const resolved = path.resolve(item.trim());
    const key = normalizeWorkspaceCatalogKey(resolved);
    if (key === homeKey || seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(resolved);
    if (result.length >= MAX_RECENT_WORKSPACES) {
      break;
    }
  }
  return result;
}

async function isExistingDirectory(dirPath: string): Promise<boolean> {
  try {
    const info = await stat(dirPath);
    return info.isDirectory();
  } catch {
    return false;
  }
}

function fingerprintWorkspaces(workspaces: readonly WorkspaceCatalogEntry[]): string {
  return workspaces.map((entry) => entry.path).join("\0");
}

/**
 * Single authoritative source of "existing workspaces" in the Daemon.
 *
 * Computes the union of `config.recentWorkspaces` and stored sessions' grouping roots,
 * excludes the user home directory (no-workspace), deduplicates by normalized key,
 * and filters out directories that no longer exist on disk.
 */
export class WorkspaceCatalogService {
  private readonly spiritDataDir: string;
  private readonly store: Pick<SessionStore, "listSessions">;
  private readonly onChanged: WorkspaceCatalogListener | undefined;
  private readonly log: ((message: string) => void) | undefined;
  private readonly getHomeDir: () => string;
  private readonly listeners = new Set<WorkspaceCatalogListener>();
  private lastFingerprint: string | undefined;
  private notifyChain: Promise<void> = Promise.resolve();
  private cachedRawConfig: Record<string, unknown> | undefined;
  private cachedRawConfigStatKey: string | undefined;
  private configCacheGeneration = 0;

  constructor(options: WorkspaceCatalogServiceOptions) {
    this.spiritDataDir = options.spiritDataDir;
    this.store = options.store;
    this.onChanged = options.onChanged;
    this.log = options.log;
    this.getHomeDir = options.getHomeDir ?? (() => homedir());
  }

  private homeKey(): string {
    return normalizeWorkspaceCatalogKey(this.getHomeDir());
  }

  isNoWorkspaceRoot(workspaceRoot: string): boolean {
    if (!workspaceRoot.trim()) {
      return false;
    }
    return normalizeWorkspaceCatalogKey(workspaceRoot) === this.homeKey();
  }

  private async readRawConfigRecordStrict(): Promise<Record<string, unknown> | undefined> {
    const filePath = configFilePath(this.spiritDataDir);
    let text: string;
    try {
      text = await readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return undefined;
      }
      throw error;
    }
    const parsed = JSON.parse(text) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error(`Invalid Spirit config at ${filePath}: expected a JSON object.`);
    }
    return parsed as Record<string, unknown>;
  }

  private invalidateConfigCache(): void {
    this.configCacheGeneration += 1;
    this.cachedRawConfig = undefined;
    this.cachedRawConfigStatKey = undefined;
  }

  private async readRawConfigRecord(): Promise<Record<string, unknown> | undefined> {
    const filePath = configFilePath(this.spiritDataDir);
    const preGeneration = this.configCacheGeneration;
    try {
      const preStat = await stat(filePath, { bigint: true });
      const preKey = statSignature(preStat);
      if (
        this.cachedRawConfig &&
        this.cachedRawConfigStatKey === preKey &&
        this.configCacheGeneration === preGeneration
      ) {
        return this.cachedRawConfig;
      }
      const parsed = await this.readRawConfigRecordStrict();
      if (!parsed) {
        this.cachedRawConfig = undefined;
        this.cachedRawConfigStatKey = undefined;
        return undefined;
      }
      const postStat = await stat(filePath, { bigint: true }).catch(() => undefined);
      if (
        postStat &&
        this.configCacheGeneration === preGeneration &&
        statSignature(postStat) === preKey &&
        isSettledStat(postStat)
      ) {
        this.cachedRawConfig = deepFreeze(parsed);
        this.cachedRawConfigStatKey = preKey;
      } else {
        this.cachedRawConfig = undefined;
        this.cachedRawConfigStatKey = undefined;
      }
      return parsed;
    } catch (error) {
      this.cachedRawConfig = undefined;
      this.cachedRawConfigStatKey = undefined;
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return undefined;
      }
      this.log?.(
        `[workspace-catalog] failed reading config.json: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    }
  }

  async list(): Promise<WorkspaceCatalogEntry[]> {
    const homeKey = this.homeKey();
    const rawConfig = await this.readRawConfigRecord();
    const recentRoots = normalizeRecentWorkspaceList(rawConfig?.["recentWorkspaces"], homeKey);

    let sessionRoots: string[] = [];
    try {
      sessionRoots = this.store
        .listSessions({ kinds: [...CATALOG_SESSION_KINDS] })
        .map((session) => session.workspaceRoot)
        .filter((root): root is string => typeof root === "string" && root.trim().length > 0);
    } catch (error) {
      this.log?.(
        `[workspace-catalog] failed listing stored sessions: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    // Deduplicate raw workspace strings and normalized resolved roots before probing
    // `resolveWorkspaceGroupingRoot` so repeated sessions in the same workspace probe once.
    const seenRaw = new Set<string>();
    const seenResolvedKey = new Set<string>();
    const candidates: string[] = [];
    const seen = new Set<string>();
    const processRawRoot = (raw: string): void => {
      if (seenRaw.has(raw)) {
        return;
      }
      seenRaw.add(raw);
      const resolvedRaw = path.resolve(raw);
      const rawKey = normalizeWorkspaceCatalogKey(resolvedRaw);
      if (rawKey === homeKey || seenResolvedKey.has(rawKey)) {
        return;
      }
      seenResolvedKey.add(rawKey);
      const grouped = resolveWorkspaceGroupingRoot(resolvedRaw);
      if (!grouped) {
        return;
      }
      const resolved = path.resolve(grouped);
      const key = normalizeWorkspaceCatalogKey(resolved);
      if (key === homeKey || seen.has(key)) {
        return;
      }
      seen.add(key);
      candidates.push(resolved);
    };
    for (let i = 0; i < recentRoots.length; i += 1) {
      processRawRoot(recentRoots[i]!);
    }
    for (let i = 0; i < sessionRoots.length; i += 1) {
      processRawRoot(sessionRoots[i]!);
    }

    const existence = await Promise.all(
      candidates.map(async (candidate) => ({
        path: candidate,
        exists: await isExistingDirectory(candidate),
      })),
    );

    const entries: WorkspaceCatalogEntry[] = [];
    for (const item of existence) {
      if (!item.exists) {
        continue;
      }
      entries.push({
        path: item.path,
        label: deriveWorkspaceCatalogLabel(item.path),
      });
    }

    if (this.lastFingerprint === undefined) {
      this.lastFingerprint = fingerprintWorkspaces(entries);
    }
    return entries;
  }

  onChange(listener: WorkspaceCatalogListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async notifyIfChanged(): Promise<WorkspaceCatalogEntry[]> {
    const run = this.notifyChain.then(
      () => this.notifyIfChangedExclusive(),
      () => this.notifyIfChangedExclusive(),
    );
    this.notifyChain = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private async notifyIfChangedExclusive(): Promise<WorkspaceCatalogEntry[]> {
    const previous = this.lastFingerprint;
    const entries = await this.list();
    const next = fingerprintWorkspaces(entries);
    if (previous !== undefined && previous === next) {
      return entries;
    }
    this.lastFingerprint = next;
    const snapshot = entries.map((entry) => ({ ...entry }));
    try {
      this.onChanged?.(snapshot);
    } catch (error) {
      this.log?.(
        `[workspace-catalog] broadcast listener error: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    for (const listener of Array.from(this.listeners)) {
      try {
        listener(snapshot.map((entry) => ({ ...entry })));
      } catch (error) {
        this.log?.(
          `[workspace-catalog] subscriber error: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return entries;
  }

  async remember(workspaceRoot: string): Promise<WorkspaceCatalogEntry[]> {
    const trimmed = workspaceRoot.trim();
    if (!trimmed) {
      throw new Error("workspaceRoot is required");
    }
    const resolvedInput = path.resolve(trimmed);
    const homeKey = this.homeKey();
    if (normalizeWorkspaceCatalogKey(resolvedInput) === homeKey) {
      return this.list();
    }

    const targetRoot = await resolveCatalogTargetRoot(resolvedInput);
    const targetKey = normalizeWorkspaceCatalogKey(targetRoot);
    if (targetKey === homeKey) {
      return this.list();
    }

    // Prime baseline before mutating so notifyIfChanged detects the addition.
    if (this.lastFingerprint === undefined) {
      await this.list();
    }

    await withSpiritConfigWriteLock(this.spiritDataDir, async () => {
      const current = (await this.readRawConfigRecordStrict()) ?? {
        schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
        providers: [],
        activeModel: emptyModelRef(),
      };
      const existing = normalizeRecentWorkspaceList(current["recentWorkspaces"], homeKey);
      const nextRecent = [
        targetRoot,
        ...existing.filter((entry) => normalizeWorkspaceCatalogKey(entry) !== targetKey),
      ].slice(0, MAX_RECENT_WORKSPACES);

      const unchanged =
        existing.length === nextRecent.length &&
        existing.every((entry, idx) => entry === nextRecent[idx]);
      if (unchanged && current["recentWorkspaces"] !== undefined) {
        return;
      }
      this.invalidateConfigCache();
      await writeJsonAtomic(configFilePath(this.spiritDataDir), {
        ...current,
        recentWorkspaces: nextRecent,
      });
      this.invalidateConfigCache();
    });

    return this.notifyIfChanged();
  }

  async forget(workspaceRoot: string): Promise<WorkspaceCatalogEntry[]> {
    const trimmed = workspaceRoot.trim();
    if (!trimmed) {
      throw new Error("workspaceRoot is required");
    }
    const resolvedInput = path.resolve(trimmed);
    const targetRoot = await resolveCatalogTargetRoot(resolvedInput);
    const inputKey = normalizeWorkspaceCatalogKey(resolvedInput);
    const targetKey = normalizeWorkspaceCatalogKey(targetRoot);
    const homeKey = this.homeKey();

    if (this.lastFingerprint === undefined) {
      await this.list();
    }

    await withSpiritConfigWriteLock(this.spiritDataDir, async () => {
      const current = await this.readRawConfigRecordStrict();
      if (!current) {
        return;
      }
      const existing = normalizeRecentWorkspaceList(current["recentWorkspaces"], homeKey);
      const nextRecent = existing.filter((entry) => {
        const entryKey = normalizeWorkspaceCatalogKey(entry);
        return entryKey !== inputKey && entryKey !== targetKey;
      });
      if (nextRecent.length === existing.length) {
        return;
      }
      this.invalidateConfigCache();
      await writeJsonAtomic(configFilePath(this.spiritDataDir), {
        ...current,
        recentWorkspaces: nextRecent,
      });
      this.invalidateConfigCache();
    });

    return this.notifyIfChanged();
  }
}
