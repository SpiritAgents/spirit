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
  buildAttributionSystemMessage,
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
  deriveSessionPromptCacheKey,
  pendingWorkspaceFilesFromInput,
  runSessionEndHook,
  runSessionStartHookAndApply,
  type HostToolDescriptionHint,
  type JsonValue,
  type LlmMessage,
  type RuntimeEvent,
  type ActiveMcpProviderContext,
  type AgentMode,
  type ChatArchive,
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
  generatedImageMarkdownRef,
  generatedVideoMarkdownRef,
  parseManagedGeneratedAssetReference,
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
import { isEmptyModelRef, type ModelRef } from "@spiritagent/config";
import {
  normalizeAgentsAttribution,
  resolveAgentsWebFetchExposure,
} from "@spiritagent/config/credentials";
import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import {
  resolveEffectiveKnobs,
  type EffortToken,
  type ModelKnobSelection,
  type ProviderAssetRef,
  type ProviderChatCapability,
  type ProviderMessage,
  type ProviderUserContentPart,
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
  type HostInstalledExtension,
} from "@spiritagent/extensions";
import type { ExtensionStateStore } from "@spiritagent/extensions/storage";

import { ExtensionHostBridge } from "./extension-host-bridge.js";
import { DaemonExtensionRuntime } from "./extension-runtime.js";
import { normalizeHostUiPromptSection } from "./host-ui-prompt.js";
import { createExtensionMcpExtraConfigs } from "./mcp-registry.js";
import { createNoopPeer } from "./noop-peer.js";
import { DaemonProviderRuntime } from "./provider-runtime.js";
import { generateWorktreeNamesWithProvider } from "./provider-rpc.js";

export type ServerRuntimeTransportConfig = ProviderRuntimeConfig;
export type ServerHostRuntime = AgentRuntime<
  ServerRuntimeTransportConfig,
  LlmToolAgentState,
  JsonValue
>;

export type ServerClientKind = "cli" | "desktop" | "web" | "acp";

export type ServerSessionKind = StoredSessionKind;

export interface ServerRuntimeOptions {
  workspaceRoot: string;
  spiritDataDir: string;
  /** Session to open; created when the store does not hold it yet. */
  sessionId: string;
  title?: string;
  /** Restore only from an existing persisted session; never create an empty replacement. */
  requireExisting?: boolean;
  /** Reject creation before runtime initialization if the active model or credentials are unavailable. */
  requireConfiguredModel?: boolean;
  taskOwner?: BackgroundTaskOwner;
  modelRef?: ModelRef;
  /** Per-session effort override (e.g., from an automation definition); overrides the model's config.json effort. */
  effort?: EffortToken;
  /** Shared per-workspace MCP service (daemon registry); defaults to a fresh one. */
  mcpService?: McpService;
  /** Shared persistent Daemon extension runtime; falls back to a session-owned instance in standalone tests. */
  extensionRuntime?: DaemonExtensionRuntime;
  /** Shared persistent Daemon provider runtime; falls back to a session-owned instance in standalone tests. */
  providerRuntime?: DaemonProviderRuntime;
  /** Capability-routed reverse Host RPC bridge for Daemon-hosted extensions. */
  extensionHostBridge?: ExtensionHostBridge;
  /** Extensions/todo surfaces differ per host; a session inherits its creator's kind. */
  hostKind: ServerClientKind;
  approvalLevel: ApprovalLevel;
  /** Restrict host file reads and writes strictly to `workspaceRoot` (+ own session logs) even under bypass-approval. */
  restrictFilesystemToWorkspace?: boolean;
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
    kind: "Desktop" | "CLI" | "Web" | "ACP Server";
    url?: string;
  };
}

