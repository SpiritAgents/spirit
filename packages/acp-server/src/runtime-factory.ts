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
  createLlmTransport,
  deriveSessionPromptCacheKey,
  setTransportConfigLastInputTokens,
  setTransportConfigPromptCacheKey,
  pendingWorkspaceFilesFromInput,
  type LlmTransportConfig,
  type LlmMessage,
  type JsonValue,
  type RuntimeEvent,
  type GeneratedImageSaveRequest,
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

import {
  createHostExtensionManager,
  ensureBuiltInSkills,
  ensurePersonalMarketplace,
  collectEnabledExtensionInstructionContributions,
} from "@spiritagent/extensions";
import { createKeyringExtensionStateStore } from "@spiritagent/extensions/storage";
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
  createSubagentWorkspaceBootstrap,
  readGitBranchLabelForBasicInfo,
} from "@spiritagent/workspace";

import { createNoopPeer } from "./noop-peer.js";
import {
  isEmptyModelRef,
  listSubagentLanguageModelSelectors,
  loadSpiritConfig,
  unconfiguredTransportConfig,
  type ModelRef,
} from "@spiritagent/config";
import { resolveAgentsWebFetchExposure } from "@spiritagent/config/credentials";
import type {
  ExtensionSpiritConfigFile,
  ProviderModelIntentEntry,
} from "@spiritagent/config/provider-config";
import { tryResolveTransportConfig } from "@spiritagent/config/resolve-transport";
import {
  resolveEffectiveKnobs,
  type ProviderChatCapability,
  type ResolvedModelProfile,
} from "@spiritagent/provider";
import {
  listResolvedSubagentModelSelectors,
  ProviderInstanceUnavailableError,
  ProviderModelNotFoundError,
} from "@spiritagent/provider-host";
import {
  createEmbeddedAcpProviderHost,
  readAcpConfigMode,
  type EmbeddedAcpProviderHost,
} from "./provider-host.js";
import type { AcpServerConfig } from "./types.js";

export type AcpRuntimeTransportConfig = LlmTransportConfig | ProviderRuntimeConfig;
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
      undefined,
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
          undefined,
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

function asAcpRuntimeOptions<TConfig extends AcpRuntimeTransportConfig>(
  options: AgentRuntimeOptions<TConfig, LlmToolAgentState, JsonValue>,
): AgentRuntimeOptions<AcpRuntimeTransportConfig, LlmToolAgentState, JsonValue> {
  return options as unknown as AgentRuntimeOptions<
    AcpRuntimeTransportConfig,
    LlmToolAgentState,
    JsonValue
  >;
}

/**
 * Creates a fully assembled AgentRuntime for ACP server mode.
 *
 * Key differences from the daemon-backed server runtime:
 * - No WebSocket session attach (ACP uses ndJSON on stdio)
 * - Host services are loaded directly as dependencies (not via env-var dynamic import)
 * - Embeds `HostExtensionManager` + `ProviderHostRegistry` directly in-process when
 *   `config.json` uses extension-provider format
 */
