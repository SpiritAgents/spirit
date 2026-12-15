import type {
  ActiveSessionSnapshot,
  ConversationSnapshot,
  DesktopAutomationListItem,
  DesktopDreamCollectorSnapshot,
  DesktopExtensionCssLayer,
  DesktopExtensionListItem,
  DesktopMarketplaceCatalogEntry,
  DesktopMarketplaceSource,
  DesktopHookListItem,
  DesktopGitSnapshot,
  DesktopLspSnapshot,
  DesktopMcpServerListItem,
  DesktopExtensionSkillSlashItem,
  WorkspaceContentInvalidation,
  DesktopSnapshot,
  McpStatusSnapshot,
} from "@spiritagent/api/types";
import {
  resolveDesktopHomeDirectory,
  type DesktopConfigFile,
  type HostMetadataSummary,
} from "@spiritagent/sessions/host/storage";

import {
  dedupeActivePaneSessions,
  memoizeDreamsSlice,
  memoizeMarketplaceCatalogs,
  memoizeShallowArray,
  memoizeShallowObject,
  memoizeStringArray,
  projectConfigSlices,
  projectMetadataSlices,
} from "./snapshot-slices.js";

export interface BuildDesktopSnapshotInput {
  snapshotEpoch?: string;
  snapshotRevision?: number;
  sessionListRevision: number;
  mcpAppSandboxUrl?: string;
  workspaceRoot: string;
  availableWorkspaces: DesktopSnapshot["availableWorkspaces"];
  config: DesktopConfigFile;
  git: DesktopGitSnapshot;
  workspaceContentInvalidation?: WorkspaceContentInvalidation;
  metadata: HostMetadataSummary;
  plan: DesktopSnapshot["plan"];
  extensionsList: DesktopExtensionListItem[];
  marketplaceSources?: DesktopMarketplaceSource[];
  marketplaceCatalogs?: Record<string, DesktopMarketplaceCatalogEntry[]>;
  marketplaceCatalogAll?: DesktopMarketplaceCatalogEntry[];
  marketplaceWarnings?: string[];
  extensionCss: DesktopExtensionCssLayer[];
  extensionSkills?: DesktopExtensionSkillSlashItem[];
  extensionsLoading?: boolean;
  dreamCollectorStatus: DesktopDreamCollectorSnapshot;
  runtimeReady: boolean;
  runtimeError?: string;
  activeApiKeyConfigured: boolean;
  providerRevision?: number;
  mcpStatus: McpStatusSnapshot;
  mcpServers: DesktopMcpServerListItem[];
  hooksList: DesktopHookListItem[];
  lsp: DesktopLspSnapshot;
  conversation: ConversationSnapshot;
  activeSession?: ActiveSessionSnapshot;
  subagentViewer?: DesktopSnapshot["subagentViewer"];
  automationsList: DesktopAutomationListItem[];
  paneSessions?: DesktopSnapshot["paneSessions"];
  pendingWorkspaceCapabilityTrust?: DesktopSnapshot["pendingWorkspaceCapabilityTrust"];
  pendingExtensionUi?: DesktopSnapshot["pendingExtensionUi"];
  pendingExtensionHostRequests?: DesktopSnapshot["pendingExtensionHostRequests"];
}

export function buildDesktopSnapshot(input: BuildDesktopSnapshotInput): DesktopSnapshot {
  const {
    workspaceBinding,
    configSlice,
    remoteControl,
    dreamsSettings,
    codeCompletion,
    attribution,
    webToolExposure,
  } = projectConfigSlices(input.config, input.activeApiKeyConfigured, input.providerRevision);

  const { rules, skills, rulesList, skillsList } = projectMetadataSlices(
    input.metadata,
    workspaceBinding,
  );
  const marketplaceWarnings = memoizeStringArray(input.marketplaceWarnings);
  const paneSessions = dedupeActivePaneSessions(input.paneSessions, input.activeSession?.sessionId);

  return {
    ...(input.snapshotEpoch !== undefined ? { snapshotEpoch: input.snapshotEpoch } : {}),
    ...(input.snapshotRevision !== undefined ? { snapshotRevision: input.snapshotRevision } : {}),
    sessionListRevision: input.sessionListRevision,
    ...(input.mcpAppSandboxUrl ? { mcpAppSandboxUrl: input.mcpAppSandboxUrl } : {}),
    workspaceRoot: input.workspaceRoot,
    userHomeDirectory: resolveDesktopHomeDirectory(),
    workspaceBinding,
    availableWorkspaces: memoizeShallowArray(input.availableWorkspaces),
    git: memoizeShallowObject(input.git),
    ...(input.workspaceContentInvalidation
      ? { workspaceContentInvalidation: memoizeShallowObject(input.workspaceContentInvalidation) }
      : {}),
    dreams: memoizeDreamsSlice(dreamsSettings, input.dreamCollectorStatus),
    runtimeReady: input.runtimeReady,
    ...(input.runtimeError ? { runtimeError: input.runtimeError } : {}),
    config: configSlice,
    remoteControl,
    rules,
    skills,
    rulesList,
    skillsList,
    extensionSkills: memoizeShallowArray(input.extensionSkills),
    extensionsList: memoizeShallowArray(input.extensionsList),
    marketplaceSources: memoizeShallowArray(input.marketplaceSources),
    marketplaceCatalogs: memoizeMarketplaceCatalogs(input.marketplaceCatalogs),
    marketplaceCatalogAll: memoizeShallowArray(input.marketplaceCatalogAll),
    ...(marketplaceWarnings ? { marketplaceWarnings } : {}),
    extensionCss: memoizeShallowArray(input.extensionCss),
    ...(input.extensionsLoading ? { extensionsLoading: true } : {}),
    plan: memoizeShallowObject(input.plan),
    mcpStatus: input.mcpStatus,
    mcpServers: input.mcpServers,
    hooksList: input.hooksList,
    lsp: input.lsp,
    codeCompletion,
    attribution,
    webToolExposure,
    conversation: input.conversation,
    ...(paneSessions ? { paneSessions } : {}),
    ...(input.activeSession ? { activeSession: memoizeShallowObject(input.activeSession) } : {}),
    ...(input.subagentViewer ? { subagentViewer: input.subagentViewer } : {}),
    automationsList: memoizeShallowArray(input.automationsList),
    ...(input.pendingWorkspaceCapabilityTrust
      ? { pendingWorkspaceCapabilityTrust: input.pendingWorkspaceCapabilityTrust }
      : {}),
    ...(input.pendingExtensionUi ? { pendingExtensionUi: input.pendingExtensionUi } : {}),
    ...(input.pendingExtensionHostRequests?.length
      ? { pendingExtensionHostRequests: input.pendingExtensionHostRequests }
      : {}),
  };
}
