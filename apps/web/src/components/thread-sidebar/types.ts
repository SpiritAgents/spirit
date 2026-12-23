import type { SettingsItemSource } from "@/components/settings/settings-items";
import type { SettingsSearchTarget } from "@/components/settings/settings-search";
import type { ExtensionPageDescriptor, ExtensionPageTarget } from "@/lib/extension-navigation";
import type { SessionListItem } from "@spiritagent/api/types";

export type SettingsSidebarTab =
  | "general"
  | "appearance"
  | "networks"
  | "models"
  | "agents"
  | "mcps"
  | "hooks"
  | "skills"
  | "rules"
  | "dreams"
  | "developer";

export type ThreadSidebarProps = {
  className?: string;
  /** Narrow rail: only swap styles / collapse the list without replacing the whole subtree, avoiding a beat mismatch with the outer width animation */
  narrow: boolean;
  mode?: "sessions" | "settings";
  /** User home directory, used to group home-directory sessions into the "no workspace" section. */
  userHomeDirectory?: string | null;
  sessions: SessionListItem[];
  activeSessionId: string | null;
  onSelectSession: (sessionId: string) => void;
  onNewThread: () => void;
  onNewThreadInWorkspace?: (workspaceRoot: string) => void;
  onOpenMarketplace?: () => void;
  extensionPages?: readonly ExtensionPageDescriptor[];
  onOpenExtensionPage?: (page: ExtensionPageTarget) => void;
  onOpenSettings: () => void;
  onBackToSessions?: () => void;
  marketplaceActive?: boolean;
  activeExtensionPage?: ExtensionPageDescriptor;
  settingsTab?: SettingsSidebarTab;
  extensionSettingsId?: string | null;
  extensionSettingsItems?: Array<{
    id: string;
    label: string;
  }>;
  onSettingsTabChange?: (tab: SettingsSidebarTab) => void;
  onExtensionSettingsChange?: (extensionId: string) => void;
  /** Data behind the settings search; only needed in settings mode. */
  settingsItemSource?: SettingsItemSource;
  /** False while a setting on the page is about to take focus. */
  settingsSearchAutoFocus?: boolean;
  onSettingsSearchSelect?: (target: SettingsSearchTarget) => void;
  /** Windows Mica: the sidebar needs translucency + blur so content behind the window does not show through and look smeared */
  translucency?: boolean;
  newThreadBusy?: boolean;
  deleteSessionBusy?: boolean;
  onDeleteSession?: (sessionId: string) => void | Promise<void>;
  renameSessionBusy?: boolean;
  onRenameSession?: (sessionId: string, displayName: string) => void | Promise<void>;
  onTogglePinSession?: (sessionId: string, pinned: boolean) => void | Promise<void>;
  removeWorkspaceBusy?: boolean;
  onRemoveWorkspace?: (workspacePath: string) => void | Promise<void>;
  disabled?: boolean;
  /** Shows a blue dot after a background session completes and before the user opens it. */
  unseenCompletedSessionIds?: ReadonlySet<string>;
};

export type SessionWorkspaceGroup = {
  id: string;
  label: string;
  rootPath: string | null;
  sessions: SessionListItem[];
  latestModifiedAtUnixMs: number;
};

export type SidebarSectionBulkTarget = "workspace-section" | "no-workspace-section";
