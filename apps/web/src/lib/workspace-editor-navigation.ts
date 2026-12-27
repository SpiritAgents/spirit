import {
  addWorkspaceToolTab,
  findWorkspaceToolTab,
  isWorkspaceToolTabKind,
  focusFirstTabOfKind,
  type WorkspaceToolTab,
} from "@/lib/workspace-tool-tabs";
import { normalizeWorkspaceEntryRel } from "@/lib/workspace-entry-path-sync";

export type WorkspaceEditorViewMode = "edit" | "preview";

export type EditorFileRevealLocation = {
  line: number;
  column?: number;
  /** Inclusive source lines. Omit for a caret location. */
  endLine?: number;
};

export type EditorFileTarget =
  | {
      scope: "workspace";
      relativePath: string;
      viewMode: WorkspaceEditorViewMode;
      reveal?: EditorFileRevealLocation;
    }
  | {
      scope: "external";
      absolutePath: string;
      viewMode: WorkspaceEditorViewMode;
      reveal?: EditorFileRevealLocation;
    };

export type ResolveWorkspaceFilesTabResult = {
  tabs: WorkspaceToolTab[];
  activeTabId: string;
  filesTabId: string;
};

export function resolveWorkspaceFilesTab(
  tabs: readonly WorkspaceToolTab[],
  activeTabId: string,
): ResolveWorkspaceFilesTabResult {
  const activeTab = findWorkspaceToolTab(tabs, activeTabId);
  if (isWorkspaceToolTabKind(activeTab, "files")) {
    return { tabs: [...tabs], activeTabId, filesTabId: activeTabId };
  }

  const firstFilesId = focusFirstTabOfKind(tabs, "files");
  if (firstFilesId) {
    return { tabs: [...tabs], activeTabId: firstFilesId, filesTabId: firstFilesId };
  }

  const added = addWorkspaceToolTab(tabs, "files");
  return {
    tabs: added.tabs,
    activeTabId: added.activeId,
    filesTabId: added.activeId,
  };
}

export type OpenEditorFileNavigationInput = {
  tabs: readonly WorkspaceToolTab[];
  activeTabId: string;
  target: EditorFileTarget;
};

export type OpenEditorFileNavigationResult = ResolveWorkspaceFilesTabResult & {
  reveal: EditorFileTarget;
};

export function buildOpenEditorFileNavigation(
  input: OpenEditorFileNavigationInput,
): OpenEditorFileNavigationResult {
  const resolved = resolveWorkspaceFilesTab(input.tabs, input.activeTabId);
  return {
    ...resolved,
    reveal: input.target,
  };
}

export function buildOpenEditorFileInNewTabNavigation(
  input: OpenEditorFileNavigationInput,
): OpenEditorFileNavigationResult {
  const added = addWorkspaceToolTab(input.tabs, "files");
  return {
    tabs: added.tabs,
    activeTabId: added.activeId,
    filesTabId: added.activeId,
    reveal: input.target,
  };
}

export function findFilesTabWithWorkspacePath(
  tabs: readonly WorkspaceToolTab[],
  relativePath: string,
): string | undefined {
  const normalized = normalizeWorkspaceEntryRel(relativePath);
  return tabs.find(
    (tab) => isWorkspaceToolTabKind(tab, "files") && tab.filesWorkspacePath === normalized,
  )?.id;
}
