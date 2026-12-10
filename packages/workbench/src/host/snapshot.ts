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
  DesktopMcpServerListItem,
  DesktopExtensionSkillSlashItem,
  WorkspaceContentInvalidation,
  DesktopSnapshot,
  McpStatusSnapshot,
  PaneSessionSlice,
} from "@spiritagent/api/types";
import { modelRefKey, type ProviderEntry } from "@spiritagent/config";

import { flattenProviders } from "@spiritagent/sessions/host/model-config-access";
import {
  normalizeAgentsConfig,
  normalizeWorkspaceBinding,
  type DesktopConfigFile,
  type HostMetadataSummary,
} from "@spiritagent/sessions/host/storage";
import { parseTranslucencyPreference } from "@spiritagent/sessions/lib/translucency";
import {
  buildAvailableWorkspaces,
  buildWebHostSnapshot,
} from "@spiritagent/sessions/host/service-utils";
import { resolveDesktopHomeDirectory } from "@spiritagent/sessions/host/storage";
import type { DesktopLspSnapshot } from "@spiritagent/api/types";

function isSettingsInstructionScope<T extends { source: { scope: string } }>(
  entry: T,
): entry is T & { source: { scope: "workspace" | "user" } } {
  return entry.source.scope === "workspace" || entry.source.scope === "user";
}