async function prepareAcpRuntime(
  config: AcpServerConfig,
  onEvent: (event: RuntimeEvent<JsonValue>) => void,
  initialMode: AgentMode,
  sessionId: string,
  inheritedTransport?: { config: LlmTransportConfig; providerId?: string },
  modelRef?: ModelRef,
): Promise<PreparedAcpRuntime> {
  const workspaceRoot = config.workspaceRoot;
  const spiritDataDir = config.spiritDataDir;
  const configMode = inheritedTransport ? undefined : await readAcpConfigMode(spiritDataDir);
  const useExtensionProviderPath =
    !inheritedTransport &&
    configMode?.kind === "extension" &&
    (configMode.config.providers.length > 0 || modelRef !== undefined);

  let embeddedProviderHost: EmbeddedAcpProviderHost | undefined;
  let extensionBinding: AcpExtensionProviderBinding | undefined;
  let cachedSubagentSelectors: string[] = [];
  let transportConfig: LlmTransportConfig;
  let hostPromptProviderId: string | undefined;

  if (useExtensionProviderPath && configMode?.kind === "extension") {
    embeddedProviderHost = createEmbeddedAcpProviderHost(spiritDataDir);
    try {
      const extConfig = configMode.config;
      const webFetchEnabled = resolveAgentsWebFetchExposure(extConfig as never).webFetchEnabled;
      const inspectedInstances = await embeddedProviderHost.registry.inspectInstances(
        extConfig,
        "en",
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
      transportConfig = {
        ...unconfiguredTransportConfig(workspaceRoot),
        model: inspectedModel.name,
        webFetchEnabled,
      };
    } catch (error) {
      await embeddedProviderHost.dispose().catch(() => {});
      throw error;
    }
  } else {
    const resolvedTransport = inheritedTransport
      ? { ok: true as const, ...inheritedTransport }
      : tryResolveTransportConfig({ ...config, ...(modelRef ? { modelRef } : {}) });
    if (!resolvedTransport.ok) {
      throw new Error(resolvedTransport.error);
    }
    transportConfig = resolvedTransport.config;
    hostPromptProviderId = resolvedTransport.providerId;
  }

  setTransportConfigPromptCacheKey(transportConfig, deriveSessionPromptCacheKey(sessionId));
  const transcriptWriter = createSessionTranscriptWriter(spiritDataDir);

  // 1. Create noop peer + tool executor (ACP doesn't use JSON-RPC peer)
  const noopPeer = createNoopPeer();
  const mcpService = createHostMcpService(workspaceRoot, spiritDataDir);
  const disposeOwned = async (): Promise<void> => {
    const cleanups: Promise<void>[] = [mcpService.dispose()];
    if (embeddedProviderHost) {
      cleanups.push(embeddedProviderHost.dispose());
    }
    await Promise.all(cleanups);
  };
  try {
    const toolExecutor = new HostToolExecutorProxy(noopPeer, mcpService);
    toolExecutor.setSubagentLanguageModelSelectorResolver(() =>
      useExtensionProviderPath
        ? cachedSubagentSelectors
        : listSubagentLanguageModelSelectors(loadSpiritConfig(spiritDataDir)?.providers ?? []),
    );

    // 2. Create NodeHostToolService with noop MCP adapter
    await ensureBuiltInSkills(spiritDataDir);
    await ensurePersonalMarketplace(spiritDataDir);
    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        mcp: createNoopMcpAdapter(),
      },
    );
    toolExecutor.setLocalHostService(service as unknown as LocalHostToolService);
    toolExecutor.setBackgroundTaskExposure(true);
    if (useExtensionProviderPath) {
      toolExecutor.setModelProfile(extensionBinding?.profile);
      toolExecutor.setWebFetchEnabled(transportConfig.webFetchEnabled !== false);
    } else {
      toolExecutor.setTransportConfigForToolDefinitions(transportConfig);
    }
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
      const extensionStateStore =
        embeddedProviderHost?.extensionStateStore ??
        createKeyringExtensionStateStore({
          spiritDataDir,
          hostKind: "cli",
        });
      const extensionManager =
        embeddedProviderHost?.extensionManager ??
        createHostExtensionManager({
          spiritDataDir,
          hostKind: "cli",
          stateStore: extensionStateStore,
        });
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

    // 8. Assemble AgentRuntime (extension provider host or legacy transport)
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
            useExtensionProviderPath
              ? undefined
              : {
                  config: { ...transportConfig, workspaceRoot: scopedRoot },
                  ...(hostPromptProviderId ? { providerId: hostPromptProviderId } : {}),
                },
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

    let runtimeOptions: AgentRuntimeOptions<
      AcpRuntimeTransportConfig,
      LlmToolAgentState,
      JsonValue
    >;
    if (extensionBinding && embeddedProviderHost) {
      const binding = extensionBinding;
      const registry = embeddedProviderHost.registry;
      let latestInputTokens: number | undefined;
      const chat: ProviderChatCapability = {
        streamTurn(req) {
          return registry.streamChatTurn(binding.config, {
            instanceId: binding.instanceId,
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
      const providerRuntimeConfig: ProviderRuntimeConfig = {
        instanceId: binding.instanceId,
        model: binding.modelName,
        providerDisplayName: binding.defaultDisplayName,
        profile: binding.profile,
        resolveKnobs: (inputTokens) =>
          resolveEffectiveKnobs({
            profile: binding.profile,
            selection: binding.selection,
            ...(inputTokens !== undefined ? { lastInputTokens: inputTokens } : {}),
          }),
        chat,
        ...(promptCacheKey !== undefined ? { promptCacheKey } : {}),
        webFetchEnabled: binding.webFetchEnabled,
      };
      const providerTransport = new ProviderContractLlmTransport();
      runtimeOptions = asAcpRuntimeOptions<ProviderRuntimeConfig>({
        ...sharedBaseOptions,
        config: providerRuntimeConfig,
        llmTransport: providerTransport,
        generateImage: async (request): Promise<ToolExecutionOutput> => {
          const target = binding.config.imageGenerationModel;
          if (!target) {
            throw new Error("No image generation model configured.");
          }
          const generated = await registry.generateImage(binding.config, {
            instanceId: target.providerId,
            model: target.name,
            prompt: request.prompt,
            size: request.size,
            ...(request.count !== undefined ? { count: request.count } : {}),
            ...(request.outputFormat !== undefined ? { outputFormat: request.outputFormat } : {}),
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
        },
        generateVideo: async (request): Promise<ToolExecutionOutput> => {
          const target = binding.config.videoGenerationModel;
          if (!target) {
            throw new Error("No video generation model configured.");
          }
          const generated = await registry.generateVideo(binding.config, {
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
            setTransportConfigLastInputTokens(transportConfig, event.usage.inputTokens);
          }
          onEvent(event);
        },
      });
    } else {
      const llmTransport = createLlmTransport(transportConfig);
      runtimeOptions = asAcpRuntimeOptions<LlmTransportConfig>({
        ...sharedBaseOptions,
        config: transportConfig,
        llmTransport,
        generateImage: (request) =>
          llmTransport.generateImage(
            transportConfig,
            request,
            async (saveRequest: GeneratedImageSaveRequest) => {
              const saveGeneratedImage = service.saveGeneratedImage;
              if (!saveGeneratedImage) {
                throw new Error("ACP host: image generation not supported");
              }
              return saveGeneratedImage.call(service, saveRequest);
            },
          ),
        generateVideo: (request) =>
          llmTransport.generateVideo(transportConfig, request, async (saveRequest) => {
            const saveGeneratedVideo = service.saveGeneratedVideo;
            if (!saveGeneratedVideo) {
              throw new Error("ACP host: video generation not supported");
            }
            return saveGeneratedVideo.call(service, saveRequest);
          }),
        onEvent: (event) => {
          if (event.kind === "context-usage-updated") {
            setTransportConfigLastInputTokens(transportConfig, event.usage.inputTokens);
          }
          onEvent(event);
        },
      });
    }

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
