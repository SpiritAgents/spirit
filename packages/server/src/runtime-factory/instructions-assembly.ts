import { release as osRelease } from "node:os";

import {
  buildDreamCollectorSystemMessage,
  mergeEnabledExtensionSystemPrompts,
  type ActiveMcpProviderContext,
  type AgentMode,
  type ToolAgentEnabledRule,
  type ToolAgentEnabledSkillCatalogEntry,
  type ToolAgentExtensionSystemPrompt,
  type ToolAgentPlanMetadata,
  type ToolAgentBasicInfo,
  type McpService,
} from "@spiritagent/agent-core";
import type { HostToolExecutorProxy } from "@spiritagent/agent-core/host-bridge";
import type { HostDreamScope } from "@spiritagent/automations/dreams";
import { normalizeAgentsAttribution } from "@spiritagent/config";
import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import {
  collectEnabledExtensionInstructionContributions,
  extensionExposesModelContext,
  type ExtensionStateStore,
  type HostExtensionManager,
  type HostInstalledExtension,
} from "@spiritagent/extensions";
import type { WorkspaceCapabilityTrustRequest } from "@spiritagent/api/workspace-trust";
import { createHookRunner } from "@spiritagent/hooks";
import {
  loadHostInstructionMetadata,
  overlayExtensionRulesAndSkills,
  planMetadataSnapshot,
} from "@spiritagent/instructions";
import { resolveTranscriptSessionDir } from "@spiritagent/sessions";
import type { NodeHostToolService } from "@spiritagent/tools";
import { readGitBranchLabelForBasicInfo } from "@spiritagent/workspace";

import type { ExtensionHostBridge } from "../extension-host-bridge.js";
import type { DaemonProviderRuntime } from "../provider-runtime.js";

export interface RuntimeInstructionAssemblyOptions {
  workspaceRoot: string;
  spiritDataDir: string;
  isDreamCollector: boolean;
  includeWorkspaceScope?: boolean;
  agentMode?: AgentMode;
  activePlanPath?: string;
  mcpService: McpService;
  activeMcpProvider?: ActiveMcpProviderContext;
  toolExecutor: HostToolExecutorProxy;
  extensionManager?: HostExtensionManager;
  extensionStateStore?: ExtensionStateStore;
  extensionHostBridge: ExtensionHostBridge;
  providerRuntime: DaemonProviderRuntime;
  log: (message: string) => void;
}

export interface RuntimeInstructionState {
  readonly enabledRules: ToolAgentEnabledRule[];
  readonly enabledSkillCatalog: ToolAgentEnabledSkillCatalogEntry[];
  readonly getDisabledAgentsPaths: () => string[];
  readonly getPlanMetadata: () => ToolAgentPlanMetadata | undefined;
  readonly setActivePlanPath: (activePlanPath?: string) => void;
  readonly setAgentMode: (mode: AgentMode) => Promise<void>;
  readonly reloadHostMetadata: (mode: AgentMode) => Promise<void>;
  readonly refreshExtensionPromptSnapshot: () => Promise<void>;
  readonly applyExtensionInstructionOverlay: () => Promise<void>;
  readonly resolveExtensionSystemPrompts: () => ToolAgentExtensionSystemPrompt[];
}

