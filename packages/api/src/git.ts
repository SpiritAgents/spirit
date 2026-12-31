import type { WorkLocationKind } from "./work-location.js";

export interface DesktopGitSnapshot {
  revision: number;
  isRepository: boolean;
  hasChanges: boolean;
  /** Differs when a changed path or its staged state changes. */
  statusFingerprint?: string;
  workingTreeLineDelta?: { added: number; removed: number };
  branch?: string;
  branches: string[];
  /** Registered checkouts, including the main working tree, when linked trees exist. */
  worktrees?: {
    path: string;
    branch?: string;
    isMain: boolean;
    isCurrent: boolean;
    missing?: boolean;
  }[];
  upstreamRemote?: string;
  upstreamBranch?: string;
  aheadCount: number;
  behindCount: number;
  pushRemote?: string;
  needsPush: boolean;
  selectedBranch?: string;
  workLocation?: WorkLocationKind;
  isWorktreeSession?: boolean;
  primaryRepoRoot?: string;
  worktreeName?: string;
  worktreeBranch?: string;
  defaultBranch?: string;
}
