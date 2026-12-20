import { createHash, randomUUID } from "node:crypto";
import { readdir, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";

import { serializeByPath, writeJsonAtomic } from "@spiritagent/config/atomic-file";

export const DREAM_RETENTION_MS = 5 * 24 * 60 * 60 * 1000;
export const DREAM_LOG_MAX_FILES = 200;

const DREAMS_DIR_NAME = "dreams";
const DREAM_LOGS_DIR_NAME = "dream-logs";
const MAX_CACHED_DREAM_FILES = 64;
const DREAM_LOG_FILE_PATTERN = /^(\d+)-[0-9a-f-]+\.json$/i;

interface CachedDreamFileEntry {
  mtimeMs: number;
  ctimeMs: number;
  size: number;
  ino: number;
  file: HostDreamFile;
}

const dreamFileCache = new Map<string, CachedDreamFileEntry>();

function cloneDreamRecord(record: HostDreamRecord): HostDreamRecord {
  return {
    ...record,
    scope: { ...record.scope },
    ...(record.tags ? { tags: [...record.tags] } : {}),
    sourceSessions: record.sourceSessions.map((session) => ({ ...session })),
  };
}

function cloneDreamFile(file: HostDreamFile): HostDreamFile {
  return {
    version: 2,
    scope: { ...file.scope },
    records: file.records.map(cloneDreamRecord),
    sessionProgress: file.sessionProgress.map((entry) => ({ ...entry })),
  };
}

function setCachedDreamFile(filePath: string, entry: CachedDreamFileEntry): void {
  if (dreamFileCache.has(filePath)) {
    dreamFileCache.delete(filePath);
  } else if (dreamFileCache.size >= MAX_CACHED_DREAM_FILES) {
    const oldestKey = dreamFileCache.keys().next().value;
    if (oldestKey !== undefined) {
      dreamFileCache.delete(oldestKey);
    }
  }
  dreamFileCache.set(filePath, entry);
}

function isNodeErrnoException(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    (error as { code?: unknown }).code === code
  );
}

export interface HostDreamScope {
  workspaceRoot: string;
  gitBranch: string;
}

export type HostDreamRecordStatus = "active" | "superseded" | "deleted";

export interface HostDreamSourceSessionRef {
  sessionId: string;
  displayName?: string;
  savedAtUnixMs?: number;
}

export interface HostDreamSessionProgress {
  sessionId: string;
  displayName?: string;
  lastProcessedSavedAtUnixMs: number;
  lastProcessedMessageCount: number;
  lastProcessedPrefixHash: string;
  lastRunAtUnixMs: number;
  cooldownUntilUnixMs?: number;
}

export interface HostDreamRecord {
  id: string;
  scope: HostDreamScope;
  title: string;
  summary: string;
  details?: string;
  tags?: string[];
  status: HostDreamRecordStatus;
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
  expiresAtUnixMs: number;
  sourceSessions: HostDreamSourceSessionRef[];
}

export interface HostDreamListOptions {
  includeDeleted?: boolean;
  includeExpired?: boolean;
  nowUnixMs?: number;
}

export interface HostDreamRecordInput {
  title: string;
  summary: string;
  details?: string;
  tags?: string[];
  sourceSession?: HostDreamSourceSessionRef;
}

export interface HostDreamUpdateInput {
  id: string;
  title?: string;
  summary?: string;
  details?: string;
  tags?: string[];
  sourceSession?: HostDreamSourceSessionRef;
}

export interface HostDreamSessionProgressInput {
  sessionId: string;
  displayName?: string;
  lastProcessedSavedAtUnixMs: number;
  lastProcessedMessageCount: number;
  lastProcessedPrefixHash: string;
  lastRunAtUnixMs: number;
  cooldownUntilUnixMs?: number;
}

interface HostDreamFile {
  version: 2;
  scope: HostDreamScope;
  records: HostDreamRecord[];
  sessionProgress: HostDreamSessionProgress[];
}

export function dreamsDirPath(spiritDataDir: string): string {
  return path.join(spiritDataDir, DREAMS_DIR_NAME);
}

