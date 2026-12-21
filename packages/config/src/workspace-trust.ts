import { readFileSync, realpathSync, statSync, type BigIntStats } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import { writeJsonAtomic } from "./atomic-file.js";
import { withFileWriteLock } from "./write-lock.js";

export type WorkspaceCapabilityKind = "hooks" | "tasks" | "mcp";
export type WorkspaceCapabilityTrustDecision = "allowOnce" | "deny" | "alwaysTrust";

export const WORKSPACE_CAPABILITY_TRUST_FILE = "workspace-capability-trust.json";
export const WORKSPACE_CAPABILITY_TRUST_VERSION = 1 as const;

export interface WorkspaceCapabilityTrustRecord {
  workspaceRoot: string;
  contentHash: string;
  decision: "allow";
  decidedAt: string;
}

export interface WorkspaceCapabilityTrustStoreFile {
  version: typeof WORKSPACE_CAPABILITY_TRUST_VERSION;
  hooks: WorkspaceCapabilityTrustRecord[];
  tasks: WorkspaceCapabilityTrustRecord[];
  mcp: WorkspaceCapabilityTrustRecord[];
}

export type WorkspaceCapabilityTrustGateResult<TItem> =
  | { status: "none" }
  | { status: "allow"; contentHash: string; hashChanged: boolean }
  | { status: "denied" }
  | {
      status: "needsPrompt";
      workspaceRoot: string;
      contentHash: string;
      hashChanged: boolean;
      items: TItem[];
    };

const MAX_TRUST_STORE_CACHE_ENTRIES = 64;
const MAX_CANONICAL_ENTRY_CACHE_ENTRIES = 512;
const CANONICAL_FALLBACK_TTL_MS = 5_000;

interface CachedCanonicalIndex {
  map: Map<string, WorkspaceCapabilityTrustRecord>;
  expiresAt: number;
}

interface CachedTrustStoreEntry {
  statKey: string;
  store: WorkspaceCapabilityTrustStoreFile;
  exactByKind: Record<WorkspaceCapabilityKind, Map<string, WorkspaceCapabilityTrustRecord>>;
  canonicalByKind: Partial<Record<WorkspaceCapabilityKind, CachedCanonicalIndex>>;
}

const sessionAllow = new Map<string, string>();
const sessionDeny = new Map<string, string>();
const trustStoreCache = new Map<string, CachedTrustStoreEntry>();
const storedRootRealpathCache = new Map<string, { resolved: string; expiresAt: number }>();

