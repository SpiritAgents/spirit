import { createHash } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, statSync, type BigIntStats } from "node:fs";
import path from "node:path";

import {
  HOOK_EVENT_NAMES,
  resolveHookCommandPath,
  type HooksConfigFile,
  type ResolvedHookDefinition,
} from "@spiritagent/agent-core";
import type {
  WorkspaceCapabilityTrustDecision,
  WorkspaceCapabilityTrustRequest,
  WorkspaceHookTrustListEntry,
} from "@spiritagent/api/workspace-trust";
import { evaluateWorkspaceCapabilityTrustGate } from "@spiritagent/config/workspace-trust";

import { isDeepFrozenHooksConfig, type LoadedHooksConfig } from "./loader.js";

const WORKSPACE_HASH_CACHE_MAX_ENTRIES = 64;
// Guard against same-tick overwrites on coarse filesystem mtime clocks (e.g. ext4 ~4ms, Windows ~15.6ms).
const RACY_STAT_MARGIN_MS = 25;

interface ScriptStatProbe {
  /** Unresolved command path (absolute or joined with workspaceConfigDir) so symlink retargets invalidate. */
  probePath: string;
  /** Canonical path hashed into contentHash for relative commands. */
  resolvedPath: string;
  isRelative: boolean;
  exists: boolean;
  isSymlink: boolean;
  linkDev: bigint;
  linkIno: bigint;
  linkMtimeNs: bigint;
  linkCtimeNs: bigint;
  dev: bigint;
  ino: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  cachedAtMs: number;
}

interface CachedWorkspaceHooksHash {
  /** Only populated when loaded.workspace was deep-frozen by loader.ts. */
  frozenWorkspaceRef: HooksConfigFile | undefined;
  workspaceJson: string;
  realConfigRoot: string | undefined;
  hasRelativeProbes: boolean;
  probes: readonly ScriptStatProbe[];
  contentHash: string;
}

const workspaceHooksHashCache = new Map<string, CachedWorkspaceHooksHash>();

function hasAnyWorkspaceHooks(loaded: LoadedHooksConfig): boolean {
  if (!loaded.workspaceConfigDir) {
    return false;
  }
  for (const event of HOOK_EVENT_NAMES) {
    const list = loaded.workspace.hooks[event];
    if (list && list.length > 0) {
      return true;
    }
  }
  return false;
}

function tryLstatSyncBigInt(targetPath: string): BigIntStats | undefined | "error" {
  try {
    return lstatSync(targetPath, { bigint: true, throwIfNoEntry: false });
  } catch {
    return "error";
  }
}

function tryStatSyncBigInt(targetPath: string): BigIntStats | undefined | "error" {
  try {
    return statSync(targetPath, { bigint: true, throwIfNoEntry: false });
  } catch {
    return "error";
  }
}

function tryRealpathSyncNative(targetPath: string): string | undefined {
  try {
    return realpathSync.native(targetPath);
  } catch {
    return undefined;
  }
}

function areScriptProbesValid(
  workspaceConfigDir: string,
  cached: CachedWorkspaceHooksHash,
): boolean {
  if (cached.hasRelativeProbes) {
    if (
      cached.realConfigRoot === undefined ||
      tryRealpathSyncNative(workspaceConfigDir) !== cached.realConfigRoot
    ) {
      return false;
    }
  }
  for (const probe of cached.probes) {
    const lst = tryLstatSyncBigInt(probe.probePath);
    if (lst === "error") {
      return false;
    }
    if (!probe.exists) {
      if (lst !== undefined) {
        return false;
      }
      continue;
    }
    if (!lst) {
      return false;
    }
    const isSymlink = lst.isSymbolicLink();
    if (isSymlink !== probe.isSymlink) {
      return false;
    }
    let st: BigIntStats;
    if (isSymlink) {
      if (
        lst.dev !== probe.linkDev ||
        lst.ino !== probe.linkIno ||
        lst.mtimeNs !== probe.linkMtimeNs ||
        lst.ctimeNs !== probe.linkCtimeNs
      ) {
        return false;
      }
      const linkMtimeMs = Number(lst.mtimeNs / 1_000_000n);
      if (probe.cachedAtMs - linkMtimeMs < RACY_STAT_MARGIN_MS) {
        return false;
      }
      const target = tryStatSyncBigInt(probe.probePath);
      if (!target || target === "error") {
        return false;
      }
      st = target;
    } else {
      st = lst;
    }
    if (
      st.dev !== probe.dev ||
      st.ino !== probe.ino ||
      st.size !== probe.size ||
      st.mtimeNs !== probe.mtimeNs ||
      st.ctimeNs !== probe.ctimeNs
    ) {
      return false;
    }
    const mtimeMs = Number(st.mtimeNs / 1_000_000n);
    if (probe.cachedAtMs - mtimeMs < RACY_STAT_MARGIN_MS) {
      return false;
    }
    // Verify canonical target path for relative commands so parent-directory symlink swaps invalidate.
    if (probe.isRelative && tryRealpathSyncNative(probe.probePath) !== probe.resolvedPath) {
      return false;
    }
  }
  return true;
}