export function dreamLogsDirPath(spiritDataDir: string): string {
  return path.join(spiritDataDir, DREAM_LOGS_DIR_NAME);
}

export interface PruneDreamLogsOptions {
  nowUnixMs?: number;
  retentionMs?: number;
  maxFiles?: number;
}

/**
 * Prunes dream collector run logs in `<spiritDataDir>/dream-logs/` older than `retentionMs`
 * and caps the total retained matching log count to `maxFiles` (oldest first).
 * Only regular files matching `${startedAtUnixMs}-${runId}.json` are eligible for removal.
 */
export async function pruneDreamLogs(
  spiritDataDir: string,
  options: PruneDreamLogsOptions = {},
): Promise<number> {
  const logsDir = dreamLogsDirPath(spiritDataDir);
  let entries;
  try {
    entries = await readdir(logsDir, { withFileTypes: true });
  } catch (error) {
    if (isNodeErrnoException(error, "ENOENT")) {
      return 0;
    }
    throw error;
  }

  const nowUnixMs = options.nowUnixMs ?? Date.now();
  const retentionMs = options.retentionMs ?? DREAM_RETENTION_MS;
  const maxFiles = Math.max(0, Math.trunc(options.maxFiles ?? DREAM_LOG_MAX_FILES));
  const cutoffUnixMs = nowUnixMs - retentionMs;

  const toDelete: string[] = [];
  const retained: Array<{ name: string; timestampUnixMs: number }> = [];

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const match = DREAM_LOG_FILE_PATTERN.exec(entry.name);
    if (!match) {
      continue;
    }
    const timestampUnixMs = Number(match[1]);
    if (!Number.isFinite(timestampUnixMs)) {
      continue;
    }
    if (timestampUnixMs < cutoffUnixMs) {
      toDelete.push(entry.name);
    } else {
      retained.push({ name: entry.name, timestampUnixMs });
    }
  }

  if (retained.length > maxFiles) {
    retained.sort(
      (left, right) =>
        right.timestampUnixMs - left.timestampUnixMs || right.name.localeCompare(left.name),
    );
    for (let index = maxFiles; index < retained.length; index += 1) {
      toDelete.push(retained[index]!.name);
    }
  }

  let deletedCount = 0;
  for (const name of toDelete) {
    try {
      await unlink(path.join(logsDir, name));
      deletedCount += 1;
    } catch (error) {
      if (!isNodeErrnoException(error, "ENOENT")) {
        throw error;
      }
    }
  }
  return deletedCount;
}

export function createHostDreamStore(input: {
  spiritDataDir: string;
  scope: HostDreamScope;
}): HostDreamStore {
  return new HostDreamStore(input.spiritDataDir, normalizeDreamScope(input.scope));
}

export class HostDreamStore {
  private readonly filePath: string;

  constructor(
    spiritDataDir: string,
    private readonly scope: HostDreamScope,
  ) {
    this.filePath = path.join(dreamsDirPath(spiritDataDir), `${dreamScopeKey(scope)}.json`);
  }

  async list(options: HostDreamListOptions = {}): Promise<HostDreamRecord[]> {
    const file = await this.loadFile();
    return filterAndSortRecords(file.records, options);
  }

  async pruneAndList(
    options: HostDreamListOptions = {},
  ): Promise<{ prunedCount: number; records: HostDreamRecord[] }> {
    const now = options.nowUnixMs ?? Date.now();
    const { prunedCount, file } = await this.pruneFileIfNeeded(now);
    return {
      prunedCount,
      records: filterAndSortRecords(file.records, { ...options, nowUnixMs: now }),
    };
  }

  async read(id: string): Promise<HostDreamRecord | undefined> {
    const file = await this.loadFile();
    return file.records.find((record) => record.id === id);
  }