export interface BuildDesktopSnapshotInput {
  sessionListRevision: number;
  mcpAppSandboxUrl?: string;
  workspaceRoot: string;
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
  modelKeyPresence: Record<string, boolean>;
  activeApiKeyConfigured: boolean;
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

/** Renderer-facing provider entries: credential channels never cross the IPC boundary. */
function snapshotProviders(config: DesktopConfigFile): DesktopSnapshot["config"]["providers"] {
  return config.providers.map((provider) => {
    const entry: Partial<ProviderEntry> = {
      ...provider,
      models: provider.models.map((model) => ({ ...model })),
    };
    delete entry.credentials;
    return entry as DesktopSnapshot["config"]["providers"][number];
  });
}

export function buildDesktopSnapshot(input: BuildDesktopSnapshotInput): DesktopSnapshot {
  const flattenedModels = flattenProviders(input.config);
  const agents = normalizeAgentsConfig(input.config.agents);

  return {
    sessionListRevision: input.sessionListRevision,
    ...(input.mcpAppSandboxUrl ? { mcpAppSandboxUrl: input.mcpAppSandboxUrl } : {}),
    workspaceRoot: input.workspaceRoot,
    userHomeDirectory: resolveDesktopHomeDirectory(),
    workspaceBinding: normalizeWorkspaceBinding(input.config.workspaceBinding),
    availableWorkspaces: buildAvailableWorkspaces(
      input.workspaceRoot,
      input.config.recentWorkspaces,
      normalizeWorkspaceBinding(input.config.workspaceBinding),
    ),
    git: { ...input.git },
    ...(input.workspaceContentInvalidation
      ? { workspaceContentInvalidation: { ...input.workspaceContentInvalidation } }
      : {}),
    dreams: {
      settings: {
        enabled: input.config.dreams.enabled === true,
        debugMode: input.config.dreams.debugMode === true,
      },
      collector: { ...input.dreamCollectorStatus },
    },
    runtimeReady: input.runtimeReady,
    ...(input.runtimeError ? { runtimeError: input.runtimeError } : {}),
    config: {
      providers: snapshotProviders(input.config),
      models: flattenedModels.map((model) => ({
        ...model,
        keyConfigured: input.modelKeyPresence[modelRefKey(model.ref)] ?? false,
      })),
      activeModel: input.config.activeModel,
      ...(input.config.imageGenerationModel
        ? { imageGenerationModel: input.config.imageGenerationModel }
        : {}),
      ...(input.config.videoGenerationModel
        ? { videoGenerationModel: input.config.videoGenerationModel }
        : {}),
      ...(input.config.secondaryLanguageModel
        ? { secondaryLanguageModel: input.config.secondaryLanguageModel }
        : {}),
      ...(input.config.uiLocale ? { uiLocale: input.config.uiLocale } : {}),
      activeApiKeyConfigured: input.activeApiKeyConfigured,
      translucency: parseTranslucencyPreference(input.config.translucency),
      systemNotifications: input.config.systemNotifications !== false,
      trayIcon: input.config.trayIcon !== false,
      onboardingCompleted: input.config.onboardingCompleted === true,
      agentMode: input.config.agentMode ?? "agent",
    },
    remoteControl: buildWebHostSnapshot(input.config.webHost),
    rules: {
      discovered: input.metadata.rules.discovered,
      enabled: input.metadata.rules.enabled,
    },
    skills: {
      discovered: input.metadata.skills.discovered,
      enabled: input.metadata.skills.enabled,
    },
    rulesList: input.metadata.rules.entries
      .filter(isSettingsInstructionScope)
      .filter((entry) => entry.exists)
      .filter(
        (entry) =>
          normalizeWorkspaceBinding(input.config.workspaceBinding) !== "none" ||
          entry.source.scope === "user",
      )
      .map((entry) => ({
        id: entry.source.id,
        shortLabel: entry.source.shortLabel,
        rootKind: entry.source.rootKind,
        enabled: entry.enabled,
        ...(entry.preview ? { previewExcerpt: entry.preview.excerpt } : {}),
      })),
    skillsList: input.metadata.skills.entries
      .filter(isSettingsInstructionScope)
      .filter(
        (entry) =>
          normalizeWorkspaceBinding(input.config.workspaceBinding) !== "none" ||
          entry.source.scope === "user",
      )
      .map((entry) => ({
        id: entry.source.id,
        name: entry.source.name,
        description: entry.source.description,
        shortLabel: entry.source.shortLabel,
        rootKind: entry.source.rootKind,
        enabled: entry.enabled,
        path: entry.source.path,
      })),
    extensionSkills: (input.extensionSkills ?? []).map((skill) => ({ ...skill })),
    extensionsList: input.extensionsList.map((item) => ({ ...item })),
    marketplaceSources: (input.marketplaceSources ?? []).map((item) => ({ ...item })),
    marketplaceCatalogs: Object.fromEntries(
      Object.entries(input.marketplaceCatalogs ?? {}).map(([sourceId, items]) => [
        sourceId,
        items.map((item) => ({ ...item })),
      ]),
    ),
    marketplaceCatalogAll: (input.marketplaceCatalogAll ?? []).map((item) => ({ ...item })),
    ...(input.marketplaceWarnings?.length
      ? { marketplaceWarnings: [...input.marketplaceWarnings] }
      : {}),
    extensionCss: input.extensionCss.map((entry) => ({ ...entry })),
    ...(input.extensionsLoading ? { extensionsLoading: true } : {}),
    plan: { ...input.plan },
    mcpStatus: input.mcpStatus,
    mcpServers: input.mcpServers,
    hooksList: input.hooksList,
    lsp: input.lsp,
    codeCompletion: {
      userEnabled: agents.codeCompletion.enabled,
    },
    attribution: {
      commitEnabled: agents.attribution.commit.enabled,
      prEnabled: agents.attribution.pr.enabled,
    },
    webToolExposure: {
      providerToolsEnabled: agents.providerTools.enabled,
      webFetchEnabled: agents.webFetch.enabled,
    },
    conversation: input.conversation,
    ...(input.paneSessions ? { paneSessions: input.paneSessions } : {}),
    ...(input.activeSession ? { activeSession: { ...input.activeSession } } : {}),
    ...(input.subagentViewer ? { subagentViewer: input.subagentViewer } : {}),
    automationsList: input.automationsList.map((item) => ({ ...item })),
    ...(input.pendingWorkspaceCapabilityTrust
      ? { pendingWorkspaceCapabilityTrust: input.pendingWorkspaceCapabilityTrust }
      : {}),
    ...(input.pendingExtensionUi ? { pendingExtensionUi: input.pendingExtensionUi } : {}),
    ...(input.pendingExtensionHostRequests?.length
      ? { pendingExtensionHostRequests: input.pendingExtensionHostRequests }
      : {}),
  };
}

/**
 * Projects a host snapshot onto an isolated/background session slice (used by remote HTTP
 * clients so their viewed session's conversation, workspace, and active model stay independent
 * of Desktop's foreground session).
 */
export function projectDesktopSnapshotForPaneSlice(
  base: DesktopSnapshot,
  slice: PaneSessionSlice,
  fallbackActiveSession?: ActiveSessionSnapshot,
): DesktopSnapshot {
  const {
    conversation: _foregroundConversation,
    activeSession: _foregroundActiveSession,
    ...sharedSnapshot
  } = base;
  const projectedActiveSession =
    slice.activeSession ?? (fallbackActiveSession ? { ...fallbackActiveSession } : undefined);
  const projectedConfig = slice.activeModel
    ? {
        ...sharedSnapshot.config,
        activeModel: { ...slice.activeModel },
      }
    : sharedSnapshot.config;

  return {
    ...sharedSnapshot,
    ...(slice.workspaceRoot !== undefined ? { workspaceRoot: slice.workspaceRoot } : {}),
    ...(slice.workspaceBinding !== undefined ? { workspaceBinding: slice.workspaceBinding } : {}),
    ...(slice.git ? { git: slice.git } : {}),
    config: projectedConfig,
    conversation: slice.conversation,
    ...(projectedActiveSession ? { activeSession: projectedActiveSession } : {}),
  };
}
