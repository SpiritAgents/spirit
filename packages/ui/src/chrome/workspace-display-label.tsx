import { cn } from "../cn.js";

export type WorkspaceBindingKind = "project" | "none";

export type WorkspaceDisplayOption = {
  path: string;
  label: string;
};

function normalizeWorkspacePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
}

export function sameWorkspacePath(left: string, right: string): boolean {
  return normalizeWorkspacePath(left) === normalizeWorkspacePath(right);
}

/** Automation / session roots stored as the user home directory represent no workspace binding. */
export function isNoWorkspaceRoot(workspaceRoot: string, userHomeDirectory: string): boolean {
  return Boolean(userHomeDirectory.trim()) && sameWorkspacePath(workspaceRoot, userHomeDirectory);
}

export function resolveWorkspaceBindingForStoredRoot(
  workspaceRoot: string,
  userHomeDirectory: string,
): WorkspaceBindingKind {
  return isNoWorkspaceRoot(workspaceRoot, userHomeDirectory) ? "none" : "project";
}

export function deriveWorkspaceLabel(workspaceRoot: string): string {
  const normalized = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/g, "");
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash >= 0 ? normalized.slice(lastSlash + 1) || normalized : normalized;
}

/** Display label for workspace surfaces; null when no workspace is bound. */
export function resolveWorkspaceDisplayLabel(
  workspaceRoot: string,
  workspaceBinding: WorkspaceBindingKind,
  availableWorkspaces: readonly WorkspaceDisplayOption[],
): string | null {
  if (workspaceBinding === "none" || !workspaceRoot.trim()) {
    return null;
  }
  const matched = availableWorkspaces.find((workspace) =>
    sameWorkspacePath(workspace.path, workspaceRoot),
  );
  return matched?.label ?? deriveWorkspaceLabel(workspaceRoot);
}

/** Selector label including the no-workspace binding state. */
export function resolveWorkspaceSelectorLabel(
  workspaceRoot: string,
  workspaceBinding: WorkspaceBindingKind,
  availableWorkspaces: readonly WorkspaceDisplayOption[],
  noWorkspaceLabelOrT: string | ((key: string) => string),
): string {
  if (workspaceBinding === "none") {
    return typeof noWorkspaceLabelOrT === "function"
      ? noWorkspaceLabelOrT("app.noWorkspace")
      : noWorkspaceLabelOrT;
  }
  return resolveWorkspaceDisplayLabel(workspaceRoot, workspaceBinding, availableWorkspaces) ?? "";
}

export type WorkspaceDisplayLabelProps = {
  workspaceRoot: string;
  workspaceBinding: WorkspaceBindingKind;
  availableWorkspaces: readonly WorkspaceDisplayOption[];
  noWorkspaceLabel?: string;
  className?: string;
};

export function WorkspaceDisplayLabel({
  workspaceRoot,
  workspaceBinding,
  availableWorkspaces,
  noWorkspaceLabel = "",
  className,
}: WorkspaceDisplayLabelProps) {
  const label = resolveWorkspaceSelectorLabel(
    workspaceRoot,
    workspaceBinding,
    availableWorkspaces,
    noWorkspaceLabel,
  );
  if (!label) {
    return null;
  }
  return (
    <span
      dir={workspaceBinding === "project" ? "ltr" : undefined}
      className={cn("min-w-0 truncate", className)}
      title={label}
    >
      {label}
    </span>
  );
}
