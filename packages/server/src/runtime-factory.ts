import { release as osRelease } from "node:os";
import path from "node:path";
import { PresentationJournal } from "./presentation-journal.js";

import {
  AgentRuntime,
  LAZY_BUILT_IN_SERVER_DESKTOP,
  ProviderContractLlmTransport,
  SessionTaskManager,
  createLlmImageContentPart,
  createLlmTextContentPart,
  createLlmVideoContentPart,
  exportNeutralHistory,
  isBackgroundTaskTerminal,
  type AgentRuntimeOptions,
  type McpService,
  type ProviderRuntimeConfig,
  type ToolExecutionOutput,
  buildAgentModeSystemMessage,
  buildBasicInfoSystemMessage,
  buildDreamCollectorSystemMessage,
  buildDreamHostToolDefinitions,
  buildExtensionsSystemMessage,
  mergeEnabledExtensionSystemPrompts,
  buildLoopModeSystemMessage,
  buildMcpCatalogSystemMessage,
  buildRulesSystemMessage,
  buildSkillsCatalogSystemMessage,
  buildTodoHostToolDefinitions,
  buildToolAgentHostPrompt,
  createLlmTransport,
  deriveSessionPromptCacheKey,
  setTransportConfigLastInputTokens,
  setTransportConfigPromptCacheKey,
  pendingWorkspaceFilesFromInput,
  runSessionEndHook,
  runSessionStartHookAndApply,
  type GeneratedImageSaveRequest,
  type HostToolDescriptionHint,
  type JsonValue,
  type LlmMessage,
  type LlmTransportConfig,
  type RuntimeEvent,
  type AgentMode,
} from "@spiritagent/agent-core";
import {
  appendLlmToolResultMessage,
  appendLlmUserLlmMessage,
  appendLlmUserMessage,
  assistantToolCallMessageFromLlmState,
  continueLlmToolAgentState,
  extractLastLlmAssistantText,
  finalAssistantHistoryMessageFromLlmState,
  rebuildLlmToolAgentStateAfterCompaction,
  startLlmToolAgentState,
  truncateLlmHistoryForCompaction,
  truncateLlmToolAgentStateForContextRetry,
  type LlmActiveSkill,
  type LlmEnabledRule,
  type LlmEnabledSkillCatalogEntry,
  type LlmExtensionSystemPrompt,
  type LlmPlanMetadata,
  type LlmToolAgentBasicInfo,
  type LlmToolAgentState,
} from "@spiritagent/agent-core";
import {
  HostToolExecutorProxy,
  createCliAutoApprovalReviewer,
  createProviderAutoApprovalReviewer,
  type LocalHostToolService,
  type LspHostBindings,
} from "@spiritagent/agent-core/host-bridge";
import { createAutomationContributedTool } from "@spiritagent/automations";
import { toBuiltInLazyToolIndexEntry } from "@spiritagent/automations/automation-host-tool";
import { LspService, appendLspDiagnosticsAfterWriteIfNeeded } from "@spiritagent/lsp";
import {
  NodeHostToolService,
  createNoopMcpAdapter,
  persistToolOutputArchive,
} from "@spiritagent/tools";
import { createHostMcpService } from "@spiritagent/mcp";
import { createHookRunner } from "@spiritagent/hooks";
import {
  createSubagentWorkspaceBootstrap,
  readGitBranchLabelForBasicInfo,
} from "@spiritagent/workspace";
import {
  createBackgroundTaskOwner,
  isBackgroundTaskOwnerAlive,
  createSessionTranscriptWriter,
  resolveSubagentTranscriptFilePath,
  resolveTranscriptSessionDir,
  type BackgroundTaskOwner,
} from "@spiritagent/sessions";
import { SessionBackgroundTaskStore } from "@spiritagent/sessions/store/background-task-store";
import {
  acquireRuntimeSessionLease,
  type RuntimeSessionLease,
} from "@spiritagent/sessions/store/runtime-session-lease";
import { RuntimeSessionStore } from "@spiritagent/sessions/store/runtime-session-store";
import {
  openSessionStore,
  type StoredSessionKind,
  type StoredSessionOrigin,
} from "@spiritagent/sessions/store/session-store";
import { createSessionTodoStore } from "@spiritagent/sessions/store/todo-store";
import {
  createNestedAgentsTracker,
  extractActivePlanPathFromLlmHistory,
  loadHostInstructionMetadata,
  parseCreatePlanPathFromToolOutput,
  planMetadataSnapshot,
  overlayExtensionRulesAndSkills,
} from "@spiritagent/instructions";
import {
  isEmptyModelRef,
  listSubagentLanguageModelSelectors,
  loadSpiritConfig,
  tryResolveTransportConfig,
  unconfiguredTransportConfig,
  type ModelRef,
} from "@spiritagent/config";
import { resolveAgentsWebFetchExposure } from "@spiritagent/config/credentials";
import type {
  ExtensionSpiritConfigFile,
  ProviderModelIntentEntry,
} from "@spiritagent/config/provider-config";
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
import type { ApprovalLevel } from "@spiritagent/api/approval-level";
import type { HostDreamScope, HostDreamSourceSessionRef } from "@spiritagent/automations/dreams";
import {
  collectEnabledExtensionInstructionContributions,
  extensionExposesModelContext,
  type HostExtensionManager,
} from "@spiritagent/extensions";
import type { ExtensionStateStore } from "@spiritagent/extensions/storage";

import { ExtensionHostBridge } from "./extension-host-bridge.js";
import { DaemonExtensionRuntime } from "./extension-runtime.js";
import { normalizeHostUiPromptSection } from "./host-ui-prompt.js";
import { createExtensionMcpExtraConfigs } from "./mcp-registry.js";
import { createNoopPeer } from "./noop-peer.js";
import { DaemonProviderRuntime } from "./provider-runtime.js";

export type ServerRuntimeTransportConfig = LlmTransportConfig | ProviderRuntimeConfig;
export type ServerHostRuntime = AgentRuntime<
  ServerRuntimeTransportConfig,
  LlmToolAgentState,
  JsonValue
>;

export type ServerClientKind = "cli" | "desktop" | "web";

export type ServerSessionKind = StoredSessionKind;

