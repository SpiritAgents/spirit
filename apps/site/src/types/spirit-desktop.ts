export type DesktopWorkspaceBinding = "project" | "none";

export interface DesktopAvailableWorkspace {
  label: string;
  path: string;
}

export interface SessionListItem {
  path: string;
  displayName: string;
  modifiedAtUnixMs: number;
  workspaceRoot: string;
  gitBranch?: string;
  kind?: "stored" | "ephemeral";
  readOnly?: boolean;
  isBusy?: boolean;
  isBlocked?: boolean;
}

export type WorkspaceExplorerEntryKind = "file" | "dir";

export interface WorkspaceExplorerEntry {
  name: string;
  kind: WorkspaceExplorerEntryKind;
}

export interface WorkspaceExplorerListResult {
  entries: WorkspaceExplorerEntry[];
}

export interface ToolBlockSnapshot {
  toolCallId?: string;
  toolName: string;
  phase: "preview" | "pending-approval" | "running" | "succeeded" | "failed";
  headline: string;
  headlineDetail?: string;
  detailLines: string[];
  argsExcerpt?: string;
  outputExcerpt?: string;
  imagePaths?: string[];
}

export interface PlanSnapshot {
  path: string;
  exists: boolean;
  content: string;
}

export interface MessageAuxSnapshot {
  thinking?: string;
  compaction?: string;
}

export interface ConversationMessageSnapshot {
  id: number;
  role: "user" | "assistant";
  content: string;
  tool?: ToolBlockSnapshot;
  aux?: MessageAuxSnapshot;
  pending: boolean;
  canRewind?: boolean;
  browserElements?: Array<{
    id: string;
    tagName: string;
    url: string;
    pageUrl?: string;
  }>;
}