function isRelativeHookCommand(command: string): boolean {
  const trimmed = command.trim();
  return !trimmed.startsWith("/") && !/^[A-Za-z]:\\/u.test(trimmed);
}

function commandProbePath(workspaceConfigDir: string, command: string): string {
  const trimmed = command.trim();
  if (!isRelativeHookCommand(trimmed)) {
    return trimmed;
  }
  return path.resolve(workspaceConfigDir, trimmed);
}

function setBoundedHashCache(key: string, value: CachedWorkspaceHooksHash): void {
  if (workspaceHooksHashCache.has(key)) {
    workspaceHooksHashCache.delete(key);
  } else if (workspaceHooksHashCache.size >= WORKSPACE_HASH_CACHE_MAX_ENTRIES) {
    const oldest = workspaceHooksHashCache.keys().next().value;
    if (oldest !== undefined) {
      workspaceHooksHashCache.delete(oldest);
    }
  }
  workspaceHooksHashCache.set(key, value);
}

export interface WorkspaceCapabilityTrustReply {
  decision: WorkspaceCapabilityTrustDecision;
  /** A host policy or lack of a recipient never constitutes a user trust decision. */
  synthetic?: boolean;
}

export type RequestWorkspaceCapabilityTrust = (
  request: WorkspaceCapabilityTrustRequest,
) => Promise<WorkspaceCapabilityTrustReply>;

export function listWorkspaceHookTrustEntries(
  loaded: LoadedHooksConfig,
): WorkspaceHookTrustListEntry[] {
  if (!loaded.workspaceConfigDir) {
    return [];
  }
  const entries: WorkspaceHookTrustListEntry[] = [];
  for (const event of HOOK_EVENT_NAMES) {
    for (const entry of loaded.workspace.hooks[event] ?? []) {
      let resolvedPath = entry.command;
      try {
        resolvedPath = resolveHookCommandPath({
          ...entry,
          scope: "workspace",
          configDir: loaded.workspaceConfigDir,
          ...(entry.timeout !== undefined ? { timeout: entry.timeout } : {}),
        });
      } catch {
        // Keep command string when path escapes / cannot resolve.
      }
      entries.push({
        event,
        command: entry.command,
        resolvedPath,
      });
    }
  }
  return entries;
}