export interface ServerRuntimeOptions {
  workspaceRoot: string;
  spiritDataDir: string;
  /** Session to open; created when the store does not hold it yet. */
  sessionId: string;
  title?: string;
  /** Restore only from an existing persisted session; never create an empty replacement. */
  requireExisting?: boolean;
  taskOwner?: BackgroundTaskOwner;
  modelRef?: ModelRef;
  /** Shared per-workspace MCP service (daemon registry); defaults to a fresh one. */
  mcpService?: McpService;
  /** Shared persistent Daemon extension runtime; falls back to a session-owned instance in standalone tests. */
  extensionRuntime?: DaemonExtensionRuntime;
  /** Shared persistent Daemon provider runtime; falls back to a session-owned instance in standalone tests. */
  providerRuntime?: DaemonProviderRuntime;
  /** Capability-routed reverse Host RPC bridge for Daemon-hosted extensions. */
  extensionHostBridge?: ExtensionHostBridge;
  /** Extensions/todo surfaces differ per host; a session inherits its creator's kind. */
  hostKind: "cli" | "desktop";
  approvalLevel: ApprovalLevel;
  agentMode?: AgentMode;
  activePlanPath?: string;
  sessionKind?: ServerSessionKind;
  origin?: StoredSessionOrigin;
  subagentSessionDelegate?: import("@spiritagent/agent-core").SubagentSessionDelegate;
  workLocation?: import("@spiritagent/api/work-location").WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  dreamScope?: HostDreamScope;
  dreamSourceSession?: HostDreamSourceSessionRef;
  /** Main-session usage carried across runtime replacement; absent means no measured input yet. */
  initialLastInputTokens?: number;
  onEvent: (event: RuntimeEvent<JsonValue>, presentationSequence?: number) => void;
  /**
   * Workspace capability trust prompt (hooks). The session manager routes this
   * to connected clients; when no client can answer, the caller's fallback
   * applies (Phase 2: deny).
   */
  requestWorkspaceCapabilityTrust?: (request: {
    workspaceRoot: string;
    contentHash: string;
    hashChanged: boolean;
    hooks: Array<{ event: string; command: string; resolvedPath: string }>;
  }) => Promise<"allowOnce" | "deny" | "alwaysTrust">;
  /** Tool-written file changes — broadcast to clients for rewind bookkeeping. */
  onFileChange?: (change: unknown) => void;
  log?: (message: string) => void;
  /**
   * Host UI Markdown / rendering hints from the client (Desktop Mermaid).
   * Appended as a plain system section; CLI / ACP omit this.
   */
  hostUiPromptSection?: string;
  /**
   * Host-contributed, tool-targeted description hints (e.g. Desktop Mermaid on
   * create_plan content). Merged into tool definitions by agent-core.
   */
  hostToolDescriptionHints?: HostToolDescriptionHint[];
  /**
   * Optional `<basic_info>` host override (e.g. Web + page URL).
   * When omitted, derived from the session's ClientKind via the session manager.
   */
  basicInfoHost?: {
    kind: "Desktop" | "CLI" | "Web";
    url?: string;
  };
}

interface ServerRuntimeBindings {
  runtime: ServerHostRuntime;
  toolExecutor: HostToolExecutorProxy;
  mcpService: McpService;
  transportConfig: LlmTransportConfig;
  /**
   * Present when the session booted without a resolvable model/credentials.
   * CLI/Desktop can still open; turns fail with this reason instead of calling the LLM.
   */
  unconfiguredReason?: string;
  /** Structured error (e.g. `ProviderInstanceUnavailableError`) preserved for turn submission. */
  unconfiguredError?: Error;
  enabledRules: LlmEnabledRule[];
  enabledSkillCatalog: LlmEnabledSkillCatalogEntry[];
  /** Mutable array reference — turn handlers read it, slash activation mutates it. */
  activeSkills: LlmActiveSkill[];
  setAgentMode: (mode: AgentMode) => Promise<void>;
  setApprovalLevel: (level: ApprovalLevel) => void;
  approvalLevelSnapshot: () => ApprovalLevel;
  agentModeSnapshot: () => AgentMode;
  activePlanPathSnapshot: () => string | undefined;
  setActivePlanPath: (path?: string) => void;
  setLoopEnabled: (enabled: boolean) => void;
  /** Re-read installed extensions and refresh system prompts, instructions, and MCP. */
  refreshExtensions: () => Promise<void>;
  /** sessionStart hook (startup/resume/open), applying context messages. */
  runSessionStart: (source: "startup" | "resume" | "open") => Promise<void>;
  /** sessionEnd hook (switch/close). */
  runSessionEnd: (reason: "abort" | "switch" | "close") => Promise<void>;
  /** Re-run rules/skills/plan discovery (mode switch or file changes). */
  reloadHostMetadata: (mode: AgentMode) => Promise<void>;
  /** Export api messages + request trace + assembled system prompts. */
  exportState: () => Promise<unknown>;
  /** Attribution toggles captured by state factory closures. */
  setAttribution: (
    attribution: { commitEnabled?: boolean; prEnabled?: boolean } | undefined,
  ) => void;
  /**
   * Web tool exposure toggles applied live: mutates the shared transport config
   * (read lazily by state factories and transports) and refreshes tool definitions.
   */
  setWebToolExposure: (exposure: { webSearchEnabled?: boolean; webFetchEnabled?: boolean }) => void;
  /** Abort a running shell process owned by this session. */
  abortShell: (toolCallId: string) => boolean;
}

export interface ServerRuntimeResult extends ServerRuntimeBindings {
  presentation: PresentationJournal;
  sessionId: string;
  title?: string;
  workspaceRoot: string;
  providerId?: string;
  sessionKind: ServerSessionKind;
  origin?: StoredSessionOrigin;
  workLocation: import("@spiritagent/api/work-location").WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  restoredFromDisk: boolean;
  /** True once the session holds history; an uninitialized session is an unlisted draft. */
  isInitialized(): boolean;
  tasks: SessionTaskManager;
  persist(options?: { initialized?: boolean }): Promise<void>;
  restoreTaskNotifications(): Promise<void>;
  reconfigure(options: ServerRuntimeOptions): Promise<ServerRuntimeResult>;
  dispose(): Promise<void>;
}

/**
 * Assembles a fully-wired AgentRuntime inside the daemon. Supersedes legacy
 * in-host assembly (Desktop in-process runtime, CLI host-bridge sidecar,
 * acp-server local factory). First-party clients attach via WebSocket instead
 * of spawning a sidecar. Tools run in-process via NodeHostToolService, with a
 * real per-session McpService, LSP bindings, extensions, todos, hooks, and
 * transcript persistence.
 */
