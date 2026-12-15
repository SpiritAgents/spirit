import { homedir } from "node:os";
import path from "node:path";

import {
  AgentRuntime,
  ProviderContractLlmTransport,
  SessionTaskManager,
  appendToolResultMessage,
  appendUserLlmMessage,
  appendUserMessage,
  assistantToolCallMessageFromState,
  extractLastAssistantText,
  finalAssistantHistoryMessageFromState,
  isBackgroundTaskTerminal,
  pendingWorkspaceFilesFromInput,
  runSessionEndHook,
  runSessionStartHookAndApply,
  truncateHistoryForCompaction,
  truncateToolAgentStateForContextRetry,
  type AgentMode,
  type AgentRuntimeOptions,
  type ChatArchive,
  type HostToolDescriptionHint,
  type JsonValue,
  type McpService,
  type ProviderRuntimeConfig,
  type RuntimeEvent,
  type ToolAgentActiveSkill,
  type ToolAgentEnabledRule,
  type ToolAgentEnabledSkillCatalogEntry,
  type ToolAgentState,
} from "@spiritagent/agent-core";
import { HostToolExecutorProxy } from "@spiritagent/agent-core/host-bridge";
import type { ApprovalLevel } from "@spiritagent/api/approval-level";
import type { WorkspaceCapabilityTrustRequest } from "@spiritagent/api/workspace-trust";
import type { HostDreamScope, HostDreamSourceSessionRef } from "@spiritagent/automations/dreams";
import type { ModelRef } from "@spiritagent/config";
import {
  createNestedAgentsTracker,
  extractActivePlanPathFromLlmHistory,
  parseCreatePlanPathFromToolOutput,
} from "@spiritagent/instructions";
import { createHostMcpService } from "@spiritagent/mcp";
import type { EffortToken } from "@spiritagent/provider";
import {
  createBackgroundTaskOwner,
  createSessionTranscriptWriter,
  isBackgroundTaskOwnerAlive,
  resolveSubagentTranscriptFilePath,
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
import { persistToolOutputArchive } from "@spiritagent/tools";
import { createSubagentWorkspaceBootstrap } from "@spiritagent/workspace";

import { resolveDaemonUiLocale } from "./daemon-locale.js";
import { ExtensionHostBridge } from "./extension-host-bridge.js";
import { DaemonExtensionRuntime } from "./extension-runtime.js";
import { normalizeHostUiPromptSection } from "./host-ui-prompt.js";
import { createExtensionMcpExtraConfigs } from "./mcp-registry.js";
import { createNoopPeer } from "./noop-peer.js";
import { PresentationJournal } from "./presentation-journal.js";
import { generateWorktreeNamesWithProvider } from "./provider-rpc.js";
import { DaemonProviderRuntime } from "./provider-runtime.js";
import {
  buildRuntimeBasicInfo,
  createRuntimeHookRunner,
  createRuntimeInstructionState,
  resolveRuntimeAttribution,
} from "./runtime-factory/instructions-assembly.js";
import { createRuntimeMediaGenerators } from "./runtime-factory/media-generators.js";
import { resolveProviderSessionBinding } from "./runtime-factory/provider-binding.js";
import {
  createRuntimeStateFactories,
  exportRuntimeStateSnapshot,
  type RuntimePromptContextDeps,
} from "./runtime-factory/state-export.js";
import { setupRuntimeToolExecutor } from "./runtime-factory/tool-executor-setup.js";

export type ServerRuntimeTransportConfig = ProviderRuntimeConfig;
export type ServerHostRuntime = AgentRuntime<
  ServerRuntimeTransportConfig,
  ToolAgentState,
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
  /** Optional web_fetch exposure override applied at runtime creation. */
  webFetchEnabled?: boolean;
  /** Restrict host file reads and writes strictly to `workspaceRoot` (+ own session logs) even under bypass-approval. */
  restrictFilesystemToWorkspace?: boolean;
  /** When `false` (e.g. no-workspace / home directory), skip workspace-scoped rules, skills, hooks, and MCP. */
  includeWorkspaceScope?: boolean;
  /** Explicit per-session gate for workspace-scoped hooks (`false` skips without prompting). */
  allowWorkspaceHooks?: boolean;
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
   * Workspace capability trust prompt (hooks and/or workspace MCP). The session manager routes
   * this to connected clients; when no client can answer, the caller's fallback applies (deny).
   */
  requestWorkspaceCapabilityTrust?: (
    request: WorkspaceCapabilityTrustRequest,
  ) => Promise<"allowOnce" | "deny" | "alwaysTrust">;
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
  enabledRules: ToolAgentEnabledRule[];
  enabledSkillCatalog: ToolAgentEnabledSkillCatalogEntry[];
  /** Mutable array reference — turn handlers read it, slash activation mutates it. */
  activeSkills: ToolAgentActiveSkill[];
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
  reconfigure(
    options: ServerRuntimeOptions,
    reconfigureOptions?: {
      allowWhileBusy?: boolean;
      preserveActivePlanPath?: boolean;
      beforeReplace?: () => void;
    },
  ): Promise<ServerRuntimeResult>;
  dispose(): Promise<void>;
}

