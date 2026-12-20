import type { BigIntStats } from "node:fs";
import { stat } from "node:fs/promises";
import { release as osRelease } from "node:os";
import path from "node:path";

import {
  buildDreamCollectorSystemMessage,
  mergeEnabledExtensionSystemPrompts,
  type ActiveMcpProviderContext,
  type ToolAgentEnabledRule,
  type ToolAgentEnabledSkillCatalogEntry,
  type ToolAgentExtensionSystemPrompt,
  type ToolAgentBasicInfo,
  type McpService,
} from "@spiritagent/agent-core";
import type { HostDreamScope } from "@spiritagent/automations/dreams";
import { configFilePath, normalizeAgentsAttribution } from "@spiritagent/config";
import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import {
  collectEnabledExtensionInstructionContributions,
  extensionExposesModelContext,
  type ExtensionStateStore,
  type HostExtensionManager,
  type HostInstalledExtension,
} from "@spiritagent/extensions";
import { createHookRunner, type RequestWorkspaceCapabilityTrust } from "@spiritagent/hooks";
import {
  loadHostInstructionMetadata,
  overlayExtensionRulesAndSkills,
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
  mcpService: McpService;
  activeMcpProvider?: ActiveMcpProviderContext;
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
  readonly reloadHostMetadata: () => Promise<void>;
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
    providerRuntime.bumpStateRevision?.();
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
    providerRuntime.bumpStateRevision?.();
  };

  if (!isDreamCollector) {
    const [installed, metadata] = await Promise.all([
      refreshExtensionPromptSnapshot(),
      loadHostInstructionMetadata({
        workspaceRoot,
        spiritDataDir,
        ...(options.includeWorkspaceScope === false ? { includeWorkspaceScope: false } : {}),
      }),
    ]);
    baseEnabledRules = [...metadata.rules.enabledRules];
    baseEnabledSkillCatalog = [...metadata.skills.enabledSkillCatalog];
    disabledAgentsPaths = metadata.rules.entries
      .filter((entry) => entry.exists && !entry.enabled)
      .map((entry) => entry.source.path);
    await applyExtensionInstructionOverlay(installed);
  }

  const reloadHostMetadata = async (): Promise<void> => {
    if (isDreamCollector) {
      return;
    }
    const refreshed = await loadHostInstructionMetadata({
      workspaceRoot,
      spiritDataDir,
      ...(options.includeWorkspaceScope === false ? { includeWorkspaceScope: false } : {}),
    });
    baseEnabledRules = [...refreshed.rules.enabledRules];
    baseEnabledSkillCatalog = [...refreshed.skills.enabledSkillCatalog];
    disabledAgentsPaths = refreshed.rules.entries
      .filter((entry) => entry.exists && !entry.enabled)
      .map((entry) => entry.source.path);
    await applyExtensionInstructionOverlay();
  };

  return {
    enabledRules,
    enabledSkillCatalog,
    getDisabledAgentsPaths: () => disabledAgentsPaths,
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

const HOOK_CACHE_RACY_STAT_WINDOW_MS = 25;
type ExtensionHookDefinition = Awaited<
  ReturnType<typeof collectEnabledExtensionInstructionContributions>
>["hooks"][number];
const EMPTY_HOOK_DEFINITIONS: readonly ExtensionHookDefinition[] = [];

interface ExtensionHookCacheEntry {
  readonly extensionManager: HostExtensionManager;
  readonly extensionStateStore: ExtensionStateStore | undefined;
  signature: string | undefined;
  hooksByEvent: Map<string, ExtensionHookDefinition[]> | undefined;
  inFlightSignature: string | undefined;
  inFlight: Promise<Map<string, ExtensionHookDefinition[]>> | undefined;
}

const extensionHookCacheByProviderRuntime = new WeakMap<
  DaemonProviderRuntime,
  ExtensionHookCacheEntry
>();

function isSettledHookStat(stats: BigIntStats, nowMs: number): boolean {
  const mtimeMs = Number(stats.mtimeNs / 1_000_000n);
  return mtimeMs <= nowMs && nowMs - mtimeMs >= HOOK_CACHE_RACY_STAT_WINDOW_MS;
}

async function readPathStatToken(
  filePath: string,
  nowMs: number,
): Promise<{ token: string; settled: boolean }> {
  try {
    const info = await stat(filePath, { bigint: true });
    return {
      token: `${info.mtimeNs}:${info.ctimeNs}:${info.size}:${info.ino}`,
      settled: isSettledHookStat(info, nowMs),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { token: "ENOENT", settled: true };
    }
    return { token: "", settled: false };
  }
}

async function readExtensionHookCacheSignature(
  spiritDataDir: string,
  providerRuntime: DaemonProviderRuntime,
): Promise<{ signature: string; settled: boolean }> {
  const nowMs = Date.now();
  const extensionsDir = path.join(spiritDataDir, "extensions");
  const [cfg, extIndex, extState, extStateDir] = await Promise.all([
    readPathStatToken(configFilePath(spiritDataDir), nowMs),
    readPathStatToken(path.join(extensionsDir, "extensions.json"), nowMs),
    readPathStatToken(path.join(extensionsDir, "extensions-state.json"), nowMs),
    readPathStatToken(path.join(extensionsDir, "extension-state"), nowMs),
  ]);
  const settled = cfg.settled && extIndex.settled && extState.settled && extStateDir.settled;
  const rev = providerRuntime.stateRevision ?? 0;
  return {
    signature: `${rev}|${cfg.token}|${extIndex.token}|${extState.token}|${extStateDir.token}`,
    settled,
  };
}

function getOrCreateHookCacheEntry(
  providerRuntime: DaemonProviderRuntime,
  extensionManager: HostExtensionManager,
  extensionStateStore: ExtensionStateStore | undefined,
): ExtensionHookCacheEntry {
  const existing = extensionHookCacheByProviderRuntime.get(providerRuntime);
  if (
    existing &&
    existing.extensionManager === extensionManager &&
    existing.extensionStateStore === extensionStateStore
  ) {
    return existing;
  }
  const fresh: ExtensionHookCacheEntry = {
    extensionManager,
    extensionStateStore,
    signature: undefined,
    hooksByEvent: undefined,
    inFlightSignature: undefined,
    inFlight: undefined,
  };
  extensionHookCacheByProviderRuntime.set(providerRuntime, fresh);
  return fresh;
}

export function createRuntimeHookRunner(input: {
  spiritDataDir: string;
  workspaceRoot: string;
  allowWorkspaceHooks?: boolean;
  log: (message: string) => void;
  requestWorkspaceCapabilityTrust?: RequestWorkspaceCapabilityTrust;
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

  const assembleExtensionHooksByEvent = async (): Promise<
    Map<string, ExtensionHookDefinition[]>
  > => {
    const installed = await extensionManager!.list();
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
    const byEvent = new Map<string, ExtensionHookDefinition[]>();
    for (let i = 0; i < contributions.hooks.length; i += 1) {
      const hook = contributions.hooks[i]!;
      let list = byEvent.get(hook.event);
      if (!list) {
        list = [];
        byEvent.set(hook.event, list);
      }
      list.push(hook);
    }
    return byEvent;
  };

  return createHookRunner({
    spiritDataDir,
    workspaceRoot,
    ...(allowWorkspaceHooks !== undefined ? { allowWorkspaceHooks } : {}),
    logger: (message) => log(`[hooks] ${message}`),
    ...(requestWorkspaceCapabilityTrust ? { requestWorkspaceCapabilityTrust } : {}),
    loadExtensionHooks: async (event) => {
      if (!extensionManager) {
        return [];
      }
      const cache = getOrCreateHookCacheEntry(
        providerRuntime,
        extensionManager,
        extensionStateStore,
      );
      const pre = await readExtensionHookCacheSignature(spiritDataDir, providerRuntime);
      if (cache.hooksByEvent && cache.signature === pre.signature) {
        return [...(cache.hooksByEvent.get(event) ?? EMPTY_HOOK_DEFINITIONS)];
      }
      if (pre.settled && cache.inFlight && cache.inFlightSignature === pre.signature) {
        const shared = await cache.inFlight;
        return [...(shared.get(event) ?? EMPTY_HOOK_DEFINITIONS)];
      }
      const loadPromise = assembleExtensionHooksByEvent().then(async (byEvent) => {
        const post = await readExtensionHookCacheSignature(spiritDataDir, providerRuntime);
        if (post.settled && pre.signature === post.signature) {
          cache.signature = post.signature;
          cache.hooksByEvent = byEvent;
        } else if (cache.inFlight === loadPromise || cache.signature === pre.signature) {
          cache.signature = undefined;
          cache.hooksByEvent = undefined;
        }
        return byEvent;
      });
      if (pre.settled) {
        cache.inFlightSignature = pre.signature;
        cache.inFlight = loadPromise;
      }
      try {
        const byEvent = await loadPromise;
        return [...(byEvent.get(event) ?? EMPTY_HOOK_DEFINITIONS)];
      } finally {
        if (cache.inFlight === loadPromise) {
          cache.inFlight = undefined;
          cache.inFlightSignature = undefined;
        }
      }
    },
  });
}