  async record(input: HostDreamRecordInput): Promise<HostDreamRecord> {
    return serializeByPath(this.filePath, async () => {
      const file = await this.loadFile();
      const now = Date.now();
      const details = normalizeOptionalText(input.details);
      const tags = normalizeTags(input.tags ?? []);
      const record: HostDreamRecord = {
        id: randomUUID(),
        scope: this.scope,
        title: normalizeNonEmpty(input.title, "title"),
        summary: normalizeNonEmpty(input.summary, "summary"),
        ...(details ? { details } : {}),
        ...(tags.length > 0 ? { tags } : {}),
        status: "active",
        createdAtUnixMs: now,
        updatedAtUnixMs: now,
        expiresAtUnixMs: now + DREAM_RETENTION_MS,
        sourceSessions: input.sourceSession ? [input.sourceSession] : [],
      };
      file.records.push(record);
      await this.saveFile(file);
      return record;
    });
  }

  async update(input: HostDreamUpdateInput): Promise<HostDreamRecord> {
    return serializeByPath(this.filePath, async () => {
      const file = await this.loadFile();
      const index = file.records.findIndex((record) => record.id === input.id);
      if (index < 0) {
        throw new Error(`Dream does not exist: ${input.id}`);
      }

      const now = Date.now();
      const current = file.records[index]!;
      const next: HostDreamRecord = {
        ...current,
        ...(input.title !== undefined ? { title: normalizeNonEmpty(input.title, "title") } : {}),
        ...(input.summary !== undefined
          ? { summary: normalizeNonEmpty(input.summary, "summary") }
          : {}),
        status: current.status === "deleted" ? "active" : current.status,
        updatedAtUnixMs: now,
        expiresAtUnixMs: now + DREAM_RETENTION_MS,
      };
      if (input.details !== undefined) {
        const details = normalizeOptionalText(input.details);
        if (details) {
          next.details = details;
        } else {
          delete next.details;
        }
      }
      if (input.tags !== undefined) {
        const tags = normalizeTags(input.tags);
        if (tags.length > 0) {
          next.tags = tags;
        } else {
          delete next.tags;
        }
      }
      if (input.sourceSession) {
        next.sourceSessions = appendSourceSession(next.sourceSessions, input.sourceSession);
      }
      file.records[index] = stripUndefinedRecordFields(next);
      await this.saveFile(file);
      return file.records[index]!;
    });
  }

  async delete(id: string, reason: string): Promise<HostDreamRecord> {
    return serializeByPath(this.filePath, async () => {
      const file = await this.loadFile();
      const index = file.records.findIndex((record) => record.id === id);
      if (index < 0) {
        throw new Error(`Dream does not exist: ${id}`);
      }
      const now = Date.now();
      file.records[index] = {
        ...file.records[index]!,
        status: "deleted",
        details: appendDetails(
          file.records[index]!.details,
          `Deleted: ${normalizeNonEmpty(reason, "reason")}`,
        ),
        updatedAtUnixMs: now,
        expiresAtUnixMs: now + DREAM_RETENTION_MS,
      };
      await this.saveFile(file);
      return file.records[index]!;
    });
  }

  async pruneExpired(nowUnixMs = Date.now()): Promise<number> {
    const { prunedCount } = await this.pruneFileIfNeeded(nowUnixMs);
    return prunedCount;
  }

  async pruneAndListSessionProgress(
    nowUnixMs = Date.now(),
  ): Promise<{ prunedCount: number; sessionProgress: HostDreamSessionProgress[] }> {
    const { prunedCount, file } = await this.pruneFileIfNeeded(nowUnixMs);
    return {
      prunedCount,
      sessionProgress: sortSessionProgress(file.sessionProgress),
    };
  }

  async listSessionProgress(): Promise<HostDreamSessionProgress[]> {
    const file = await this.loadFile();
    return sortSessionProgress(file.sessionProgress);
  }

  async readSessionProgress(sessionId: string): Promise<HostDreamSessionProgress | undefined> {
    const file = await this.loadFile();
    return file.sessionProgress.find((entry) => entry.sessionId === sessionId);
  }

