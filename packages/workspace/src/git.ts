import { execFile } from "node:child_process";
import { promisify } from "node:util";

import i18n from "@spiritagent/i18n/host";
import {
  addGitWorktree as addGitWorktreeInternal,
  checkoutGitBranch as checkoutGitBranchInternal,
  buildWorktreeRootPath,
  isGitCheckoutBlockedError,
  mergeSpiritBranchToMain as mergeSpiritBranchToMainInternal,
  pushGitBranch as pushGitBranchInternal,
  readGitWorkingTreeChanges,
  readGitWorkspaceSnapshot,
  readWorktreeContext,
  resolveDefaultBranch,
  resolvePrimaryRepoRoot,
  type GitCheckoutOptions,
} from "./git-workspace.js";
import {
  buildGitCommitHistorySnapshot,
  mergeGitLogCommitPages,
  readGitCommitHistory,
} from "./git-log-graph.js";
import { readGitCommitMessage as readGitCommitMessageInternal } from "./git-commit-message.js";

import type {
  DesktopGitSnapshot,
  GitCommitMessageSnapshot,
  GitHistorySnapshot,
  GitWorkingTreeSnapshot,
  ReadGitCommitMessageRequest,
  ReadGitHistoryRequest,
} from "@spiritagent/api/types";
import type { GeneratedWorktreeNames } from "./worktree-naming.js";

const execFileAsync = promisify(execFile);
const GIT_MAX_BUFFER = 4 * 1024 * 1024;

async function runGit(
  workspaceRoot: string,
  args: string[],
): Promise<{ stdout: string; stderr: string }> {
  try {
    const result = await execFileAsync("git", args, {
      cwd: workspaceRoot,
      windowsHide: true,
      maxBuffer: GIT_MAX_BUFFER,
    });
    return {
      stdout: result.stdout,
      stderr: result.stderr,
    };
  } catch (error) {
    const message = renderGitError(error);
    throw new Error(i18n.t("error.gitCommandFailed", { command: args.join(" "), message }), {
      cause: error,
    });
  }
}

function renderGitError(error: unknown): string {
  if (typeof error !== "object" || error === null) {
    return String(error);
  }

  const stdout =
    typeof (error as { stdout?: unknown }).stdout === "string"
      ? (error as { stdout: string }).stdout.trim()
      : "";
  const stderr =
    typeof (error as { stderr?: unknown }).stderr === "string"
      ? (error as { stderr: string }).stderr.trim()
      : "";
  const message = error instanceof Error ? error.message.trim() : String(error);
  return stderr || stdout || message;
}

export type WorkspaceGitSnapshotRead = Omit<DesktopGitSnapshot, "revision">;

/** Compares two workspace git snapshots ignoring the monotonic `revision` counter. */
export function workspaceGitSnapshotsEqual(
  left: Pick<DesktopGitSnapshot, keyof WorkspaceGitSnapshotRead>,
  right: WorkspaceGitSnapshotRead,
): boolean {
  if (
    left.isRepository !== right.isRepository ||
    left.hasChanges !== right.hasChanges ||
    left.branch !== right.branch ||
    left.selectedBranch !== right.selectedBranch ||
    left.upstreamRemote !== right.upstreamRemote ||
    left.upstreamBranch !== right.upstreamBranch ||
    left.aheadCount !== right.aheadCount ||
    left.behindCount !== right.behindCount ||
    left.pushRemote !== right.pushRemote ||
    left.needsPush !== right.needsPush ||
    left.isWorktreeSession !== right.isWorktreeSession ||
    left.primaryRepoRoot !== right.primaryRepoRoot ||
    left.worktreeName !== right.worktreeName ||
    left.worktreeBranch !== right.worktreeBranch ||
    left.defaultBranch !== right.defaultBranch ||
    left.workLocation !== right.workLocation ||
    left.workingTreeLineDelta?.added !== right.workingTreeLineDelta?.added ||
    left.workingTreeLineDelta?.removed !== right.workingTreeLineDelta?.removed
  ) {
    return false;
  }
  if (left.branches.length !== right.branches.length) {
    return false;
  }
  for (let i = 0; i < left.branches.length; i += 1) {
    if (left.branches[i] !== right.branches[i]) {
      return false;
    }
  }
  return true;
}

export function applyGitRevision(
  snapshot: WorkspaceGitSnapshotRead,
  previousRevision: number,
  options: { reset?: boolean } = {},
): DesktopGitSnapshot {
  return {
    ...snapshot,
    revision: options.reset ? 1 : previousRevision + 1,
  };
}

