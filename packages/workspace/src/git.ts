import i18n from "@spiritagent/i18n/host";
import type {
  DesktopGitSnapshot,
  GitCommitMessageSnapshot,
  GitHistorySnapshot,
  GitWorkingTreeSnapshot,
  ReadGitCommitMessageRequest,
  ReadGitHistoryRequest,
} from "@spiritagent/api/types";

import { readGitCommitMessage } from "./git-commit-message.js";
import {
  buildGitCommitHistorySnapshot,
  mergeGitLogCommitPages,
  readGitCommitHistory,
} from "./git-log-graph.js";
import { GitCommandError, renderGitError, runGit } from "./git-runner.js";
import {
  addGitWorktree,
  buildWorktreeRootPath,
  GitCheckoutBlockedError,
  isGitCheckoutBlockedByLocalChanges,
  isGitMergeConflictError,
  isInsideDotGitPath,
  readCommonBranchesFingerprint,
  readGitMergePrecheck,
  readGitPushPrecheck,
  readGitWorkingTreeChanges,
  readGitWorkspaceSnapshot,
  readWorkspaceCheckouts,
  readWorktreeContext,
  resolveDefaultBranch,
  resolveGitDirInfo,
  resolvePrimaryRepoRoot,
  tryAddGitWorktreeForBranch,
  type GitCheckoutOptions,
  type GitDirInfo,
  type PushGitBranchOptions,
} from "./git-workspace.js";
import { localWorktreeNames, type GeneratedWorktreeNames } from "./worktree-naming.js";

export type WorkspaceGitSnapshotRead = Omit<DesktopGitSnapshot, "revision">;