  async upsertSessionProgress(
    input: HostDreamSessionProgressInput,
  ): Promise<HostDreamSessionProgress> {
    return serializeByPath(this.filePath, async () => {
      const file = await this.loadFile();
      const normalized = normalizeRequiredSessionProgressInput(input);
      const index = file.sessionProgress.findIndex(
        (entry) => entry.sessionId === normalized.sessionId,
      );
      if (index < 0) {
        file.sessionProgress.push(normalized);
        await this.saveFile(file);
        return normalized;
      }

      const current = file.sessionProgress[index]!;
      const next: HostDreamSessionProgress = {
        ...current,
        ...normalized,
        ...(normalized.displayName
          ? { displayName: normalized.displayName }
          : current.displayName
            ? { displayName: current.displayName }
            : {}),
      };
      if (!normalized.displayName && !current.displayName) {
        delete next.displayName;
      }
      if (
        normalized.cooldownUntilUnixMs === undefined &&
        current.cooldownUntilUnixMs === undefined
      ) {
        delete next.cooldownUntilUnixMs;
      }
      file.sessionProgress[index] = stripUndefinedSessionProgressFields(next);
      await this.saveFile(file);
      return file.sessionProgress[index]!;
    });
  }

  private async pruneFileIfNeeded(
    nowUnixMs: number,
  ): Promise<{ prunedCount: number; file: HostDreamFile }> {
    const current = await this.loadFile();
    if (!hasExpiredEntries(current, nowUnixMs)) {
      return { prunedCount: 0, file: current };
    }
    return serializeByPath(this.filePath, async () => {
      const file = await this.loadFile();
      const before = file.records.length;
      const progressBefore = file.sessionProgress.length;
      file.records = file.records.filter((record) => record.expiresAtUnixMs > nowUnixMs);
      const progressCutoffUnixMs = nowUnixMs - DREAM_RETENTION_MS;
      file.sessionProgress = file.sessionProgress.filter((progress) => {
        const latestUnixMs = Math.max(
          progress.lastRunAtUnixMs,
          progress.lastProcessedSavedAtUnixMs,
        );
        return latestUnixMs > progressCutoffUnixMs;
      });
      if (file.records.length !== before || file.sessionProgress.length !== progressBefore) {
        await this.saveFile(file);
      }
      return { prunedCount: before - file.records.length, file };
    });
  }

  private async loadFile(): Promise<HostDreamFile> {
    let stats;
    try {
      stats = await stat(this.filePath);
    } catch (error) {
      if (isNodeErrnoException(error, "ENOENT")) {
        dreamFileCache.delete(this.filePath);
        return { version: 2, scope: this.scope, records: [], sessionProgress: [] };
      }
      throw error;
    }

    const cached = dreamFileCache.get(this.filePath);
    if (
      cached &&
      cached.mtimeMs === stats.mtimeMs &&
      cached.ctimeMs === stats.ctimeMs &&
      cached.size === stats.size &&
      cached.ino === stats.ino
    ) {
      return cloneDreamFile(cached.file);
    }

    let raw: string;
    try {
      raw = await readFile(this.filePath, "utf8");
    } catch (error) {
      if (isNodeErrnoException(error, "ENOENT")) {
        dreamFileCache.delete(this.filePath);
        return { version: 2, scope: this.scope, records: [], sessionProgress: [] };
      }
      throw error;
    }

    let parsed: Partial<HostDreamFile>;
    try {
      parsed = JSON.parse(raw) as Partial<HostDreamFile>;
    } catch {
      dreamFileCache.delete(this.filePath);
      return { version: 2, scope: this.scope, records: [], sessionProgress: [] };
    }
    const normalized: HostDreamFile = {
      version: 2,
      scope: normalizeDreamScope(parsed.scope ?? this.scope),
      records: Array.isArray(parsed.records)
        ? parsed.records.map((record) => normalizeDreamRecord(record, this.scope))
        : [],
      sessionProgress: Array.isArray(parsed.sessionProgress)
        ? parsed.sessionProgress
            .map(normalizeSessionProgress)
            .filter((entry): entry is HostDreamSessionProgress => entry !== undefined)
        : [],
    };
    setCachedDreamFile(this.filePath, {
      mtimeMs: stats.mtimeMs,
      ctimeMs: stats.ctimeMs,
      size: stats.size,
      ino: stats.ino,
      file: normalized,
    });
    return cloneDreamFile(normalized);
  }

