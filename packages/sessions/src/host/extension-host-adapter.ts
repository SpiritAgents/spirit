import type { SpiritDesktopActionHost } from "@spiritagent/extension-sdk";
import type {
  DesktopExtensionTabChromePatch,
  DesktopExtensionTabOpenRequest,
  DesktopWorkspaceExtensionToolTab,
} from "@spiritagent/api/types";
import i18n from "@spiritagent/i18n/host";
import type { DesktopExtensionWebViews } from "./extension-web-view-contracts.js";

export interface DesktopExtensionMessageBoxRequest {
  title: string;
  message: string;
  detail?: string;
  buttons?: string[];
  cancelId?: number;
  defaultId?: number;
  noLink?: boolean;
  type?: "none" | "info" | "error" | "question" | "warning";
}

export interface DesktopExtensionViewSession {
  readonly requestId: string;
  readonly result: Promise<unknown>;
  update(params: unknown): void;
  close(result?: unknown): void;
}

export interface DesktopExtensionHostUi {
  open(viewId: string, params?: unknown): Promise<DesktopExtensionViewSession>;
}

export interface DesktopExtensionHostTabs {
  list(): Promise<Array<DesktopWorkspaceExtensionToolTab & { windowId: string; active: boolean }>>;
  open(request: DesktopExtensionTabOpenRequest): Promise<DesktopWorkspaceExtensionToolTab>;
  focus(instanceId: string): Promise<void>;
  close(instanceId: string): Promise<void>;
  update(instanceId: string, patch: DesktopExtensionTabChromePatch): Promise<void>;
  emit(instanceId: string, event: string, params?: unknown): void;
}

export interface DesktopExtensionWorkspaceEntry {
  path: string;
  label: string;
}

export interface DesktopExtensionHostWorkspaces {
  list(): Promise<DesktopExtensionWorkspaceEntry[]>;
  onChange(listener: (workspaces: DesktopExtensionWorkspaceEntry[]) => void): () => void;
}

export type DesktopExtensionSessionKind =
  | "default"
  | "subagent"
  | "dream-collector"
  | "automation"
  | "side-chat";

export type DesktopExtensionWorkspaceTarget =
  | { kind: "workspace"; workspaceRoot: string }
  | { kind: "none" };

export interface DesktopExtensionSessionInfo {
  sessionId: string;
  sessionKind: DesktopExtensionSessionKind;
  workspaceRoot: string;
  workspaceBinding: "workspace" | "none";
  workLocation: "local" | "worktree";
  worktreePath?: string;
  worktreeBranch?: string;
}

export interface DesktopExtensionMoveSessionWorkspaceResult {
  unchanged: boolean;
  previousWorkspaceRoot: string;
  previousWorkspaceBinding: "workspace" | "none";
  session: DesktopExtensionSessionInfo;
  untrustedCapabilitiesSkipped?: boolean;
}

export interface DesktopExtensionHostSessions {
  get(sessionId: string): Promise<DesktopExtensionSessionInfo | undefined>;
  moveWorkspace(
    sessionId: string,
    target: DesktopExtensionWorkspaceTarget,
  ): Promise<DesktopExtensionMoveSessionWorkspaceResult>;
}

export interface DesktopExtensionHostAdapter {
  /** Only daemon-backed hosts implement these capabilities. */
  background?: SpiritDesktopActionHost["background"];
  storage?: SpiritDesktopActionHost["storage"];
  models?: SpiritDesktopActionHost["models"];
  notifications?: SpiritDesktopActionHost["notifications"];
  /** Set on extension-bound adapters; the extension manager preserves per-request window binding. */
  readonly boundExtensionId?: string;
  showMessageBox(request: DesktopExtensionMessageBoxRequest): Promise<void>;
  openExternal(url: string): Promise<void>;
  ui: DesktopExtensionHostUi;
  pages: { emit(event: string, params?: unknown): void };
  tabs: DesktopExtensionHostTabs;
  webViews: DesktopExtensionWebViews;
  /** Daemon-side workspace catalog API; always present on Daemon host proxies. */
  workspaces?: DesktopExtensionHostWorkspaces;
  /** Daemon-side session control API; always present on Daemon host proxies. */
  sessions?: DesktopExtensionHostSessions;
  forExtension(extensionId: string, windowId?: string): DesktopExtensionHostAdapter;
}

let desktopExtensionHostAdapter: DesktopExtensionHostAdapter | undefined;

export function setDesktopExtensionHostAdapter(
  adapter: DesktopExtensionHostAdapter | undefined,
): void {
  desktopExtensionHostAdapter = adapter;
}

export function getDesktopExtensionHostAdapter(): DesktopExtensionHostAdapter | undefined {
  return desktopExtensionHostAdapter;
}

export function requireDesktopExtensionHostAdapter(): DesktopExtensionHostAdapter {
  if (!desktopExtensionHostAdapter) {
    throw new Error(i18n.t("error.extensionHostNotAvailable"));
  }
  return desktopExtensionHostAdapter;
}
