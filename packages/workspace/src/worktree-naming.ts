import { randomBytes } from "node:crypto";
import { isSpiritBranchName, isSpiritWorktreeName } from "./git-workspace.js";

export interface GeneratedWorktreeNames {
  worktreeName: string;
  branchName: string;
}

/** A thread without a language model can still open its own worktree. */
export function localWorktreeNames(): GeneratedWorktreeNames {
  const slug = `thread-${randomBytes(6).toString("hex")}`;
  return { worktreeName: `spirit-${slug}`, branchName: `spirit/${slug}` };
}

export function normalizeGeneratedWorktreeNames(value: {
  worktreeName?: unknown;
  branchName?: unknown;
}): GeneratedWorktreeNames {
  if (typeof value.worktreeName !== "string" || typeof value.branchName !== "string") {
    throw new Error("Worktree naming response is missing worktreeName or branchName.");
  }

  const worktreeName = value.worktreeName.trim();
  const branchName = value.branchName.trim();
  if (!worktreeName || !branchName) {
    throw new Error("Worktree naming response contains empty worktreeName or branchName.");
  }
  if (!isSpiritWorktreeName(worktreeName)) {
    throw new Error(`Invalid worktreeName format: ${worktreeName}`);
  }
  if (!isSpiritBranchName(branchName)) {
    throw new Error(`Invalid branchName format: ${branchName}`);
  }

  return { worktreeName, branchName };
}