export async function createRuntimeInstructionState(
  options: RuntimeInstructionAssemblyOptions,
): Promise<RuntimeInstructionState> {
  const {
    workspaceRoot,
    spiritDataDir,
    isDreamCollector,
    mcpService,
    activeMcpProvider,
    toolExecutor,
    extensionManager,
    extensionStateStore,
    extensionHostBridge,
    providerRuntime,
    log,
  } = options;

  let installedExtensionsSnapshot: readonly HostInstalledExtension[] = [];
  let collectedExtensionSystemPrompts: ToolAgentExtensionSystemPrompt[] = [];
  const dreamCollectorSystemPrompt: ToolAgentExtensionSystemPrompt | undefined = isDreamCollector
    ? {
        extensionId: "dream-collector",
        extensionName: "Dream Collector",
        content: buildDreamCollectorSystemMessage(),
      }
    : undefined;

  const refreshExtensionPromptSnapshot = async (): Promise<readonly HostInstalledExtension[]> => {
    if (isDreamCollector || !extensionManager) {
      return [];
    }
    const installed = await extensionManager.list();
    const collected = await extensionManager.collectSystemPromptContributions({
      host: extensionHostBridge.createUnboundHostProxy(),
      logger: console,
    });
    installedExtensionsSnapshot = installed;
    collectedExtensionSystemPrompts = collected.map((entry) => ({
      extensionId: entry.extensionId,
      extensionName: entry.extensionName,
      content: entry.content,
    }));
    return installed;
  };

  const resolveExtensionSystemPrompts = (): ToolAgentExtensionSystemPrompt[] => {
    if (dreamCollectorSystemPrompt) {
      return [dreamCollectorSystemPrompt];
    }
    return mergeEnabledExtensionSystemPrompts(
      installedExtensionsSnapshot
        .filter((item) =>
          extensionExposesModelContext(item, {
            isMcpServerVisible: (serverName) =>
              mcpService.lookupExtensionServerOwnership(serverName)?.extensionId === item.id &&
              mcpService.isServerVisibleForProvider(serverName, activeMcpProvider),
          }),
        )
        .map((item) => ({
          extensionId: item.id,
          extensionName: item.manifest.displayName,
          enabled: item.enabled,
        })),
      collectedExtensionSystemPrompts,
    );
  };

  const enabledRules: ToolAgentEnabledRule[] = [];
  const enabledSkillCatalog: ToolAgentEnabledSkillCatalogEntry[] = [];
  let baseEnabledRules: ToolAgentEnabledRule[] = [];
  let baseEnabledSkillCatalog: ToolAgentEnabledSkillCatalogEntry[] = [];
  let disabledAgentsPaths: string[] = [];
  let currentPlanMetadata: ToolAgentPlanMetadata | undefined;

  const setActivePlanPath = (activePlanPath?: string): void => {
    currentPlanMetadata = planMetadataSnapshot(
      { workspaceRoot, spiritDataDir },
      currentPlanMetadata?.agentMode ?? options.agentMode ?? "agent",
      { activePlanPath: activePlanPath ?? "" },
    );
  };

  const applyExtensionInstructionOverlay = async (
    preloadedInstalled?: readonly HostInstalledExtension[],
  ): Promise<void> => {
    if (!extensionManager) {
      enabledRules.length = 0;
      enabledRules.push(...baseEnabledRules);
      enabledSkillCatalog.length = 0;
      enabledSkillCatalog.push(...baseEnabledSkillCatalog);
      return;
    }
    const installed = preloadedInstalled ?? (await extensionManager.list());
    const isProviderInstanceConfigured =
      await providerRuntime.buildProviderInstanceConfiguredPredicate(installed);
    const overlay = overlayExtensionRulesAndSkills(
      baseEnabledRules,
      baseEnabledSkillCatalog,
      await collectEnabledExtensionInstructionContributions(installed, undefined, {
        loadSecret: (extensionId, key) =>
          extensionStateStore?.loadSecret?.(extensionId, key) ?? Promise.resolve(undefined),
        isProviderInstanceConfigured,
      }),
      (message: string) => log(message),
    );
    enabledRules.length = 0;
    enabledRules.push(...overlay.rules);
    enabledSkillCatalog.length = 0;
    enabledSkillCatalog.push(...overlay.skills);
  };

  if (isDreamCollector) {
    currentPlanMetadata = {
      path: "",
      exists: false,
      agentMode: "agent",
    };
    toolExecutor.setAgentModeToolExposure("agent");
  } else {
    const [installed, metadata] = await Promise.all([
      refreshExtensionPromptSnapshot(),
      loadHostInstructionMetadata(
        {
          workspaceRoot,
          spiritDataDir,
          ...(options.includeWorkspaceScope === false ? { includeWorkspaceScope: false } : {}),
        },
        {
          agentMode: options.agentMode ?? "agent",
          activePlanPath: options.activePlanPath ?? "",
        },
      ),
    ]);
    baseEnabledRules = [...metadata.rules.enabledRules];
    baseEnabledSkillCatalog = [...metadata.skills.enabledSkillCatalog];
    disabledAgentsPaths = metadata.rules.entries
      .filter((entry) => entry.exists && !entry.enabled)
      .map((entry) => entry.source.path);
    await applyExtensionInstructionOverlay(installed);
    currentPlanMetadata = metadata.planMetadata;
    toolExecutor.setAgentModeToolExposure(options.agentMode ?? "agent");
  }

  const setAgentMode = async (mode: AgentMode): Promise<void> => {
    if (isDreamCollector) {
      return;
    }
    toolExecutor.setAgentModeToolExposure(mode);
    const refreshed = await loadHostInstructionMetadata(
      {
        workspaceRoot,
        spiritDataDir,
        ...(options.includeWorkspaceScope === false ? { includeWorkspaceScope: false } : {}),
      },
      {
        agentMode: mode,
        activePlanPath: currentPlanMetadata?.path ?? "",
      },
    );
    currentPlanMetadata = refreshed.planMetadata;
  };

  const reloadHostMetadata = async (mode: AgentMode): Promise<void> => {
    if (isDreamCollector) {
      return;
    }
    const refreshed = await loadHostInstructionMetadata(
      {
        workspaceRoot,
        spiritDataDir,
        ...(options.includeWorkspaceScope === false ? { includeWorkspaceScope: false } : {}),
      },
      {
        agentMode: mode,
        activePlanPath: currentPlanMetadata?.path ?? "",
      },
    );
    baseEnabledRules = [...refreshed.rules.enabledRules];
    baseEnabledSkillCatalog = [...refreshed.skills.enabledSkillCatalog];
    disabledAgentsPaths = refreshed.rules.entries
      .filter((entry) => entry.exists && !entry.enabled)
      .map((entry) => entry.source.path);
    await applyExtensionInstructionOverlay();
    currentPlanMetadata = refreshed.planMetadata;
  };

  return {
    enabledRules,
    enabledSkillCatalog,
    getDisabledAgentsPaths: () => disabledAgentsPaths,
    getPlanMetadata: () => currentPlanMetadata,
    setActivePlanPath,
    setAgentMode,
    reloadHostMetadata,
    refreshExtensionPromptSnapshot: async () => {
      await refreshExtensionPromptSnapshot();
    },
    applyExtensionInstructionOverlay: () => applyExtensionInstructionOverlay(),
    resolveExtensionSystemPrompts,
  };
}