export async function createServerRuntime(
  options: ServerRuntimeOptions,
): Promise<ServerRuntimeResult> {
  const sessionId = options.sessionId;
  const sessionStore = new RuntimeSessionStore(options.spiritDataDir, sessionId);
  const owner = options.taskOwner ?? (await createBackgroundTaskOwner(options.spiritDataDir));
  const executors = new Set<HostToolExecutorProxy>();
  const ownedDisposables = new Set<() => Promise<void>>();
  let lease: RuntimeSessionLease | undefined;
  try {
    const sessionLease = await acquireRuntimeSessionLease(
      options.spiritDataDir,
      sessionId,
      owner.owner,
    );
    lease = sessionLease;
    const stored = sessionStore.read();
    if (options.requireExisting && !stored) throw new Error("Stored session not found.");
    const sameWorkspace =
      !stored || path.resolve(stored.workspaceRoot) === path.resolve(options.workspaceRoot);
    if (stored?.initialized && !sameWorkspace) {
      throw new Error("The stored session belongs to a different workspace.");
    }
    // A session that never ran a turn holds nothing bound to its workspace, so opening it for
    // another workspace starts it there from scratch.
    const saved = sameWorkspace ? stored : undefined;
    let result: ServerRuntimeResult;
    let closed = false;
    let initialized = saved?.initialized ?? false;
    const presentation = new PresentationJournal(saved?.presentation);
    // A timeline is stored before its journal acknowledgement; after a crash between the two,
    // the timeline's cursor is the truth.
    if (saved) {
      presentation.acknowledge(
        Math.min(
          openSessionStore(options.spiritDataDir).readTimelineState(sessionId)
            ?.presentationSequence ?? 0,
          presentation.snapshot().sequence,
        ),
      );
    }
    const onEvent: ServerRuntimeOptions["onEvent"] = (event) =>
      options.onEvent(event, presentation.append({ kind: "runtime", event }));
    const report = (error: unknown, taskId?: string): void =>
      onEvent({
        kind: "background-task-error",
        error: error instanceof Error ? error.message : String(error),
        ...(taskId ? { taskId } : {}),
      });
    const persist = async (state: { initialized?: boolean } = {}): Promise<void> => {
      initialized ||= state.initialized === true || result.runtime.history().length > 0;
      const activePlanPath = result.activePlanPathSnapshot();
      sessionStore.save({
        sessionId: sessionId,
        workspaceRoot: result.workspaceRoot,
        agentMode: result.agentModeSnapshot(),
        ...(result.title ? { title: result.title } : {}),
        ...(modelRef ? { modelRef } : {}),
        kind: sessionKind,
        ...(origin ? { origin } : {}),
        approvalLevel: result.approvalLevelSnapshot(),
        workLocation: result.workLocation,
        ...(result.worktreePath ? { worktreePath: result.worktreePath } : {}),
        ...(result.worktreeBranch ? { worktreeBranch: result.worktreeBranch } : {}),
        ...(activePlanPath ? { activePlanPath } : {}),
        initialized,
        archive: result.runtime.toArchive([], []),
        presentation: presentation.snapshot(),
      });
    };
    const taskStore = new SessionBackgroundTaskStore({
      spiritDataDir: options.spiritDataDir,
      ownerSessionId: sessionId,
      owner: owner.owner,
    });
    await taskStore.recoverInterrupted((identity) =>
      isBackgroundTaskOwnerAlive(options.spiritDataDir, identity),
    );
    if ((await taskStore.list()).some((task) => !isBackgroundTaskTerminal(task.status))) {
      throw new Error("This session has active tasks in another runtime. Reconnect to that host.");
    }
    const tasks = new SessionTaskManager({
      ownerSessionId: sessionId,
      store: taskStore,
      onChanged: (task) => {
        onEvent({ kind: "background-task-changed", task });
        void persist().catch((error: unknown) => report(error, task.id));
      },
      onError: report,
      onOutput: (task, chunk) => {
        if (task.background) onEvent({ kind: "background-task-output", task, chunk });
      },
    });
    const sessionKind = saved?.kind ?? options.sessionKind ?? "default";
    const origin = saved?.origin ?? options.origin;
    const title = options.title ?? saved?.title;
    let modelRef = options.modelRef ?? saved?.modelRef;
    const prepared = await prepareServerRuntime({
      ...options,
      onEvent,
      sessionKind,
      ...(modelRef ? { modelRef } : {}),
      ...(saved ? { agentMode: saved.agentMode } : {}),
      ...(saved?.activePlanPath ? { activePlanPath: saved.activePlanPath } : {}),
    });
    executors.add(prepared.toolExecutor);
    ownedDisposables.add(prepared.disposeOwnedResources);
    const configurePreparedRuntime = (environment: PreparedServerRuntime): void => {
      environment.runtimeOptions.backgroundTasks = {
        manager: tasks,
        scope: { runtimeId: "main" },
        persistHistory: persist,
      };
      if (options.subagentSessionDelegate) {
        environment.runtimeOptions.subagentSessionDelegate = options.subagentSessionDelegate;
      }
    };
    configurePreparedRuntime(prepared);
    const runtime = new AgentRuntime(prepared.runtimeOptions);
    const workLocation = options.workLocation ?? saved?.workLocation ?? "local";
    const worktreePath = options.worktreePath ?? saved?.worktreePath;
    const worktreeBranch = options.worktreeBranch ?? saved?.worktreeBranch;
    const bind = (environment: PreparedServerRuntime): ServerRuntimeResult => {
      const bindings = environment.bind(runtime);
      executors.add(bindings.toolExecutor);
      result = {
        ...bindings,
        sessionKind,
        ...(origin ? { origin } : {}),
        workspaceRoot: options.workspaceRoot,
        workLocation,
        ...(worktreePath ? { worktreePath } : {}),
        ...(worktreeBranch ? { worktreeBranch } : {}),
        sessionId,
        ...(title ? { title } : {}),
        ...(prepared.providerId ? { providerId: prepared.providerId } : {}),
        restoredFromDisk: saved?.initialized === true,
        isInitialized: () => initialized || runtime.history().length > 0,
        tasks,
        presentation,
        persist,
        restoreTaskNotifications: () => runtime.restoreBackgroundTaskNotifications(),
        reconfigure: async (next) => {
          const activePlanPath = result.activePlanPathSnapshot();
          modelRef = next.modelRef;
          const fresh = await prepareServerRuntime({
            ...next,
            onEvent,
            sessionKind,
            ...(activePlanPath ? { activePlanPath } : {}),
          });
          configurePreparedRuntime(fresh);
          executors.add(fresh.toolExecutor);
          ownedDisposables.add(fresh.disposeOwnedResources);
          runtime.replaceHostOptions(fresh.runtimeOptions);
          const rebound = bind(fresh);
          rebound.workspaceRoot = next.workspaceRoot;
          return rebound;
        },
        dispose: async () => {
          if (closed) return;
          closed = true;
          const stopped = await Promise.allSettled([runtime.shutdown()]);
          const saved = await Promise.allSettled([persist()]);
          const disposed = await Promise.allSettled([
            ...[...executors].map((executor) => executor.disposeLsp()),
            ...[...ownedDisposables].map((disposeOwned) => disposeOwned()),
            sessionLease.release(),
            ...(options.taskOwner ? [] : [owner.close()]),
          ]);
          const errors = [...stopped, ...saved, ...disposed].flatMap((entry) =>
            entry.status === "rejected" ? [entry.reason] : [],
          );
          if (errors.length) throw new AggregateError(errors, "Session shutdown failed.");
        },
      };
      return result;
    };
    bind(prepared);
    if (!saved) {
      // Task records reference the session row, so it exists before the first turn. The empty
      // timeline baseline lets a client replay the complete journal from the start.
      await persist();
      openSessionStore(options.spiritDataDir).initializeTimeline(sessionId);
    }
    await tasks.restore();
    if (saved) runtime.replaceFromArchive(saved.archive);
    await runtime.restoreBackgroundTaskNotifications();
    return result!;
  } catch (error) {
    const cleanup = await Promise.allSettled([
      ...[...executors].map((executor) => executor.disposeLsp()),
      ...[...ownedDisposables].map((disposeOwned) => disposeOwned()),
      ...(lease ? [lease.release()] : []),
      ...(options.taskOwner ? [] : [owner.close()]),
    ]);
    const errors = cleanup.flatMap((entry) => (entry.status === "rejected" ? [entry.reason] : []));
    if (errors.length)
      throw new AggregateError([error, ...errors], "Runtime initialization and cleanup failed.");
    throw error;
  }
}

