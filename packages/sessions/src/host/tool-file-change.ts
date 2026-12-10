import path from "node:path";

import type { HostRecordedFileChange } from "@spiritagent/workspace";

import { resolveDesktopAgentMode } from "@spiritagent/ui/composer/agent-mode";
import type { DesktopGitSnapshot, PlanSnapshot } from "../types.js";
import type { SessionBundle } from "./session-bundle.js";
import {
  loadHostMetadata,
  type DesktopConfigFile,
  type DesktopWorkspaceBinding,
  type HostMetadataSummary,
} from "./storage.js";

interface FileChangeHostState {
  workspaceRoot: string;
  workspaceBinding: DesktopWorkspaceBinding;
  config: DesktopConfigFile;
  git: DesktopGitSnapshot;
  metadata: HostMetadataSummary;
  plan: PlanSnapshot;
}

export interface FileChangeHostContext {
  state(): FileChangeHostState | undefined;
  activeSessionId(): string | undefined;
}

/** Keeps the host's plan state current when a tool writes the session's plan file. */
export async function applyToolFileChange(
  ctx: FileChangeHostContext,
  bundle: SessionBundle,
  change: HostRecordedFileChange,
): Promise<void> {
  const state = ctx.state();
  if (!state) {
    return;
  }

  if (change.toolName === "create_plan" && change.after.exists && change.after.file) {
    bundle.activePlanPath = change.resolvedPath;
  }

  if (
    bundle.id === ctx.activeSessionId() &&
    ((bundle.activePlanPath && sameFsPath(change.resolvedPath, bundle.activePlanPath)) ||
      sameFsPath(change.resolvedPath, state.plan.path))
  ) {
    if (bundle.activePlanPath && sameFsPath(change.resolvedPath, bundle.activePlanPath)) {
      state.metadata = await loadHostMetadata(
        state.workspaceRoot,
        resolveDesktopAgentMode(state.config),
        {
          activePlanPath: bundle.activePlanPath,
          workspaceBinding: state.workspaceBinding,
        },
      );
    }
    state.metadata.planMetadata.exists = change.after.exists && change.after.file;
    state.plan = {
      path: change.resolvedPath,
      exists: change.after.exists && change.after.file,
      ...(change.after.content !== undefined ? { content: change.after.content } : {}),
      ...(typeof change.after.mtimeMs === "number"
        ? { modifiedAtUnixMs: change.after.mtimeMs }
        : {}),
    };
  }
}

function normalizeFsPath(value: string): string {
  return path.normalize(value).replace(/\\/g, "/").toLowerCase();
}

function sameFsPath(left: string, right: string): boolean {
  return normalizeFsPath(left) === normalizeFsPath(right);
}
