import type { DesktopGitSnapshot, DesktopSnapshot, WorkLocationKind } from "@spiritagent/api/types";
import { sameWorkspacePath } from "@spiritagent/ui/chrome/workspace-display-label";

export type WorkspaceSelection =
  | { workspaceBinding: "project"; workspaceRoot: string }
  | { workspaceBinding: "none"; workspaceRoot?: never };

type GitPreview = Pick<DesktopGitSnapshot, "isRepository" | "branch" | "branches">;
type GitChoice = { selectedBranch: string } | { workLocation: WorkLocationKind };

export type PendingWorkspace = WorkspaceSelection & {
  git?: GitPreview;
  selectedBranch?: string;
  workLocation?: WorkLocationKind;
  selectGit: (choice: GitChoice) => void;
};

/** An undefined key identifies the shared workspace outside isolated panes. */
export type PendingWorkspaceSwitches = ReadonlyMap<string | undefined, PendingWorkspace>;

// Keep only repository facts. Branch overrides and worktree choices belong to a session.
export function createWorkspacePreviews() {
  const recent = new Map<string, GitPreview>();
  function remember(root: string | undefined, git: DesktopGitSnapshot | undefined) {
    if (!root || !git) return;
    recent.delete(root);
    recent.set(root, {
      isRepository: git.isRepository,
      branch: git.branch,
      branches: git.branches,
    });
    if (recent.size > 24) recent.delete(recent.keys().next().value!);
  }

  return (snapshot: DesktopSnapshot | null, target: WorkspaceSelection) => {
    for (const pane of Object.values(snapshot?.paneSessions ?? {})) {
      if (pane.workspaceBinding === "project") remember(pane.workspaceRoot, pane.git);
    }
    if (snapshot?.workspaceBinding === "project") remember(snapshot.workspaceRoot, snapshot.git);
    return target.workspaceBinding === "project" ? recent.get(target.workspaceRoot) : undefined;
  };
}

export function beginWorkspaceSwitch(
  sessionId: string | undefined,
  target: WorkspaceSelection,
  git: GitPreview | undefined,
  read: () => PendingWorkspaceSwitches,
  publish: (next: PendingWorkspaceSwitches) => void,
) {
  const supersededPrevious = read().has(sessionId);
  const choices = new Map<"branch" | "location", GitChoice>();
  let pending: PendingWorkspace = { ...target, git, selectGit };
  const isCurrent = () => read().get(sessionId) === pending;
  const update = () => publish(new Map(read()).set(sessionId, pending));

  function selectGit(choice: GitChoice) {
    if (!isCurrent()) return;
    choices.set("selectedBranch" in choice ? "branch" : "location", choice);
    pending = { ...pending, ...choice };
    update();
  }

  update();
  return {
    isCurrent,
    supersededPrevious,
    takeGitChoice(snapshot: DesktopSnapshot | null) {
      if (!choices.size || !snapshot || target.workspaceBinding !== "project") return;
      // A missing pane may render a placeholder backed by the foreground snapshot.
      // Only the pane's own confirmed repository can accept its queued choices.
      const workspace =
        sessionId && snapshot.activeSession?.sessionId !== sessionId
          ? snapshot.paneSessions?.[sessionId]
          : snapshot;
      if (
        workspace?.workspaceBinding !== "project" ||
        !workspace.workspaceRoot ||
        !sameWorkspacePath(workspace.workspaceRoot, target.workspaceRoot) ||
        !workspace.git?.isRepository
      )
        return;
      // Populate an already open picker even while a location change is in flight.
      if (pending.git !== workspace.git) {
        pending = { ...pending, git: workspace.git };
        update();
      }
      const first = choices.entries().next();
      if (first.done) return;
      const [key, choice] = first.value;
      choices.delete(key);
      return { choice, git: workspace.git };
    },
    finish() {
      if (!isCurrent()) return;
      const next = new Map(read());
      next.delete(sessionId);
      publish(next);
    },
  };
}
