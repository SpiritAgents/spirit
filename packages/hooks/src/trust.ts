import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import {
  HOOK_EVENT_NAMES,
  resolveHookCommandPath,
  type ResolvedHookDefinition,
} from "@spiritagent/agent-core";
import type {
  WorkspaceCapabilityTrustDecision,
  WorkspaceCapabilityTrustRequest,
  WorkspaceHookTrustListEntry,
} from "@spiritagent/api/workspace-trust";
import { evaluateWorkspaceCapabilityTrustGate } from "@spiritagent/config/workspace-trust";

import type { LoadedHooksConfig } from "./loader.js";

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
