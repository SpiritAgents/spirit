import { isSpiritBranchName, isSpiritWorktreeName } from "./git-workspace.js";

export interface GeneratedWorktreeNames {
  worktreeName: string;
  branchName: string;
}

export function buildWorktreeNamingPrompt(input: {
  userPrompt: string;
  baseBranch: string;
  repoRoot: string;
}): string {
  return [
    "Generate Git worktree and branch names for the user task below.",
    'Return JSON only: {"worktreeName":"...","branchName":"..."}. No Markdown, no explanations, no extra keys.',
    "Naming rules:",
    '- worktreeName must use kebab-case segments and start with "spirit-", e.g. spirit-add-worktree-ui',
    '- branchName must start with "spirit/" and use kebab-case segments after the slash, e.g. spirit/add-worktree-ui',
    "- Both names should summarize the user task in short English tokens.",
    "",
    `repository: ${input.repoRoot}`,
    `baseBranch: ${input.baseBranch}`,
    "",
    "[user task]",
    input.userPrompt.trim() || "(empty)",
  ].join("\n");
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