interface PreparedServerRuntime {
  toolExecutor: HostToolExecutorProxy;
  runtimeOptions: AgentRuntimeOptions<ServerRuntimeTransportConfig, LlmToolAgentState, JsonValue>;
  disposeOwnedResources: () => Promise<void>;
  providerId?: string;
  bind(runtime: ServerHostRuntime): ServerRuntimeBindings;
}

interface ExtensionProviderSessionBinding {
  config: ExtensionSpiritConfigFile;
  instanceId: string;
  modelName: string;
  defaultDisplayName: string;
  profile: ResolvedModelProfile | undefined;
  selection: ProviderModelIntentEntry;
  webFetchEnabled: boolean;
}

function asServerRuntimeOptions<TConfig extends ServerRuntimeTransportConfig>(
  options: AgentRuntimeOptions<TConfig, LlmToolAgentState, JsonValue>,
): AgentRuntimeOptions<ServerRuntimeTransportConfig, LlmToolAgentState, JsonValue> {
  return options as unknown as AgentRuntimeOptions<
    ServerRuntimeTransportConfig,
    LlmToolAgentState,
    JsonValue
  >;
}

async function prepareServerRuntime(
  options: ServerRuntimeOptions,
  inheritedTransport?: { config: LlmTransportConfig; providerId?: string },
): Promise<PreparedServerRuntime> {
  const { workspaceRoot, spiritDataDir, sessionId, hostKind, onEvent } = options;
  const log = options.log ?? (() => {});
  const approvalLevel = options.approvalLevel;
  const isDreamCollector = options.sessionKind === "dream-collector";
  if (isDreamCollector && !options.dreamScope) {
    throw new Error("dream-collector session requires dreamScope");
  }

  const transcriptWriter = createSessionTranscriptWriter(spiritDataDir);

  const ownsExtensionRuntime = !options.extensionRuntime && !options.providerRuntime;
  const extensionRuntime =
    options.extensionRuntime ??
    options.providerRuntime?.extensionRuntime ??
    new DaemonExtensionRuntime({ spiritDataDir });
  const ownsProviderRuntime = !options.providerRuntime;
  const providerRuntime =
    options.providerRuntime ??
    new DaemonProviderRuntime({
      spiritDataDir,
      extensionRuntime,
      log,
    });
  const extensionHostBridge = options.extensionHostBridge ?? new ExtensionHostBridge(log);

  // 1. Tool executor: noop peer (no stdio peer in the daemon) + per-session MCP.
  const ownsMcpService = isDreamCollector || !options.mcpService;
  const mcpService = isDreamCollector
    ? createHostMcpService(workspaceRoot, spiritDataDir, true)
    : (options.mcpService ??
      createHostMcpService(workspaceRoot, spiritDataDir, true, {
        extraConfigs: createExtensionMcpExtraConfigs({
          manager: extensionRuntime.manager,
          stateStore: extensionRuntime.stateStore,
          providerRuntime,
        }),
        enableMcpApps: hostKind === "desktop",
      }));
  const disposeOwnedResources = async (): Promise<void> => {
    const cleanups: Promise<void>[] = [];
    if (ownsMcpService) {
      cleanups.push(mcpService.dispose());
    }
    if (ownsProviderRuntime) {
      cleanups.push(providerRuntime.dispose());
    }
    if (ownsExtensionRuntime) {
      cleanups.push(extensionRuntime.dispose());
    }
    if (cleanups.length > 0) {
      await Promise.all(cleanups);
    }
  };
  const toolExecutor = new HostToolExecutorProxy(createNoopPeer(), mcpService);
  try {
    // Seed built-in extensions before inspecting provider contributions or starting extension MCP.
    if (!isDreamCollector) {
      await extensionRuntime.ensureSeeded();
    }

    const configRead = inheritedTransport ? undefined : await providerRuntime.readConfig();
    const useExtensionProviderPath =
      !inheritedTransport &&
      configRead?.kind === "extension" &&
      (configRead.config.providers.length > 0 || options.modelRef !== undefined);

    let unconfiguredReason: string | undefined;
    let unconfiguredError: Error | undefined;
    let transportConfig: LlmTransportConfig;
    let hostPromptProviderId: string | undefined;
    let extensionBinding: ExtensionProviderSessionBinding | undefined;
    let cachedSubagentSelectors: string[] = [];

    const refreshExtensionSubagentSelectors = async (
      config: ExtensionSpiritConfigFile,
    ): Promise<void> => {
      const inspected = await providerRuntime.registry.inspectInstances(config);
      cachedSubagentSelectors = await listResolvedSubagentModelSelectors(
        inspected.map((inst) => ({
          id: inst.id,
          enabled: inst.enabled,
          status: inst.status,
          models: inst.models.map((m) => m.selection),
        })),
        providerRuntime.registry.archive,
      );
    };

    if (useExtensionProviderPath && configRead?.kind === "extension") {
      const extConfig = configRead.config;
      const webFetchEnabled = resolveAgentsWebFetchExposure(extConfig as never).webFetchEnabled;
      const inspectedInstances = await providerRuntime.registry.inspectInstances(extConfig, "en");
      cachedSubagentSelectors = await listResolvedSubagentModelSelectors(
        inspectedInstances.map((inst) => ({
          id: inst.id,
          enabled: inst.enabled,
          status: inst.status,
          models: inst.models.map((m) => m.selection),
        })),
        providerRuntime.registry.archive,
      );

      const targetRef = options.modelRef ?? extConfig.activeModel;
      if (!targetRef || isEmptyModelRef(targetRef)) {
        unconfiguredReason = "No active model configured.";
      } else {
        const inspected = inspectedInstances.find((inst) => inst.id === targetRef.providerId);
        if (!inspected) {
          unconfiguredError = new ProviderInstanceUnavailableError(
            targetRef.providerId,
            "contribution-missing",
            `Provider instance "${targetRef.providerId}" is not configured.`,
          );
          unconfiguredReason = unconfiguredError.message;
        } else if (inspected.status === "unavailable") {
          unconfiguredError = new ProviderInstanceUnavailableError(
            targetRef.providerId,
            inspected.unavailableReason ?? "activation-failed",
            inspected.unavailableDetail,
          );
          unconfiguredReason = unconfiguredError.message;
        } else {
          const inspectedModel = inspected.models.find((m) => m.name === targetRef.name);
          if (!inspectedModel) {
            unconfiguredError = new ProviderModelNotFoundError(
              targetRef.providerId,
              targetRef.name,
            );
            unconfiguredReason = unconfiguredError.message;
          } else {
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
          }
        }
      }

      const shellConfig = unconfiguredTransportConfig(workspaceRoot);
      transportConfig = {
        ...shellConfig,
        model: extensionBinding?.modelName ?? targetRef?.name ?? shellConfig.model,
        webFetchEnabled,
        providerToolsEnabled: !isDreamCollector,
      };
    } else {
      const resolvedTransport = inheritedTransport
        ? { ok: true as const, ...inheritedTransport }
        : tryResolveTransportConfig({
            workspaceRoot,
            spiritDataDir,
            ...(options.modelRef ? { modelRef: options.modelRef } : {}),
          });
      unconfiguredReason = resolvedTransport.ok ? undefined : resolvedTransport.error;
      const baseTransportConfig = resolvedTransport.ok
        ? resolvedTransport.config
        : unconfiguredTransportConfig(workspaceRoot);
      transportConfig = isDreamCollector
        ? { ...baseTransportConfig, providerToolsEnabled: false }
        : baseTransportConfig;
      hostPromptProviderId = resolvedTransport.ok ? resolvedTransport.providerId : undefined;
    }

    setTransportConfigPromptCacheKey(transportConfig, deriveSessionPromptCacheKey(sessionId));
    if (options.initialLastInputTokens !== undefined) {
      setTransportConfigLastInputTokens(transportConfig, options.initialLastInputTokens);
    }

    toolExecutor.setSubagentLanguageModelSelectorResolver(() =>
      useExtensionProviderPath
        ? cachedSubagentSelectors
        : listSubagentLanguageModelSelectors(loadSpiritConfig(spiritDataDir)?.providers ?? []),
    );
    toolExecutor.setBackgroundTaskExposure(!isDreamCollector);
    toolExecutor.setSubagentExposure(options.sessionKind !== "subagent");

    // 2. Local tool service: real shell/file/web execution, noop management MCP
    //    adapter (MCP tool execution lives on the executor's McpService, same
    //    split as Desktop), extensions, todos, approval level.
    let extensionManager: HostExtensionManager | undefined;
    let extensionStateStore: ExtensionStateStore | undefined;
    const extensionSystemPrompts: LlmExtensionSystemPrompt[] = [];
    if (!isDreamCollector) {
      extensionManager = extensionRuntime.manager;
      extensionStateStore = extensionRuntime.stateStore;
      // After the recopy (first session on this tree) so extension stdio cwd
      // still exists when `node server.mjs` starts. Wait (bounded) for initial MCP
      // discovery so LaunchSplash finishes with MCP catalogs already populated,
      // while subsequent sessions on the warm workspace return immediately.
      await mcpService.waitForInitialToolingCache();
    }
    let currentApprovalLevel = approvalLevel;
    let updateActivePlanPath: ((activePlanPath?: string) => void) | undefined;
    const service = new NodeHostToolService(
      { workspaceRoot, spiritDataDir },
      {
        mcp: createNoopMcpAdapter(),
        stores: {
          createTodoStore: (scope) =>
            createSessionTodoStore({ spiritDataDir, sessionId: scope.sessionId }),
        },
        ...(isDreamCollector
          ? {
              dreamScope: options.dreamScope!,
              ...(options.dreamSourceSession
                ? { dreamSourceSession: options.dreamSourceSession }
                : {}),
            }
          : {
              fileChangeObserver: {
                async recordFileChange(change: unknown): Promise<void> {
                  if (
                    typeof change === "object" &&
                    change !== null &&
                    (change as { toolName?: unknown }).toolName === "create_plan" &&
                    typeof (change as { resolvedPath?: unknown }).resolvedPath === "string"
                  ) {
                    updateActivePlanPath?.((change as { resolvedPath: string }).resolvedPath);
                  }
                  await toolExecutor.lspServiceSnapshot()?.syncFromRecordedChange(change);
                  options.onFileChange?.(change);
                },
              },
              todoScope: { sessionId },
            }),
        getApprovalLevel: () => currentApprovalLevel,
      },
    );
    toolExecutor.setLocalHostService(service as unknown as LocalHostToolService);
    if (useExtensionProviderPath) {
      toolExecutor.setModelProfile(extensionBinding?.profile);
      toolExecutor.setWebFetchEnabled(transportConfig.webFetchEnabled !== false);
    } else {
      toolExecutor.setTransportConfigForToolDefinitions(transportConfig);
    }
    if (options.hostToolDescriptionHints) {
      toolExecutor.setHostToolDescriptionHints(options.hostToolDescriptionHints);
    }
    toolExecutor.setApprovalLevel(currentApprovalLevel);
    if (isDreamCollector) {
      toolExecutor.setDreamToolDefinitions(buildDreamHostToolDefinitions());
      toolExecutor.setDreamOnlyToolSurface(true);
      toolExecutor.setTodoToolDefinitions([]);
    } else {
      toolExecutor.setTodoToolDefinitions(buildTodoHostToolDefinitions());
      toolExecutor.setBuiltInLazyTools([
        toBuiltInLazyToolIndexEntry(
          createAutomationContributedTool([]),
          LAZY_BUILT_IN_SERVER_DESKTOP,
        ),
      ]);
      // The bridge passes these via a loosely-typed dynamic import; with static
      // imports the nominal types diverge slightly (structurally compatible).
      toolExecutor.setLspHostBindings({
        LspService,
        appendLspDiagnosticsAfterWriteIfNeeded,
      } as unknown as LspHostBindings);
      await toolExecutor.setLspWorkspaceRoot(workspaceRoot);

      // Extension system prompts (unified extension tree).
      const installedExtensions = await extensionManager!.list();
      extensionSystemPrompts.push(
        ...mergeEnabledExtensionSystemPrompts(
          installedExtensions
            .filter((item) => extensionExposesModelContext(item))
            .map((item) => ({
              extensionId: item.id,
              extensionName: item.manifest.displayName,
              enabled: item.enabled,
            })),
          (
            await extensionManager!.collectSystemPromptContributions({
              host: extensionHostBridge.createUnboundHostProxy(),
              logger: console,
            })
          ).map((entry) => ({
            extensionId: entry.extensionId,
            extensionName: entry.extensionName,
            content: entry.content,
          })),
        ),
      );
    }

    if (isDreamCollector) {
      extensionSystemPrompts.push({
        extensionId: "dream-collector",
        extensionName: "Dream Collector",
        content: buildDreamCollectorSystemMessage(),
      });
    }

    await toolExecutor.refreshCaches();

    // 3. Rules / skills / plan metadata.
    const enabledRules: LlmEnabledRule[] = [];
    const enabledSkillCatalog: LlmEnabledSkillCatalogEntry[] = [];
    let baseEnabledRules: LlmEnabledRule[] = [];
    let baseEnabledSkillCatalog: LlmEnabledSkillCatalogEntry[] = [];
    let disabledAgentsPaths: string[] = [];
    let currentPlanMetadata: LlmPlanMetadata | undefined;
    const setActivePlanPath = (activePlanPath?: string): void => {
      currentPlanMetadata = planMetadataSnapshot(
        { workspaceRoot, spiritDataDir },
        currentPlanMetadata?.agentMode ?? options.agentMode ?? "agent",
        { activePlanPath: activePlanPath ?? "" },
      );
    };
    updateActivePlanPath = setActivePlanPath;

    const applyExtensionInstructionOverlay = async (): Promise<void> => {
      if (!extensionManager) {
        enabledRules.length = 0;
        enabledRules.push(...baseEnabledRules);
        enabledSkillCatalog.length = 0;
        enabledSkillCatalog.push(...baseEnabledSkillCatalog);
        return;
      }
      const installed = await extensionManager.list();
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
        planMode: false,
      };
      toolExecutor.setAgentModeToolExposure("agent");
    } else {
      const metadata = await loadHostInstructionMetadata(
        { workspaceRoot, spiritDataDir },
        {
          planMode: options.agentMode === "plan",
          agentMode: options.agentMode ?? "agent",
          activePlanPath: options.activePlanPath ?? "",
        },
      );
      baseEnabledRules = [...metadata.rules.enabledRules];
      baseEnabledSkillCatalog = [...metadata.skills.enabledSkillCatalog];
      disabledAgentsPaths = metadata.rules.entries
        .filter((entry) => entry.exists && !entry.enabled)
        .map((entry) => entry.source.path);
      await applyExtensionInstructionOverlay();
      currentPlanMetadata = metadata.planMetadata;
      toolExecutor.setAgentModeToolExposure(options.agentMode ?? "agent");
    }

    // 4. Basic info block.
    const shell = service.toolDefinitionEnvironment();
    const basicInfoHost = options.basicInfoHost
      ? {
          kind: options.basicInfoHost.kind,
          ...(options.basicInfoHost.url?.trim() ? { url: options.basicInfoHost.url.trim() } : {}),
        }
      : undefined;
    const basicInfo: LlmToolAgentBasicInfo = {
      workspaceRoot,
      ...(shell?.shellDisplayName ? { terminal: shell.shellDisplayName } : {}),
      gitBranch:
        isDreamCollector && options.dreamScope
          ? options.dreamScope.gitBranch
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
    const hookSessionContext = {
      sessionId,
      conversationPath: null as string | null,
      workspaceRoot,
      model: transportConfig.model,
    };

    // 5. Prompt sections.
    const hostUiPromptSection = normalizeHostUiPromptSection(options.hostUiPromptSection);

    const activeSkills: LlmActiveSkill[] = [];
    // Mutable: state factory closures capture the binding; setLoopEnabled updates it.
    let loopEnabled = false;
    let attribution: { commitEnabled?: boolean; prEnabled?: boolean } | undefined;

    const createToolAgentState = (messages: LlmMessage[], userInput: string) =>
      startLlmToolAgentState(
        messages,
        userInput,
        workspaceRoot,
        enabledRules,
        enabledSkillCatalog,
        transportConfig.model,
        currentPlanMetadata,
        extensionSystemPrompts,
        undefined, // dreamsContextText — Desktop-only product surface, wired in a later phase
        basicInfo,
        hostUiPromptSection,
        loopEnabled,
        toolExecutor.mcpToolCatalogSnapshot(),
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
        extensionSystemPrompts,
        undefined,
        basicInfo,
        hostUiPromptSection,
        loopEnabled,
        toolExecutor.mcpToolCatalogSnapshot(),
        attribution,
        hostPromptProviderId,
        transportConfig.webFetchEnabled,
      );

    // 6. Hooks: workspace capability trust routes to clients when available.
    const hookRunner = createHookRunner({
      spiritDataDir,
      workspaceRoot,
      logger: (message) => log(`[hooks] ${message}`),
      requestWorkspaceCapabilityTrust: async (request) => {
        if (options.requestWorkspaceCapabilityTrust) {
          return options.requestWorkspaceCapabilityTrust(request);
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

    const sharedBaseOptions: Omit<
      AgentRuntimeOptions<ProviderRuntimeConfig, LlmToolAgentState, JsonValue>,
      | "config"
      | "llmTransport"
      | "generateImage"
      | "generateVideo"
      | "reviewToolApproval"
      | "onEvent"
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
          extensionSystemPrompts,
          undefined,
          basicInfo,
          hostUiPromptSection,
          loopEnabled,
          toolExecutor.mcpToolCatalogSnapshot(),
          attribution,
          hostPromptProviderId,
          transportConfig.webFetchEnabled,
        ),
      resolveWorkspaceFilesFromInput: (text) => pendingWorkspaceFilesFromInput(workspaceRoot, text),
      ...(isDreamCollector
        ? {}
        : {
            nestedAgentsTracker: createNestedAgentsTracker({
              workspaceRoot,
              spiritDataDir,
              getSystemInjectedAgentsRules: () => enabledRules,
              getDisabledAgentsPaths: () => disabledAgentsPaths,
            }),
          }),
      hookRunner,
      hookSessionContext,
      syncSessionTranscript: async ({ messages }) =>
        transcriptWriter.appendSession({ messages, sessionId }),
      syncSubagentTranscript: async ({ messages, subagentSessionId }) => {
        await transcriptWriter.appendSubagent({ messages, subagentSessionId, sessionId });
      },
      resolveSubagentTranscriptPath: ({ subagentSessionId }) =>
        resolveSubagentTranscriptFilePath(spiritDataDir, sessionId, subagentSessionId),
      persistToolOutputArchive: async (input) =>
        persistToolOutputArchive(spiritDataDir, { ...input, sessionId }),
      getApprovalLevel: () => currentApprovalLevel,
      bootstrapSubagentWorkspace: createSubagentWorkspaceBootstrap({
        parentWorkspaceRoot: workspaceRoot,
        buildScopedRuntime: async (scopedRoot) => {
          const { mcpService: _parentMcpService, ...childOptions } = options;
          const child = await prepareServerRuntime(
            {
              ...childOptions,
              extensionRuntime,
              providerRuntime,
              extensionHostBridge,
              workspaceRoot: scopedRoot,
              activePlanPath: "",
              approvalLevel: currentApprovalLevel,
              agentMode: currentPlanMetadata?.agentMode ?? "agent",
            },
            useExtensionProviderPath
              ? undefined
              : {
                  config: { ...transportConfig, workspaceRoot: scopedRoot },
                  ...(hostPromptProviderId ? { providerId: hostPromptProviderId } : {}),
                },
          );
          return {
            runtimeOptions: child.runtimeOptions,
            toolExecutor: child.runtimeOptions.toolExecutor,
            dispose: async () => {
              const executor = child.runtimeOptions.toolExecutor;
              if (executor instanceof HostToolExecutorProxy) await executor.disposeLsp();
              await child.disposeOwnedResources();
            },
          };
        },
      }),
    };

    let runtimeOptions: AgentRuntimeOptions<
      ServerRuntimeTransportConfig,
      LlmToolAgentState,
      JsonValue
    >;
    let providerRuntimeConfig: ProviderRuntimeConfig | undefined;

    if (extensionBinding) {
      const binding = extensionBinding;
      let latestInputTokens = options.initialLastInputTokens;
      const chat: ProviderChatCapability = {
        streamTurn(req) {
          return providerRuntime.registry.streamChatTurn(binding.config, {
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
      const nextProviderRuntimeConfig: ProviderRuntimeConfig = {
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
      providerRuntimeConfig = nextProviderRuntimeConfig;

      const providerTransport = new ProviderContractLlmTransport();
      runtimeOptions = asServerRuntimeOptions<ProviderRuntimeConfig>({
        ...sharedBaseOptions,
        config: nextProviderRuntimeConfig,
        llmTransport: providerTransport,
        generateImage: async (request): Promise<ToolExecutionOutput> => {
          const target = binding.config.imageGenerationModel;
          if (!target) {
            throw new Error("No image generation model configured.");
          }
          const referenceImages = request.referenceImages
            ?.map((ref) =>
              ref.path
                ? {
                    id: ref.path,
                    ...(ref.mediaType ? { mimeType: ref.mediaType } : {}),
                    ...(ref.filename ? { filename: ref.filename } : {}),
                  }
                : undefined,
            )
            .filter((item): item is NonNullable<typeof item> => item !== undefined);
          const generated = await providerRuntime.registry.generateImage(binding.config, {
            instanceId: target.providerId,
            model: target.name,
            prompt: request.prompt,
            size: request.size,
            ...(request.count !== undefined ? { count: request.count } : {}),
            ...(request.outputFormat !== undefined ? { outputFormat: request.outputFormat } : {}),
            ...(referenceImages && referenceImages.length > 0 ? { referenceImages } : {}),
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
          const generated = await providerRuntime.registry.generateVideo(binding.config, {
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
        reviewToolApproval: createProviderAutoApprovalReviewer({
          jsonSchema: {
            generate: (req) =>
              providerRuntime.registry.generateJsonSchema(binding.config, {
                instanceId: binding.instanceId,
                modelName: req.model.name,
                purpose: req.purpose,
                ...(req.system ? { system: req.system } : {}),
                messages: req.messages,
                schemaName: req.schemaName,
                schema: req.schema,
                ...(req.maxOutputTokens !== undefined
                  ? { maxOutputTokens: req.maxOutputTokens }
                  : {}),
                knobsOverride: {},
                signal: req.signal,
              }),
          },
          modelName: binding.modelName,
          providerDisplayName: binding.defaultDisplayName,
          profile: binding.profile,
        }),
        onEvent: (event) => {
          if (
            event.kind === "tool-execution-finished" &&
            event.execution.toolName === "create_plan" &&
            !event.execution.failed
          ) {
            const planPath = parseCreatePlanPathFromToolOutput(event.execution.output);
            if (planPath) setActivePlanPath(planPath);
          }
          if (event.kind === "context-usage-updated") {
            latestInputTokens = event.usage.inputTokens;
            setTransportConfigLastInputTokens(transportConfig, event.usage.inputTokens);
          }
          onEvent(event);
        },
      });
    } else {
      const llmTransport = createLlmTransport(transportConfig);
      runtimeOptions = asServerRuntimeOptions<LlmTransportConfig>({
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
                throw new Error("server host: image generation not supported");
              }
              return saveGeneratedImage.call(service, saveRequest);
            },
          ),
        generateVideo: (request) =>
          llmTransport.generateVideo(transportConfig, request, async (saveRequest) => {
            const saveGeneratedVideo = service.saveGeneratedVideo;
            if (!saveGeneratedVideo) {
              throw new Error("server host: video generation not supported");
            }
            return saveGeneratedVideo.call(service, saveRequest);
          }),
        reviewToolApproval: createCliAutoApprovalReviewer(transportConfig, hostPromptProviderId),
        onEvent: (event) => {
          if (
            event.kind === "tool-execution-finished" &&
            event.execution.toolName === "create_plan" &&
            !event.execution.failed
          ) {
            const planPath = parseCreatePlanPathFromToolOutput(event.execution.output);
            if (planPath) setActivePlanPath(planPath);
          }
          if (event.kind === "context-usage-updated") {
            setTransportConfigLastInputTokens(transportConfig, event.usage.inputTokens);
          }
          onEvent(event);
        },
      });
    }

    return {
      toolExecutor,
      runtimeOptions,
      disposeOwnedResources,
      ...(hostPromptProviderId ? { providerId: hostPromptProviderId } : {}),
      bind: (runtime) => {
        const setAgentMode = async (mode: AgentMode): Promise<void> => {
          if (isDreamCollector) {
            return;
          }
          toolExecutor.setAgentModeToolExposure(mode);
          const refreshed = await loadHostInstructionMetadata(
            { workspaceRoot, spiritDataDir },
            {
              planMode: mode === "plan",
              agentMode: mode,
              activePlanPath: currentPlanMetadata?.path ?? "",
            },
          );
          currentPlanMetadata = refreshed.planMetadata;
        };

        const setApprovalLevel = (level: ApprovalLevel): void => {
          currentApprovalLevel = level;
          toolExecutor.setApprovalLevel(level);
        };

        const setLoopEnabled = (enabled: boolean): void => {
          loopEnabled = enabled;
          runtime.setLoopEnabled(enabled);
          toolExecutor.setLoopToolExposure(enabled);
        };

        const refreshExtensions = async (): Promise<void> => {
          if (isDreamCollector || !extensionManager) {
            return;
          }
          const installed = await extensionManager.list();
          const collected = await extensionManager.collectSystemPromptContributions({
            host: extensionHostBridge.createUnboundHostProxy(),
            logger: console,
          });
          extensionSystemPrompts.length = 0;
          extensionSystemPrompts.push(
            ...mergeEnabledExtensionSystemPrompts(
              installed
                .filter((item) => extensionExposesModelContext(item))
                .map((item) => ({
                  extensionId: item.id,
                  extensionName: item.manifest.displayName,
                  enabled: item.enabled,
                })),
              collected.map((entry) => ({
                extensionId: entry.extensionId,
                extensionName: entry.extensionName,
                content: entry.content,
              })),
            ),
          );
          await applyExtensionInstructionOverlay();
          if (useExtensionProviderPath) {
            const latestConfig = await providerRuntime.readExtensionConfigOrEmpty();
            await refreshExtensionSubagentSelectors(latestConfig);
          }
          await mcpService.refreshConfig();
          mcpService.startBackgroundRefreshInBackground(true);
        };

        return {
          runtime,
          toolExecutor,
          mcpService,
          transportConfig,
          ...(unconfiguredReason ? { unconfiguredReason } : {}),
          ...(unconfiguredError ? { unconfiguredError } : {}),
          enabledRules,
          enabledSkillCatalog,
          activeSkills,
          setAgentMode,
          setApprovalLevel,
          approvalLevelSnapshot: () => currentApprovalLevel,
          agentModeSnapshot: () => currentPlanMetadata?.agentMode ?? "agent",
          activePlanPathSnapshot: () =>
            currentPlanMetadata?.path.trim() ||
            extractActivePlanPathFromLlmHistory(runtime.history()),
          setActivePlanPath,
          setLoopEnabled,
          refreshExtensions,
          runSessionStart: async (source) => {
            await runSessionStartHookAndApply(
              hookRunner,
              (role, content) => runtime.recordContextMessage(role, content),
              { ...hookSessionContext },
              source,
            );
          },
          runSessionEnd: async (reason) => {
            await runSessionEndHook(hookRunner, { ...hookSessionContext }, reason);
          },
          reloadHostMetadata: async (mode) => {
            if (isDreamCollector) {
              return;
            }
            const refreshed = await loadHostInstructionMetadata(
              { workspaceRoot, spiritDataDir },
              {
                planMode: mode === "plan",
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
          },
          exportState: async () => {
            const apiMessages = useExtensionProviderPath
              ? exportNeutralHistory([...runtime.history()])
              : createLlmTransport(transportConfig).llmHistoryAsApiMessages([...runtime.history()]);
            const baseSystemPrompts: Record<string, JsonValue> = useExtensionProviderPath
              ? {}
              : (createLlmTransport(transportConfig).llmSystemPromptsForExport() as Record<
                  string,
                  JsonValue
                >);
            const rulesSystemPrompt = buildRulesSystemMessage(enabledRules);
            const skillsCatalogSystemPrompt = buildSkillsCatalogSystemMessage(enabledSkillCatalog);
            const mcpCatalogSystemPrompt = buildMcpCatalogSystemMessage(
              toolExecutor.mcpToolCatalogSnapshot(),
            );
            const agentModeSystemPrompt = buildAgentModeSystemMessage(currentPlanMetadata);
            const loopModeSystemPrompt = buildLoopModeSystemMessage(runtime.loopEnabled());
            const extensionsSystemPrompt = buildExtensionsSystemMessage(extensionSystemPrompts);
            const basicInfoSystemPrompt = buildBasicInfoSystemMessage(basicInfo);
            return {
              apiMessages,
              requestTrace: [...runtime.requestTrace()],
              systemPrompts: {
                ...baseSystemPrompts,
                tool_agent: buildToolAgentHostPrompt(transportConfig.model, hostPromptProviderId, {
                  webFetchEnabled: transportConfig.webFetchEnabled,
                }),
                ...(rulesSystemPrompt === undefined ? {} : { rules: rulesSystemPrompt }),
                ...(skillsCatalogSystemPrompt === undefined
                  ? {}
                  : { skillsCatalog: skillsCatalogSystemPrompt }),
                ...(mcpCatalogSystemPrompt === undefined
                  ? {}
                  : { mcpCatalog: mcpCatalogSystemPrompt }),
                agentMode: agentModeSystemPrompt,
                ...(loopModeSystemPrompt === undefined ? {} : { loopMode: loopModeSystemPrompt }),
                ...(extensionsSystemPrompt === undefined
                  ? {}
                  : { extensions: extensionsSystemPrompt }),
                ...(basicInfoSystemPrompt === undefined
                  ? {}
                  : { basicInfo: basicInfoSystemPrompt }),
                ...(hostUiPromptSection === undefined ? {} : { hostUi: hostUiPromptSection }),
              },
            };
          },
          setAttribution: (next) => {
            attribution = next;
          },
          setWebToolExposure: (next) => {
            // The daemon wire field keeps the legacy `webSearchEnabled` name until the CLI end flips;
            // it maps onto the providerTools exposure gate.
            if (next.webSearchEnabled !== undefined) {
              transportConfig.providerToolsEnabled = next.webSearchEnabled;
            }
            if (next.webFetchEnabled !== undefined) {
              transportConfig.webFetchEnabled = next.webFetchEnabled;
              if (providerRuntimeConfig) {
                providerRuntimeConfig.webFetchEnabled = next.webFetchEnabled;
              }
            }
            if (useExtensionProviderPath) {
              if (next.webFetchEnabled !== undefined) {
                toolExecutor.setWebFetchEnabled(next.webFetchEnabled);
              }
            } else {
              toolExecutor.setTransportConfigForToolDefinitions(transportConfig);
            }
          },
          abortShell: (toolCallId) => service.abortShell(toolCallId),
        };
      },
    };
  } catch (error) {
    try {
      await toolExecutor.disposeLsp();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Workspace runtime initialization and cleanup failed.",
      );
    }
    throw error;
  }
}
