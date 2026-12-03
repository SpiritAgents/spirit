import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import {
  HOOK_EVENT_NAMES,
  resolveHookCommandPath,
  type ResolvedHookDefinition,
} from "@spiritagent/agent-core";
import {
  applyWorkspaceCapabilityTrustDecision,
  canonicalizeWorkspaceRoot,
  clearWorkspaceCapabilityTrustSessionForTests,
  findPermanentWorkspaceCapabilityTrust,
  findPermanentWorkspaceCapabilityTrustSync,
  hasSessionCapabilityAllow,
  hasSessionCapabilityDeny,
  loadWorkspaceCapabilityTrustStore,
  loadWorkspaceCapabilityTrustStoreSync,
  persistPermanentWorkspaceCapabilityTrust,
  rememberSessionCapabilityAllow,
  rememberSessionCapabilityDeny,
  saveWorkspaceCapabilityTrustStore,
  WORKSPACE_CAPABILITY_TRUST_FILE,
  WORKSPACE_CAPABILITY_TRUST_VERSION,
  workspaceCapabilityTrustPath,
  type WorkspaceCapabilityTrustRecord,
  type WorkspaceCapabilityTrustStoreFile,
} from "@spiritagent/config/workspace-trust";

import type { LoadedHooksConfig } from "./loader.js";
import type {
  WorkspaceCapabilityTrustDecision,
  WorkspaceCapabilityTrustRequest,
  WorkspaceHookTrustListEntry,
} from "@spiritagent/api/workspace-trust";

export type {
  WorkspaceCapabilityKind,
  WorkspaceCapabilityTrustDecision,
  WorkspaceCapabilityTrustRequest,
  WorkspaceHookTrustListEntry,
  WorkspaceMcpTrustListEntry,
  WorkspaceTaskTrustListEntry,
} from "@spiritagent/api/workspace-trust";

export {
  applyWorkspaceCapabilityTrustDecision,
  canonicalizeWorkspaceRoot,
  clearWorkspaceCapabilityTrustSessionForTests,
  findPermanentWorkspaceCapabilityTrust,
  findPermanentWorkspaceCapabilityTrustSync,
  hasSessionCapabilityAllow,
  hasSessionCapabilityDeny,
  loadWorkspaceCapabilityTrustStore,
  loadWorkspaceCapabilityTrustStoreSync,
  persistPermanentWorkspaceCapabilityTrust,
  rememberSessionCapabilityAllow,
  rememberSessionCapabilityDeny,
  saveWorkspaceCapabilityTrustStore,
  WORKSPACE_CAPABILITY_TRUST_FILE,
  WORKSPACE_CAPABILITY_TRUST_VERSION,
  workspaceCapabilityTrustPath,
  type WorkspaceCapabilityTrustRecord,
  type WorkspaceCapabilityTrustStoreFile,
};

export type RequestWorkspaceCapabilityTrust = (
  request: WorkspaceCapabilityTrustRequest,
) => Promise<WorkspaceCapabilityTrustDecision>;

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
  const entries = listWorkspaceHookTrustEntries(loaded);
  if (entries.length === 0) {
    return undefined;
  }

  const hash = createHash("sha256");
  hash.update(JSON.stringify(loaded.workspace));
  for (const entry of entries) {
    hash.update("\0");
    hash.update(entry.event);
    hash.update("\0");
    hash.update(entry.command);
    hash.update("\0");
    hash.update(entry.resolvedPath);
    hash.update("\0");
    if (existsSync(entry.resolvedPath)) {
      try {
        hash.update(readFileSync(entry.resolvedPath));
      } catch {
        hash.update("<unreadable>");
      }
    } else {
      hash.update("<missing>");
    }
  }
  return hash.digest("hex");
}

export async function findPermanentWorkspaceHooksTrust(
  spiritDataDir: string,
  workspaceRoot: string,
): Promise<WorkspaceCapabilityTrustRecord | undefined> {
  return findPermanentWorkspaceCapabilityTrust(spiritDataDir, "hooks", workspaceRoot);
}

export async function persistPermanentWorkspaceHooksTrust(
  spiritDataDir: string,
  workspaceRoot: string,
  contentHash: string,
): Promise<void> {
  return persistPermanentWorkspaceCapabilityTrust(
    spiritDataDir,
    "hooks",
    workspaceRoot,
    contentHash,
  );
}

export function rememberSessionWorkspaceHooksAllow(
  workspaceRoot: string,
  contentHash: string,
): void {
  rememberSessionCapabilityAllow("hooks", workspaceRoot, contentHash);
}

export function hasSessionWorkspaceHooksAllow(workspaceRoot: string, contentHash: string): boolean {
  return hasSessionCapabilityAllow("hooks", workspaceRoot, contentHash);
}

export function rememberSessionWorkspaceHooksDeny(
  workspaceRoot: string,
  contentHash: string,
): void {
  rememberSessionCapabilityDeny("hooks", workspaceRoot, contentHash);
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
  const workspaceRoot = options.workspaceRoot?.trim();
  if (!workspaceRoot || !options.loaded.workspaceConfigDir) {
    return { status: "noWorkspaceHooks" };
  }
  const contentHash = computeWorkspaceHooksContentHash(options.loaded);
  if (!contentHash) {
    return { status: "noWorkspaceHooks" };
  }

  const hooks = listWorkspaceHookTrustEntries(options.loaded);
  const permanent = await findPermanentWorkspaceHooksTrust(options.spiritDataDir, workspaceRoot);
  const hashChanged = Boolean(permanent && permanent.contentHash !== contentHash);

  if (permanent && permanent.contentHash === contentHash) {
    return { status: "allow", contentHash, hashChanged: false };
  }
  if (hasSessionWorkspaceHooksAllow(workspaceRoot, contentHash)) {
    return { status: "allow", contentHash, hashChanged };
  }
  if (hasSessionCapabilityDeny("hooks", workspaceRoot, contentHash)) {
    return { status: "denied" };
  }

  return {
    status: "needsPrompt",
    request: {
      workspaceRoot: canonicalizeWorkspaceRoot(workspaceRoot),
      contentHash,
      hashChanged,
      hooks,
    },
  };
}

export async function applyWorkspaceTasksTrustDecision(options: {
  spiritDataDir: string;
  workspaceRoot: string;
  contentHash: string;
  decision: WorkspaceCapabilityTrustDecision;
}): Promise<"allow" | "deny"> {
  return applyWorkspaceCapabilityTrustDecision({ ...options, kind: "tasks" });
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
