import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { listHookListItems, saveHookEntry, validateHooksConfig } from "@spiritagent/hooks";
import {
  evaluateReadFilePermission,
  evaluateShellPermission,
  loadPermissionConfig,
} from "@spiritagent/permissions";
import {
  listWorkspaceTasksSnapshot,
  runWorkspaceTaskOnce,
} from "@spiritagent/sessions/host/host-tasks-commands";
import { createSessionTodoStore } from "@spiritagent/sessions/store/todo-store";
import {
  listCachedWorkspaceFileReferenceSuggestions,
  listGitWorktrees,
  primeWorkspaceFileReferenceIndexCache,
  readGitWorkingTreeChanges,
  readGitWorkspaceSnapshot,
  readWorktreeContext,
  resolvePrimaryRepoRoot,
} from "@spiritagent/workspace";

import { WORKSPACES_FORGET, WORKSPACES_LIST, WORKSPACES_REMEMBER } from "../protocol/methods.js";
import { parseSaveHookEntryRequest } from "../daemon/rpc-validators.js";
import {
  optionalArray,
  optionalEnum,
  optionalFiniteNumber,
  optionalString,
  optionalWorkspaceRoot,
  requireEnum,
  requireNonEmptyString,
  requireRecord,
  requireSessionId,
  requireWorkspaceRoot,
} from "./params.js";
import type { HostCheckPermissionResult, HostRpcHandlerMap } from "./types.js";

const WORKSPACE_BINDINGS = ["project", "none"] as const;
const PERMISSION_DOMAINS = ["shell", "read_file"] as const;

/**
 * Best-effort path normalization for the offline read_file checker (NOT the
 * enforcement path): expands a leading `~`, resolves relative input against
 * the workspace root (or cwd), and canonicalizes via realpath when the path
 * exists. Non-existent paths keep the resolved form.
 */
function normalizeReadFileCheckPath(value: string, workspaceRoot: string | undefined): string {
  let normalized = value;
  if (normalized === "~" || normalized.startsWith("~/") || normalized.startsWith("~\\")) {
    normalized = homedir() + normalized.slice(1);
  }
  if (!path.isAbsolute(normalized)) {
    normalized = path.resolve(workspaceRoot ?? process.cwd(), normalized);
  }
  try {
    return realpathSync.native(normalized);
  } catch {
    return normalized;
  }
}

