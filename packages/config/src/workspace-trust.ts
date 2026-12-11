import { readFileSync, realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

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

const sessionAllow = new Map<string, string>();
const sessionDeny = new Map<string, string>();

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

export function loadWorkspaceCapabilityTrustStoreSync(
  spiritDataDir: string,
): WorkspaceCapabilityTrustStoreFile {
  try {
    return parseWorkspaceCapabilityTrustStore(
      readFileSync(workspaceCapabilityTrustPath(spiritDataDir), "utf8"),
    );
  } catch {
    return emptyStore();
  }
}

export async function loadWorkspaceCapabilityTrustStore(
  spiritDataDir: string,
): Promise<WorkspaceCapabilityTrustStoreFile> {
  try {
    return parseWorkspaceCapabilityTrustStore(
      await readFile(workspaceCapabilityTrustPath(spiritDataDir), "utf8"),
    );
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

function findPermanentRecord(
  store: WorkspaceCapabilityTrustStoreFile,
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
): WorkspaceCapabilityTrustRecord | undefined {
  const root = canonicalizeWorkspaceRoot(workspaceRoot);
  return store[kind].find((entry) => canonicalizeWorkspaceRoot(entry.workspaceRoot) === root);
}

export function findPermanentWorkspaceCapabilityTrustSync(
  spiritDataDir: string,
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
): WorkspaceCapabilityTrustRecord | undefined {
  return findPermanentRecord(
    loadWorkspaceCapabilityTrustStoreSync(spiritDataDir),
    kind,
    workspaceRoot,
  );
}

export async function findPermanentWorkspaceCapabilityTrust(
  spiritDataDir: string,
  kind: WorkspaceCapabilityKind,
  workspaceRoot: string,
): Promise<WorkspaceCapabilityTrustRecord | undefined> {
  return findPermanentRecord(
    await loadWorkspaceCapabilityTrustStore(spiritDataDir),
    kind,
    workspaceRoot,
  );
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
    const records = store[kind].filter(
      (entry) => canonicalizeWorkspaceRoot(entry.workspaceRoot) !== root,
    );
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
  const workspaceRoot = options.workspaceRoot?.trim();
  if (!workspaceRoot || !options.contentHash) {
    return { status: "none" };
  }

  const contentHash = options.contentHash;
  const permanent = await findPermanentWorkspaceCapabilityTrust(
    options.spiritDataDir,
    options.kind,
    workspaceRoot,
  );
  const hashChanged = Boolean(permanent && permanent.contentHash !== contentHash);

  if (permanent && permanent.contentHash === contentHash) {
    return { status: "allow", contentHash, hashChanged: false };
  }
  if (hasSessionCapabilityAllow(options.kind, workspaceRoot, contentHash)) {
    return { status: "allow", contentHash, hashChanged };
  }
  if (hasSessionCapabilityDeny(options.kind, workspaceRoot, contentHash)) {
    return { status: "denied" };
  }

  const items = typeof options.items === "function" ? options.items() : [...options.items];
  return {
    status: "needsPrompt",
    workspaceRoot: canonicalizeWorkspaceRoot(workspaceRoot),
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