export async function buildRuntimeBasicInfo(input: {
  workspaceRoot: string;
  spiritDataDir: string;
  sessionId: string;
  isDreamCollector: boolean;
  dreamScope?: HostDreamScope;
  service: NodeHostToolService;
  basicInfoHost?: {
    kind: "Desktop" | "CLI" | "Web" | "ACP Server";
    url?: string;
  };
}): Promise<ToolAgentBasicInfo> {
  const { workspaceRoot, spiritDataDir, sessionId, isDreamCollector, dreamScope, service } = input;
  const shell = service.toolDefinitionEnvironment();
  const basicInfoHost = input.basicInfoHost
    ? {
        kind: input.basicInfoHost.kind,
        ...(input.basicInfoHost.url?.trim() ? { url: input.basicInfoHost.url.trim() } : {}),
      }
    : undefined;
  return {
    workspaceRoot,
    ...(shell?.shellDisplayName ? { terminal: shell.shellDisplayName } : {}),
    gitBranch:
      isDreamCollector && dreamScope
        ? dreamScope.gitBranch
        : await readGitBranchLabelForBasicInfo(workspaceRoot),
    sessionTranscript: resolveTranscriptSessionDir(spiritDataDir, sessionId),
    system: service.operatingSystemInfo?.() ?? {
      name:
        process.platform === "win32"
          ? "Windows"
          : process.platform === "darwin"
            ? "macOS"
            : process.platform === "linux"
              ? "Linux"
              : process.platform,
      version: osRelease(),
    },
    ...(basicInfoHost ? { host: basicInfoHost } : {}),
  };
}

export function resolveRuntimeAttribution(
  config: ExtensionSpiritConfigFile | undefined,
  options: { isDreamCollector: boolean; hostKind: "cli" | "desktop" | "web" | "acp" },
): { commitEnabled: boolean; prEnabled: boolean } | undefined {
  if (options.isDreamCollector) {
    return undefined;
  }
  // Desktop and Web Host expose the opt-out setting; CLI and ACP users must opt in.
  const { commit, pr } = normalizeAgentsAttribution(
    config?.["agents"],
    options.hostKind === "desktop" || options.hostKind === "web",
  );
  return { commitEnabled: commit.enabled, prEnabled: pr.enabled };
}

export function createRuntimeHookRunner(input: {
  spiritDataDir: string;
  workspaceRoot: string;
  allowWorkspaceHooks?: boolean;
  log: (message: string) => void;
  requestWorkspaceCapabilityTrust?: (
    request: WorkspaceCapabilityTrustRequest,
  ) => Promise<"allowOnce" | "deny" | "alwaysTrust">;
  extensionManager?: HostExtensionManager;
  extensionStateStore?: ExtensionStateStore;
  providerRuntime: DaemonProviderRuntime;
}) {
  const {
    spiritDataDir,
    workspaceRoot,
    allowWorkspaceHooks,
    log,
    requestWorkspaceCapabilityTrust,
    extensionManager,
    extensionStateStore,
    providerRuntime,
  } = input;

  return createHookRunner({
    spiritDataDir,
    workspaceRoot,
    ...(allowWorkspaceHooks !== undefined ? { allowWorkspaceHooks } : {}),
    logger: (message) => log(`[hooks] ${message}`),
    requestWorkspaceCapabilityTrust: async (request) => {
      if (requestWorkspaceCapabilityTrust) {
        return requestWorkspaceCapabilityTrust(request);
      }
      return "deny";
    },
    loadExtensionHooks: async (event) => {
      if (!extensionManager) {
        return [];
      }
      const installed = await extensionManager.list();
      const isProviderInstanceConfigured =
        await providerRuntime.buildProviderInstanceConfiguredPredicate(installed);
      const contributions = await collectEnabledExtensionInstructionContributions(
        installed,
        (message: string) => log(message),
        {
          loadSecret: (extensionId, key) =>
            extensionStateStore?.loadSecret?.(extensionId, key) ?? Promise.resolve(undefined),
          isProviderInstanceConfigured,
        },
      );
      return contributions.hooks.filter((hook) => hook.event === event);
    },
  });
}