  private async saveFile(file: HostDreamFile): Promise<void> {
    try {
      await writeJsonAtomic(this.filePath, file);
      const stats = await stat(this.filePath);
      setCachedDreamFile(this.filePath, {
        mtimeMs: stats.mtimeMs,
        ctimeMs: stats.ctimeMs,
        size: stats.size,
        ino: stats.ino,
        file: cloneDreamFile(file),
      });
    } catch (error) {
      dreamFileCache.delete(this.filePath);
      throw error;
    }
  }
}

function hasExpiredEntries(file: HostDreamFile, nowUnixMs: number): boolean {
  for (const record of file.records) {
    if (record.expiresAtUnixMs <= nowUnixMs) {
      return true;
    }
  }
  const progressCutoffUnixMs = nowUnixMs - DREAM_RETENTION_MS;
  for (const progress of file.sessionProgress) {
    const latestUnixMs = Math.max(progress.lastRunAtUnixMs, progress.lastProcessedSavedAtUnixMs);
    if (latestUnixMs <= progressCutoffUnixMs) {
      return true;
    }
  }
  return false;
}

function filterAndSortRecords(
  records: readonly HostDreamRecord[],
  options: HostDreamListOptions,
): HostDreamRecord[] {
  const now = options.nowUnixMs ?? Date.now();
  return records
    .filter((record) => {
      if (!options.includeDeleted && record.status === "deleted") {
        return false;
      }
      if (!options.includeExpired && record.expiresAtUnixMs <= now) {
        return false;
      }
      return true;
    })
    .sort((left, right) => right.updatedAtUnixMs - left.updatedAtUnixMs);
}

function sortSessionProgress(
  sessionProgress: readonly HostDreamSessionProgress[],
): HostDreamSessionProgress[] {
  return [...sessionProgress].sort((left, right) => right.lastRunAtUnixMs - left.lastRunAtUnixMs);
}

function normalizeDreamScope(scope: Partial<HostDreamScope>): HostDreamScope {
  return {
    workspaceRoot: normalizeNonEmpty(scope.workspaceRoot, "workspaceRoot"),
    gitBranch: normalizeNonEmpty(scope.gitBranch, "gitBranch"),
  };
}

function dreamScopeKey(scope: HostDreamScope): string {
  return createHash("sha256")
    .update(`${scope.workspaceRoot}\0${scope.gitBranch}`)
    .digest("hex")
    .slice(0, 32);
}

function normalizeDreamRecord(value: unknown, fallbackScope: HostDreamScope): HostDreamRecord {
  const record =
    typeof value === "object" && value !== null ? (value as Partial<HostDreamRecord>) : {};
  const now = Date.now();
  const details = normalizeOptionalText(record.details);
  const tags = Array.isArray(record.tags) ? normalizeTags(record.tags) : [];
  return {
    id: normalizeOptionalText(record.id) ?? randomUUID(),
    scope: normalizeDreamScope(record.scope ?? fallbackScope),
    title: normalizeOptionalText(record.title) ?? "Untitled dream",
    summary: normalizeOptionalText(record.summary) ?? "",
    ...(details ? { details } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    status:
      record.status === "superseded" || record.status === "deleted" ? record.status : "active",
    createdAtUnixMs: normalizeUnixMs(record.createdAtUnixMs) ?? now,
    updatedAtUnixMs: normalizeUnixMs(record.updatedAtUnixMs) ?? now,
    expiresAtUnixMs: normalizeUnixMs(record.expiresAtUnixMs) ?? now + DREAM_RETENTION_MS,
    sourceSessions: Array.isArray(record.sourceSessions)
      ? record.sourceSessions
          .map(normalizeSourceSession)
          .filter((entry): entry is HostDreamSourceSessionRef => entry !== undefined)
      : [],
  };
}

function normalizeSourceSession(value: unknown): HostDreamSourceSessionRef | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const source = value as Partial<HostDreamSourceSessionRef>;
  const sessionId = normalizeOptionalText(source.sessionId);
  if (!sessionId) {
    return undefined;
  }
  const displayName = normalizeOptionalText(source.displayName);
  const savedAtUnixMs = normalizeUnixMs(source.savedAtUnixMs);
  return {
    sessionId,
    ...(displayName ? { displayName } : {}),
    ...(savedAtUnixMs !== undefined ? { savedAtUnixMs } : {}),
  };
}