interface ServerRuntimeBindings {
  runtime: ServerHostRuntime;
  toolExecutor: HostToolExecutorProxy;
  mcpService: McpService;
  transportConfig: ProviderRuntimeConfig;
  lastInputTokens: () => number | undefined;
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
  /** Re-read saved attribution preferences and subagent model selectors before a foreground turn. */
  refreshTurnConfig: () => Promise<void>;
  /** sessionStart hook (startup/resume/open), applying context messages. */
  runSessionStart: (source: "startup" | "resume" | "open") => Promise<void>;
  /** sessionEnd hook (switch/close). */
  runSessionEnd: (reason: "abort" | "switch" | "close") => Promise<void>;
  /** Re-run rules/skills/plan discovery (mode switch or file changes). */
  reloadHostMetadata: (mode: AgentMode) => Promise<void>;
  /** Export api messages + request trace + assembled system prompts. */
  exportState: () => Promise<unknown>;
  /**
   * Web tool exposure toggles applied live: mutates the shared transport config
   * (read lazily by state factories and transports) and refreshes tool definitions.
   */
  setWebToolExposure: (exposure: { webFetchEnabled?: boolean }) => void;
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
    if (stored && !sameWorkspace && (stored.initialized || options.requireExisting)) {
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
    let activeNestedAgentsTracker:
      | AgentRuntimeOptions<
          ServerRuntimeTransportConfig,
          LlmToolAgentState,
          JsonValue
        >["nestedAgentsTracker"]
      | undefined;
    const buildArchiveForPersistence = (): ChatArchive => {
      const notifications = result.runtime.backgroundTaskNotifications();
      const nestedAgentsSeen = activeNestedAgentsTracker?.snapshotState();
      return {
        messages: [],
        assistantAux: [],
        ...(notifications.length > 0 ? { backgroundTaskNotifications: notifications } : {}),
        // Reuse live settled LlmMessage references instead of deep-cloning via toArchive()
        // so SessionStore.writeHistory can hit its per-entry hash cache in O(delta).
        llmHistory: [...result.runtime.history()],
        subagentSessions: [...result.runtime.childSessionArchives()],
        loopEnabled: result.runtime.loopEnabled(),
        ...(nestedAgentsSeen && Object.keys(nestedAgentsSeen).length > 0
          ? { nestedAgentsSeen }
          : {}),
      };
    };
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
        archive: buildArchiveForPersistence(),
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
      activeNestedAgentsTracker = environment.runtimeOptions.nestedAgentsTracker;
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
        ...(environment.providerId ? { providerId: environment.providerId } : {}),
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
  extensionId: string;
  providerId: string;
  instanceId: string;
  modelName: string;
  defaultDisplayName: string;
  profile: ResolvedModelProfile | undefined;
  selection: ModelKnobSelection;
  webFetchEnabled: boolean;
}

async function prepareServerRuntime(options: ServerRuntimeOptions): Promise<PreparedServerRuntime> {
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
        enableMcpApps: hostKind !== "cli",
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

    let configRead: Awaited<ReturnType<DaemonProviderRuntime["readConfig"]>> | undefined;
    let configReadError: string | undefined;
    try {
      configRead = await providerRuntime.readConfig();
    } catch (error) {
      configReadError = error instanceof Error ? error.message : String(error);
    }
    const extConfig: ExtensionSpiritConfigFile =
      configRead?.kind === "extension" ? configRead.config : { schemaVersion: 1, providers: [] };
    const webFetchEnabled = resolveAgentsWebFetchExposure(extConfig as never).webFetchEnabled;

    let unconfiguredReason: string | undefined;
    let unconfiguredError: Error | undefined;
    let hostPromptProviderId: string | undefined;
    let extensionBinding: ExtensionProviderSessionBinding | undefined;
    let cachedSubagentSelectors: string[] = [];
    let latestInputTokens = options.initialLastInputTokens;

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

    const inspectedInstances = await providerRuntime.registry.inspectInstances(extConfig, "en-US");
    cachedSubagentSelectors = await listResolvedSubagentModelSelectors(
      inspectedInstances.map((inst) => ({
        id: inst.id,
        enabled: inst.enabled,
        status: inst.status,
        models: inst.models.map((m) => m.selection),
      })),
      providerRuntime.registry.archive,
    );

    const targetRef = configReadError ? undefined : (options.modelRef ?? extConfig.activeModel);
    if (configReadError) {
      unconfiguredReason = `Invalid configuration: ${configReadError}`;
    } else if (!targetRef || isEmptyModelRef(targetRef)) {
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
          unconfiguredError = new ProviderModelNotFoundError(targetRef.providerId, targetRef.name);
          unconfiguredReason = unconfiguredError.message;
        } else {
          const defaultDisplayName = inspected.contribution?.defaultDisplayName ?? inspected.id;
          const selection: ModelKnobSelection = {
            ...(inspectedModel.selection.effort !== undefined
              ? { effort: inspectedModel.selection.effort }
              : {}),
            ...(inspectedModel.selection.thinkingEnabled !== undefined
              ? { thinkingEnabled: inspectedModel.selection.thinkingEnabled }
              : {}),
            ...(inspectedModel.selection.serviceTier !== undefined
              ? { serviceTier: inspectedModel.selection.serviceTier }
              : {}),
            ...(inspectedModel.selection.mode !== undefined
              ? { mode: inspectedModel.selection.mode }
              : {}),
            ...(options.effort !== undefined ? { effort: options.effort } : {}),
          };
          extensionBinding = {
            config: extConfig,
            extensionId: inspected.extensionId,
            providerId: inspected.provider,
            instanceId: inspected.id,
            modelName: inspectedModel.name,
            defaultDisplayName,
            profile: inspectedModel.profile,
            selection,
            webFetchEnabled,
          };
          hostPromptProviderId = defaultDisplayName;
        }
      }
    }

    if (options.requireConfiguredModel) {
      if (unconfiguredError) {
        throw unconfiguredError;
      }
      if (unconfiguredReason) {
        throw new Error(unconfiguredReason);
      }
      if (
        extensionBinding &&
        !inspectedInstances.find((inst) => inst.id === extensionBinding.instanceId)
          ?.credentialsConfigured
      ) {
        throw new Error("Provider credentials are not configured. Run --setup again.");
      }
    }

    const allowAssetPart = (
      part: ProviderUserContentPart,
      releases: Array<() => void>,
    ): ProviderUserContentPart => {
      if (part.type === "text" || !part.asset) {
        return part;
      }
      const asset = part.asset;
      const targetId = asset.id.trim();
      if (
        !targetId ||
        parseManagedGeneratedAssetReference(targetId) ||
        !path.isAbsolute(targetId)
      ) {
        return part;
      }
      const handle = providerRuntime.assets.allowRequestAsset({
        filePath: targetId,
        ...(asset.mimeType ? { mimeType: asset.mimeType } : {}),
        ...(asset.filename ? { filename: asset.filename } : {}),
      });
      releases.push(handle.release);
      return {
        ...part,
        asset: {
          ...asset,
          id: handle.id,
        },
      };
    };

    const allowMessageAssets = (
      messages: readonly ProviderMessage[],
    ): { messages: ProviderMessage[]; release: () => void } => {
      const releases: Array<() => void> = [];
      const rewritten = messages.map((message): ProviderMessage => {
        if (message.role === "user") {
          return {
            ...message,
            content: message.content.map((part) => allowAssetPart(part, releases)),
          };
        }
        if (message.role === "tool") {
          return {
            ...message,
            content: message.content.map((toolResult) =>
              Array.isArray(toolResult.output)
                ? {
                    ...toolResult,
                    output: toolResult.output.map((part) => allowAssetPart(part, releases)),
                  }
                : toolResult,
            ),
          };
        }
        return message;
      });
      return {
        messages: rewritten,
        release: () => {
          for (const release of releases) {
            release();
          }
        },
      };
    };

    const promptCacheKey = deriveSessionPromptCacheKey(sessionId);
    const chat: ProviderChatCapability = extensionBinding
      ? {
          streamTurn(req) {
            const bound = allowMessageAssets(req.messages);
            const stream = providerRuntime.registry.streamChatTurn(extensionBinding.config, {
              instanceId: extensionBinding.instanceId,
              modelName: req.model.name,
              purpose: req.purpose,
              system: req.system,
              messages: bound.messages,
              tools: req.tools,
              ...(req.maxOutputTokens !== undefined
                ? { maxOutputTokens: req.maxOutputTokens }
                : {}),
              ...(req.promptCacheKey !== undefined ? { promptCacheKey: req.promptCacheKey } : {}),
              ...(latestInputTokens !== undefined ? { lastInputTokens: latestInputTokens } : {}),
              ...(req.purpose === "utility"
                ? { knobsOverride: {} }
                : options.effort !== undefined
                  ? { knobsOverride: extensionBinding.selection }
                  : {}),
              signal: req.signal,
            });
            return (async function* () {
              try {
                for await (const chunk of stream) {
                  yield chunk;
                }
              } finally {
                bound.release();
              }
            })();
          },
        }
      : {
          streamTurn(): AsyncIterable<never> {
            return {
              [Symbol.asyncIterator]() {
                return {
                  next() {
                    return Promise.reject(
                      unconfiguredError ??
                        new Error(unconfiguredReason ?? "No active model configured."),
                    );
                  },
                };
              },
            };
          },
        };

    const transportConfig: ProviderRuntimeConfig = {
      instanceId: extensionBinding?.instanceId ?? targetRef?.providerId ?? "",
      model: extensionBinding?.modelName ?? targetRef?.name ?? "",
      providerDisplayName: extensionBinding?.defaultDisplayName ?? targetRef?.providerId ?? "",
      profile: extensionBinding?.profile,
      resolveKnobs: extensionBinding
        ? (inputTokens) =>
            resolveEffectiveKnobs({
              profile: extensionBinding.profile,
              selection: extensionBinding.selection,
              ...(inputTokens !== undefined ? { lastInputTokens: inputTokens } : {}),
            })
        : () => ({}),
      chat,
      ...(promptCacheKey !== undefined ? { promptCacheKey } : {}),
      webFetchEnabled,
    };

    toolExecutor.setSubagentLanguageModelSelectorResolver(() => cachedSubagentSelectors);
    toolExecutor.setBackgroundTaskExposure(!isDreamCollector);
    toolExecutor.setSubagentExposure(options.sessionKind !== "subagent");

    // 2. Local tool service: real shell/file/web execution, noop management MCP
    //    adapter (MCP tool execution lives on the executor's McpService, same
    //    split as Desktop), extensions, todos, approval level.
    let extensionManager: HostExtensionManager | undefined;
    let extensionStateStore: ExtensionStateStore | undefined;
    let installedExtensionsSnapshot: readonly HostInstalledExtension[] = [];
    let collectedExtensionSystemPrompts: LlmExtensionSystemPrompt[] = [];
    const dreamCollectorSystemPrompt: LlmExtensionSystemPrompt | undefined = isDreamCollector
      ? {
          extensionId: "dream-collector",
          extensionName: "Dream Collector",
          content: buildDreamCollectorSystemMessage(),
        }
      : undefined;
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
        ...(options.restrictFilesystemToWorkspace ? { restrictFilesystemToWorkspace: true } : {}),
      },
    );
    const activeMcpProvider: ActiveMcpProviderContext | undefined = extensionBinding
      ? {
          extensionId: extensionBinding.extensionId,
          providerId: extensionBinding.providerId,
          instanceId: extensionBinding.instanceId,
        }
      : undefined;
    const refreshExtensionPromptSnapshot = async (): Promise<void> => {
      if (isDreamCollector || !extensionManager) {
        return;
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
    };
    const resolveExtensionSystemPrompts = (): LlmExtensionSystemPrompt[] => {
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
    toolExecutor.setLocalHostService(service as unknown as LocalHostToolService);
    toolExecutor.setModelProfile(extensionBinding?.profile);
    toolExecutor.setActiveProvider(activeMcpProvider);
    toolExecutor.setWebFetchEnabled(transportConfig.webFetchEnabled !== false);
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
      await refreshExtensionPromptSnapshot();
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
    const resolveAttribution = (config: ExtensionSpiritConfigFile | undefined) => {
      if (isDreamCollector) return undefined;
      // Desktop and Web Host expose the opt-out setting; CLI and ACP users must opt in.
      const { commit, pr } = normalizeAgentsAttribution(
        config?.["agents"],
        hostKind === "desktop" || hostKind === "web",
      );
      return { commitEnabled: commit.enabled, prEnabled: pr.enabled };
    };
    let attribution = resolveAttribution(extConfig);

    const createToolAgentState = (messages: LlmMessage[], userInput: string) =>
      startLlmToolAgentState(
        messages,
        userInput,
        workspaceRoot,
        enabledRules,
        enabledSkillCatalog,
        transportConfig.model,
        currentPlanMetadata,
        resolveExtensionSystemPrompts(),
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
        resolveExtensionSystemPrompts(),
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
          resolveExtensionSystemPrompts(),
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
      bootstrapSubagentWorkspace: createSubagentWorkspaceBootstrap({
        parentWorkspaceRoot: workspaceRoot,
        generateWorktreeNames: ({ task, baseBranch, repoRoot, signal }) =>
          generateWorktreeNamesWithProvider(providerRuntime, {
            task,
            baseBranch,
            repoRoot,
            ...(options.modelRef ? { fallbackModelRef: options.modelRef } : {}),
            ...(signal ? { signal } : {}),
          }),
        buildScopedRuntime: async (scopedRoot) => {
          const { mcpService: _parentMcpService, ...childOptions } = options;
          const child = await prepareServerRuntime({
            ...childOptions,
            extensionRuntime,
            providerRuntime,
            extensionHostBridge,
            workspaceRoot: scopedRoot,
            activePlanPath: "",
            approvalLevel: currentApprovalLevel,
            agentMode: currentPlanMetadata?.agentMode ?? "agent",
          });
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

    const providerTransport = new ProviderContractLlmTransport();
    const runtimeOptions: AgentRuntimeOptions<ProviderRuntimeConfig, LlmToolAgentState, JsonValue> =
      {
        ...sharedBaseOptions,
        config: transportConfig,
        llmTransport: providerTransport,
        generateImage: async (request): Promise<ToolExecutionOutput> => {
          const freshConfig = await providerRuntime.readExtensionConfigOrEmpty();
          const target = freshConfig.imageGenerationModel;
          if (!target || isEmptyModelRef(target)) {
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
                  const handle = providerRuntime.assets.allowRequestAsset({
                    filePath: ref.path,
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
                const handle = providerRuntime.assets.allowRequestAsset({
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
            const generated = await providerRuntime.registry.generateImage(freshConfig, {
              instanceId: target.providerId,
              model: target.name,
              prompt: request.prompt,
              size: request.size,
              ...(request.count !== undefined ? { count: request.count } : {}),
              ...(request.outputFormat !== undefined ? { outputFormat: request.outputFormat } : {}),
              ...(referenceImages.length > 0 ? { referenceImages } : {}),
            });
            if (generated.images.length === 0) {
              return {
                content: [createLlmTextContentPart("No images were generated.")],
                summaryText: "No images were generated.",
              };
            }
            const blocks = generated.images.map((item) => {
              const markdownRef = generatedImageMarkdownRef(item.asset.id);
              const lines = [
                "[generated image]",
                `image_ref: ${markdownRef}`,
                `read_file_path: ${markdownRef}`,
                `embed_markdown: ![Generated image](${markdownRef})`,
                ...(item.asset.mimeType ? [`mime_type: ${item.asset.mimeType}`] : []),
                `model: ${target.name}`,
              ];
              return {
                summary: lines.join("\n"),
                path: item.asset.id,
              };
            });
            const summary = blocks.map((block) => block.summary).join("\n\n");
            return {
              content: blocks.flatMap((block) => [
                createLlmTextContentPart(block.summary),
                createLlmImageContentPart(block.path),
              ]),
              summaryText: summary,
            };
          } finally {
            for (const release of releases) {
              release();
            }
          }
        },
        generateVideo: async (request): Promise<ToolExecutionOutput> => {
          const freshConfig = await providerRuntime.readExtensionConfigOrEmpty();
          const target = freshConfig.videoGenerationModel;
          if (!target || isEmptyModelRef(target)) {
            throw new Error("No video generation model configured.");
          }
          const generated = await providerRuntime.registry.generateVideo(freshConfig, {
            instanceId: target.providerId,
            model: target.name,
            prompt: request.prompt,
            ...(request.duration !== undefined ? { durationSeconds: request.duration } : {}),
            ...(request.aspectRatio !== undefined ? { aspectRatio: request.aspectRatio } : {}),
            ...(request.resolution !== undefined ? { resolution: request.resolution } : {}),
          });
          if (generated.videos.length === 0) {
            return {
              content: [createLlmTextContentPart("No videos were generated.")],
              summaryText: "No videos were generated.",
            };
          }
          const blocks = generated.videos.map((item) => {
            const markdownRef = generatedVideoMarkdownRef(item.asset.id);
            const lines = [
              "[generated video]",
              `video_ref: ${markdownRef}`,
              `read_file_path: ${markdownRef}`,
              `embed_markdown: <video src="${markdownRef}" controls></video>`,
              ...(item.asset.mimeType ? [`mime_type: ${item.asset.mimeType}`] : []),
              `model: ${target.name}`,
              ...(request.duration !== undefined ? [`duration: ${request.duration}`] : []),
              ...(request.aspectRatio ? [`aspect_ratio: ${request.aspectRatio}`] : []),
              ...(request.resolution ? [`resolution: ${request.resolution}`] : []),
            ];
            return {
              summary: lines.join("\n"),
              path: item.asset.id,
            };
          });
          const summary = blocks.map((block) => block.summary).join("\n\n");
          return {
            content: blocks.flatMap((block) => [
              createLlmTextContentPart(block.summary),
              createLlmVideoContentPart(block.path),
            ]),
            summaryText: summary,
          };
        },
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
          }
          onEvent(event);
        },
      };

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
          await mcpService.refreshConfig();
          await refreshExtensionPromptSnapshot();
          await applyExtensionInstructionOverlay();
          const latestConfig = await providerRuntime.readExtensionConfigOrEmpty();
          await refreshExtensionSubagentSelectors(latestConfig);
          mcpService.startBackgroundRefreshInBackground(true);
        };

        return {
          runtime,
          toolExecutor,
          mcpService,
          transportConfig,
          lastInputTokens: () => latestInputTokens,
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
          refreshTurnConfig: async () => {
            try {
              const read = await providerRuntime.readConfig();
              const latestConfig = read.kind === "extension" ? read.config : undefined;
              attribution = resolveAttribution(latestConfig);
              if (!latestConfig) {
                cachedSubagentSelectors = [];
                return;
              }
              await refreshExtensionSubagentSelectors(latestConfig);
            } catch {
              // Keep previously resolved settings if config.json is temporarily invalid.
            }
          },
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
            const apiMessages = exportNeutralHistory([...runtime.history()]);
            const rulesSystemPrompt = buildRulesSystemMessage(enabledRules);
            const skillsCatalogSystemPrompt = buildSkillsCatalogSystemMessage(enabledSkillCatalog);
            const mcpCatalogSystemPrompt = buildMcpCatalogSystemMessage(
              toolExecutor.mcpToolCatalogSnapshot(),
            );
            const agentModeSystemPrompt = buildAgentModeSystemMessage(currentPlanMetadata);
            const attributionSystemPrompt = buildAttributionSystemMessage(attribution);
            const loopModeSystemPrompt = buildLoopModeSystemMessage(runtime.loopEnabled());
            const extensionsSystemPrompt = buildExtensionsSystemMessage(
              resolveExtensionSystemPrompts(),
            );
            const basicInfoSystemPrompt = buildBasicInfoSystemMessage(basicInfo);
            return {
              apiMessages,
              requestTrace: [...runtime.requestTrace()],
              systemPrompts: {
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
                ...(attributionSystemPrompt === undefined
                  ? {}
                  : { attribution: attributionSystemPrompt }),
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
          setWebToolExposure: (next) => {
            if (next.webFetchEnabled !== undefined) {
              transportConfig.webFetchEnabled = next.webFetchEnabled;
              toolExecutor.setWebFetchEnabled(next.webFetchEnabled);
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
