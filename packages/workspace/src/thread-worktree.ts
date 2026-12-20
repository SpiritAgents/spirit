import { execFile } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { promisify } from "node:util";
import {
  addGitWorktree,
  buildWorktreeRootPath,
  readBranchName,
  removeGitWorktree,
  resolvePrimaryRepoRoot,
} from "./git-workspace.js";
import { normalizeGeneratedWorktreeNames, type GeneratedWorktreeNames } from "./worktree-naming.js";

const execFileAsync = promisify(execFile);

export interface ThreadWorktreeNamingInput {
  task: string;
  baseBranch: string;
  repoRoot: string;
  workspaceRoot: string;
  signal?: AbortSignal;
}

async function readHead(workspaceRoot: string): Promise<string> {
  const { stdout } = await execFileAsync("git", ["rev-parse", "--verify", "HEAD^{commit}"], {
    cwd: workspaceRoot,
    windowsHide: true,
  });
  return stdout.trim();
}

async function branchRefExists(repoRoot: string, branchName: string): Promise<boolean> {
  try {
    await execFileAsync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branchName}`], {
      cwd: repoRoot,
      windowsHide: true,
    });
    return true;
  } catch {
    return false;
  }
}

async function resolveAvailableWorktreeNames(
  repoRoot: string,
  names: GeneratedWorktreeNames,
): Promise<{ worktreePath: string; branchName: string }> {
  const initialPath = buildWorktreeRootPath(repoRoot, names.worktreeName);
  if (!existsSync(initialPath) && !(await branchRefExists(repoRoot, names.branchName))) {
    return { worktreePath: initialPath, branchName: names.branchName };
  }
  const suffix = randomBytes(3).toString("hex");
  return {
    worktreePath: buildWorktreeRootPath(repoRoot, `${names.worktreeName}-${suffix}`),
    branchName: `${names.branchName}-${suffix}`,
  };
}

export async function prepareThreadWorktree(input: {
  parentWorkspaceRoot: string;
  task: string;
  signal?: AbortSignal;
  generateWorktreeNames?: (input: ThreadWorktreeNamingInput) => Promise<GeneratedWorktreeNames>;
}) {
  const parentRoot = input.parentWorkspaceRoot;
  input.signal?.throwIfAborted();
  const repoRoot = await resolvePrimaryRepoRoot(parentRoot);
  const head = await readHead(parentRoot);
  let worktreePath: string;
  let branchName: string;
  if (input.generateWorktreeNames) {
    input.signal?.throwIfAborted();
    const baseBranch = (await readBranchName(parentRoot)) ?? head;
    const generated = normalizeGeneratedWorktreeNames(
      await input.generateWorktreeNames({
        task: input.task,
        baseBranch,
        repoRoot,
        workspaceRoot: parentRoot,
        ...(input.signal ? { signal: input.signal } : {}),
      }),
    );
    ({ worktreePath, branchName } = await resolveAvailableWorktreeNames(repoRoot, generated));
  } else {
    const suffix = randomBytes(6).toString("hex");
    worktreePath = buildWorktreeRootPath(repoRoot, `spirit-thread-${suffix}`);
    branchName = `spirit/thread-${suffix}`;
  }
  let started = false;
  let created = false;
  const rollback = async (): Promise<void> => {
    if (started) throw new Error(`Thread worktree is already in use: ${worktreePath}`);
    if (!created) return;
    if ((await readHead(worktreePath)) !== head) {
      throw new Error(`Thread worktree has new commits and was retained: ${worktreePath}`);
    }
    await removeGitWorktree(repoRoot, worktreePath);
    created = false;
    await execFileAsync("git", ["update-ref", "-d", `refs/heads/${branchName}`, head], {
      cwd: repoRoot,
      windowsHide: true,
    });
  };
  try {
    input.signal?.throwIfAborted();
    await addGitWorktree(repoRoot, { worktreePath, branchName, baseBranch: head });
    created = true;
    input.signal?.throwIfAborted();
    return {
      worktreePath,
      branchName,
      markStarted: () => {
        started = true;
      },
      rollback,
    };
  } catch (error) {
    try {
      await rollback();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        `Thread initialization failed. Inspect ${worktreePath} and ${branchName} after incomplete cleanup.`,
      );
    }
    throw error;
  }
}