function normalizeSessionProgress(value: unknown): HostDreamSessionProgress | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const progress = value as Partial<HostDreamSessionProgress>;
  const sessionId = normalizeOptionalText(progress.sessionId);
  const lastProcessedSavedAtUnixMs = normalizeUnixMs(progress.lastProcessedSavedAtUnixMs);
  const lastProcessedMessageCount = normalizeNonNegativeInt(progress.lastProcessedMessageCount);
  const lastProcessedPrefixHash = normalizeOptionalText(progress.lastProcessedPrefixHash);
  const lastRunAtUnixMs = normalizeUnixMs(progress.lastRunAtUnixMs);
  if (
    !sessionId ||
    lastProcessedSavedAtUnixMs === undefined ||
    lastProcessedMessageCount === undefined ||
    !lastProcessedPrefixHash ||
    lastRunAtUnixMs === undefined
  ) {
    return undefined;
  }
  const displayName = normalizeOptionalText(progress.displayName);
  const cooldownUntilUnixMs = normalizeUnixMs(progress.cooldownUntilUnixMs);
  return {
    sessionId,
    ...(displayName ? { displayName } : {}),
    lastProcessedSavedAtUnixMs,
    lastProcessedMessageCount,
    lastProcessedPrefixHash,
    lastRunAtUnixMs,
    ...(cooldownUntilUnixMs !== undefined ? { cooldownUntilUnixMs } : {}),
  };
}

function normalizeRequiredSessionProgressInput(
  value: HostDreamSessionProgressInput,
): HostDreamSessionProgress {
  const normalized = normalizeSessionProgress(value);
  if (!normalized) {
    throw new Error("Invalid session progress");
  }
  return normalized;
}

function normalizeTags(tags: string[]): string[] {
  return [...new Set(tags.map((tag) => tag.trim()).filter((tag) => tag.length > 0))].slice(0, 6);
}

function normalizeNonEmpty(value: unknown, field: string): string {
  const normalized = normalizeOptionalText(value);
  if (!normalized) {
    throw new Error(`${field} must not be empty`);
  }
  return normalized;
}

function normalizeOptionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function normalizeUnixMs(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? Math.trunc(value) : undefined;
}

function normalizeNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
}

function appendDetails(existing: string | undefined, addition: string): string {
  return [existing?.trim(), addition.trim()].filter(Boolean).join("\n");
}

function appendSourceSession(
  existing: HostDreamSourceSessionRef[],
  next: HostDreamSourceSessionRef,
): HostDreamSourceSessionRef[] {
  const index = existing.findIndex((entry) => entry.sessionId === next.sessionId);
  if (index < 0) {
    return [...existing, next];
  }
  const current = existing[index]!;
  const merged: HostDreamSourceSessionRef = {
    sessionId: current.sessionId,
    ...(next.displayName
      ? { displayName: next.displayName }
      : current.displayName
        ? { displayName: current.displayName }
        : {}),
    ...((next.savedAtUnixMs ?? current.savedAtUnixMs) !== undefined
      ? { savedAtUnixMs: Math.max(next.savedAtUnixMs ?? 0, current.savedAtUnixMs ?? 0) }
      : {}),
  };
  const nextEntries = [...existing];
  nextEntries[index] = merged;
  return nextEntries;
}

function stripUndefinedRecordFields(record: HostDreamRecord): HostDreamRecord {
  return JSON.parse(JSON.stringify(record)) as HostDreamRecord;
}

function stripUndefinedSessionProgressFields(
  progress: HostDreamSessionProgress,
): HostDreamSessionProgress {
  return JSON.parse(JSON.stringify(progress)) as HostDreamSessionProgress;
}