/**
 * Assembles a fully-wired AgentRuntime inside the daemon. Clients attach over
 * WebSocket JSON-RPC while tools run in-process via NodeHostToolService, with
 * per-workspace MCP, LSP bindings, extensions, todos, hooks, and transcript
 * persistence.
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
          ToolAgentState,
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
    const initialTitle = options.title ?? saved?.title;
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
    let activeDisposeOwnedResources = prepared.disposeOwnedResources;
    let planClearHistoryIndex = 0;
    const planHistoryState: PlanHistoryWatermarkState = {
      getClearHistoryIndex: (historyLength) => {
        if (historyLength < planClearHistoryIndex) {
          planClearHistoryIndex = 0;
        }
        return planClearHistoryIndex;
      },
      markClearedAt: (historyLength) => {
        planClearHistoryIndex = historyLength;
      },
    };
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
    const initialWorkLocation = options.workLocation ?? saved?.workLocation ?? "local";
    const initialWorktreePath = options.worktreePath ?? saved?.worktreePath;
    const initialWorktreeBranch = options.worktreeBranch ?? saved?.worktreeBranch;
    const bind = (
      environment: PreparedServerRuntime,
      previous?: ServerRuntimeResult,
      nextOptions?: ServerRuntimeOptions,
    ): ServerRuntimeResult => {
      activeNestedAgentsTracker = environment.runtimeOptions.nestedAgentsTracker;
      const bindings = environment.bind(runtime, planHistoryState);
      executors.add(bindings.toolExecutor);
      const workspaceRoot =
        nextOptions?.workspaceRoot ?? previous?.workspaceRoot ?? options.workspaceRoot;
      const workLocation =
        nextOptions?.workLocation ?? previous?.workLocation ?? initialWorkLocation;
      const worktreePath =
        nextOptions?.workLocation === "local" && nextOptions?.worktreePath === undefined
          ? undefined
          : nextOptions?.worktreePath !== undefined
            ? nextOptions.worktreePath
            : previous
              ? previous.worktreePath
              : initialWorktreePath;
      const worktreeBranch =
        nextOptions?.workLocation === "local" && nextOptions?.worktreeBranch === undefined
          ? undefined
          : nextOptions?.worktreeBranch !== undefined
            ? nextOptions.worktreeBranch
            : previous
              ? previous.worktreeBranch
              : initialWorktreeBranch;
      const currentTitle =
        nextOptions?.title !== undefined
          ? nextOptions.title
          : previous
            ? previous.title
            : initialTitle;
      result = {
        ...bindings,
        sessionKind,
        ...(origin ? { origin } : {}),
        workspaceRoot,
        workLocation,
        ...(worktreePath ? { worktreePath } : {}),
        ...(worktreeBranch ? { worktreeBranch } : {}),
        sessionId,
        ...(currentTitle ? { title: currentTitle } : {}),
        ...(environment.providerId ? { providerId: environment.providerId } : {}),
        restoredFromDisk: saved?.initialized === true,
        isInitialized: () => initialized || runtime.history().length > 0,
        tasks,
        presentation,
        persist,
        restoreTaskNotifications: () => runtime.restoreBackgroundTaskNotifications(),
        reconfigure: async (next, reconfigureOptions) => {
          const previous = result;
          const previousDisposeOwnedResources = activeDisposeOwnedResources;
          const preservePlan = reconfigureOptions?.preserveActivePlanPath !== false;
          const activePlanPath = preservePlan ? previous.activePlanPathSnapshot() : "";
          const fresh = await prepareServerRuntime({
            ...next,
            onEvent,
            sessionKind,
            ...(activePlanPath ? { activePlanPath } : { activePlanPath: "" }),
          });
          try {
            reconfigureOptions?.beforeReplace?.();
            configurePreparedRuntime(fresh);
            runtime.replaceHostOptions(
              fresh.runtimeOptions,
              reconfigureOptions?.allowWhileBusy ? { allowWhileBusy: true } : undefined,
            );
          } catch (error) {
            const cleanup = await Promise.allSettled([
              fresh.toolExecutor.disposeLsp(),
              fresh.disposeOwnedResources(),
            ]);
            const cleanupErrors = cleanup.flatMap((entry) =>
              entry.status === "rejected" ? [entry.reason] : [],
            );
            if (cleanupErrors.length > 0) {
              throw new AggregateError(
                [error, ...cleanupErrors],
                "Runtime reconfigure and cleanup failed.",
              );
            }
            throw error;
          }
          modelRef = next.modelRef;
          if (!preservePlan) {
            planClearHistoryIndex = runtime.history().length;
          }
          executors.add(fresh.toolExecutor);
          ownedDisposables.add(fresh.disposeOwnedResources);
          activeDisposeOwnedResources = fresh.disposeOwnedResources;
          const nextBound = bind(fresh, previous, next);
          if (previous.toolExecutor !== fresh.toolExecutor) {
            executors.delete(previous.toolExecutor);
            void previous.toolExecutor.disposeLsp().catch((error: unknown) => {
              options.log?.(
                `[runtime-factory] failed disposing previous workspace LSP: ${error instanceof Error ? error.message : String(error)}`,
              );
            });
          }
          if (previousDisposeOwnedResources !== fresh.disposeOwnedResources) {
            ownedDisposables.delete(previousDisposeOwnedResources);
            void previousDisposeOwnedResources().catch((error: unknown) => {
              options.log?.(
                `[runtime-factory] failed disposing previous owned runtime resources: ${error instanceof Error ? error.message : String(error)}`,
              );
            });
          }
          return nextBound;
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

interface PlanHistoryWatermarkState {
  getClearHistoryIndex(historyLength: number): number;
  markClearedAt(historyLength: number): void;
}

interface PreparedServerRuntime {
  toolExecutor: HostToolExecutorProxy;
  runtimeOptions: AgentRuntimeOptions<ServerRuntimeTransportConfig, ToolAgentState, JsonValue>;
  disposeOwnedResources: () => Promise<void>;
  providerId?: string;
  bind(
    runtime: ServerHostRuntime,
    planHistoryState: PlanHistoryWatermarkState,
  ): ServerRuntimeBindings;
}

async function prepareServerRuntime(options: ServerRuntimeOptions): Promise<PreparedServerRuntime> {
  const { workspaceRoot, spiritDataDir, sessionId, hostKind, onEvent } = options;
  const log = options.log ?? (() => {});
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

  const isNoWorkspaceRoot =
    path.resolve(workspaceRoot).replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase() ===
    path.resolve(homedir()).replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
  const includeWorkspaceScope =
    options.includeWorkspaceScope !== undefined
      ? options.includeWorkspaceScope
      : !isNoWorkspaceRoot;
  const allowWorkspaceHooks = includeWorkspaceScope === false ? false : options.allowWorkspaceHooks;

  // 1. Tool executor: noop peer (no stdio peer in the daemon) + per-session MCP.
  const ownsMcpService = isDreamCollector || !options.mcpService;
  const mcpService = isDreamCollector
    ? createHostMcpService(workspaceRoot, spiritDataDir, includeWorkspaceScope)
    : (options.mcpService ??
      createHostMcpService(workspaceRoot, spiritDataDir, includeWorkspaceScope, {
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
  toolExecutor.setActiveSession({
    sessionId,
    sessionKind: options.sessionKind ?? "default",
  });
  toolExecutor.setLocaleResolver(() => resolveDaemonUiLocale(spiritDataDir));
  try {
    // Seed built-in extensions before inspecting provider contributions or starting extension MCP.
    if (!isDreamCollector) {
      await extensionRuntime.ensureSeeded();
    }

    let latestInputTokens = options.initialLastInputTokens;
    const providerSession = await resolveProviderSessionBinding({
      sessionId,
      providerRuntime,
      ...(options.modelRef ? { modelRef: options.modelRef } : {}),
      ...(options.effort !== undefined ? { effort: options.effort } : {}),
      ...(options.requireConfiguredModel ? { requireConfiguredModel: true } : {}),
      getLatestInputTokens: () => latestInputTokens,
    });
    const {
      extConfig,
      extensionBinding,
      activeMcpProvider,
      hostPromptProviderId,
      unconfiguredReason,
      unconfiguredError,
      transportConfig,
    } = providerSession;

    if (options.webFetchEnabled !== undefined) {
      transportConfig.webFetchEnabled = options.webFetchEnabled;
    }

    // 2. Local tool service, LSP bindings, approval level, and tool definitions.
    const extensionManager = isDreamCollector ? undefined : extensionRuntime.manager;
    const extensionStateStore = isDreamCollector ? undefined : extensionRuntime.stateStore;
    let updateActivePlanPath: ((activePlanPath?: string) => void) | undefined;

    const wiredExecutor = await setupRuntimeToolExecutor({
      workspaceRoot,
      spiritDataDir,
      sessionId,
      isDreamCollector,
      isSubagent: options.sessionKind === "subagent",
      approvalLevel: options.approvalLevel,
      ...(options.restrictFilesystemToWorkspace ? { restrictFilesystemToWorkspace: true } : {}),
      ...(options.dreamScope ? { dreamScope: options.dreamScope } : {}),
      ...(options.dreamSourceSession ? { dreamSourceSession: options.dreamSourceSession } : {}),
      mcpService,
      toolExecutor,
      ...(extensionBinding?.profile ? { modelProfile: extensionBinding.profile } : {}),
      ...(activeMcpProvider ? { activeMcpProvider } : {}),
      webFetchEnabled: transportConfig.webFetchEnabled !== false,
      ...(options.hostToolDescriptionHints
        ? { hostToolDescriptionHints: options.hostToolDescriptionHints }
        : {}),
      getSubagentSelectors: providerSession.getSubagentSelectors,
      onCreatePlanRecorded: (resolvedPath) => updateActivePlanPath?.(resolvedPath),
      ...(options.onFileChange ? { onFileChange: options.onFileChange } : {}),
    });

    // 3 & 4. Rules, skills, plan metadata, extension prompts, and basic info in parallel.
    const [instructions, basicInfo] = await Promise.all([
      createRuntimeInstructionState({
        workspaceRoot,
        spiritDataDir,
        isDreamCollector,
        includeWorkspaceScope,
        ...(options.agentMode ? { agentMode: options.agentMode } : {}),
        ...(options.activePlanPath !== undefined ? { activePlanPath: options.activePlanPath } : {}),
        mcpService,
        ...(activeMcpProvider ? { activeMcpProvider } : {}),
        toolExecutor,
        ...(extensionManager ? { extensionManager } : {}),
        ...(extensionStateStore ? { extensionStateStore } : {}),
        extensionHostBridge,
        providerRuntime,
        log,
      }),
      buildRuntimeBasicInfo({
        workspaceRoot,
        spiritDataDir,
        sessionId,
        isDreamCollector,
        ...(options.dreamScope ? { dreamScope: options.dreamScope } : {}),
        service: wiredExecutor.service,
        ...(options.basicInfoHost ? { basicInfoHost: options.basicInfoHost } : {}),
      }),
    ]);
    updateActivePlanPath = instructions.setActivePlanPath;
    await toolExecutor.refreshCaches();
    const hookSessionContext = {
      sessionId,
      conversationPath: null as string | null,
      workspaceRoot,
      model: transportConfig.model,
    };
    const hookRunner = createRuntimeHookRunner({
      spiritDataDir,
      workspaceRoot,
      ...(allowWorkspaceHooks !== undefined ? { allowWorkspaceHooks } : {}),
      log,
      ...(options.requestWorkspaceCapabilityTrust
        ? { requestWorkspaceCapabilityTrust: options.requestWorkspaceCapabilityTrust }
        : {}),
      ...(extensionManager ? { extensionManager } : {}),
      ...(extensionStateStore ? { extensionStateStore } : {}),
      providerRuntime,
    });

    // 5. Prompt context & runtime state factories.
    const hostUiPromptSection = normalizeHostUiPromptSection(options.hostUiPromptSection);
    const activeSkills: ToolAgentActiveSkill[] = [];
    let loopEnabled = false;
    let attribution = resolveRuntimeAttribution(extConfig, { isDreamCollector, hostKind });

    const promptContextDeps: RuntimePromptContextDeps = {
      workspaceRoot,
      transportConfig,
      toolExecutor,
      enabledRules: instructions.enabledRules,
      enabledSkillCatalog: instructions.enabledSkillCatalog,
      basicInfo,
      ...(hostUiPromptSection !== undefined ? { hostUiPromptSection } : {}),
      ...(hostPromptProviderId !== undefined ? { hostPromptProviderId } : {}),
      getPlanMetadata: instructions.getPlanMetadata,
      resolveExtensionSystemPrompts: instructions.resolveExtensionSystemPrompts,
      getLoopEnabled: () => loopEnabled,
      getAttribution: () => attribution,
    };
    const stateFactories = createRuntimeStateFactories(promptContextDeps);
    const mediaGenerators = createRuntimeMediaGenerators(providerRuntime);

    const runtimeOptions: AgentRuntimeOptions<ProviderRuntimeConfig, ToolAgentState, JsonValue> = {
      toolExecutor,
      ...stateFactories,
      appendToolResultMessage,
      assistantToolCallMessageFromState,
      finalAssistantHistoryMessageFromState,
      appendUserMessage,
      appendUserLlmMessage: (state, message) => appendUserLlmMessage(state, message),
      extractAssistantText: extractLastAssistantText,
      truncateStateForContextRetry: truncateToolAgentStateForContextRetry,
      truncateHistoryForCompaction,
      resolveWorkspaceFilesFromInput: (text) => pendingWorkspaceFilesFromInput(workspaceRoot, text),
      ...(isDreamCollector
        ? {}
        : {
            nestedAgentsTracker: createNestedAgentsTracker({
              workspaceRoot,
              spiritDataDir,
              getSystemInjectedAgentsRules: () => instructions.enabledRules,
              getDisabledAgentsPaths: instructions.getDisabledAgentsPaths,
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
            approvalLevel: wiredExecutor.getApprovalLevel(),
            agentMode: instructions.getPlanMetadata()?.agentMode ?? "agent",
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
      config: transportConfig,
      llmTransport: new ProviderContractLlmTransport(),
      ...mediaGenerators,
      onEvent: (event) => {
        if (
          event.kind === "tool-execution-finished" &&
          event.execution.toolName === "create_plan" &&
          !event.execution.failed
        ) {
          const planPath = parseCreatePlanPathFromToolOutput(event.execution.output);
          if (planPath) instructions.setActivePlanPath(planPath);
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
      bind: (runtime, planHistoryState) => ({
        runtime,
        toolExecutor,
        mcpService,
        transportConfig,
        lastInputTokens: () => latestInputTokens,
        ...(unconfiguredReason ? { unconfiguredReason } : {}),
        ...(unconfiguredError ? { unconfiguredError } : {}),
        enabledRules: instructions.enabledRules,
        enabledSkillCatalog: instructions.enabledSkillCatalog,
        activeSkills,
        setAgentMode: instructions.setAgentMode,
        setApprovalLevel: wiredExecutor.setApprovalLevel,
        approvalLevelSnapshot: wiredExecutor.getApprovalLevel,
        agentModeSnapshot: () => instructions.getPlanMetadata()?.agentMode ?? "agent",
        activePlanPathSnapshot: () => {
          const explicit = instructions.getPlanMetadata()?.path.trim();
          if (explicit) {
            return explicit;
          }
          const history = runtime.history();
          const watermark = planHistoryState.getClearHistoryIndex(history.length);
          return extractActivePlanPathFromLlmHistory(
            watermark > 0 ? history.slice(watermark) : history,
          );
        },
        setActivePlanPath: (activePlanPath?: string) => {
          instructions.setActivePlanPath(activePlanPath);
          if (!activePlanPath?.trim()) {
            planHistoryState.markClearedAt(runtime.history().length);
          }
        },
        setLoopEnabled: (enabled) => {
          loopEnabled = enabled;
          runtime.setLoopEnabled(enabled);
          toolExecutor.setLoopToolExposure(enabled);
        },
        refreshExtensions: async () => {
          if (isDreamCollector || !extensionManager) {
            return;
          }
          await mcpService.refreshConfig();
          await instructions.refreshExtensionPromptSnapshot();
          await instructions.applyExtensionInstructionOverlay();
          const latestConfig = await providerRuntime.readExtensionConfigOrEmpty();
          await providerSession.refreshSubagentSelectors(latestConfig);
          mcpService.startBackgroundRefreshInBackground(true);
        },
        refreshTurnConfig: async () => {
          try {
            const read = await providerRuntime.readConfig();
            const latestConfig = read.kind === "extension" ? read.config : undefined;
            attribution = resolveRuntimeAttribution(latestConfig, { isDreamCollector, hostKind });
            if (!latestConfig) {
              providerSession.clearSubagentSelectors();
              return;
            }
            await providerSession.refreshSubagentSelectors(latestConfig);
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
        reloadHostMetadata: instructions.reloadHostMetadata,
        exportState: async () => {
          if (!isDreamCollector) {
            await mcpService.waitForInitialToolingCache();
          }
          return exportRuntimeStateSnapshot(runtime, promptContextDeps);
        },
        setWebToolExposure: (next) => {
          if (next.webFetchEnabled !== undefined) {
            transportConfig.webFetchEnabled = next.webFetchEnabled;
            toolExecutor.setWebFetchEnabled(next.webFetchEnabled);
          }
        },
        abortShell: (toolCallId) => wiredExecutor.service.abortShell(toolCallId),
      }),
    };
  } catch (error) {
    const cleanup = await Promise.allSettled([toolExecutor.disposeLsp(), disposeOwnedResources()]);
    const cleanupErrors = cleanup.flatMap((entry) =>
      entry.status === "rejected" ? [entry.reason] : [],
    );
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        "Workspace runtime initialization and cleanup failed.",
      );
    }
    throw error;
  }
}