export const workspaceHandlers: HostRpcHandlerMap = {
  // --------------------------------------------------- workspace catalog
  [WORKSPACES_LIST]: async (_params, ctx) => ({
    workspaces: await ctx.sessions.workspaceCatalog.list(),
  }),

  [WORKSPACES_REMEMBER]: async (params, ctx) => ({
    workspaces: await ctx.sessions.workspaceCatalog.remember(requireWorkspaceRoot(params)),
  }),

  [WORKSPACES_FORGET]: async (params, ctx) => ({
    workspaces: await ctx.sessions.workspaceCatalog.forget(requireWorkspaceRoot(params)),
  }),

  // ------------------------------------------------ workspace file references
  "host.listWorkspaceFileReferenceSuggestions": async (params) => {
    const workspaceRoot = requireWorkspaceRoot(params);
    const input = optionalString(params, "input") ?? "";
    const cursorChars = optionalFiniteNumber(params, "cursorChars") ?? 0;
    return (
      (await listCachedWorkspaceFileReferenceSuggestions(workspaceRoot, input, cursorChars)) ?? null
    );
  },

  "host.primeWorkspaceFileReferenceIndex": async (params) => {
    await primeWorkspaceFileReferenceIndexCache(requireWorkspaceRoot(params));
    return null;
  },

  // ------------------------------------------------------------- hooks
  "host.validateHooks": (params, ctx) =>
    validateHooksConfig({
      workspaceRoot: requireWorkspaceRoot(params),
      spiritDataDir: ctx.spiritDataDir,
    }),

  "host.listHookEntries": (params, ctx) => {
    const workspaceRoot = requireWorkspaceRoot(params);
    const workspaceBinding =
      optionalEnum(params, "workspaceBinding", WORKSPACE_BINDINGS) ?? "project";
    return listHookListItems({
      workspaceRoot,
      spiritDataDir: ctx.spiritDataDir,
      workspaceBinding,
    });
  },

  "host.saveHookEntry": async (params, ctx) => {
    const workspaceRoot = requireWorkspaceRoot(params);
    const workspaceBinding =
      optionalEnum(params, "workspaceBinding", WORKSPACE_BINDINGS) ?? "project";
    const request = parseSaveHookEntryRequest(requireRecord(params, "request", "missing request"));
    await saveHookEntry(
      { workspaceRoot, spiritDataDir: ctx.spiritDataDir, workspaceBinding },
      request,
    );
    return { ok: true };
  },

  // --------------------------------------------------------- permissions
  "host.checkPermission": (params, ctx) => {
    const domain = requireEnum(
      params,
      "domain",
      PERMISSION_DOMAINS,
      'invalid domain (expected "shell" | "read_file")',
    );
    const value = requireNonEmptyString(params, "value");
    const workspaceRoot = optionalWorkspaceRoot(params);
    const { config, warnings } = loadPermissionConfig(ctx.spiritDataDir);
    if (domain === "shell") {
      const result: HostCheckPermissionResult = {
        ...evaluateShellPermission(value, config.shell ?? {}),
        warnings,
      };
      return result;
    }
    const filePath = normalizeReadFileCheckPath(value, workspaceRoot);
    const result: HostCheckPermissionResult = {
      ...evaluateReadFilePermission(filePath, config.read_file ?? {}, {
        workspaceRoot: workspaceRoot ?? process.cwd(),
      }),
      warnings,
    };
    return result;
  },

  // -------------------------------------------------------------- todos
  "host.listSessionTodos": async (params, ctx) => {
    const store = createSessionTodoStore({
      spiritDataDir: ctx.spiritDataDir,
      sessionId: requireSessionId(params),
    });
    return { todos: await store.list({ includeCompleted: true }) };
  },

  "host.replaceSessionTodos": async (params, ctx) => {
    const store = createSessionTodoStore({
      spiritDataDir: ctx.spiritDataDir,
      sessionId: requireSessionId(params),
    });
    const records = optionalArray(params, "records") ?? [];
    return { todos: await store.replaceAll(records) };
  },

  // ------------------------------------------------------- Workspace Tasks
  "host.listWorkspaceTasks": (params, ctx) =>
    listWorkspaceTasksSnapshot({
      workspaceRoot: requireWorkspaceRoot(params),
      spiritDataDir: ctx.spiritDataDir,
    }),

  "host.runWorkspaceTask": (params, ctx) => {
    const workspaceRoot = requireWorkspaceRoot(params);
    const task = requireNonEmptyString(params, "task");
    const rawTimeout = optionalFiniteNumber(params, "timeoutMs");
    const timeoutMs =
      rawTimeout !== undefined ? Math.max(1000, Math.min(rawTimeout, 300_000)) : undefined;
    return runWorkspaceTaskOnce({
      workspaceRoot,
      spiritDataDir: ctx.spiritDataDir,
      task,
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    });
  },

  // ------------------------------------------------------- Git & Worktrees
  "host.gitStatus": async (params) => {
    const workspaceRoot = requireWorkspaceRoot(params);
    const snapshot = await readGitWorkspaceSnapshot(workspaceRoot);
    if (!snapshot.isRepository) {
      return {
        isRepository: false,
        hasChanges: false,
        aheadCount: 0,
        behindCount: 0,
        needsPush: false,
        isWorktree: false,
        changes: [],
      };
    }
    const [workingTree, worktreeContext] = await Promise.all([
      readGitWorkingTreeChanges(workspaceRoot),
      readWorktreeContext(workspaceRoot),
    ]);
    return {
      isRepository: true,
      ...(snapshot.branch !== undefined ? { branch: snapshot.branch } : {}),
      ...(snapshot.upstreamRemote !== undefined ? { upstreamRemote: snapshot.upstreamRemote } : {}),
      ...(snapshot.upstreamBranch !== undefined ? { upstreamBranch: snapshot.upstreamBranch } : {}),
      aheadCount: snapshot.aheadCount,
      behindCount: snapshot.behindCount,
      hasChanges: snapshot.hasChanges,
      needsPush: snapshot.needsPush,
      ...(snapshot.workingTreeLineDelta !== undefined
        ? { workingTreeLineDelta: snapshot.workingTreeLineDelta }
        : {}),
      isWorktree: worktreeContext.isWorktree,
      ...(worktreeContext.worktreeName !== undefined
        ? { worktreeName: worktreeContext.worktreeName }
        : {}),
      ...(worktreeContext.repoRoot !== undefined
        ? { primaryRepoRoot: worktreeContext.repoRoot }
        : {}),
      changes: workingTree.changes,
    };
  },

  "host.gitWorktrees": async (params) => {
    const workspaceRoot = requireWorkspaceRoot(params);
    const snapshot = await readGitWorkspaceSnapshot(workspaceRoot);
    if (!snapshot.isRepository) {
      return {
        isRepository: false,
        currentWorkspaceRoot: workspaceRoot,
        worktrees: [],
      };
    }
    const primaryRepoRoot = await resolvePrimaryRepoRoot(workspaceRoot);
    const resolvedPrimaryRoot = path.resolve(primaryRepoRoot);
    const worktrees = (await listGitWorktrees(primaryRepoRoot)).map((entry) => ({
      ...entry,
      isMain: path.resolve(entry.path) === resolvedPrimaryRoot,
      isBare: Boolean(entry.isBare),
    }));
    return {
      isRepository: true,
      primaryRepoRoot,
      currentWorkspaceRoot: workspaceRoot,
      worktrees,
    };
  },
};