function statCacheKey(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}`;
}

function buildExactIndex(
  records: readonly WorkspaceCapabilityTrustRecord[],
): Map<string, WorkspaceCapabilityTrustRecord> {
  const index = new Map<string, WorkspaceCapabilityTrustRecord>();
  for (const record of records) {
    if (!index.has(record.workspaceRoot)) {
      index.set(record.workspaceRoot, record);
    }
  }
  return index;
}

function createCachedTrustStoreEntry(
  statKey: string,
  store: WorkspaceCapabilityTrustStoreFile,
): CachedTrustStoreEntry {
  return {
    statKey,
    store,
    exactByKind: {
      hooks: buildExactIndex(store.hooks),
      tasks: buildExactIndex(store.tasks),
      mcp: buildExactIndex(store.mcp),
    },
    canonicalByKind: {},
  };
}

function storeCachedTrustEntry(fileKey: string, entry: CachedTrustStoreEntry): void {
  trustStoreCache.delete(fileKey);
  if (trustStoreCache.size >= MAX_TRUST_STORE_CACHE_ENTRIES) {
    const oldest = trustStoreCache.keys().next().value;
    if (oldest !== undefined) {
      trustStoreCache.delete(oldest);
    }
  }
  trustStoreCache.set(fileKey, entry);
}

function cloneTrustStore(
  store: WorkspaceCapabilityTrustStoreFile,
): WorkspaceCapabilityTrustStoreFile {
  return {
    version: store.version,
    hooks: store.hooks.map((record) => ({ ...record })),
    tasks: store.tasks.map((record) => ({ ...record })),
    mcp: store.mcp.map((record) => ({ ...record })),
  };
}

function canonicalizeStoredEntryRoot(workspaceRoot: string, now: number): string {
  const cached = storedRootRealpathCache.get(workspaceRoot);
  if (cached && cached.expiresAt > now) {
    return cached.resolved;
  }
  const resolved = canonicalizeWorkspaceRoot(workspaceRoot);
  storedRootRealpathCache.delete(workspaceRoot);
  if (storedRootRealpathCache.size >= MAX_CANONICAL_ENTRY_CACHE_ENTRIES) {
    const oldest = storedRootRealpathCache.keys().next().value;
    if (oldest !== undefined) {
      storedRootRealpathCache.delete(oldest);
    }
  }
  storedRootRealpathCache.set(workspaceRoot, {
    resolved,
    expiresAt: now + CANONICAL_FALLBACK_TTL_MS,
  });
  return resolved;
}

export function workspaceCapabilityTrustPath(spiritDataDir: string): string {
  return join(spiritDataDir, WORKSPACE_CAPABILITY_TRUST_FILE);
}

export function workspaceCapabilityTrustLockPath(spiritDataDir: string): string {
  return `${workspaceCapabilityTrustPath(spiritDataDir)}.lock`;
}

export function canonicalizeWorkspaceRoot(workspaceRoot: string): string {
  const trimmed = workspaceRoot.trim();
  if (!trimmed) {
    return trimmed;
  }
  try {
    return realpathSync.native(trimmed);
  } catch {
    return trimmed;
  }
}

function sessionKeyForCanonicalRoot(kind: WorkspaceCapabilityKind, canonicalRoot: string): string {
  return `${kind}\0${canonicalRoot}`;
}

function sessionKey(kind: WorkspaceCapabilityKind, workspaceRoot: string): string {
  return sessionKeyForCanonicalRoot(kind, canonicalizeWorkspaceRoot(workspaceRoot));
}

export function clearWorkspaceCapabilityTrustSessionForTests(): void {
  sessionAllow.clear();
  sessionDeny.clear();
  trustStoreCache.clear();
  storedRootRealpathCache.clear();
}

function normalizeTrustRecords(value: unknown): WorkspaceCapabilityTrustRecord[] {
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is WorkspaceCapabilityTrustRecord =>
          typeof entry?.workspaceRoot === "string" &&
          typeof entry?.contentHash === "string" &&
          entry.decision === "allow" &&
          typeof entry?.decidedAt === "string",
      )
    : [];
}

function emptyStore(): WorkspaceCapabilityTrustStoreFile {
  return {
    version: WORKSPACE_CAPABILITY_TRUST_VERSION,
    hooks: [],
    tasks: [],
    mcp: [],
  };
}

function parseWorkspaceCapabilityTrustStore(raw: string): WorkspaceCapabilityTrustStoreFile {
  try {
    const parsed = JSON.parse(raw) as Partial<WorkspaceCapabilityTrustStoreFile>;
    return {
      version: WORKSPACE_CAPABILITY_TRUST_VERSION,
      hooks: normalizeTrustRecords(parsed.hooks),
      tasks: normalizeTrustRecords(parsed.tasks),
      mcp: normalizeTrustRecords(parsed.mcp),
    };
  } catch {
    return emptyStore();
  }
}

function loadCachedTrustStoreSync(spiritDataDir: string): CachedTrustStoreEntry | undefined {
  const filePath = workspaceCapabilityTrustPath(spiritDataDir);
  const fileKey = resolve(filePath);
  let info: BigIntStats;
  try {
    info = statSync(filePath, { bigint: true });
  } catch {
    trustStoreCache.delete(fileKey);
    return undefined;
  }

  const statKey = statCacheKey(info);
  const cached = trustStoreCache.get(fileKey);
  if (cached && cached.statKey === statKey) {
    return cached;
  }

  try {
    const store = parseWorkspaceCapabilityTrustStore(readFileSync(filePath, "utf8"));
    const entry = createCachedTrustStoreEntry(statKey, store);
    storeCachedTrustEntry(fileKey, entry);
    return entry;
  } catch {
    trustStoreCache.delete(fileKey);
    return undefined;
  }
}

async function loadCachedTrustStore(
  spiritDataDir: string,
): Promise<CachedTrustStoreEntry | undefined> {
  const filePath = workspaceCapabilityTrustPath(spiritDataDir);
  const fileKey = resolve(filePath);
  let info: BigIntStats;
  try {
    info = await stat(filePath, { bigint: true });
  } catch {
    trustStoreCache.delete(fileKey);
    return undefined;
  }

  const statKey = statCacheKey(info);
  const cached = trustStoreCache.get(fileKey);
  if (cached && cached.statKey === statKey) {
    return cached;
  }

  try {
    const store = parseWorkspaceCapabilityTrustStore(await readFile(filePath, "utf8"));
    const entry = createCachedTrustStoreEntry(statKey, store);
    storeCachedTrustEntry(fileKey, entry);
    return entry;
  } catch {
    trustStoreCache.delete(fileKey);
    return undefined;
  }
}

export function loadWorkspaceCapabilityTrustStoreSync(
  spiritDataDir: string,
): WorkspaceCapabilityTrustStoreFile {
  const cached = loadCachedTrustStoreSync(spiritDataDir);
  return cached ? cloneTrustStore(cached.store) : emptyStore();
}

export async function loadWorkspaceCapabilityTrustStore(
  spiritDataDir: string,
): Promise<WorkspaceCapabilityTrustStoreFile> {
  const cached = await loadCachedTrustStore(spiritDataDir);
  return cached ? cloneTrustStore(cached.store) : emptyStore();
}

export async function saveWorkspaceCapabilityTrustStore(
  spiritDataDir: string,
  store: WorkspaceCapabilityTrustStoreFile,
): Promise<void> {
  const filePath = workspaceCapabilityTrustPath(spiritDataDir);
  const fileKey = resolve(filePath);
  trustStoreCache.delete(fileKey);
  try {
    await writeJsonAtomic(filePath, store);
  } finally {
    trustStoreCache.delete(fileKey);
  }
}

function findPermanentRecordInCachedEntry(
  cached: CachedTrustStoreEntry | undefined,
  kind: WorkspaceCapabilityKind,
  canonicalRoot: string,
): WorkspaceCapabilityTrustRecord | undefined {
  if (!cached) {
    return undefined;
  }
  // Fast path: writes persist canonical paths, so check exact string equality first.
  const exact = cached.exactByKind[kind].get(canonicalRoot);
  if (exact) {
    return exact;
  }

  const records = cached.store[kind];
  if (records.length === 0) {
    return undefined;
  }

  // Fallback for manually edited or pre-existing non-canonical entries, bounded with a short TTL.
  const now = Date.now();
  let canonicalIndex = cached.canonicalByKind[kind];
  if (!canonicalIndex || canonicalIndex.expiresAt <= now) {
    const map = new Map<string, WorkspaceCapabilityTrustRecord>();
    for (const entry of records) {
      const resolved = canonicalizeStoredEntryRoot(entry.workspaceRoot, now);
      if (!map.has(resolved)) {
        map.set(resolved, entry);
      }
    }
    canonicalIndex = { map, expiresAt: now + CANONICAL_FALLBACK_TTL_MS };
    cached.canonicalByKind[kind] = canonicalIndex;
  }
  return canonicalIndex.map.get(canonicalRoot);
}

export function findPermanentWorkspaceCapabilityTrustSync(
  spiritDataDir: string,
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
): WorkspaceCapabilityTrustRecord | undefined {
  const record = findPermanentRecordInCachedEntry(
    loadCachedTrustStoreSync(spiritDataDir),
    kind,
    canonicalizeWorkspaceRoot(workspaceRoot),
  );
  return record ? { ...record } : undefined;
}

export async function findPermanentWorkspaceCapabilityTrust(
  spiritDataDir: string,
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
): Promise<WorkspaceCapabilityTrustRecord | undefined> {
  const record = findPermanentRecordInCachedEntry(
    await loadCachedTrustStore(spiritDataDir),
    kind,
    canonicalizeWorkspaceRoot(workspaceRoot),
  );
  return record ? { ...record } : undefined;
}

export async function persistPermanentWorkspaceCapabilityTrust(
  spiritDataDir: string,
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
  contentHash: string,
): Promise<void> {
  const root = canonicalizeWorkspaceRoot(workspaceRoot);
  await withFileWriteLock(workspaceCapabilityTrustLockPath(spiritDataDir), async () => {
    // Merge-on-write under cross-process lock so concurrent writers for other capabilities or roots survive.
    const store = await loadWorkspaceCapabilityTrustStore(spiritDataDir);
    const next: WorkspaceCapabilityTrustRecord = {
      workspaceRoot: root,
      contentHash,
      decision: "allow",
      decidedAt: new Date().toISOString(),
    };
    const records = store[kind].filter((entry) => {
      if (entry.workspaceRoot === root) {
        return false;
      }
      return canonicalizeWorkspaceRoot(entry.workspaceRoot) !== root;
    });
    records.push(next);
    await saveWorkspaceCapabilityTrustStore(spiritDataDir, {
      ...store,
      [kind]: records,
    });
  });
}

export function rememberSessionCapabilityAllow(
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
  contentHash: string,
): void {
  sessionAllow.set(sessionKey(kind, workspaceRoot), contentHash);
}

export function hasSessionCapabilityAllow(
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
  contentHash: string,
): boolean {
  return sessionAllow.get(sessionKey(kind, workspaceRoot)) === contentHash;
}

export function rememberSessionCapabilityDeny(
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
  contentHash: string,
): void {
  sessionDeny.set(sessionKey(kind, workspaceRoot), contentHash);
}

export function hasSessionCapabilityDeny(
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
  contentHash: string,
): boolean {
  return sessionDeny.get(sessionKey(kind, workspaceRoot)) === contentHash;
}

export async function evaluateWorkspaceCapabilityTrustGate<TItem>(options: {
  spiritDataDir: string;
  kind: WorkspaceCapabilityKind;
  workspaceRoot: string | undefined;
  contentHash: string | undefined;
  items: readonly TItem[] | (() => TItem[]);
}): Promise<WorkspaceCapabilityTrustGateResult<TItem>> {
  const trimmedRoot = options.workspaceRoot?.trim();
  if (!trimmedRoot || !options.contentHash) {
    return { status: "none" };
  }

  const canonicalRoot = canonicalizeWorkspaceRoot(trimmedRoot);
  const contentHash = options.contentHash;
  const cachedStore = await loadCachedTrustStore(options.spiritDataDir);
  const permanent = findPermanentRecordInCachedEntry(cachedStore, options.kind, canonicalRoot);
  const hashChanged = Boolean(permanent && permanent.contentHash !== contentHash);

  if (permanent && permanent.contentHash === contentHash) {
    return { status: "allow", contentHash, hashChanged: false };
  }
  const key = sessionKeyForCanonicalRoot(options.kind, canonicalRoot);
  if (sessionAllow.get(key) === contentHash) {
    return { status: "allow", contentHash, hashChanged };
  }
  if (sessionDeny.get(key) === contentHash) {
    return { status: "denied" };
  }

  const items = typeof options.items === "function" ? options.items() : [...options.items];
  return {
    status: "needsPrompt",
    workspaceRoot: canonicalRoot,
    contentHash,
    hashChanged,
    items,
  };
}

export async function applyWorkspaceCapabilityTrustDecision(options: {
  spiritDataDir: string;
  kind?: WorkspaceCapabilityKind;
  workspaceRoot: string;
  contentHash: string;
  decision: WorkspaceCapabilityTrustDecision;
}): Promise<"allow" | "deny"> {
  const kind = options.kind ?? "hooks";
  const canonicalRoot = canonicalizeWorkspaceRoot(options.workspaceRoot);
  const key = sessionKeyForCanonicalRoot(kind, canonicalRoot);
  if (options.decision === "deny") {
    sessionDeny.set(key, options.contentHash);
    return "deny";
  }
  if (options.decision === "alwaysTrust") {
    await persistPermanentWorkspaceCapabilityTrust(
      options.spiritDataDir,
      kind,
      canonicalRoot,
      options.contentHash,
    );
  }
  sessionAllow.set(key, options.contentHash);
  return "allow";
}
