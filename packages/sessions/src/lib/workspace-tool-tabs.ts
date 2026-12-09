import type {
  DesktopExtensionDesktopTabRuntimeIcon,
  DesktopExtensionDesktopTabScope,
} from "@spiritagent/api/types";

export type WorkspaceToolTabKind = "files" | "terminal" | "git" | "task";
export type WorkspaceBuiltInToolTabKind = WorkspaceToolTabKind;

export type WorkspaceExtensionToolTabScope =
  | { kind: Extract<DesktopExtensionDesktopTabScope, "window-shared"> }
  | { kind: Extract<DesktopExtensionDesktopTabScope, "workspace">; workspaceRoot: string }
  | { kind: Extract<DesktopExtensionDesktopTabScope, "session">; sessionKey: string };

type WorkspaceToolTabBase = {
  id: string;
  /** Optional dynamic title reported by a child Tab component; falls back to the tab's default label when empty. */
  tabTitle?: string;
  /** Files and extension tabs use the unified unsaved-changes close confirmation. */
  tabDirty?: boolean;
};

export type WorkspaceBuiltInToolTab = WorkspaceToolTabBase & {
  kind: "built-in";
  builtInKind: WorkspaceBuiltInToolTabKind;
  /** Only used when builtInKind === "files"; workspace-relative path of the current file. */
  filesWorkspacePath?: string;
  filesViewMode?: "edit" | "preview";
  /** Only used when builtInKind === "task"; the resolved task key this tab belongs to. */
  taskKey?: string;
  /** Only used when builtInKind === "task"; task labels must not be replaced by process titles. */
  pinnedTitle?: boolean;
};

export type WorkspaceExtensionToolTab = WorkspaceToolTabBase & {
  kind: "extension";
  extensionId: string;
  contributionId: string;
  /** Stable per-contribution runtime identity; id mirrors this value for renderer compatibility. */
  instanceId: string;
  channelId: string;
  scope: WorkspaceExtensionToolTabScope;
  initialParams?: unknown;
  navigationRevision?: number;
  icon?: DesktopExtensionDesktopTabRuntimeIcon;
};

export type WorkspaceToolTab = WorkspaceBuiltInToolTab | WorkspaceExtensionToolTab;

function newTabId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

export function createExtensionWorkspaceToolTab(input: {
  extensionId: string;
  contributionId: string;
  scope: WorkspaceExtensionToolTabScope;
  initialParams?: unknown;
  navigationRevision?: number;
  icon?: DesktopExtensionDesktopTabRuntimeIcon;
  tabTitle?: string;
  instanceId?: string;
  channelId?: string;
}): WorkspaceExtensionToolTab {
  const instanceId = input.instanceId ?? newTabId();
  return {
    id: instanceId,
    kind: "extension",
    extensionId: input.extensionId,
    contributionId: input.contributionId,
    instanceId,
    channelId: input.channelId ?? newTabId(),
    scope: input.scope,
    ...(input.initialParams === undefined ? {} : { initialParams: input.initialParams }),
    ...(input.navigationRevision === undefined
      ? {}
      : { navigationRevision: input.navigationRevision }),
    ...(input.icon ? { icon: input.icon } : {}),
    ...(input.tabTitle ? { tabTitle: input.tabTitle } : {}),
  };
}

export function createInitialWorkspaceToolsState(): {
  tabs: WorkspaceToolTab[];
  activeTabId: string;
} {
  return { tabs: [], activeTabId: "" };
}

export function defaultActiveWorkspaceToolTabId(tabs: readonly WorkspaceToolTab[]): string {
  return tabs[0]?.id ?? "";
}