export function computeWorkspaceHooksContentHash(loaded: LoadedHooksConfig): string | undefined {
  if (!hasAnyWorkspaceHooks(loaded)) {
    if (loaded.workspaceConfigDir) {
      workspaceHooksHashCache.delete(path.resolve(loaded.workspaceConfigDir));
    }
    return undefined;
  }

  const workspaceConfigDir = loaded.workspaceConfigDir!;
  const cacheKey = path.resolve(workspaceConfigDir);
  const cached = workspaceHooksHashCache.get(cacheKey);
  const isDeepFrozen = isDeepFrozenHooksConfig(loaded.workspace);
  let workspaceJson: string | undefined;

  if (cached) {
    const configMatches =
      isDeepFrozen && cached.frozenWorkspaceRef === loaded.workspace
        ? true
        : (workspaceJson = JSON.stringify(loaded.workspace)) === cached.workspaceJson;
    if (configMatches && areScriptProbesValid(workspaceConfigDir, cached)) {
      return cached.contentHash;
    }
  }

  const readStartedAtMs = Date.now();
  const entries: WorkspaceHookTrustListEntry[] = [];
  const probes: ScriptStatProbe[] = [];
  let cacheable = true;
  let hasRelativeProbes = false;

  for (const event of HOOK_EVENT_NAMES) {
    for (const entry of loaded.workspace.hooks[event] ?? []) {
      let resolvedPath = entry.command;
      let resolvedOk = false;
      try {
        resolvedPath = resolveHookCommandPath({
          ...entry,
          scope: "workspace",
          configDir: workspaceConfigDir,
          ...(entry.timeout !== undefined ? { timeout: entry.timeout } : {}),
        });
        resolvedOk = true;
      } catch {
        // Keep command string when path escapes / cannot resolve.
        cacheable = false;
      }
      entries.push({
        event,
        command: entry.command,
        resolvedPath,
      });
      if (resolvedOk) {
        const isRelative = isRelativeHookCommand(entry.command);
        if (isRelative) {
          hasRelativeProbes = true;
        }
        probes.push({
          probePath: commandProbePath(workspaceConfigDir, entry.command),
          resolvedPath,
          isRelative,
          exists: false,
          isSymlink: false,
          linkDev: 0n,
          linkIno: 0n,
          linkMtimeNs: 0n,
          linkCtimeNs: 0n,
          dev: 0n,
          ino: 0n,
          size: 0n,
          mtimeNs: 0n,
          ctimeNs: 0n,
          cachedAtMs: 0,
        });
      }
    }
  }

  if (entries.length === 0) {
    workspaceHooksHashCache.delete(cacheKey);
    return undefined;
  }

  const serializedWorkspace = workspaceJson ?? JSON.stringify(loaded.workspace);
  const hash = createHash("sha256");
  hash.update(serializedWorkspace);

  let probeIndex = 0;
  for (const entry of entries) {
    hash.update("\0");
    hash.update(entry.event);
    hash.update("\0");
    hash.update(entry.command);
    hash.update("\0");
    hash.update(entry.resolvedPath);
    hash.update("\0");

    const st = tryStatSyncBigInt(entry.resolvedPath);
    if (st && st !== "error") {
      try {
        hash.update(readFileSync(entry.resolvedPath));
        if (cacheable && probeIndex < probes.length) {
          const probe = probes[probeIndex]!;
          const lst = tryLstatSyncBigInt(probe.probePath);
          if (!lst || lst === "error") {
            cacheable = false;
          } else {
            probe.exists = true;
            probe.isSymlink = lst.isSymbolicLink();
            if (probe.isSymlink) {
              probe.linkDev = lst.dev;
              probe.linkIno = lst.ino;
              probe.linkMtimeNs = lst.mtimeNs;
              probe.linkCtimeNs = lst.ctimeNs;
            }
            probe.dev = st.dev;
            probe.ino = st.ino;
            probe.size = st.size;
            probe.mtimeNs = st.mtimeNs;
            probe.ctimeNs = st.ctimeNs;
            probe.cachedAtMs = readStartedAtMs;
          }
        }
      } catch {
        hash.update("<unreadable>");
        cacheable = false;
      }
    } else if (st === undefined) {
      hash.update("<missing>");
      if (cacheable && probeIndex < probes.length) {
        const probe = probes[probeIndex]!;
        const lst = tryLstatSyncBigInt(probe.probePath);
        if (lst === undefined) {
          probe.exists = false;
          probe.cachedAtMs = readStartedAtMs;
        } else {
          // Broken symlink or unexpected stat mismatch: skip caching to stay exact.
          cacheable = false;
        }
      }
    } else {
      hash.update("<missing>");
      cacheable = false;
    }
    probeIndex += 1;
  }

  const realConfigRoot = hasRelativeProbes ? tryRealpathSyncNative(workspaceConfigDir) : undefined;
  if (hasRelativeProbes && realConfigRoot === undefined) {
    cacheable = false;
  }

  const contentHash = hash.digest("hex");
  if (cacheable) {
    setBoundedHashCache(cacheKey, {
      frozenWorkspaceRef: isDeepFrozen ? loaded.workspace : undefined,
      workspaceJson: serializedWorkspace,
      realConfigRoot,
      hasRelativeProbes,
      probes,
      contentHash,
    });
  } else {
    workspaceHooksHashCache.delete(cacheKey);
  }
  return contentHash;
}

export type WorkspaceHooksTrustGateResult =
  | { status: "noWorkspaceHooks" }
  | { status: "allow"; contentHash: string; hashChanged: boolean }
  | { status: "denied" }
  | {
      status: "needsPrompt";
      request: WorkspaceCapabilityTrustRequest;
    };

export async function evaluateWorkspaceHooksTrustGate(options: {
  spiritDataDir: string;
  workspaceRoot: string | undefined;
  loaded: LoadedHooksConfig;
}): Promise<WorkspaceHooksTrustGateResult> {
  if (!options.loaded.workspaceConfigDir) {
    return { status: "noWorkspaceHooks" };
  }
  const contentHash = computeWorkspaceHooksContentHash(options.loaded);
  const gate = await evaluateWorkspaceCapabilityTrustGate({
    spiritDataDir: options.spiritDataDir,
    kind: "hooks",
    workspaceRoot: options.workspaceRoot,
    contentHash,
    items: () => listWorkspaceHookTrustEntries(options.loaded),
  });
  if (gate.status === "none") {
    return { status: "noWorkspaceHooks" };
  }
  if (gate.status === "needsPrompt") {
    return {
      status: "needsPrompt",
      request: {
        workspaceRoot: gate.workspaceRoot,
        contentHash: gate.contentHash,
        hashChanged: gate.hashChanged,
        hooks: gate.items,
      },
    };
  }
  return gate;
}

export function filterDefinitionsByWorkspaceTrust(
  definitions: ResolvedHookDefinition[],
  workspaceAllowed: boolean,
): ResolvedHookDefinition[] {
  if (workspaceAllowed) {
    return definitions;
  }
  return definitions.filter((definition) => definition.scope !== "workspace");
}
