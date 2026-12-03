import { existsSync, readFileSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { writeJsonAtomic } from "./atomic-file.js";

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
  /** Optional on disk: files written before the tasks capability have no `tasks` key. */
  tasks?: WorkspaceCapabilityTrustRecord[];
  /** Optional on disk: files written before the mcp capability have no `mcp` key. */
  mcp?: WorkspaceCapabilityTrustRecord[];
}

const sessionAllow = new Map<string, string>();
const sessionDeny = new Map<string, string>();

export function workspaceCapabilityTrustPath(spiritDataDir: string): string {
  return join(spiritDataDir, WORKSPACE_CAPABILITY_TRUST_FILE);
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

function sessionKey(kind: WorkspaceCapabilityKind, workspaceRoot: string): string {
  return `${kind}\0${canonicalizeWorkspaceRoot(workspaceRoot)}`;
}

export function clearWorkspaceCapabilityTrustSessionForTests(): void {
  sessionAllow.clear();
  sessionDeny.clear();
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

function parseWorkspaceCapabilityTrustStore(raw: string): WorkspaceCapabilityTrustStoreFile {
  const parsed = JSON.parse(raw) as Partial<WorkspaceCapabilityTrustStoreFile>;
  return {
    version: WORKSPACE_CAPABILITY_TRUST_VERSION,
    hooks: normalizeTrustRecords(parsed.hooks),
    tasks: normalizeTrustRecords(parsed.tasks),
    mcp: normalizeTrustRecords(parsed.mcp),
  };
}

function emptyStore(): WorkspaceCapabilityTrustStoreFile {
  return {
    version: WORKSPACE_CAPABILITY_TRUST_VERSION,
    hooks: [],
    tasks: [],
    mcp: [],
  };
}

export function loadWorkspaceCapabilityTrustStoreSync(
  spiritDataDir: string,
): WorkspaceCapabilityTrustStoreFile {
  const filePath = workspaceCapabilityTrustPath(spiritDataDir);
  if (!existsSync(filePath)) {
    return emptyStore();
  }
  try {
    return parseWorkspaceCapabilityTrustStore(readFileSync(filePath, "utf8"));
  } catch {
    return emptyStore();
  }
}

export async function loadWorkspaceCapabilityTrustStore(
  spiritDataDir: string,
): Promise<WorkspaceCapabilityTrustStoreFile> {
  const filePath = workspaceCapabilityTrustPath(spiritDataDir);
  if (!existsSync(filePath)) {
    return emptyStore();
  }
  try {
    return parseWorkspaceCapabilityTrustStore(await readFile(filePath, "utf8"));
  } catch {
    return emptyStore();
  }
}

export async function saveWorkspaceCapabilityTrustStore(
  spiritDataDir: string,
  store: WorkspaceCapabilityTrustStoreFile,
): Promise<void> {
  await writeJsonAtomic(workspaceCapabilityTrustPath(spiritDataDir), store);
}

function recordsForKind(
  store: WorkspaceCapabilityTrustStoreFile,
  kind: WorkspaceCapabilityKind,
): WorkspaceCapabilityTrustRecord[] {
  if (kind === "hooks") {
    return store.hooks;
  }
  if (kind === "tasks") {
    return store.tasks ?? [];
  }
  return store.mcp ?? [];
}

function withKindRecords(
  store: WorkspaceCapabilityTrustStoreFile,
  kind: WorkspaceCapabilityKind,
  records: WorkspaceCapabilityTrustRecord[],
): WorkspaceCapabilityTrustStoreFile {
  if (kind === "hooks") {
    return {
      version: store.version,
      hooks: records,
      tasks: store.tasks ?? [],
      mcp: store.mcp ?? [],
    };
  }
  if (kind === "tasks") {
    return {
      version: store.version,
      hooks: store.hooks,
      tasks: records,
      mcp: store.mcp ?? [],
    };
  }
  return {
    version: store.version,
    hooks: store.hooks,
    tasks: store.tasks ?? [],
    mcp: records,
  };
}

export function findPermanentWorkspaceCapabilityTrustSync(
  spiritDataDir: string,
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
): WorkspaceCapabilityTrustRecord | undefined {
  const root = canonicalizeWorkspaceRoot(workspaceRoot);
  const store = loadWorkspaceCapabilityTrustStoreSync(spiritDataDir);
  return recordsForKind(store, kind).find(
    (entry) => canonicalizeWorkspaceRoot(entry.workspaceRoot) === root,
  );
}

export async function findPermanentWorkspaceCapabilityTrust(
  spiritDataDir: string,
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
): Promise<WorkspaceCapabilityTrustRecord | undefined> {
  const root = canonicalizeWorkspaceRoot(workspaceRoot);
  const store = await loadWorkspaceCapabilityTrustStore(spiritDataDir);
  return recordsForKind(store, kind).find(
    (entry) => canonicalizeWorkspaceRoot(entry.workspaceRoot) === root,
  );
}

export async function persistPermanentWorkspaceCapabilityTrust(
  spiritDataDir: string,
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
  contentHash: string,
): Promise<void> {
  const root = canonicalizeWorkspaceRoot(workspaceRoot);
  // Merge-on-write: load fresh so concurrent writers for other capabilities or roots survive.
  const store = await loadWorkspaceCapabilityTrustStore(spiritDataDir);
  const next: WorkspaceCapabilityTrustRecord = {
    workspaceRoot: root,
    contentHash,
    decision: "allow",
    decidedAt: new Date().toISOString(),
  };
  const records = recordsForKind(store, kind).filter(
    (entry) => canonicalizeWorkspaceRoot(entry.workspaceRoot) !== root,
  );
  records.push(next);
  await saveWorkspaceCapabilityTrustStore(spiritDataDir, withKindRecords(store, kind, records));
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

export async function applyWorkspaceCapabilityTrustDecision(options: {
  spiritDataDir: string;
  kind?: WorkspaceCapabilityKind;
  workspaceRoot: string;
  contentHash: string;
  decision: WorkspaceCapabilityTrustDecision;
}): Promise<"allow" | "deny"> {
  const kind = options.kind ?? "hooks";
  if (options.decision === "deny") {
    rememberSessionCapabilityDeny(kind, options.workspaceRoot, options.contentHash);
    return "deny";
  }
  if (options.decision === "alwaysTrust") {
    await persistPermanentWorkspaceCapabilityTrust(
      options.spiritDataDir,
      kind,
      options.workspaceRoot,
      options.contentHash,
    );
  }
  rememberSessionCapabilityAllow(kind, options.workspaceRoot, options.contentHash);
  return "allow";
}