export async function readWorkspaceGitSnapshot(
  workspaceRoot: string,
): Promise<WorkspaceGitSnapshotRead> {
  const snapshot = await readGitWorkspaceSnapshot(workspaceRoot);
  if (!snapshot.isRepository) {
    return {
      isRepository: false,
      hasChanges: false,
      branches: [],
      aheadCount: 0,
      behindCount: 0,
      needsPush: false,
    };
  }
  const worktreeContext = await readWorktreeContext(workspaceRoot, {
    knownBranch: snapshot.branch ?? null,
  });
  const defaultBranch =
    worktreeContext.isWorktree && worktreeContext.repoRoot
      ? await resolveDefaultBranch(worktreeContext.repoRoot).catch(() => undefined)
      : undefined;

  return {
    isRepository: snapshot.isRepository,
    hasChanges: snapshot.hasChanges,
    ...(snapshot.workingTreeLineDelta
      ? { workingTreeLineDelta: snapshot.workingTreeLineDelta }
      : {}),
    branches: snapshot.branches,
    aheadCount: snapshot.aheadCount,
    behindCount: snapshot.behindCount,
    needsPush: snapshot.needsPush,
    ...(snapshot.branch ? { branch: snapshot.branch } : {}),
    ...(snapshot.upstreamRemote ? { upstreamRemote: snapshot.upstreamRemote } : {}),
    ...(snapshot.upstreamBranch ? { upstreamBranch: snapshot.upstreamBranch } : {}),
    ...(snapshot.pushRemote ? { pushRemote: snapshot.pushRemote } : {}),
    ...(worktreeContext.isWorktree
      ? {
          isWorktreeSession: true,
          ...(worktreeContext.repoRoot ? { primaryRepoRoot: worktreeContext.repoRoot } : {}),
          ...(worktreeContext.worktreeName ? { worktreeName: worktreeContext.worktreeName } : {}),
          ...(worktreeContext.branch ? { worktreeBranch: worktreeContext.branch } : {}),
        }
      : {}),
    ...(defaultBranch ? { defaultBranch } : {}),
  };
}

export async function readWorkspaceGitWorkingTree(
  workspaceRoot: string,
): Promise<GitWorkingTreeSnapshot> {
  return readGitWorkingTreeChanges(workspaceRoot);
}

export async function readWorkspaceGitHistory(
  workspaceRoot: string,
  request: ReadGitHistoryRequest = {},
): Promise<GitHistorySnapshot> {
  const page = await readGitCommitHistory(workspaceRoot, {
    maxCount: request.maxCount,
    skip: request.skip,
  });
  if (request.existingLogCommits && request.existingLogCommits.length > 0 && page.isRepository) {
    const logCommits = mergeGitLogCommitPages(request.existingLogCommits, page.logCommits);
    return buildGitCommitHistorySnapshot(logCommits, true, page.hasMore);
  }
  return page;
}

export async function readWorkspaceGitCommitMessage(
  workspaceRoot: string,
  request: ReadGitCommitMessageRequest,
): Promise<GitCommitMessageSnapshot> {
  return readGitCommitMessageInternal(workspaceRoot, request.oid);
}

export async function createWorkspaceGitWorktree(
  repoRoot: string,
  names: GeneratedWorktreeNames,
  baseBranch: string,
): Promise<{ worktreePath: string; branchName: string }> {
  const worktreePath = buildWorktreeRootPath(repoRoot, names.worktreeName);
  await addGitWorktreeInternal(repoRoot, {
    worktreePath,
    branchName: names.branchName,
    baseBranch,
  });
  return {
    worktreePath,
    branchName: names.branchName,
  };
}

export async function pushWorkspaceGitBranch(workspaceRoot: string): Promise<void> {
  try {
    await pushGitBranchInternal(workspaceRoot);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.replace(/^git push .* failed: /u, i18n.t("error.gitPushFailed")), {
      cause: error,
    });
  }
}

export async function mergeWorktreeBranchToMain(
  primaryRepoRoot: string,
  branchName: string,
): Promise<void> {
  try {
    await mergeSpiritBranchToMainInternal(primaryRepoRoot, branchName);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.replace(/^git merge .* failed: /u, i18n.t("error.gitMergeFailed")), {
      cause: error,
    });
  }
}

export async function readPrimaryRepoRoot(workspaceRoot: string): Promise<string> {
  return resolvePrimaryRepoRoot(workspaceRoot);
}

export async function checkoutWorkspaceGitBranch(
  workspaceRoot: string,
  branch: string,
  options: GitCheckoutOptions = {},
): Promise<WorkspaceGitSnapshotRead> {
  try {
    await checkoutGitBranchInternal(workspaceRoot, branch, options);
  } catch (error) {
    if (isGitCheckoutBlockedError(error)) {
      const blocked = new Error(i18n.t("error.uncommittedChangesBlockCheckout")) as Error & {
        code: string;
      };
      blocked.code = "GIT_CHECKOUT_LOCAL_CHANGES";
      throw blocked;
    }
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      message.replace(/^git checkout .* failed: /u, i18n.t("error.gitCheckoutFailed")),
      { cause: error },
    );
  }
  return readWorkspaceGitSnapshot(workspaceRoot);
}

export async function commitWorkspaceChanges(
  workspaceRoot: string,
  message: string,
): Promise<void> {
  // Pass the full message in a single -m: per-line -m makes git insert blank lines between
  // segments, breaking the original formatting of multi-line bodies (e.g. subject + list body).
  const normalized = message.replace(/\r\n/g, "\n").trim();
  if (!normalized) {
    throw new Error(i18n.t("error.commitMessageRequired"));
  }

  await runGit(workspaceRoot, ["add", "-A"]);
  await runGit(workspaceRoot, ["commit", "-m", normalized]);
}
