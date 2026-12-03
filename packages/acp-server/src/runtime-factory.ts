import { readFileSync, statSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { release as osRelease } from "node:os";
import path from "node:path";

import {
  AgentRuntime,
  ProviderContractLlmTransport,
  SessionTaskManager,
  createLlmImageContentPart,
  createLlmTextContentPart,
  createLlmVideoContentPart,
  isBackgroundTaskTerminal,
  type AgentRuntimeOptions,
  type ProviderRuntimeConfig,
  type ToolExecutionOutput,
  deriveSessionPromptCacheKey,
  pendingWorkspaceFilesFromInput,
  type LlmMessage,
  type JsonValue,
  type RuntimeEvent,
} from "@spiritagent/agent-core";
import {
  startLlmToolAgentState,
  continueLlmToolAgentState,
  appendLlmToolResultMessage,
  appendLlmUserMessage,
  appendLlmUserLlmMessage,
  extractLastLlmAssistantText,
  assistantToolCallMessageFromLlmState,
  finalAssistantHistoryMessageFromLlmState,
  truncateLlmToolAgentStateForContextRetry,
  truncateLlmHistoryForCompaction,
  rebuildLlmToolAgentStateAfterCompaction,
  type LlmToolAgentState,
  type LlmToolAgentBasicInfo,
  type LlmActiveSkill,
  type LlmEnabledRule,
  type LlmEnabledSkillCatalogEntry,
  type LlmPlanMetadata,
} from "@spiritagent/agent-core";
import type { AgentMode } from "@spiritagent/agent-core";
import type { LocalHostToolService } from "@spiritagent/agent-core/host-bridge";
import { HostToolExecutorProxy } from "@spiritagent/agent-core/host-bridge";

import { collectEnabledExtensionInstructionContributions } from "@spiritagent/extensions";
import {
  NodeHostToolService,
  createNoopMcpAdapter,
  persistToolOutputArchive,
} from "@spiritagent/tools";
import { createHostMcpService } from "@spiritagent/mcp";
import {
  createNestedAgentsTracker,
  loadHostInstructionMetadata,
  overlayExtensionRulesAndSkills,
} from "@spiritagent/instructions";
import {
  createSessionId,
  createSessionTranscriptWriter,
  resolveSubagentTranscriptFilePath,
  resolveTranscriptSessionDir,
  createBackgroundTaskOwner,
  type BackgroundTaskOwner,
  isBackgroundTaskOwnerAlive,
} from "@spiritagent/sessions";
import { SessionBackgroundTaskStore } from "@spiritagent/sessions/store/background-task-store";
import {
  acquireRuntimeSessionLease,
  type RuntimeSessionLease,
} from "@spiritagent/sessions/store/runtime-session-lease";
import { RuntimeSessionStore } from "@spiritagent/sessions/store/runtime-session-store";
import {
  GENERATED_IMAGES_DIR,
  GENERATED_VIDEOS_DIR,
  createSubagentWorkspaceBootstrap,
  parseManagedGeneratedAssetReference,
  readGitBranchLabelForBasicInfo,
} from "@spiritagent/workspace";

import { createNoopPeer } from "./noop-peer.js";
import { isEmptyModelRef, loadSpiritConfig, type ModelRef } from "@spiritagent/config";
import { resolveAgentsWebFetchExposure } from "@spiritagent/config/credentials";
import type {
  ExtensionSpiritConfigFile,
  ProviderModelIntentEntry,
} from "@spiritagent/config/provider-config";
import {
  resolveEffectiveKnobs,
  type ProviderAssetRef,
  type ProviderChatCapability,
  type ResolvedModelProfile,
} from "@spiritagent/provider";
import {
  PROVIDER_MODEL_ARCHIVE_VERSION,
  listResolvedSubagentModelSelectors,
  ProviderInstanceUnavailableError,
  ProviderModelNotFoundError,
  resolveModelProfile,
  type ProviderModelArchive,
  type ProviderModelArchiveRecord,
} from "@spiritagent/provider-host";
import {
  createEmbeddedAcpProviderHost,
  readAcpConfigMode,
  seedAcpBuiltInExtensions,
  type EmbeddedAcpProviderHost,
} from "./provider-host.js";
import type { AcpServerConfig } from "./types.js";

export type AcpRuntimeTransportConfig = ProviderRuntimeConfig;
export type AcpHostRuntime = AgentRuntime<AcpRuntimeTransportConfig, LlmToolAgentState, JsonValue>;

export interface AcpRuntimeResult {
  runtime: AcpHostRuntime;
  toolExecutor: HostToolExecutorProxy;
  modelRef?: ModelRef;
  reconfigure(next: { workspaceRoot: string; modelRef?: ModelRef }): Promise<AcpRuntimeResult>;
  workspaceRoot: string;
  sessionKind?: "default" | "dream-collector" | "subagent";
  subagentOrigin?: import("@spiritagent/agent-core").SubagentSessionOrigin;
  workLocation: import("@spiritagent/api/work-location").WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  enabledRules: LlmEnabledRule[];
  enabledSkillCatalog: LlmEnabledSkillCatalogEntry[];
  planMetadata: LlmPlanMetadata | undefined;
  /** Mutable array reference — mutations are seen by state factory closures */
  activeSkills: LlmActiveSkill[];
  /** Switch agent mode: updates tool exposure + planMetadata seen by closures */
  setAgentMode: (mode: AgentMode) => Promise<void>;
  agentModeSnapshot(): AgentMode;
  tasks: SessionTaskManager;
  sessionId: string;
  restoredFromDisk: boolean;
  persist(): Promise<void>;
  dispose(): Promise<void>;
}

export async function createAcpRuntime(
  config: AcpServerConfig,
  onEvent: (event: RuntimeEvent<JsonValue>) => void,
  initialMode: AgentMode = "agent",
  sessionId = createSessionId(),
  options: {
    taskOwner?: BackgroundTaskOwner;
    requireExisting?: boolean;
    sessionKind?: "default" | "dream-collector" | "subagent";
    subagentOrigin?: import("@spiritagent/agent-core").SubagentSessionOrigin;
    modelRef?: ModelRef;
    subagentSessionDelegate?: import("@spiritagent/agent-core").SubagentSessionDelegate;
    workLocation?: import("@spiritagent/api/work-location").WorkLocationKind;
    worktreePath?: string;
    worktreeBranch?: string;
    adoptStoredWorkspace?: boolean;
  } = {},
): Promise<AcpRuntimeResult> {
  const sessionStore = new RuntimeSessionStore(config.spiritDataDir, sessionId);
  const owner = options.taskOwner ?? (await createBackgroundTaskOwner(config.spiritDataDir));
  let result: AcpRuntimeResult | undefined;
  let lease: RuntimeSessionLease | undefined;
  let activePrepared: PreparedAcpRuntime | undefined;
  try {
    const sessionLease = await acquireRuntimeSessionLease(
      config.spiritDataDir,
      sessionId,
      owner.owner,
    );
    lease = sessionLease;
    const saved = sessionStore.read();
    let modelRef = options.modelRef ?? saved?.modelRef;
    if (options.requireExisting && !saved) throw new Error("Stored ACP session not found.");
    if (
      saved &&
      options.adoptStoredWorkspace !== true &&
      path.resolve(saved.workspaceRoot) !== path.resolve(config.workspaceRoot)
    ) {
      throw new Error("The stored session belongs to a different workspace.");
    }
    const workspaceRoot =
      options.adoptStoredWorkspace === true && saved ? saved.workspaceRoot : config.workspaceRoot;
    let closed = false;
    const report = (error: unknown, taskId?: string) =>
      onEvent({
        kind: "background-task-error",
        error: error instanceof Error ? error.message : String(error),
        ...(taskId ? { taskId } : {}),
      });
    const persist = async () => {
      if (!result) throw new Error("ACP runtime is not initialized.");
      sessionStore.save({
        sessionId: sessionId,
        workspaceRoot: result.workspaceRoot,
        agentMode: result.agentModeSnapshot(),
        ...(modelRef ? { modelRef } : {}),
        workLocation: result.workLocation,
        ...(result.worktreePath ? { worktreePath: result.worktreePath } : {}),
        ...(result.worktreeBranch ? { worktreeBranch: result.worktreeBranch } : {}),
        kind: sessionKind ?? "default",
        ...(subagentOrigin ? { origin: { subagentOrigin } } : {}),
        initialized: true,
        archive: result.runtime.toArchive([], []),
      });
    };
    const store = new SessionBackgroundTaskStore({
      spiritDataDir: config.spiritDataDir,
      ownerSessionId: sessionId,
      owner: owner.owner,
    });
    await store.recoverInterrupted((identity) =>
      isBackgroundTaskOwnerAlive(config.spiritDataDir, identity),
    );
    if ((await store.list()).some((task) => !isBackgroundTaskTerminal(task.status))) {
      throw new Error("This session has active tasks in another runtime. Reconnect to that host.");
    }
    const tasks = new SessionTaskManager({
      ownerSessionId: sessionId,
      store,
      onError: report,
      onOutput: (task, chunk) => {
        if (task.background) onEvent({ kind: "background-task-output", task, chunk });
      },
      onChanged: (task) => {
        onEvent({ kind: "background-task-changed", task });
        void persist().catch((error: unknown) => report(error, task.id));
      },
    });
    const sessionKind =
      options.sessionKind ??
      (saved?.kind === "subagent" || saved?.kind === "dream-collector" ? saved.kind : undefined);
    const subagentOrigin = options.subagentOrigin ?? saved?.origin?.subagentOrigin;
    const workLocation = options.workLocation ?? saved?.workLocation ?? "local";
    const worktreePath = options.worktreePath ?? saved?.worktreePath;
    const worktreeBranch = options.worktreeBranch ?? saved?.worktreeBranch;
    const prepared = await prepareAcpRuntime(
      { ...config, workspaceRoot },
      onEvent,
      saved?.agentMode ?? initialMode,
      sessionId,
      modelRef,
    );
    activePrepared = prepared;
    const configurePreparedRuntime = (environment: PreparedAcpRuntime): void => {
      environment.runtimeOptions.backgroundTasks = {
        manager: tasks,
        scope: { runtimeId: "main" },
        persistHistory: persist,
      };
      if (options.subagentSessionDelegate) {
        environment.runtimeOptions.subagentSessionDelegate = options.subagentSessionDelegate;
      }
    };
    prepared.toolExecutor.setSubagentExposure(sessionKind !== "subagent");
    configurePreparedRuntime(prepared);
    const runtime = new AgentRuntime(prepared.runtimeOptions);
    result = {
      ...prepared,
      workspaceRoot,
      workLocation,
      ...(worktreePath ? { worktreePath } : {}),
      ...(worktreeBranch ? { worktreeBranch } : {}),
      ...(sessionKind ? { sessionKind } : {}),
      ...(subagentOrigin ? { subagentOrigin } : {}),
      ...(modelRef ? { modelRef } : {}),
      runtime,
      tasks,
      sessionId: sessionId,
      restoredFromDisk: Boolean(saved),
      persist,
      setAgentMode: async (mode) => {
        await prepared.setAgentMode(mode);
        await persist();
      },
      reconfigure: async (next) => {
        const current = result;
        if (!current) throw new Error("ACP runtime is not initialized.");
        const nextModelRef = next.modelRef ?? modelRef;
        const nextPrepared = await prepareAcpRuntime(
          { ...config, workspaceRoot: next.workspaceRoot },
          onEvent,
          current.agentModeSnapshot(),
          sessionId,
          nextModelRef,
        );
        const previousPrepared = activePrepared ?? prepared;
        try {
          configurePreparedRuntime(nextPrepared);
          runtime.replaceHostOptions(nextPrepared.runtimeOptions);
        } catch (error) {
          await nextPrepared.disposeMcp().catch(() => {});
          throw error;
        }
        activePrepared = nextPrepared;
        modelRef = nextModelRef;
        result = {
          ...nextPrepared,
          workspaceRoot: next.workspaceRoot,
          workLocation: current.workLocation,
          ...(current.worktreePath ? { worktreePath: current.worktreePath } : {}),
          ...(current.worktreeBranch ? { worktreeBranch: current.worktreeBranch } : {}),
          ...(current.sessionKind ? { sessionKind: current.sessionKind } : {}),
          ...(current.subagentOrigin ? { subagentOrigin: current.subagentOrigin } : {}),
          ...(modelRef ? { modelRef } : {}),
          runtime,
          tasks,
          sessionId: sessionId,
          restoredFromDisk: current.restoredFromDisk,
          persist,
          setAgentMode: async (mode) => {
            await nextPrepared.setAgentMode(mode);
            await persist();
          },
          reconfigure: current.reconfigure,
          dispose: current.dispose,
        };
        await previousPrepared.disposeMcp().catch(() => {});
        return result;
      },
      dispose: async () => {
        if (closed) return;
        closed = true;
        const stopped = await Promise.allSettled([runtime.shutdown()]);
        const persisted = await Promise.allSettled([persist()]);
        const owners = await Promise.allSettled([
          (activePrepared ?? prepared).disposeMcp(),
          sessionLease.release(),
          ...(options.taskOwner ? [] : [owner.close()]),
        ]);
        const errors = [...stopped, ...persisted, ...owners].flatMap((entry) =>
          entry.status === "rejected" ? [entry.reason] : [],
        );
        if (errors.length) throw new AggregateError(errors, "ACP session shutdown failed.");
      },
    };
    await tasks.restore();
    if (saved) runtime.replaceFromArchive(saved.archive);
    await runtime.restoreBackgroundTaskNotifications();
    await persist();
    return result;
  } catch (error) {
    const cleanup = await Promise.allSettled(
      result
        ? [result.dispose()]
        : [
            ...(activePrepared ? [activePrepared.disposeMcp()] : []),
            ...(lease ? [lease.release()] : []),
            ...(options.taskOwner ? [] : [owner.close()]),
          ],
    );
    const errors = cleanup.flatMap((entry) => (entry.status === "rejected" ? [entry.reason] : []));
    if (errors.length)
      throw new AggregateError([error, ...errors], "ACP initialization and cleanup failed.");
    throw error;
  }
}

interface PreparedAcpRuntime extends Pick<
  AcpRuntimeResult,
  | "toolExecutor"
  | "enabledRules"
  | "enabledSkillCatalog"
  | "planMetadata"
  | "activeSkills"
  | "setAgentMode"
  | "agentModeSnapshot"
> {
  runtimeOptions: AgentRuntimeOptions<AcpRuntimeTransportConfig, LlmToolAgentState, JsonValue>;
  disposeMcp: () => Promise<void>;
}

interface AcpExtensionProviderBinding {
  config: ExtensionSpiritConfigFile;
  instanceId: string;
  modelName: string;
  defaultDisplayName: string;
  profile: ResolvedModelProfile | undefined;
  selection: ProviderModelIntentEntry;
  webFetchEnabled: boolean;
}

const ACP_MANAGED_ASSET_DIRS = [
  "generated-assets",
  GENERATED_IMAGES_DIR,
  GENERATED_VIDEOS_DIR,
  "attachments",
] as const;

function isPathInsideRoot(candidate: string, root: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function resolveExistingRealPath(targetPath: string): Promise<string | undefined> {
  try {
    return await realpath(targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

async function resolveAllowedReferenceImagePath(
  rawPath: string,
  workspaceRoot: string,
  spiritDataDir: string,
): Promise<string> {
  const candidate = path.isAbsolute(rawPath)
    ? path.resolve(rawPath)
    : path.resolve(workspaceRoot, rawPath);
  const allowedRoots = [
    path.resolve(workspaceRoot),
    ...ACP_MANAGED_ASSET_DIRS.map((dir) => path.resolve(spiritDataDir, dir)),
  ];
  const candidateReal = await realpath(candidate);
  for (const root of allowedRoots) {
    const rootReal = await resolveExistingRealPath(root);
    if (rootReal && isPathInsideRoot(candidateReal, rootReal)) {
      return candidateReal;
    }
  }
  throw new Error(
    `Reference image path is outside the workspace and host-managed asset directories: ${rawPath}`,
  );
}

function readArchiveRecordSync(
  archive: ProviderModelArchive,
  instanceId: string,
): ProviderModelArchiveRecord | undefined {
  let targetPath: string;
  try {
    targetPath = archive.filePath(instanceId);
  } catch {
    return undefined;
  }
  let raw: string;
  try {
    raw = readFileSync(targetPath, "utf8");
  } catch {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return undefined;
    }
    const record = parsed as Record<string, unknown>;
    if (
      record["version"] !== PROVIDER_MODEL_ARCHIVE_VERSION ||
      record["instanceId"] !== instanceId ||
      typeof record["extensionId"] !== "string" ||
      typeof record["provider"] !== "string" ||
      typeof record["fetchedAtUnixMs"] !== "number" ||
      !Number.isFinite(record["fetchedAtUnixMs"]) ||
      typeof record["credentialFingerprint"] !== "string" ||
      typeof record["ttlMs"] !== "number" ||
      !Number.isFinite(record["ttlMs"]) ||
      !Array.isArray(record["models"])
    ) {
      return undefined;
    }
    return parsed as ProviderModelArchiveRecord;
  } catch {
    return undefined;
  }
}

function buildSubagentSelectorSignature(
  providers: ExtensionSpiritConfigFile["providers"],
  archive: ProviderModelArchive,
): string {
  const archiveStamp = providers
    .filter((provider) => provider.enabled !== false)
    .map((provider) => {
      try {
        return `${provider.id}:${statSync(archive.filePath(provider.id)).mtimeMs}`;
      } catch {
        return `${provider.id}:missing`;
      }
    })
    .join(",");
  return `${JSON.stringify(providers)}|${archiveStamp}`;
}

async function prepareAcpRuntime(
  config: AcpServerConfig,
  onEvent: (event: RuntimeEvent<JsonValue>) => void,
  initialMode: AgentMode,
  sessionId: string,
  modelRef?: ModelRef,
): Promise<PreparedAcpRuntime> {
  const workspaceRoot = config.workspaceRoot;
  const spiritDataDir = config.spiritDataDir;
  const configMode = await readAcpConfigMode(spiritDataDir);
  if (configMode.kind !== "extension") {
    throw new Error("No active model configured.");
  }

  const embeddedProviderHost: EmbeddedAcpProviderHost =
    createEmbeddedAcpProviderHost(spiritDataDir);
  let extensionBinding: AcpExtensionProviderBinding;
  let cachedSubagentSelectors: string[] = [];
  let unavailableInstanceKeys = new Set<string>();
  let hostPromptProviderId: string;

  try {
    await seedAcpBuiltInExtensions(spiritDataDir, embeddedProviderHost.extensionManager);
    const extConfig = configMode.config;
    const webFetchEnabled = resolveAgentsWebFetchExposure(extConfig as never).webFetchEnabled;
    const inspectedInstances = await embeddedProviderHost.registry.inspectInstances(
      extConfig,
      "en",
    );
    unavailableInstanceKeys = new Set(
      inspectedInstances
        .filter((inst) => inst.status === "unavailable")
        .map((inst) => `${inst.id}\0${inst.extensionId}\0${inst.provider}`),
    );
    cachedSubagentSelectors = await listResolvedSubagentModelSelectors(
      inspectedInstances.map((inst) => ({
        id: inst.id,
        enabled: inst.enabled,
        status: inst.status,
        models: inst.models.map((m) => m.selection),
      })),
      embeddedProviderHost.registry.archive,
    );

    const targetRef = modelRef ?? extConfig.activeModel;
    if (!targetRef || isEmptyModelRef(targetRef)) {
      throw new Error("No active model configured.");
    }
    const inspected = inspectedInstances.find((inst) => inst.id === targetRef.providerId);
    if (!inspected) {
      throw new ProviderInstanceUnavailableError(
        targetRef.providerId,
        "contribution-missing",
        `Provider instance "${targetRef.providerId}" is not configured.`,
      );
    }
    if (inspected.status === "unavailable") {
      throw new ProviderInstanceUnavailableError(
        targetRef.providerId,
        inspected.unavailableReason ?? "activation-failed",
        inspected.unavailableDetail,
      );
    }
    const inspectedModel = inspected.models.find((m) => m.name === targetRef.name);
    if (!inspectedModel) {
      throw new ProviderModelNotFoundError(targetRef.providerId, targetRef.name);
    }
    const defaultDisplayName = inspected.contribution?.defaultDisplayName ?? inspected.id;
    extensionBinding = {
      config: extConfig,
      instanceId: inspected.id,
      modelName: inspectedModel.name,
      defaultDisplayName,
      profile: inspectedModel.profile,
      selection: inspectedModel.selection,
      webFetchEnabled,
    };
    hostPromptProviderId = defaultDisplayName;
  } catch (error) {
    await embeddedProviderHost.dispose().catch(() => {});
    throw error;
  }

  let latestInputTokens: number | undefined;
  const registry = embeddedProviderHost.registry;
  const chat: ProviderChatCapability = {
    streamTurn(req) {
      return registry.streamChatTurn(extensionBinding.config, {
        instanceId: extensionBinding.instanceId,
        modelName: req.model.name,
        purpose: req.purpose,
        system: req.system,
        messages: req.messages,
        tools: req.tools,
        ...(req.maxOutputTokens !== undefined ? { maxOutputTokens: req.maxOutputTokens } : {}),
        ...(req.promptCacheKey !== undefined ? { promptCacheKey: req.promptCacheKey } : {}),
        ...(latestInputTokens !== undefined ? { lastInputTokens: latestInputTokens } : {}),
        ...(req.purpose === "utility" ? { knobsOverride: {} } : {}),
        signal: req.signal,
      });
    },
  };
  const promptCacheKey = deriveSessionPromptCacheKey(sessionId);
  const transportConfig: ProviderRuntimeConfig = {
    instanceId: extensionBinding.instanceId,
    model: extensionBinding.modelName,
    providerDisplayName: extensionBinding.defaultDisplayName,
    profile: extensionBinding.profile,
    resolveKnobs: (inputTokens) =>
      resolveEffectiveKnobs({
        profile: extensionBinding.profile,
        selection: extensionBinding.selection,
        ...(inputTokens !== undefined ? { lastInputTokens: inputTokens } : {}),
      }),
    chat,
    ...(promptCacheKey !== undefined ? { promptCacheKey } : {}),
    webFetchEnabled: extensionBinding.webFetchEnabled,
  };
  const transcriptWriter = createSessionTranscriptWriter(spiritDataDir);

  // 1. Create noop peer + tool executor (ACP doesn't use JSON-RPC peer)
  const noopPeer = createNoopPeer();
  const mcpService = createHostMcpService(workspaceRoot, spiritDataDir);
  const disposeOwned = async (): Promise<void> => {
    await Promise.all([mcpService.dispose(), embeddedProviderHost.dispose()]);
  };
  try {
    let cachedSubagentSignature = buildSubagentSelectorSignature(
      extensionBinding.config.providers,
      embeddedProviderHost.registry.archive,
    );
    const toolExecutor = new HostToolExecutorProxy(noopPeer, mcpService);
    toolExecutor.setSubagentLanguageModelSelectorResolver(() => {
      const liveConfig = loadSpiritConfig(spiritDataDir);
      if (!liveConfig) {
        return cachedSubagentSelectors;
      }
      const nextSignature = buildSubagentSelectorSignature(
        liveConfig.providers,
        embeddedProviderHost.registry.archive,
      );
      if (nextSignature === cachedSubagentSignature) {
        return cachedSubagentSelectors;
      }
      const selectors = new Set<string>();
      for (const provider of liveConfig.providers) {
        if (provider.enabled === false) {
          continue;
        }
        if (
          unavailableInstanceKeys.has(
            `${provider.id}\0${provider.extensionId}\0${provider.provider}`,
          )
        ) {
          continue;
        }
        const archiveRecord = readArchiveRecordSync(
          embeddedProviderHost.registry.archive,
          provider.id,
        );
        for (const model of provider.models) {
          const { profile } = resolveModelProfile({
            modelEntry: model,
            ...(archiveRecord !== undefined ? { archiveRecord } : {}),
          });
          if (profile && profile.capabilities.includes("languageModel")) {
            selectors.add(`${provider.id}::${model.name}`);
          }
        }
      }
      cachedSubagentSelectors = [...selectors].sort();
      cachedSubagentSignature = nextSignature;
      return cachedSubagentSelectors;
    });

    // 2. Create NodeHostToolService with noop MCP adapter
    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        mcp: createNoopMcpAdapter(),
      },
    );
    toolExecutor.setLocalHostService(service as unknown as LocalHostToolService);
    toolExecutor.setBackgroundTaskExposure(true);
    toolExecutor.setModelProfile(extensionBinding.profile);
    toolExecutor.setWebFetchEnabled(transportConfig.webFetchEnabled !== false);
    await toolExecutor.refreshCaches();

    // 3. Load rules/skills via instructions discovery
    const metadata = await loadHostInstructionMetadata(
      { workspaceRoot, spiritDataDir },
      { planMode: initialMode === "plan", agentMode: initialMode },
    );
    const enabledRules: LlmEnabledRule[] = [...metadata.rules.enabledRules];
    const disabledAgentsPaths: string[] = metadata.rules.entries
      .filter((entry) => entry.exists && !entry.enabled)
      .map((entry) => entry.source.path);
    const enabledSkillCatalog: LlmEnabledSkillCatalogEntry[] = [
      ...metadata.skills.enabledSkillCatalog,
    ];
    try {
      const { extensionStateStore, extensionManager } = embeddedProviderHost;
      const overlay = overlayExtensionRulesAndSkills(
        enabledRules,
        enabledSkillCatalog,
        await collectEnabledExtensionInstructionContributions(
          await extensionManager.list(),
          undefined,
          {
            loadSecret: (extensionId, key) =>
              extensionStateStore.loadSecret?.(extensionId, key) ?? Promise.resolve(undefined),
          },
        ),
      );
      enabledRules.length = 0;
      enabledRules.push(...overlay.rules);
      enabledSkillCatalog.length = 0;
      enabledSkillCatalog.push(...overlay.skills);
    } catch (error) {
      console.warn("[acp] failed to overlay extension skills and rules", error);
    }
    // Mutable: closures capture the binding, setAgentMode() reassigns it
    let currentPlanMetadata: LlmPlanMetadata | undefined = metadata.planMetadata;

    // 4. Set mode tool exposure
    toolExecutor.setAgentModeToolExposure(initialMode);

    // 5. Build runtime basic info
    const shell = service.toolDefinitionEnvironment();
    const sessionTranscript = resolveTranscriptSessionDir(spiritDataDir, sessionId);
    const basicInfo: LlmToolAgentBasicInfo = {
      workspaceRoot,
      ...(shell?.shellDisplayName ? { terminal: shell.shellDisplayName } : {}),
      gitBranch: await readGitBranchLabelForBasicInfo(workspaceRoot),
      sessionTranscript,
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
      host: { kind: "ACP Server" },
    };

    // 6. Mutable active skills array — session bookkeeping for slash activation
    const activeSkills: LlmActiveSkill[] = [];

    // 7. State factory functions
    const attribution = { commitEnabled: false, prEnabled: false };

    const createToolAgentState = (messages: LlmMessage[], userInput: string) =>
      startLlmToolAgentState(
        messages,
        userInput,
        workspaceRoot,
        enabledRules,
        enabledSkillCatalog,
        transportConfig.model,
        currentPlanMetadata,
        [], // extensionSystemPrompts
        undefined, // dreamsContextText
        basicInfo,
        undefined, // hostUiPromptSection
        false, // loopEnabled
        undefined, // mcpToolCatalog
        attribution,
        hostPromptProviderId,
        transportConfig.webFetchEnabled,
      );

    const createContinuationState = (messages: LlmMessage[]) =>
      continueLlmToolAgentState(
        messages,
        workspaceRoot,
        enabledRules,
        enabledSkillCatalog,
        transportConfig.model,
        currentPlanMetadata,
        [], // extensionSystemPrompts
        undefined, // dreamsContextText
        basicInfo,
        undefined, // hostUiPromptSection
        false, // loopEnabled
        undefined, // mcpToolCatalog
        attribution,
        hostPromptProviderId,
        transportConfig.webFetchEnabled,
      );

    // 8. Assemble AgentRuntime
    const sharedBaseOptions: Omit<
      AgentRuntimeOptions<ProviderRuntimeConfig, LlmToolAgentState, JsonValue>,
      "config" | "llmTransport" | "generateImage" | "generateVideo" | "onEvent"
    > = {
      toolExecutor,
      createToolAgentState,
      createContinuationState,
      appendToolResultMessage: appendLlmToolResultMessage,
      assistantToolCallMessageFromState: assistantToolCallMessageFromLlmState,
      finalAssistantHistoryMessageFromState: finalAssistantHistoryMessageFromLlmState,
      appendUserMessage: appendLlmUserMessage,
      appendUserLlmMessage: (state, message) =>
        appendLlmUserLlmMessage(state, message, workspaceRoot),
      extractAssistantText: extractLastLlmAssistantText,
      truncateStateForContextRetry: truncateLlmToolAgentStateForContextRetry,
      truncateHistoryForCompaction: truncateLlmHistoryForCompaction,
      rebuildRetryStateAfterCompaction: (messages, userInput, retryState) =>
        rebuildLlmToolAgentStateAfterCompaction(
          messages,
          userInput,
          retryState,
          workspaceRoot,
          enabledRules,
          enabledSkillCatalog,
          transportConfig.model,
          currentPlanMetadata,
          [], // extensionSystemPrompts
          undefined, // dreamsContextText
          basicInfo,
          undefined, // hostUiPromptSection
          false, // loopEnabled
          undefined, // mcpToolCatalog
          attribution,
          hostPromptProviderId,
        ),
      resolveWorkspaceFilesFromInput: (text) => pendingWorkspaceFilesFromInput(workspaceRoot, text),
      nestedAgentsTracker: createNestedAgentsTracker({
        workspaceRoot,
        spiritDataDir,
        getSystemInjectedAgentsRules: () => enabledRules,
        getDisabledAgentsPaths: () => disabledAgentsPaths,
      }),
      // Pre-existing gap: ACP wires no hookRunner, so the hookSessionContext
      // below is inert and session/tool hooks never fire in ACP mode.
      hookSessionContext: {
        sessionId,
        conversationPath: null,
        workspaceRoot,
        model: transportConfig.model,
      },
      syncSessionTranscript: async ({ messages }) =>
        transcriptWriter.appendSession({ messages, sessionId }),
      syncSubagentTranscript: async ({ messages, subagentSessionId }) => {
        await transcriptWriter.appendSubagent({ messages, subagentSessionId, sessionId });
      },
      resolveSubagentTranscriptPath: ({ subagentSessionId }) =>
        resolveSubagentTranscriptFilePath(spiritDataDir, sessionId, subagentSessionId),
      persistToolOutputArchive: async (input) =>
        persistToolOutputArchive(spiritDataDir, { ...input, sessionId }),
      bootstrapSubagentWorkspace: createSubagentWorkspaceBootstrap({
        parentWorkspaceRoot: workspaceRoot,
        buildScopedRuntime: async (scopedRoot) => {
          const child = await prepareAcpRuntime(
            { ...config, workspaceRoot: scopedRoot },
            onEvent,
            currentPlanMetadata?.agentMode ?? initialMode,
            sessionId,
            modelRef,
          );
          return {
            toolExecutor: child.toolExecutor,
            runtimeOptions: child.runtimeOptions,
            dispose: child.disposeMcp,
          };
        },
      }),
    };

    const providerTransport = new ProviderContractLlmTransport();
    const runtimeOptions: AgentRuntimeOptions<ProviderRuntimeConfig, LlmToolAgentState, JsonValue> =
      {
        ...sharedBaseOptions,
        config: transportConfig,
        llmTransport: providerTransport,
        generateImage: async (request): Promise<ToolExecutionOutput> => {
          const target = extensionBinding.config.imageGenerationModel;
          if (!target) {
            throw new Error("No image generation model configured.");
          }
          const releases: Array<() => void> = [];
          try {
            const referenceImages: ProviderAssetRef[] = [];
            for (const ref of request.referenceImages ?? []) {
              if (ref.path) {
                if (parseManagedGeneratedAssetReference(ref.path)) {
                  referenceImages.push({
                    id: ref.path,
                    ...(ref.mediaType ? { mimeType: ref.mediaType } : {}),
                    ...(ref.filename ? { filename: ref.filename } : {}),
                  });
                } else {
                  const allowedPath = await resolveAllowedReferenceImagePath(
                    ref.path,
                    workspaceRoot,
                    spiritDataDir,
                  );
                  const handle = embeddedProviderHost.assets.allowRequestAsset({
                    filePath: allowedPath,
                    ...(ref.mediaType ? { mimeType: ref.mediaType } : {}),
                    ...(ref.filename ? { filename: ref.filename } : {}),
                  });
                  releases.push(handle.release);
                  referenceImages.push({
                    id: handle.id,
                    ...(ref.mediaType ? { mimeType: ref.mediaType } : {}),
                    ...(ref.filename ? { filename: ref.filename } : {}),
                  });
                }
              } else if (ref.data) {
                const handle = embeddedProviderHost.assets.allowRequestAsset({
                  bytes: ref.data,
                  ...(ref.mediaType ? { mimeType: ref.mediaType } : {}),
                  ...(ref.filename ? { filename: ref.filename } : {}),
                });
                releases.push(handle.release);
                referenceImages.push({
                  id: handle.id,
                  ...(ref.mediaType ? { mimeType: ref.mediaType } : {}),
                  ...(ref.filename ? { filename: ref.filename } : {}),
                });
              }
            }
            const generated = await registry.generateImage(extensionBinding.config, {
              instanceId: target.providerId,
              model: target.name,
              prompt: request.prompt,
              size: request.size,
              ...(request.count !== undefined ? { count: request.count } : {}),
              ...(request.outputFormat !== undefined ? { outputFormat: request.outputFormat } : {}),
              ...(referenceImages.length > 0 ? { referenceImages } : {}),
            });
            const summary =
              generated.images.length > 0
                ? `Generated ${generated.images.length} image(s): ${generated.images.map((item) => item.asset.id).join(", ")}`
                : "No images were generated.";
            return {
              content: [
                createLlmTextContentPart(summary),
                ...generated.images.map((item) => createLlmImageContentPart(item.asset.id)),
              ],
              summaryText: summary,
            };
          } finally {
            for (const release of releases) {
              release();
            }
          }
        },
        generateVideo: async (request): Promise<ToolExecutionOutput> => {
          const target = extensionBinding.config.videoGenerationModel;
          if (!target) {
            throw new Error("No video generation model configured.");
          }
          const generated = await registry.generateVideo(extensionBinding.config, {
            instanceId: target.providerId,
            model: target.name,
            prompt: request.prompt,
            ...(request.duration !== undefined ? { durationSeconds: request.duration } : {}),
            ...(request.aspectRatio !== undefined ? { aspectRatio: request.aspectRatio } : {}),
            ...(request.resolution !== undefined ? { resolution: request.resolution } : {}),
          });
          const summary =
            generated.videos.length > 0
              ? `Generated ${generated.videos.length} video(s): ${generated.videos.map((item) => item.asset.id).join(", ")}`
              : "No videos were generated.";
          return {
            content: [
              createLlmTextContentPart(summary),
              ...generated.videos.map((item) => createLlmVideoContentPart(item.asset.id)),
            ],
            summaryText: summary,
          };
        },
        onEvent: (event) => {
          if (event.kind === "context-usage-updated") {
            latestInputTokens = event.usage.inputTokens;
          }
          onEvent(event);
        },
      };

    // 10. Mode switching: update planMetadata binding seen by closures + tool exposure
    const setAgentMode = async (mode: AgentMode): Promise<void> => {
      toolExecutor.setAgentModeToolExposure(mode);
      const refreshed = await loadHostInstructionMetadata(
        { workspaceRoot, spiritDataDir },
        { planMode: mode === "plan", agentMode: mode },
      );
      currentPlanMetadata = refreshed.planMetadata;
    };

    return {
      runtimeOptions,
      toolExecutor,
      disposeMcp: disposeOwned,
      enabledRules,
      enabledSkillCatalog,
      planMetadata: currentPlanMetadata,
      activeSkills,
      setAgentMode,
      agentModeSnapshot: () => currentPlanMetadata?.agentMode ?? initialMode,
    };
  } catch (error) {
    await disposeOwned().catch(() => {});
    throw error;
  }
}