/** Compares two workspace git snapshots ignoring the monotonic `revision` counter. */
export function workspaceGitSnapshotsEqual(
  left: Pick<DesktopGitSnapshot, keyof WorkspaceGitSnapshotRead>,
  right: WorkspaceGitSnapshotRead,
): boolean {
  if (
    left.isRepository !== right.isRepository ||
    left.hasChanges !== right.hasChanges ||
    left.statusFingerprint !== right.statusFingerprint ||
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
  if (
    left.worktrees?.length !== right.worktrees?.length ||
    left.worktrees?.some((tree, index) => {
      const other = right.worktrees?.[index];
      return (
        !other ||
        tree.path !== other.path ||
        tree.branch !== other.branch ||
        tree.isMain !== other.isMain ||
        tree.isCurrent !== other.isCurrent ||
        tree.missing !== other.missing
      );
    })
  )
    return false;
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
  options?: { onWorkingTree?: (tree: GitWorkingTreeSnapshot) => void },
): Promise<WorkspaceGitSnapshotRead> {
  const emptyResult: WorkspaceGitSnapshotRead = {
    isRepository: false,
    hasChanges: false,
    branches: [],
    aheadCount: 0,
    behindCount: 0,
    needsPush: false,
  };

  let gitDirInfo: GitDirInfo | undefined;
  let commonBranchesFpPromise: Promise<string | undefined> | undefined;
  if (!process.env.GIT_DIR) {
    if (isInsideDotGitPath(workspaceRoot)) {
      return emptyResult;
    }
    gitDirInfo = await resolveGitDirInfo(workspaceRoot);
    if (!gitDirInfo) {
      return emptyResult;
    }
    commonBranchesFpPromise = readCommonBranchesFingerprint(gitDirInfo.commonDir);
  }

  const snapshotPromise = readGitWorkspaceSnapshot(workspaceRoot, {
    ...(gitDirInfo ? { gitDirInfo } : {}),
    ...(commonBranchesFpPromise ? { commonBranchesFpPromise } : {}),
    ...(options?.onWorkingTree ? { onWorkingTree: options.onWorkingTree } : {}),
  });

  // When `.git` was already resolved, overlap worktree context and default-branch resolution with
  // the `git status` subprocess instead of running them sequentially afterwards.
  const worktreeAndDefaultPromise = gitDirInfo
    ? (async () => {
        const worktreeContext = await readWorktreeContext(workspaceRoot, {
          knownBranch: null,
          gitDirInfo,
        });
        const defaultBranch =
          worktreeContext.isWorktree && worktreeContext.repoRoot
            ? await resolveDefaultBranch(worktreeContext.repoRoot, {
                gitDirInfo: {
                  gitDir: gitDirInfo.commonDir,
                  commonDir: gitDirInfo.commonDir,
                  primaryRepoRoot: gitDirInfo.primaryRepoRoot,
                },
                ...(commonBranchesFpPromise ? { commonBranchesFpPromise } : {}),
              }).catch(() => undefined)
            : undefined;
        return { worktreeContext, defaultBranch };
      })()
    : undefined;

  const [snapshot, worktrees] = await Promise.all([
    snapshotPromise,
    readWorkspaceCheckouts(workspaceRoot, gitDirInfo).catch(() => undefined),
  ]);
  if (!snapshot.isRepository) {
    // Drain any overlapped work so rejected promises never leak.
    await worktreeAndDefaultPromise?.catch(() => undefined);
    return emptyResult;
  }

  let worktreeContext;
  let defaultBranch: string | undefined;
  if (worktreeAndDefaultPromise) {
    ({ worktreeContext, defaultBranch } = await worktreeAndDefaultPromise);
    if (snapshot.branch) {
      worktreeContext = { ...worktreeContext, branch: snapshot.branch };
    }
  } else {
    worktreeContext = await readWorktreeContext(workspaceRoot, {
      knownBranch: snapshot.branch ?? null,
    });
    defaultBranch =
      worktreeContext.isWorktree && worktreeContext.repoRoot
        ? await resolveDefaultBranch(worktreeContext.repoRoot).catch(() => undefined)
        : undefined;
  }

  return {
    isRepository: snapshot.isRepository,
    hasChanges: snapshot.hasChanges,
    ...(snapshot.statusFingerprint ? { statusFingerprint: snapshot.statusFingerprint } : {}),
    ...(snapshot.workingTreeLineDelta
      ? { workingTreeLineDelta: snapshot.workingTreeLineDelta }
      : {}),
    branches: snapshot.branches,
    ...(worktrees ? { worktrees } : {}),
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
  return readGitCommitMessage(workspaceRoot, request.oid);
}

export async function createWorkspaceGitWorktree(
  repoRoot: string,
  baseBranch: string,
  generateNames: () => Promise<GeneratedWorktreeNames>,
): Promise<{ worktreePath: string; branchName: string }> {
  const directPath = buildWorktreeRootPath(repoRoot, localWorktreeNames().worktreeName);
  if (await tryAddGitWorktreeForBranch(repoRoot, directPath, baseBranch)) {
    return { worktreePath: directPath, branchName: baseBranch };
  }

  const names = await generateNames();
  // The original checkout may have switched branches while naming was in flight.
  if (await tryAddGitWorktreeForBranch(repoRoot, directPath, baseBranch)) {
    return { worktreePath: directPath, branchName: baseBranch };
  }
  const worktreePath = buildWorktreeRootPath(repoRoot, names.worktreeName);
  await addGitWorktree(repoRoot, {
    worktreePath,
    branchName: names.branchName,
    baseBranch: `refs/heads/${baseBranch}`,
  });
  return {
    worktreePath,
    branchName: names.branchName,
  };
}

async function runGitCheckout(
  workspaceRoot: string,
  branch: string,
  options: GitCheckoutOptions = {},
): Promise<void> {
  const normalized = branch.trim();
  if (!normalized) {
    throw new Error("Branch name cannot be empty.");
  }

  const args = options.discardLocalChanges
    ? ["checkout", "-f", normalized]
    : ["checkout", normalized];

  try {
    await runGit(workspaceRoot, args);
  } catch (error) {
    const detail = error instanceof GitCommandError ? error.detail : renderGitError(error);
    if (!options.discardLocalChanges && isGitCheckoutBlockedByLocalChanges(detail)) {
      throw new GitCheckoutBlockedError(i18n.t("error.uncommittedChangesBlockCheckout"));
    }
    throw new Error(`${i18n.t("error.gitCheckoutFailed")}${detail}`, { cause: error });
  }
}

export async function pushWorkspaceGitBranch(
  workspaceRoot: string,
  options: PushGitBranchOptions = {},
): Promise<void> {
  const explicitBranch = options.branch?.trim();
  const explicitRemote = options.remote?.trim();
  const precheck = await readGitPushPrecheck(workspaceRoot, {
    needBranch: !explicitBranch,
    needRemote: !explicitRemote,
  });
  if (!precheck.isRepository) {
    throw new Error("Not a git repository");
  }

  const branch = explicitBranch || precheck.branch;
  if (!branch) {
    throw new Error("No branch to push");
  }

  const remote = explicitRemote || precheck.pushRemote;
  if (!remote) {
    throw new Error("No git remote configured");
  }

  try {
    await runGit(workspaceRoot, ["push", "-u", remote, branch]);
  } catch (error) {
    const detail = error instanceof GitCommandError ? error.detail : renderGitError(error);
    throw new Error(`${i18n.t("error.gitPushFailed")}${detail}`, { cause: error });
  }
}

export async function mergeWorktreeBranchToMain(
  primaryRepoRoot: string,
  branchName: string,
): Promise<void> {
  const normalizedBranch = branchName.trim();
  if (!normalizedBranch) {
    throw new Error("Branch name cannot be empty.");
  }

  const precheck = await readGitMergePrecheck(primaryRepoRoot);
  if (!precheck.isRepository) {
    throw new Error("Primary repository is not a Git repository.");
  }
  if (precheck.hasChanges) {
    throw new Error("Primary repository has uncommitted changes. Commit or stash before merging.");
  }

  // Validate the exact local branch before switching the primary checkout. A short
  // name could also resolve to a tag, and revision expressions aren't branches.
  const branchRef = `refs/heads/${normalizedBranch}`;
  await runGit(primaryRepoRoot, ["show-ref", "--verify", "--quiet", branchRef]);
  const defaultBranch = await resolveDefaultBranch(
    primaryRepoRoot,
    precheck.gitDirInfo ? { gitDirInfo: precheck.gitDirInfo } : undefined,
  );
  if (precheck.branch !== defaultBranch) {
    await runGitCheckout(primaryRepoRoot, defaultBranch);
  }

  try {
    await runGit(primaryRepoRoot, ["merge", "--no-edit", "--", branchRef]);
  } catch (error) {
    const detail = error instanceof GitCommandError ? error.detail : renderGitError(error);
    if (isGitMergeConflictError(detail)) {
      try {
        await runGit(primaryRepoRoot, ["merge", "--abort"]);
      } catch {
        // best effort
      }
      throw new Error(`Merge failed due to conflicts: ${detail}`, { cause: error });
    }
    throw new Error(`${i18n.t("error.gitMergeFailed")}${detail}`, { cause: error });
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
  await runGitCheckout(workspaceRoot, branch, options);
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
