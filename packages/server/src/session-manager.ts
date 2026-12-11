import { randomUUID } from "node:crypto";
import path from "node:path";

import {
  buildSpiritCoreHostPrompt,
  buildStartImplementingPrompt,
  buildParentSubagentToolResultText,
  createToolExecutionTextOutput,
  isBackgroundTaskTerminal,
  prependSubagentWorktreeMeta,
  type HostToolDescriptionHint,
  type JsonValue,
  type ToolAgentActiveSkill,
  type McpUiOpenRequest,
  type McpUiOpenResult,
  type McpUiOpener,
  type PendingWorkspaceFile,
  type RuntimeEvent,
  type RuntimeSubagentSessionArchiveEntry,
  type RuntimeSubagentSessionSummary,
  type AgentMode,
  McpAccessGrants,
  McpAppToolApprovalRequiredError,
  type SubagentSessionExecutionRequest,
  type SessionTaskContext,
  type SessionTaskResult,
} from "@spiritagent/agent-core";
import type { BridgeRuntimeSnapshot } from "@spiritagent/agent-core/host-bridge";
import {
  buildSessionTitlePrompt,
  deriveSessionTitleFallbackSeed,
  normalizeGeneratedSessionTitle,
  resolveSessionTitleModelRef,
  SESSION_TITLE_JSON_SCHEMA,
} from "@spiritagent/sessions";
import { projectConversationMessagesFromSession } from "@spiritagent/sessions/host/timeline-projection";
import {
  isJsonObject,
  type EffortToken,
  type ProviderUserContentPart,
} from "@spiritagent/provider";
import { listResolvedSubagentModelSelectors } from "@spiritagent/provider-host";
import type { SessionRewindResult, TimelineTurnsUpdate } from "@spiritagent/api/stored-sessions";
import { DomainError } from "@spiritagent/api/errors";
import {
  createSubagentWorkspaceBootstrap,
  parseManagedGeneratedAssetReference,
} from "@spiritagent/workspace";
import {
  restoreHostFileChanges,
  type HostRecordedFileChange,
} from "@spiritagent/workspace/file-rewind";
import { readCurrentGitBranch } from "@spiritagent/workspace/git-workspace";
import { extractActivePlanPathFromLlmHistory } from "@spiritagent/instructions";
import type { ApprovalLevel } from "@spiritagent/api/approval-level";
import type { HostDreamScope, HostDreamSourceSessionRef } from "@spiritagent/automations/dreams";
import { isEmptyModelRef, modelRefKey, modelRefsEqual, type ModelRef } from "@spiritagent/config";
import {
  createBackgroundTaskOwner,
  createSessionId,
  resolveSessionTranscriptFilePath,
  type BackgroundTaskOwner,
} from "@spiritagent/sessions";
import {
  openSessionStore,
  type SessionStore,
  type StoredSessionOrigin,
} from "@spiritagent/sessions/store/session-store";

import {
  createServerRuntime,
  type ServerClientKind,
  type ServerRuntimeResult,
  type ServerSessionKind,
} from "./runtime-factory.js";
import { collectHostedMcpServerTargets } from "@spiritagent/extensions";
import { ExtensionHostBridge } from "./extension-host-bridge.js";
import { ExtensionMcpHub } from "./extension-mcp-hub.js";
import { DaemonExtensionRuntime } from "./extension-runtime.js";
import { WorkspaceMcpServiceCache } from "@spiritagent/mcp/workspace-service-cache";
import { createExtensionMcpExtraConfigs } from "./mcp-registry.js";
import { DaemonProviderRuntime } from "./provider-runtime.js";
import { generateWorktreeNamesWithProvider } from "./provider-rpc.js";
import { buildServerSnapshot } from "./snapshot-projector.js";
import {
  isFirstUserTurnInHistory,
  mediaPathsFromLatestUserMessage,
} from "./session-title-generation.js";

export type TurnStopReason = "completed" | "failed" | "cancelled";

export type SessionLifecycleEvent =
  | {
      kind: "turn-finished";
      stopReason: TurnStopReason;
      result?: ServerTurnResult;
    }
  | {
      kind: "approval-requested";
      requestId?: string;
    }
  | {
      kind: "questions-requested";
      requestId?: string;
    }
  | {
      kind: "closed";
    };

export type SessionLifecycleListener = (event: SessionLifecycleEvent) => void;

export type ServerTurnResult =
  | {
      kind: "completed";
      assistantText: string;
      toolExecutions: unknown[];
    }
  | {
      kind: "failed";
      error: string;
      providerError?: import("@spiritagent/provider").ProviderErrorDetail;
      toolExecutions: unknown[];
    };

export interface ServerSessionInfo {
  sessionId: string;
  workspaceRoot: string;
  hostKind: ServerClientKind;
  createdAt: string;
  title?: string;
  isBusy: boolean;
  approvalLevel: ApprovalLevel;
  agentMode: AgentMode;
  providerId?: string;
  model: string;
  queuedTurns: number;
  sessionKind: ServerSessionKind;
  subagentOrigin?: import("@spiritagent/agent-core").SubagentSessionOrigin;
  workLocation?: import("@spiritagent/api/work-location").WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  attachmentCount: number;
  restoredFromDisk: boolean;
}

/** The user message a turn belongs to, so the turn can be rewound to before it. */
export interface TurnRewindTarget {
  messageId: number;
  messageIndex: number;
  /** Timeline turns that precede the message. */
  timelineTurns: number;
}

interface QueuedUserTurn {
  text: string;
  clientTurnId?: string;
  rewind?: TurnRewindTarget;
  explicitImages: string[];
  explicitWorkspaceFiles: PendingWorkspaceFile[];
  activeSkills: ToolAgentActiveSkill[];
}

export interface WorkspaceCapabilityTrustRequestPayload {
  workspaceRoot: string;
  contentHash: string;
  hashChanged: boolean;
  hooks: Array<{ event: string; command: string; resolvedPath: string }>;
}

export type WorkspaceCapabilityTrustDecision = "allowOnce" | "deny" | "alwaysTrust";

interface PendingTrustRequest {
  sessionId: string;
  resolve: (decision: WorkspaceCapabilityTrustDecision) => void;
  timer: NodeJS.Timeout;
}

interface ServerSession {
  info: ServerSessionInfo;
  runtimeResult: ServerRuntimeResult;
  agentWriter?: {
    ownerSessionId: string;
    toolCallId: string;
    context: SessionTaskContext;
    blocked: boolean;
  };
  /** Incremented per turn; stale completions drop their broadcast. */
  turnGeneration: number;
  queue: QueuedUserTurn[];
  pump: NodeJS.Timeout;
  /** A turn/compaction is in flight (set by the initiator, cleared on finish). */
  turnActive: boolean;
  /** Caller-supplied turn id for the active foreground turn, echoed on `session.turnFinished`. */
  activeClientTurnId?: string;
  /** Ticks spent idle while turnActive — guards against result-less endings. */
  idleTicksWhileActive: number;
  polling: boolean;
  closing: boolean;
  operations: Promise<void>;
  /** Skills activated out-of-turn (slash); consumed by the next turn. */
  pendingActiveSkills: ToolAgentActiveSkill[];
  createParams: CreateSessionParams;
  /** Serializes rewind bookkeeping of tool-written file changes. */
  fileChanges: Promise<unknown>;
  /** Fingerprint of childSessions summaries; used to push archives when membership/status changes. */
  childSessionsFingerprint?: string;
  agentTurnWaiters?: Array<{
    resolve(result: { text: string; failed: boolean }): void;
    reject(error: unknown): void;
  }>;
}

interface NativeSubagentLink {
  parentSessionId: string;
  parentToolCallId: string;
  title: string;
}

export interface SessionManagerCallbacks {
  /** Broadcast a runtime event to every connected client. */
  broadcastRuntimeEvent: (
    sessionId: string,
    event: RuntimeEvent<JsonValue>,
    presentationSequence?: number,
  ) => void;
  broadcastSubagentEvents?: (
    sessionId: string,
    drains: Array<{
      sessionId: string;
      parentToolCallId: string;
      events: RuntimeEvent<JsonValue>[];
      pendingAux: unknown;
      archive?: unknown;
    }>,
  ) => void;
  /** Broadcast before the runtime starts so every client opens the same turn boundary. */
  broadcastUserTurnSubmitted?: (
    sessionId: string,
    turn: QueuedUserTurn,
    presentationSequence?: number,
  ) => void;
  /** Broadcast turn completion (terminal state of a submitUserTurn). */
  broadcastTurnFinished: (
    sessionId: string,
    stopReason: TurnStopReason,
    result?: ServerTurnResult,
    clientTurnId?: string,
  ) => void;
  /** Broadcast a fresh session projection (throttled by the caller). */
  broadcastSnapshot: (sessionId: string, snapshot: BridgeRuntimeSnapshot) => void;
  /** Route a workspace capability trust prompt to clients; first reply wins. */
  broadcastTrustRequest: (
    sessionId: string,
    requestId: string,
    request: WorkspaceCapabilityTrustRequestPayload,
  ) => void;
  /** Independent of RuntimeEvent — keeps tools/call in flight. */
  broadcastExtensionUiRequested?: (
    sessionId: string,
    request: {
      requestId: string;
      extensionId: string;
      viewId: string;
      params?: unknown;
    },
  ) => void;
  /** Tool-written file change (clients keep rewind bookkeeping). */
  broadcastFileChange: (sessionId: string, change: unknown) => void;
  /** A host client pushed a new desktop timeline snapshot. */
  broadcastDesktopTimelineUpdated?: (sessionId: string, revision: number) => void;
  /** LLM session title for the first user turn. */
  broadcastTitleUpdated?: (sessionId: string, title: string) => void;
  /** Shared persistent Daemon extension runtime; if omitted, SessionManager creates and owns one. */
  extensionRuntime?: DaemonExtensionRuntime;
  /** Shared persistent Daemon provider runtime; if omitted, SessionManager creates and owns one. */
  providerRuntime?: DaemonProviderRuntime;
  /** Shared capability-routed reverse Host RPC bridge; if omitted, SessionManager creates one. */
  extensionHostBridge?: ExtensionHostBridge;
  log?: (message: string) => void;
}

export interface CreateSessionParams {
  workspaceRoot: string;
  hostKind: ServerClientKind;
  sessionId?: string;
  requireExisting?: boolean;
  requireConfiguredModel?: boolean;
  title?: string;
  workLocation?: import("@spiritagent/api/work-location").WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  approvalLevel?: ApprovalLevel;
  modelRef?: ModelRef;
  effort?: EffortToken;
  agentMode?: AgentMode;
  sessionKind?: ServerSessionKind;
  /** Where the session came from; stored when the session is created. */
  origin?: StoredSessionOrigin;
  dreamScope?: HostDreamScope;
  dreamSourceSession?: HostDreamSourceSessionRef;
  /** Host UI Markdown / rendering hints (Desktop Mermaid). CLI omits. */
  hostUiPromptSection?: string;
  /** Host-contributed tool description hints (Desktop Mermaid on create_plan). CLI omits. */
  hostToolDescriptionHints?: HostToolDescriptionHint[];
  /** Optional `<basic_info>` host override (e.g. Desktop Web + page URL). */
  basicInfoHost?: {
    kind: "Desktop" | "CLI" | "Web" | "ACP Server";
    url?: string;
  };
}

function resolveBasicInfoHost(params: CreateSessionParams): {
  kind: "Desktop" | "CLI" | "Web" | "ACP Server";
  url?: string;
} {
  if (params.basicInfoHost) {
    const url = params.basicInfoHost.url?.trim();
    return {
      kind: params.basicInfoHost.kind,
      ...(url ? { url } : {}),
    };
  }
  switch (params.hostKind) {
    case "desktop":
      return { kind: "Desktop" };
    case "web":
      return { kind: "Web" };
    case "acp":
      return { kind: "ACP Server" };
    case "cli":
    default:
      return { kind: "CLI" };
  }
}

export interface AttachSessionParams {
  sessionId: string;
}

export interface AttachSessionResult {
  session: ServerSessionInfo;
  snapshot: BridgeRuntimeSnapshot;
}

export interface SubmitUserTurnParams {
  text: string;
  clientTurnId?: string;
  rewind?: TurnRewindTarget;
  explicitImages?: string[];
  explicitWorkspaceFiles?: PendingWorkspaceFile[];
  activeSkills?: ToolAgentActiveSkill[];
}

function readTimelineTurnsUpdate(update: {
  turnCount?: unknown;
  turns?: unknown;
}): TimelineTurnsUpdate {
  if (typeof update.turnCount !== "number" || !Array.isArray(update.turns)) {
    throw new Error("a timeline update needs a turn count and the changed turns");
  }
  return {
    turnCount: update.turnCount,
    turns: update.turns.map((entry: unknown) => {
      const { position, turn } = (entry ?? {}) as { position?: unknown; turn?: unknown };
      if (typeof position !== "number" || turn === undefined) {
        throw new Error("a changed timeline turn needs a position and the turn");
      }
      return { position, turn };
    }),
  };
}

export type SubmitUserTurnOutcome = { accepted: true } | { queued: true; position: number };

const TRUST_REQUEST_TIMEOUT_MS = 120_000;
const ABANDONED_DRAFT_AGE_MS = 24 * 60 * 60 * 1000;
const PUMP_INTERVAL_MS = 25;
/**
 * Idle ticks (×25ms) with an active turn but no pending work before the turn
 * is declared cancelled. Approval resolution flickers idle for one await
 * boundary — far below this grace window.
 */
const IDLE_GRACE_TICKS = 40;

/**
 * Owns live sessions. Each session has its own AgentRuntime and a 25ms pump
 * (the Desktop session-pump model): the pump drives `runtime.poll()` and
 * harvests terminal results, so turns survive transient idle windows inside
 * the turn machine (e.g. the await boundary in approval resolution).
 * Events reach clients in real time via `onEvent` push.
 *
 * Interaction routing: approvals / questions / workspace trust prompts are
 * broadcast to every connected client; the first reply wins. When the last
 * client disconnects, pending interactions are denied/skipped so runtimes
 * never park forever.
 */
export class SessionManager {
  private readonly sessions = new Map<string, ServerSession>();
  /** sessionId → attached clientIds (refcount). */
  private readonly attachments = new Map<string, Set<string>>();
  private noClientsRemaining = false;
  private readonly unattendedInputs = new Set<string>();
  private readonly pendingTrustRequests = new Map<string, PendingTrustRequest>();
  private readonly titleGenerationControllers = new Map<string, AbortController>();
  private readonly titleGenerationTasks = new Set<Promise<void>>();
  private readonly pendingExtensionUi = new Map<
    string,
    {
      sessionId: string;
      resolve: (result: McpUiOpenResult) => void;
    }
  >();
  private readonly spiritDataDir: string;
  private readonly store: SessionStore;
  private taskOwner: Promise<BackgroundTaskOwner> | undefined;
  /** Shared per-workspace MCP services (also serve host.mcp* management RPCs). */
  readonly mcpRegistry: WorkspaceMcpServiceCache;
  private readonly creatingBySessionId = new Map<string, Promise<ServerSessionInfo>>();
  private readonly agentTurnWaiters = new Map<
    string,
    Array<{
      resolve(result: { text: string; failed: boolean }): void;
      reject(error: unknown): void;
    }>
  >();
  private readonly nativeSubagentLinks = new Map<string, Map<string, NativeSubagentLink>>();
  /** Per-parent child session summaries keyed by inner subagent toolCallId (`<executeId>#cmN`). */
  private readonly nativeSubagentSummaries = new Map<
    string,
    Map<string, RuntimeSubagentSessionSummary>
  >();

  /** Shared persistent extension runtime (injected by Daemon or owned by this SessionManager). */
  readonly extensionRuntime: DaemonExtensionRuntime;
  /** Shared persistent provider runtime (injected by Daemon or owned by this SessionManager). */
  readonly providerRuntime: DaemonProviderRuntime;
  /** Capability-routed reverse Host RPC bridge (injected by Daemon or owned by this SessionManager). */
  readonly extensionHostBridge: ExtensionHostBridge;
  private readonly ownsExtensionRuntime: boolean;
  private readonly ownsProviderRuntime: boolean;
  private readonly ownsExtensionHostBridge: boolean;

  constructor(
    spiritDataDir: string,
    private readonly callbacks: SessionManagerCallbacks,
  ) {
    this.spiritDataDir = spiritDataDir;
    this.store = openSessionStore(spiritDataDir);
    this.ownsExtensionRuntime = !callbacks.extensionRuntime && !callbacks.providerRuntime;
    this.ownsProviderRuntime = !callbacks.providerRuntime;
    this.ownsExtensionHostBridge = !callbacks.extensionHostBridge;
    this.extensionRuntime =
      callbacks.extensionRuntime ??
      callbacks.providerRuntime?.extensionRuntime ??
      new DaemonExtensionRuntime({ spiritDataDir });
    this.providerRuntime =
      callbacks.providerRuntime ??
      new DaemonProviderRuntime({
        spiritDataDir,
        extensionRuntime: this.extensionRuntime,
        ...(callbacks.log ? { log: callbacks.log } : {}),
      });
    this.extensionHostBridge =
      callbacks.extensionHostBridge ?? new ExtensionHostBridge(callbacks.log);
    this.mcpRegistry = new WorkspaceMcpServiceCache(
      spiritDataDir,
      createExtensionMcpExtraConfigs({
        manager: this.extensionRuntime.manager,
        stateStore: this.extensionRuntime.stateStore,
        providerRuntime: this.providerRuntime,
      }),
      this.extensionMcpHub,
    );
  }

  /** Extension-hosted MCP servers running directly in Daemon's single HostExtensionManager. */
  readonly extensionMcpHub = new ExtensionMcpHub();
  private readonly mcpAccessGrantsBySession = new Map<string, McpAccessGrants>();
  private readonly sessionLifecycleListeners = new Map<string, Set<SessionLifecycleListener>>();
  private extensionsReadyPromise: Promise<void> | undefined;

  watchSessionLifecycle(sessionId: string, listener: SessionLifecycleListener): () => void {
    let listeners = this.sessionLifecycleListeners.get(sessionId);
    if (!listeners) {
      listeners = new Set();
      this.sessionLifecycleListeners.set(sessionId, listeners);
    }
    listeners.add(listener);
    return () => {
      const current = this.sessionLifecycleListeners.get(sessionId);
      if (!current) {
        return;
      }
      current.delete(listener);
      if (current.size === 0) {
        this.sessionLifecycleListeners.delete(sessionId);
      }
    };
  }

  private emitSessionLifecycle(sessionId: string, event: SessionLifecycleEvent): void {
    const listeners = this.sessionLifecycleListeners.get(sessionId);
    if (!listeners || listeners.size === 0) {
      return;
    }
    for (const listener of Array.from(listeners)) {
      try {
        listener(event);
      } catch (error) {
        this.callbacks.log?.(
          `session ${sessionId}: lifecycle listener error: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /** Seeds built-ins and registers extension-hosted MCP targets once; coalesces concurrent callers. */
  ensureExtensionsReady(): Promise<void> {
    if (!this.extensionsReadyPromise) {
      const pending = this.refreshHostedMcpServers();
      this.extensionsReadyPromise = pending;
      pending.catch(() => {
        if (this.extensionsReadyPromise === pending) {
          this.extensionsReadyPromise = undefined;
        }
      });
    }
    return this.extensionsReadyPromise;
  }

  /** Serves all enabled `extension`-transport MCP servers directly in Daemon with reverse-RPC host proxies. */
  async refreshHostedMcpServers(): Promise<void> {
    await this.extensionRuntime.ensureSeeded();
    const installed = await this.extensionRuntime.manager.list();
    const isProviderInstanceConfigured =
      await this.providerRuntime.buildProviderInstanceConfiguredPredicate(installed);
    const targets = collectHostedMcpServerTargets(installed, { isProviderInstanceConfigured });
    this.extensionMcpHub.setLocalTargets(targets, async (target) => {
      const server = await this.extensionRuntime.manager.createMcpServer({
        extensionId: target.extensionId,
        server: target.server,
        host: this.extensionHostBridge.createHostProxy(target.extensionId),
        providerInstances: this.providerRuntime.registry.createExtensionProviderAccessor(
          target.extensionId,
          () => this.providerRuntime.readExtensionConfigOrEmpty(),
        ),
        logger: console,
      });
      return {
        connect: (transport) => server.connect(transport),
        close: () => server.close(),
      };
    });
  }

  /**
   * Opens a session. With an ID this is idempotent: a live session is returned as is, a stored
   * one is restored, and concurrent opens of the same session share one runtime.
   */
  async createSession(params: CreateSessionParams): Promise<ServerSessionInfo> {
    const requestedId = params.sessionId?.trim();
    if (!requestedId) {
      return this.createSessionInner(params);
    }
    const inflight = this.creatingBySessionId.get(requestedId);
    if (inflight) {
      return inflight;
    }
    const promise = this.openSession(requestedId, params);
    this.creatingBySessionId.set(requestedId, promise);
    try {
      return await promise;
    } finally {
      this.creatingBySessionId.delete(requestedId);
    }
  }

  private async openSession(
    sessionId: string,
    params: CreateSessionParams,
  ): Promise<ServerSessionInfo> {
    const live = this.sessions.get(sessionId);
    if (live) {
      const moved = path.resolve(live.info.workspaceRoot) !== path.resolve(params.workspaceRoot);
      if (params.requireExisting && moved) {
        throw new Error("The stored session belongs to a different workspace.");
      }
      // A draft holds nothing bound to its workspace; opening it elsewhere starts it there.
      if (!moved || live.turnActive || live.runtimeResult.isInitialized()) {
        return this.projectInfo(live);
      }
      await this.destroySession(sessionId);
    }
    return this.createSessionInner(params, params.requireExisting === true);
  }

  private async createSessionInner(
    params: CreateSessionParams,
    requireExisting = false,
  ): Promise<ServerSessionInfo> {
    const sessionId = params.sessionId?.trim() || createSessionId();
    if (params.sessionKind !== "dream-collector") {
      await this.ensureExtensionsReady();
    }
    const runtimeResult = await createServerRuntime({
      workspaceRoot: params.workspaceRoot,
      spiritDataDir: this.spiritDataDir,
      sessionId,
      ...(params.title?.trim() ? { title: params.title.trim() } : {}),
      subagentSessionDelegate: {
        execute: (request: SubagentSessionExecutionRequest) =>
          this.delegateSubagentTurn(sessionId, request),
      },
      ...(requireExisting ? { requireExisting: true } : {}),
      ...(params.requireConfiguredModel ? { requireConfiguredModel: true } : {}),
      ...(params.origin ? { origin: params.origin } : {}),
      ...(params.workLocation ? { workLocation: params.workLocation } : {}),
      ...(params.worktreePath ? { worktreePath: params.worktreePath } : {}),
      ...(params.worktreeBranch ? { worktreeBranch: params.worktreeBranch } : {}),
      taskOwner: await (this.taskOwner ??= createBackgroundTaskOwner(this.spiritDataDir)),
      ...(params.modelRef ? { modelRef: params.modelRef } : {}),
      ...(params.effort !== undefined ? { effort: params.effort } : {}),
      ...(params.sessionKind === "dream-collector"
        ? {
            providerRuntime: this.providerRuntime,
          }
        : {
            mcpService: this.mcpRegistry.forWorkspace(params.workspaceRoot, {
              enableMcpApps: supportsMcpAppsForHostKind(params.hostKind),
            }),
            extensionRuntime: this.extensionRuntime,
            providerRuntime: this.providerRuntime,
            extensionHostBridge: this.extensionHostBridge,
          }),
      hostKind: params.hostKind,
      approvalLevel: params.approvalLevel ?? "default",
      agentMode: params.agentMode ?? "agent",
      ...(params.sessionKind ? { sessionKind: params.sessionKind } : {}),
      ...(params.dreamScope ? { dreamScope: params.dreamScope } : {}),
      ...(params.dreamSourceSession ? { dreamSourceSession: params.dreamSourceSession } : {}),
      ...(params.hostUiPromptSection ? { hostUiPromptSection: params.hostUiPromptSection } : {}),
      ...(params.hostToolDescriptionHints
        ? { hostToolDescriptionHints: params.hostToolDescriptionHints }
        : {}),
      basicInfoHost: resolveBasicInfoHost(params),
      onEvent: (event, sequence) => this.handleRuntimeEvent(sessionId, event, sequence),
      onFileChange: (change) => this.recordFileChange(sessionId, change),
      requestWorkspaceCapabilityTrust: (request) =>
        this.requestWorkspaceCapabilityTrust(sessionId, request),
      ...(this.callbacks.log ? { log: this.callbacks.log } : {}),
    });
    if (params.agentMode) await runtimeResult.setAgentMode(params.agentMode);
    this.attachDesktopMcpUiOpener(sessionId, runtimeResult, params.hostKind);
    this.attachMcpAccessGrants(sessionId, runtimeResult);

    const subagentOrigin = runtimeResult.origin?.subagentOrigin;
    const info: ServerSessionInfo = {
      sessionId,
      workspaceRoot: runtimeResult.workspaceRoot,
      hostKind: params.hostKind,
      createdAt: new Date().toISOString(),
      ...(runtimeResult.title ? { title: runtimeResult.title } : {}),
      isBusy: false,
      approvalLevel: params.approvalLevel ?? "default",
      agentMode: runtimeResult.agentModeSnapshot(),
      ...(runtimeResult.transportConfig.instanceId
        ? { providerId: runtimeResult.transportConfig.instanceId }
        : {}),
      model: runtimeResult.transportConfig.model,
      queuedTurns: 0,
      attachmentCount: 0,
      restoredFromDisk: runtimeResult.restoredFromDisk,
      workLocation: runtimeResult.workLocation,
      ...(runtimeResult.worktreePath ? { worktreePath: runtimeResult.worktreePath } : {}),
      ...(runtimeResult.worktreeBranch ? { worktreeBranch: runtimeResult.worktreeBranch } : {}),
      sessionKind: runtimeResult.sessionKind,
      ...(subagentOrigin ? { subagentOrigin } : {}),
    };
    const session: ServerSession = {
      info,
      runtimeResult,
      turnGeneration: 0,
      queue: [],
      pump: undefined as unknown as NodeJS.Timeout,
      turnActive: false,
      idleTicksWhileActive: 0,
      polling: false,
      closing: false,
      operations: Promise.resolve(),
      pendingActiveSkills: [],
      createParams: {
        ...params,
        workspaceRoot: runtimeResult.workspaceRoot,
        workLocation: runtimeResult.workLocation,
        ...(runtimeResult.worktreePath ? { worktreePath: runtimeResult.worktreePath } : {}),
        ...(runtimeResult.worktreeBranch ? { worktreeBranch: runtimeResult.worktreeBranch } : {}),
      },
      fileChanges: Promise.resolve(),
    };
    session.pump = setInterval(() => this.tickSession(session), PUMP_INTERVAL_MS);
    session.pump.unref();
    this.sessions.set(sessionId, session);
    return { ...info };
  }

  private waitForAgentTurn(sessionId: string): Promise<{ text: string; failed: boolean }> {
    return new Promise((resolve, reject) => {
      const waiters = this.agentTurnWaiters.get(sessionId) ?? [];
      waiters.push({ resolve, reject });
      this.agentTurnWaiters.set(sessionId, waiters);
    });
  }

  private settleAgentTurnWaiters(
    sessionId: string,
    result: { text: string; failed: boolean },
  ): void {
    const waiters = this.agentTurnWaiters.get(sessionId) ?? [];
    this.agentTurnWaiters.delete(sessionId);
    for (const waiter of waiters) waiter.resolve(result);
  }

  private failAgentTurnWaiters(sessionId: string, error: unknown): void {
    const waiters = this.agentTurnWaiters.get(sessionId) ?? [];
    this.agentTurnWaiters.delete(sessionId);
    for (const waiter of waiters) waiter.reject(error);
  }

  async delegateSubagentTurn(
    parentSessionId: string,
    request: SubagentSessionExecutionRequest,
  ): Promise<SessionTaskResult> {
    const parent = this.requireSession(parentSessionId);
    if (!request.sessionId && parent.info.sessionKind === "subagent") {
      throw new Error("Nested subagents are not supported.");
    }
    const extConfig = await this.providerRuntime.readExtensionConfigOrEmpty();
    let selectedModel: ModelRef | undefined;
    const activeModelFallback = extConfig.activeModel;
    if (request.model !== undefined) {
      const inspected = await this.providerRuntime.registry.inspectInstances(extConfig);
      const allowedSelectors = await listResolvedSubagentModelSelectors(
        inspected.map((inst) => ({
          id: inst.id,
          enabled: inst.enabled,
          status: inst.status,
          models: inst.models.map((m) => m.selection),
        })),
        this.providerRuntime.registry.archive,
      );
      const normalized = request.model.trim();
      if (!allowedSelectors.includes(normalized)) {
        throw new Error(`Invalid subagent model selector: ${request.model}`);
      }
      const sepIdx = normalized.indexOf("::");
      selectedModel = {
        providerId: normalized.slice(0, sepIdx),
        name: normalized.slice(sepIdx + 2),
      };
    }
    const inheritedModel = request.sessionId
      ? undefined
      : (selectedModel ?? parent.createParams.modelRef ?? activeModelFallback);
    const target = request.sessionId
      ? await this.resumeSession(request.sessionId, parent.info.workspaceRoot, parent.info.hostKind)
      : await this.createSession({
          workspaceRoot: parent.info.workspaceRoot,
          hostKind: parent.info.hostKind,
          sessionKind: "subagent",
          origin: {
            subagentOrigin: { parentSessionId, parentToolCallId: request.parentToolCallId },
          },
          ...(inheritedModel && !isEmptyModelRef(inheritedModel)
            ? { modelRef: inheritedModel }
            : {}),
          ...(!selectedModel && parent.createParams.effort !== undefined
            ? { effort: parent.createParams.effort }
            : {}),
          ...(parent.createParams.agentMode ? { agentMode: parent.createParams.agentMode } : {}),
          approvalLevel: parent.info.approvalLevel,
          ...(parent.createParams.hostUiPromptSection
            ? { hostUiPromptSection: parent.createParams.hostUiPromptSection }
            : {}),
          ...(parent.createParams.hostToolDescriptionHints
            ? { hostToolDescriptionHints: parent.createParams.hostToolDescriptionHints }
            : {}),
          ...(parent.createParams.basicInfoHost
            ? { basicInfoHost: parent.createParams.basicInfoHost }
            : {}),
        });
    const targetSession = this.requireSession(target.sessionId);
    const links = this.nativeSubagentLinks.get(target.sessionId) ?? new Map();
    const initialTitle =
      targetSession.info.title?.trim() || request.prompt.trim().slice(0, 72) || "SubAgent";
    links.set(`${parentSessionId}\n${request.parentToolCallId}`, {
      parentSessionId,
      parentToolCallId: request.parentToolCallId,
      title: initialTitle,
    });
    this.nativeSubagentLinks.set(target.sessionId, links);
    const parentSummaries = this.nativeSubagentSummaries.get(parentSessionId) ?? new Map();
    const startedAtUnixMs = Date.now();
    const summary: RuntimeSubagentSessionSummary = {
      sessionId: target.sessionId,
      parentToolCallId: request.parentToolCallId,
      title: initialTitle,
      status: request.worktree ? "bootstrapping" : "running",
      startedAtUnixMs,
      updatedAtUnixMs: startedAtUnixMs,
      ...(targetSession.info.worktreePath ? { worktreePath: targetSession.info.worktreePath } : {}),
      ...(targetSession.info.worktreeBranch
        ? { worktreeBranch: targetSession.info.worktreeBranch }
        : {}),
    };
    parentSummaries.set(request.parentToolCallId, summary);
    this.nativeSubagentSummaries.set(parentSessionId, parentSummaries);
    const broadcastParentSnapshot = (): void => {
      const liveParent = this.sessions.get(parentSessionId);
      if (liveParent && !liveParent.closing) {
        this.callbacks.broadcastSnapshot(parentSessionId, this.snapshotForSession(liveParent));
      }
    };
    broadcastParentSnapshot();
    const { runtime } = targetSession.runtimeResult;
    if (runtime.hasPendingApproval() || runtime.hasPendingQuestions()) {
      throw new Error("Answer the target session's pending approval or questionnaire first.");
    }
    if (targetSession.agentWriter) {
      throw new Error("The target session is already being prompted by another agent.");
    }
    const writer: NonNullable<ServerSession["agentWriter"]> = {
      ownerSessionId: parentSessionId,
      toolCallId: request.parentToolCallId,
      context: request.context,
      blocked: false,
    };
    targetSession.agentWriter = writer;
    const cancel = () => {
      const target = this.sessions.get(targetSession.info.sessionId);
      if (target && !target.closing)
        this.abort(target.info.sessionId, { preserveAgentWriter: true });
    };
    request.context.signal.addEventListener("abort", cancel, { once: true });
    let completion: Promise<{ text: string; failed: boolean }> | undefined;
    try {
      const transcript = resolveSessionTranscriptFilePath(this.spiritDataDir, target.sessionId);
      if (runtime.isBusy() || targetSession.turnActive) {
        this.abort(target.sessionId, { preserveAgentWriter: true });
        await targetSession.operations;
      }
      if (request.sessionId && selectedModel) {
        const storedModel = targetSession.createParams.modelRef;
        if (!storedModel || !modelRefsEqual(storedModel, selectedModel)) {
          await this.replaceConfig(target.sessionId, selectedModel);
        }
      }
      const effectiveModel = targetSession.createParams.modelRef ?? activeModelFallback;
      await this.serializeSession(targetSession, async () => {
        if (request.worktree) {
          await this.setSessionWorktree(target.sessionId, {
            task: request.prompt,
            signal: request.context.signal,
          });
        }
        summary.status = "running";
        summary.updatedAtUnixMs = Date.now();
        if (targetSession.info.worktreePath) {
          summary.worktreePath = targetSession.info.worktreePath;
        }
        if (targetSession.info.worktreeBranch) {
          summary.worktreeBranch = targetSession.info.worktreeBranch;
        }
        broadcastParentSnapshot();
        await request.context.update({
          sessionId: target.sessionId,
          sessionTranscript: transcript,
          ...(effectiveModel && !isEmptyModelRef(effectiveModel)
            ? { model: modelRefKey(effectiveModel) }
            : {}),
          ...(targetSession.info.worktreePath
            ? { worktreePath: targetSession.info.worktreePath }
            : {}),
          ...(targetSession.info.worktreeBranch
            ? { worktreeBranch: targetSession.info.worktreeBranch }
            : {}),
        });
        completion = this.waitForAgentTurn(target.sessionId);
        await this.startTurn(targetSession, {
          text: request.prompt,
          explicitImages: [],
          explicitWorkspaceFiles: [],
          activeSkills: [],
        });
      });
      const result = await completion!;
      const completedAtUnixMs = Date.now();
      summary.status = result.failed ? "failed" : "completed";
      summary.updatedAtUnixMs = completedAtUnixMs;
      summary.completedAtUnixMs = completedAtUnixMs;
      if (targetSession.info.title?.trim()) {
        summary.title = targetSession.info.title.trim();
      }
      if (result.failed) {
        summary.error = result.text;
        delete summary.finalOutput;
      } else {
        summary.finalOutput = result.text.slice(0, 16_384);
        delete summary.error;
      }
      broadcastParentSnapshot();
      await request.context.update({
        finalOutputPreview: result.text.slice(0, 16_384),
      });
      await request.context.writeOutput(`\n\nFinal response:\n${result.text}\n`);
      return {
        output: createToolExecutionTextOutput(
          prependSubagentWorktreeMeta(
            buildParentSubagentToolResultText(
              result.text,
              result.failed,
              target.sessionId,
              transcript,
            ),
            targetSession.info.worktreePath,
            targetSession.info.worktreeBranch,
          ),
        ),
        failed: result.failed,
      };
    } catch (error) {
      const failedAtUnixMs = Date.now();
      summary.status = "failed";
      summary.updatedAtUnixMs = failedAtUnixMs;
      summary.completedAtUnixMs = failedAtUnixMs;
      summary.error = error instanceof Error ? error.message : String(error);
      delete summary.finalOutput;
      broadcastParentSnapshot();
      if (targetSession.agentWriter === writer) {
        void completion?.catch(() => {});
        this.failAgentTurnWaiters(target.sessionId, error);
      }
      throw error;
    } finally {
      request.context.signal.removeEventListener("abort", cancel);
      if (targetSession.agentWriter === writer) delete targetSession.agentWriter;
    }
  }

  async setSessionWorktree(
    sessionId: string,
    options: { task?: string; signal?: AbortSignal } = {},
  ): Promise<ServerSessionInfo> {
    const session = this.requireSession(sessionId);
    if (session.info.workLocation === "worktree" && session.info.worktreePath) {
      return session.info;
    }
    if (session.runtimeResult.runtime.isBusy() || session.turnActive) {
      throw new Error("The target session is busy; wait for the current turn to finish.");
    }
    const bootstrap = createSubagentWorkspaceBootstrap({
      parentWorkspaceRoot: session.info.workspaceRoot,
      generateWorktreeNames: ({ task, baseBranch, repoRoot, signal }) =>
        generateWorktreeNamesWithProvider(this.providerRuntime, {
          task,
          baseBranch,
          repoRoot,
          ...(session.createParams.modelRef
            ? { fallbackModelRef: session.createParams.modelRef }
            : {}),
          ...(signal ? { signal } : {}),
        }),
      buildScopedRuntime: async () => ({ toolExecutor: session.runtimeResult.toolExecutor }),
    });
    const boot = await bootstrap({
      subagentSessionId: sessionId,
      task: options.task?.trim() || session.info.title?.trim() || "Continue session",
      worktree: true,
      parentWorkspaceRoot: session.info.workspaceRoot,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    if ("error" in boot) throw new Error(boot.error);
    if (!boot.worktreePath || !boot.branchName) {
      await boot.rollback?.();
      throw new Error("The subagent worktree identity is incomplete.");
    }
    const previousRoot = session.info.workspaceRoot;
    let switched = false;
    try {
      const fresh = await this.reconfigureSessionWorkspace(session, boot.workspaceRoot);
      switched = true;
      session.runtimeResult = fresh;
      session.info.workspaceRoot = boot.workspaceRoot;
      session.info.workLocation = "worktree";
      session.info.worktreePath = boot.worktreePath;
      session.info.worktreeBranch = boot.branchName;
      session.createParams.workspaceRoot = boot.workspaceRoot;
      session.createParams.workLocation = "worktree";
      session.createParams.worktreePath = boot.worktreePath;
      session.createParams.worktreeBranch = boot.branchName;
      fresh.workLocation = "worktree";
      fresh.worktreePath = boot.worktreePath;
      fresh.worktreeBranch = boot.branchName;
      await fresh.persist();
      boot.markStarted?.();
    } catch (error) {
      const cleanup: Promise<unknown>[] = [Promise.resolve(boot.rollback?.())];
      if (switched) {
        cleanup.push(
          this.reconfigureSessionWorkspace(session, previousRoot).then((restored) => {
            session.runtimeResult = restored;
            session.info.workspaceRoot = previousRoot;
            session.info.workLocation = "local";
            delete session.info.worktreePath;
            delete session.info.worktreeBranch;
            session.createParams.workspaceRoot = previousRoot;
            session.createParams.workLocation = "local";
            delete session.createParams.worktreePath;
            delete session.createParams.worktreeBranch;
          }),
        );
      }
      const results = await Promise.allSettled(cleanup);
      const failures = results.flatMap((entry) =>
        entry.status === "rejected" ? [entry.reason] : [],
      );
      if (failures.length) throw new AggregateError([error, ...failures]);
      throw error;
    }
    this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
    return session.info;
  }

  private reconfigureSessionWorkspace(
    session: ServerSession,
    workspaceRoot: string,
  ): Promise<ServerRuntimeResult> {
    const current = session.runtimeResult;
    return current.reconfigure({
      workspaceRoot,
      spiritDataDir: this.spiritDataDir,
      sessionId: current.sessionId,
      agentMode: current.agentModeSnapshot(),
      ...(session.createParams.modelRef ? { modelRef: session.createParams.modelRef } : {}),
      ...(session.createParams.effort !== undefined ? { effort: session.createParams.effort } : {}),
      mcpService: this.mcpRegistry.forWorkspace(workspaceRoot, {
        enableMcpApps: supportsMcpAppsForHostKind(session.createParams.hostKind),
      }),
      hostKind: session.createParams.hostKind,
      approvalLevel: session.info.approvalLevel,
      ...(session.createParams.hostUiPromptSection
        ? { hostUiPromptSection: session.createParams.hostUiPromptSection }
        : {}),
      ...(session.createParams.hostToolDescriptionHints
        ? { hostToolDescriptionHints: session.createParams.hostToolDescriptionHints }
        : {}),
      basicInfoHost: resolveBasicInfoHost(session.createParams),
      onEvent: (event, sequence) =>
        this.handleRuntimeEvent(session.info.sessionId, event, sequence),
      onFileChange: (change) => this.recordFileChange(session.info.sessionId, change),
      requestWorkspaceCapabilityTrust: (request) =>
        this.requestWorkspaceCapabilityTrust(session.info.sessionId, request),
      ...(this.callbacks.log ? { log: this.callbacks.log } : {}),
    });
  }

  async resumeSession(
    sessionId: string,
    workspaceRoot: string,
    hostKind: ServerClientKind = "desktop",
  ): Promise<ServerSessionInfo> {
    const trimmed = sessionId.trim();
    if (!trimmed) throw new Error("missing sessionId");
    const live = this.sessions.get(trimmed);
    if (live) {
      return this.projectInfo(live);
    }
    const saved = this.store.getSession(trimmed);
    return this.createSessionInner(
      {
        workspaceRoot: saved?.workspaceRoot ?? workspaceRoot,
        hostKind,
        sessionId: trimmed,
        ...(saved?.modelRef ? { modelRef: saved.modelRef } : {}),
      },
      true,
    );
  }

  attachSession(clientId: string, params: AttachSessionParams): AttachSessionResult {
    const sessionId = params.sessionId.trim();
    const session = this.requireSession(sessionId);
    let clients = this.attachments.get(sessionId);
    if (!clients) {
      clients = new Set();
      this.attachments.set(sessionId, clients);
    }
    clients.add(clientId);
    this.noClientsRemaining = false;
    return {
      session: this.projectInfo(session),
      snapshot: this.snapshotForSession(session),
    };
  }

  async detachSession(
    clientId: string,
    sessionId: string,
    options: { closeIfUnattached?: boolean } = {},
  ): Promise<{ closed: boolean }> {
    const clients = this.attachments.get(sessionId);
    const wasAttached = Boolean(clients?.has(clientId));
    if (wasAttached && clients) {
      clients.delete(clientId);
      if (clients.size > 0) {
        return { closed: false };
      }
      this.attachments.delete(sessionId);
    } else if (clients && clients.size > 0) {
      return { closed: false };
    }
    if (options.closeIfUnattached === true) {
      const live = this.sessions.get(sessionId);
      if (live && !live.closing) {
        // An unattached caller cleaning up after a failed attach must never destroy
        // an already-live session that is actively running a turn or background tasks.
        if (
          !wasAttached &&
          (live.turnActive ||
            live.runtimeResult.runtime.isBusy() ||
            this.hasActiveBackgroundTasks(sessionId))
        ) {
          return { closed: false };
        }
        await live.runtimeResult.runSessionEnd("close").catch(() => {});
        await this.destroySession(sessionId);
        return { closed: true };
      }
    }
    return { closed: false };
  }

  hasActiveBackgroundTasks(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return false;
    }
    return session.runtimeResult.runtime
      .backgroundTaskRecords()
      .some((task) => !isBackgroundTaskTerminal(task.status));
  }

  listSessions(options: { includeSubagents?: boolean } = {}): ServerSessionInfo[] {
    return [...this.sessions.values()]
      .filter(
        (session) => options.includeSubagents === true || session.info.sessionKind !== "subagent",
      )
      .map((session) => this.projectInfo(session));
  }

  getSession(sessionId: string): ServerSessionInfo | undefined {
    const session = this.sessions.get(sessionId);
    return session ? this.projectInfo(session) : undefined;
  }

  snapshot(sessionId: string): BridgeRuntimeSnapshot {
    const session = this.requireSession(sessionId);
    return this.snapshotForSession(session);
  }

  private snapshotForSession(session: ServerSession): BridgeRuntimeSnapshot {
    let snapshot = buildServerSnapshot(
      session.runtimeResult,
      this.nativeSubagentSummariesForParent(session.info.sessionId),
    );
    const delegated = [...this.sessions.values()].filter(
      (target) => target.agentWriter?.ownerSessionId === session.info.sessionId,
    );
    if (!snapshot.currentPendingApproval) {
      for (const target of delegated) {
        const approval = target.runtimeResult.runtime.currentPendingApproval();
        if (!approval) continue;
        snapshot = {
          ...snapshot,
          hasPendingApproval: true,
          currentPendingApproval: {
            ...approval,
            subagentSessionId: target.info.sessionId,
            subagentTitle: target.info.title ?? "SubAgent",
          },
        };
        break;
      }
    }
    if (!snapshot.currentPendingQuestions) {
      const questions = delegated
        .map((target) => target.runtimeResult.runtime.currentPendingQuestions())
        .find((pending) => pending !== undefined);
      if (questions)
        snapshot = { ...snapshot, hasPendingQuestions: true, currentPendingQuestions: questions };
    }
    // approval-resolved mid-broadcast clears pending approval before the resumed
    // tool/LLM round marks runtime busy again; keep clients on the busy edge
    // for the whole turn while session.turnActive is set.
    if (session.turnActive && !snapshot.isBusy) {
      return { ...snapshot, isBusy: true };
    }
    return snapshot;
  }

  private syncDelegatedInputState(session: ServerSession): void {
    const writer = session.agentWriter;
    if (!writer) return;
    const blocked =
      session.runtimeResult.runtime.hasPendingApproval() ||
      session.runtimeResult.runtime.hasPendingQuestions();
    if (writer.blocked === blocked) return;
    writer.blocked = blocked;
    const summary = this.nativeSubagentSummaries.get(writer.ownerSessionId)?.get(writer.toolCallId);
    if (summary) {
      summary.status = blocked ? "blocked" : "running";
      summary.updatedAtUnixMs = Date.now();
    }
    void writer.context.update({}, blocked ? "blocked" : "running").catch((error: unknown) => {
      this.callbacks.log?.(
        `session ${session.info.sessionId}: delegated input state failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
    const parent = this.sessions.get(writer.ownerSessionId);
    if (parent && !parent.closing) {
      this.callbacks.broadcastSnapshot(parent.info.sessionId, this.snapshotForSession(parent));
    }
  }

  private projectInfo(session: ServerSession): ServerSessionInfo {
    return {
      ...session.info,
      isBusy: session.turnActive || session.runtimeResult.runtime.isBusy(),
      agentMode: session.runtimeResult.agentModeSnapshot(),
      queuedTurns: session.queue.length,
      attachmentCount: this.attachments.get(session.info.sessionId)?.size ?? 0,
    };
  }

  private requireSession(sessionId: string): ServerSession {
    const session = this.sessions.get(sessionId);
    if (!session || session.closing) {
      throw new Error(`session not found: ${sessionId}`);
    }
    return session;
  }

  private handleRuntimeEvent(
    sessionId: string,
    event: RuntimeEvent<JsonValue>,
    presentationSequence?: number,
  ): void {
    if (event.kind === "background-task-error") {
      this.callbacks.log?.(`session ${sessionId}: ${event.error}`);
    }
    this.callbacks.broadcastRuntimeEvent(sessionId, event, presentationSequence);
    const session = this.sessions.get(sessionId);
    if (
      session &&
      (event.kind === "approval-requested" ||
        event.kind === "approval-resolved" ||
        event.kind === "questions-requested")
    ) {
      this.syncDelegatedInputState(session);
    }
    // Approval/question lifecycle changes are exactly when clients need a
    // fresh projection (to open or close the interactive UI).
    if (
      event.kind === "approval-requested" ||
      event.kind === "approval-resolved" ||
      event.kind === "questions-requested"
    ) {
      const session = this.sessions.get(sessionId);
      if (session) {
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
      }
    }
    if (event.kind === "approval-requested") {
      this.emitSessionLifecycle(sessionId, {
        kind: "approval-requested",
        ...(event.approval.requestId ? { requestId: event.approval.requestId } : {}),
      });
    } else if (event.kind === "questions-requested") {
      this.emitSessionLifecycle(sessionId, {
        kind: "questions-requested",
        ...(event.questions.requestId ? { requestId: event.questions.requestId } : {}),
      });
    }
  }

  // ------------------------------------------------------------------ pump

  private serializeSession<T>(
    session: ServerSession,
    action: () => Promise<T>,
    allowClosing = false,
  ): Promise<T> {
    const guarded = async () => {
      if (session.closing && !allowClosing) throw new Error("Session is closing.");
      return action();
    };
    const run = session.operations.then(guarded, guarded);
    session.operations = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private tickSession(session: ServerSession): void {
    if (this.noClientsRemaining) this.denyUnattendedInputs(session);
    if (session.polling || session.closing) {
      return;
    }
    session.polling = true;
    void this.serializeSession(
      session,
      async () => {
        if (this.sessions.get(session.info.sessionId) !== session || session.closing) return;
        const { runtime } = session.runtimeResult;
        await session.runtimeResult.toolExecutor.refreshCaches();
        await runtime.poll({ allowBackgroundWakeup: false });
        this.syncDelegatedInputState(session);
        const childSessions = runtime.childSessions();
        const childSessionsFingerprint = childSessions
          .map((entry) => `${entry.sessionId}:${entry.status}:${entry.parentToolCallId}`)
          .join("|");
        const childSessionsChanged = session.childSessionsFingerprint !== childSessionsFingerprint;
        if (childSessionsChanged) {
          session.childSessionsFingerprint = childSessionsFingerprint;
        }

        const childDrains = runtime.drainActiveChildSessionEvents().map((drain) => ({
          ...drain,
          pendingAux: runtime.childSessionPendingAuxState(drain.sessionId),
          archive: runtime.childSessionArchive(drain.sessionId),
        }));
        const hasLiveChildPayload = childDrains.some(
          (drain) => drain.events.length > 0 || drain.pendingAux !== undefined,
        );
        // Membership/status changes (incl. first create + mid-turn complete) must push
        // archives even when the child produced no events this tick — Desktop remote
        // runtime otherwise keeps empty childSessionArchives until turnFinished.
        if (hasLiveChildPayload || childSessionsChanged) {
          const drains = hasLiveChildPayload
            ? childDrains
            : runtime.childSessionArchives().map((archive) => ({
                sessionId: archive.summary.sessionId,
                parentToolCallId: archive.summary.parentToolCallId,
                events: [] as RuntimeEvent<JsonValue>[],
                pendingAux: runtime.childSessionPendingAuxState(archive.summary.sessionId),
                archive,
              }));
          this.callbacks.broadcastSubagentEvents?.(session.info.sessionId, drains);
        }
        const childInputChanged = childDrains.some((drain) =>
          drain.events.some(
            (event) =>
              event.kind === "approval-requested" ||
              event.kind === "approval-resolved" ||
              event.kind === "questions-requested",
          ),
        );
        if (childSessionsChanged || childInputChanged) {
          this.callbacks.broadcastSnapshot(
            session.info.sessionId,
            this.snapshotForSession(session),
          );
        }
        // The bridge had clients drive this on a timer; the daemon pump owns it now.
        runtime.handleStreamStallTimeout();
        const drainedEvents = runtime.drainEvents();
        this.broadcastNativeSubagentEvents(session, drainedEvents);

        const turnResult = runtime.takeCompletedTurnResult();
        if (turnResult && session.turnActive) {
          if (turnResult.kind !== "completed" && turnResult.kind !== "failed") {
            return;
          }
          await this.finishTurn(
            session,
            session.turnGeneration,
            turnResult.kind === "failed" ? "failed" : "completed",
            turnResult.kind === "failed"
              ? (() => {
                  const providerId =
                    turnResult.providerError?.providerId ?? session.runtimeResult.providerId;
                  const providerError =
                    turnResult.providerError || providerId
                      ? {
                          ...turnResult.providerError,
                          ...(providerId ? { providerId } : {}),
                        }
                      : undefined;
                  return {
                    kind: "failed" as const,
                    error: turnResult.error,
                    ...(providerError ? { providerError } : {}),
                    toolExecutions: turnResult.toolExecutions,
                  };
                })()
              : {
                  kind: "completed",
                  assistantText: turnResult.assistantText,
                  toolExecutions: turnResult.toolExecutions,
                },
          );
          return;
        }
        const compactionResult = runtime.takeCompletedManualHistoryCompactionResult();
        if (compactionResult && session.turnActive) {
          await this.finishTurn(session, session.turnGeneration, "completed");
          return;
        }

        if (session.turnActive) {
          const idle =
            !runtime.isBusy() && !runtime.hasPendingApproval() && !runtime.hasPendingQuestions();
          session.idleTicksWhileActive = idle ? session.idleTicksWhileActive + 1 : 0;
          if (session.idleTicksWhileActive >= IDLE_GRACE_TICKS) {
            // The turn machine went idle without producing a result (should not
            // happen outside abort); release the session instead of hanging.
            await this.finishTurn(session, session.turnGeneration, "cancelled");
            return;
          }
        } else {
          session.idleTicksWhileActive = 0;
        }

        await this.drainQueue(session);
        if (
          !session.turnActive &&
          !runtime.isBusy() &&
          !runtime.hasPendingApproval() &&
          !runtime.hasPendingQuestions() &&
          runtime.hasPendingBackgroundTaskNotifications()
        ) {
          session.turnActive = true;
          session.turnGeneration += 1;
          session.info.isBusy = true;
          try {
            if (!(await runtime.resumeBackgroundTaskNotifications())) {
              session.turnActive = false;
              session.info.isBusy = false;
            }
          } catch (error) {
            session.turnActive = false;
            session.info.isBusy = false;
            throw error;
          }
          this.callbacks.broadcastSnapshot(
            session.info.sessionId,
            this.snapshotForSession(session),
          );
        }
      },
      true,
    )
      .catch((err) => {
        this.callbacks.log?.(
          `session ${session.info.sessionId} pump error: ${err instanceof Error ? err.message : String(err)}`,
        );
      })
      .finally(() => {
        session.polling = false;
      });
  }

  // ---------------------------------------------------------------- turns

  async submitUserTurn(
    sessionId: string,
    params: SubmitUserTurnParams,
  ): Promise<SubmitUserTurnOutcome> {
    const session = this.requireSession(sessionId);
    return this.serializeSession(session, () => this.submitUserTurnNow(session, params));
  }

  async startImplementing(
    sessionId: string,
    options: { clientTurnId?: string; rewind?: TurnRewindTarget } = {},
  ): Promise<SubmitUserTurnOutcome> {
    const session = this.requireSession(sessionId);
    const assertReady = () => {
      const { runtime } = session.runtimeResult;
      if (
        runtime.isBusy() ||
        session.turnActive ||
        runtime.hasPendingApproval() ||
        runtime.hasPendingQuestions()
      )
        throw new Error(
          "Finish the current turn and answer pending requests before starting implementation.",
        );
    };
    assertReady();
    return this.serializeSession(session, async () => {
      assertReady();
      const planPath = session.runtimeResult.activePlanPathSnapshot();
      session.runtimeResult.setActivePlanPath(planPath);
      await session.runtimeResult.setAgentMode("agent");
      session.createParams.agentMode = "agent";
      await session.runtimeResult.persist();
      return this.submitUserTurnNow(session, {
        text: buildStartImplementingPrompt(planPath),
        ...options,
      });
    });
  }

  private async submitUserTurnNow(
    session: ServerSession,
    params: SubmitUserTurnParams,
  ): Promise<SubmitUserTurnOutcome> {
    const { runtime } = session.runtimeResult;
    const text = params.text.trim();
    const imageCount = params.explicitImages?.length ?? 0;
    const fileCount = params.explicitWorkspaceFiles?.length ?? 0;
    const pendingImageCount = runtime.pendingImagePaths().length;
    const hasPayload = Boolean(text) || imageCount > 0 || fileCount > 0 || pendingImageCount > 0;
    if (!hasPayload) {
      throw new Error("empty user turn");
    }

    const turn: QueuedUserTurn = {
      text: params.text,
      ...(params.clientTurnId?.trim() ? { clientTurnId: params.clientTurnId.trim() } : {}),
      ...(params.rewind ? { rewind: params.rewind } : {}),
      explicitImages: params.explicitImages ?? [],
      explicitWorkspaceFiles: params.explicitWorkspaceFiles ?? [],
      activeSkills: params.activeSkills ?? [],
    };

    if (runtime.isBusy() || session.turnActive) {
      // Busy sessions queue; the queue drains when the current turn lands.
      session.queue.push(turn);
      return { queued: true, position: session.queue.length };
    }
    if (runtime.hasPendingApproval() || runtime.hasPendingQuestions()) {
      throw new Error("session has a pending approval or questionnaire; answer it first");
    }

    await this.startTurn(session, turn);
    return { accepted: true };
  }

  private async startTurn(session: ServerSession, turn: QueuedUserTurn): Promise<void> {
    if (session.runtimeResult.unconfiguredError) {
      throw session.runtimeResult.unconfiguredError;
    }
    const unconfiguredReason = session.runtimeResult.unconfiguredReason;
    if (unconfiguredReason) {
      throw new Error(unconfiguredReason);
    }
    const { runtime } = session.runtimeResult;
    await session.runtimeResult.toolExecutor.refreshCaches();
    // Skills activated out-of-turn (slash) merge with per-turn activations.
    const pending = session.pendingActiveSkills ?? [];
    const merged = [...pending, ...(turn.activeSkills ?? [])];
    const seen = new Set<string>();
    const activeSkills = merged.filter((skill) => {
      if (seen.has(skill.id)) {
        return false;
      }
      seen.add(skill.id);
      return true;
    });
    session.pendingActiveSkills = [];
    const daemonTitled = await this.recordTurnStart(session, turn);

    const presentationSequence = session.runtimeResult.presentation.append({
      kind: "user",
      text: turn.text,
      explicitWorkspaceFiles: turn.explicitWorkspaceFiles,
      ...(turn.clientTurnId ? { clientTurnId: turn.clientTurnId } : {}),
    });
    this.callbacks.broadcastUserTurnSubmitted?.(session.info.sessionId, turn, presentationSequence);
    await this.startForegroundAction(
      session,
      () =>
        runtime.startUserTurnStreaming(
          turn.text,
          turn.explicitImages,
          turn.explicitWorkspaceFiles,
          activeSkills,
        ),
      turn.clientTurnId,
    );
    if (daemonTitled) {
      this.scheduleSessionTitleGenerationIfNeeded(session, turn.text);
    }
    // Push the busy edge immediately so clients see the turn start.
    this.callbacks.broadcastSnapshot(session.info.sessionId, this.snapshotForSession(session));
  }

  /**
   * Bookkeeping at the boundary before a user turn changes the session: list ordering, a
   * seed title, and the rewind checkpoint of the turn's message.
   */
  private async recordTurnStart(session: ServerSession, turn: QueuedUserTurn): Promise<boolean> {
    const sessionId = session.info.sessionId;
    // The checkpoint points at the stored history head, so the head must be current. A session
    // with a submitted turn is no longer a draft: it is listed from here on.
    await session.runtimeResult.persist({ initialized: true });
    // The daemon names sessions a person started. A title the session was created with, or one
    // the user chose, is kept.
    const titleSource = this.store.getSession(sessionId)?.titleSource;
    const daemonTitled =
      session.info.sessionKind === "default" &&
      (!session.runtimeResult.title || titleSource === "seed" || titleSource === "llm");
    if (daemonTitled && !session.runtimeResult.title) {
      const title = deriveSessionTitleFallbackSeed(turn.text);
      if (title) {
        session.info.title = title;
        session.runtimeResult.title = title;
        this.store.updateSession(sessionId, { title, titleSource: "seed" });
        this.callbacks.broadcastTitleUpdated?.(sessionId, title);
      }
    }
    const gitBranch = await readCurrentGitBranch(session.info.workspaceRoot).catch(() => undefined);
    this.store.updateSession(sessionId, {
      updatedAtUnixMs: Date.now(),
      gitBranch: gitBranch ?? null,
    });
    if (turn.rewind) {
      this.store.saveRewindCheckpoint(sessionId, {
        point: this.store.captureRewindPoint(sessionId),
        ...turn.rewind,
      });
    }
    return daemonTitled;
  }

  /** Stores a tool-written file change for rewind, then tells clients about it. */
  private recordFileChange(sessionId: string, change: unknown): void {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    session.fileChanges = session.fileChanges
      .then(() => this.store.recordFileChange(sessionId, change as HostRecordedFileChange))
      .then(
        (stored) => this.callbacks.broadcastFileChange(sessionId, stored),
        (error: unknown) => {
          this.callbacks.log?.(
            `session ${sessionId}: file change was not recorded for rewind: ${error instanceof Error ? error.message : String(error)}`,
          );
          this.callbacks.broadcastFileChange(sessionId, change);
        },
      );
  }

  /**
   * Rewinds a session to the state before one of its user messages: files changed since are
   * restored, then history, subagents, timeline, and todos return to the checkpoint.
   */
  async rewind(sessionId: string, messageId: number): Promise<SessionRewindResult> {
    const session = this.requireSession(sessionId);
    return this.serializeSession(session, async () => {
      const { runtime } = session.runtimeResult;
      if (runtime.isBusy() || session.turnActive) {
        throw new Error("session is busy; cannot rewind while a turn is active");
      }
      const checkpoint = this.store
        .listRewindCheckpoints(sessionId)
        .find((candidate) => candidate.messageId === messageId);
      if (!checkpoint) {
        throw new DomainError(
          "rewind_checkpoint_missing",
          "This message has no rewind checkpoint.",
        );
      }
      await session.fileChanges;
      await runtime.settlePendingTaskNotifications();
      const files = await restoreHostFileChanges(
        await this.store.listFileChangesAfter(sessionId, checkpoint.sequence),
      );
      const restored = await this.store.rewindToCheckpoint(sessionId, checkpoint.id);
      runtime.replaceFromArchive(restored.archive);
      session.runtimeResult.presentation.clear();
      session.runtimeResult.setActivePlanPath(
        extractActivePlanPathFromLlmHistory(runtime.history()),
      );
      await session.runtimeResult.restoreTaskNotifications();
      await session.runtimeResult.persist({ initialized: true });
      this.callbacks.broadcastDesktopTimelineUpdated?.(sessionId, restored.timeline.revision);
      this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
      return {
        archive: restored.archive,
        desktopMessageTimeline: restored.timeline.turns,
        desktopMessageTimelineRevision: restored.timeline.revision,
        projectedMessages: projectConversationMessagesFromSession({
          timeline: restored.timeline.turns,
          llmHistory: restored.archive.llmHistory,
          taskNotifications: restored.archive.backgroundTaskNotifications,
        }),
        todos: restored.todos,
        rewindableMessageIds: restored.checkpoints.map((entry) => entry.messageId),
        restored: files.restored,
        skipped: files.skipped,
        warnings: files.warnings,
      };
    });
  }

  private scheduleSessionTitleGenerationIfNeeded(session: ServerSession, userText: string): void {
    const history = session.runtimeResult.runtime.history();
    if (!isFirstUserTurnInHistory(history)) {
      return;
    }

    const { imagePaths, videoPaths } = mediaPathsFromLatestUserMessage(history);
    const fallbackSeedTitle = deriveSessionTitleFallbackSeed(userText);
    const sessionId = session.info.sessionId;
    this.titleGenerationControllers.get(sessionId)?.abort();
    const controller = new AbortController();
    this.titleGenerationControllers.set(sessionId, controller);

    const generateTitle = async (): Promise<{ title: string; modelName: string } | undefined> => {
      if (controller.signal.aborted) {
        return undefined;
      }
      const extConfig = await this.providerRuntime.readExtensionConfigOrEmpty();
      if (controller.signal.aborted) {
        return undefined;
      }
      if (extConfig.providers.length === 0) {
        return { title: fallbackSeedTitle, modelName: "" };
      }
      const inspected = await this.providerRuntime.registry.inspectInstances(extConfig, "en-US");
      if (controller.signal.aborted) {
        return undefined;
      }
      const resolveProfile = (ref: ModelRef) =>
        inspected
          .find((item) => item.id === ref.providerId)
          ?.models.find((entry) => entry.name === ref.name)?.profile;
      const targetRef = resolveSessionTitleModelRef(extConfig, {
        needsImage: imagePaths.length > 0,
        needsVideo: videoPaths.length > 0,
        resolveProfile,
      });
      if (!targetRef || isEmptyModelRef(targetRef)) {
        return { title: fallbackSeedTitle, modelName: "" };
      }
      const instance = inspected.find((item) => item.id === targetRef.providerId);
      const defaultDisplayName = instance?.contribution?.defaultDisplayName ?? targetRef.providerId;
      const targetCapabilities = resolveProfile(targetRef)?.capabilities ?? [];
      const includedImagePaths = targetCapabilities.includes("image") ? imagePaths : [];
      const includedVideoPaths = targetCapabilities.includes("video") ? videoPaths : [];
      const hasMedia = includedImagePaths.length > 0 || includedVideoPaths.length > 0;
      const releases: Array<() => void> = [];
      const toAssetId = (filePath: string): string => {
        const trimmed = filePath.trim();
        if (!trimmed || parseManagedGeneratedAssetReference(trimmed) || !path.isAbsolute(trimmed)) {
          return trimmed;
        }
        const handle = this.providerRuntime.assets.allowRequestAsset({ filePath: trimmed });
        releases.push(handle.release);
        return handle.id;
      };
      try {
        const userParts: ProviderUserContentPart[] = [
          { type: "text", text: buildSessionTitlePrompt(userText, { hasMedia }) },
          ...includedImagePaths.map((imgPath): ProviderUserContentPart => ({
            type: "image",
            asset: { id: toAssetId(imgPath) },
          })),
          ...includedVideoPaths.map((vidPath): ProviderUserContentPart => ({
            type: "video",
            asset: { id: toAssetId(vidPath) },
          })),
        ];
        const generated = await this.providerRuntime.registry.generateJsonSchema(extConfig, {
          instanceId: targetRef.providerId,
          modelName: targetRef.name,
          purpose: "utility",
          system: [buildSpiritCoreHostPrompt(targetRef.name, defaultDisplayName)],
          messages: [{ role: "user", content: userParts }],
          schemaName: "session_title",
          schema: SESSION_TITLE_JSON_SCHEMA,
          knobsOverride: {},
          signal: controller.signal,
        });
        if (controller.signal.aborted) {
          return undefined;
        }
        const rawTitle =
          isJsonObject(generated.value) && typeof generated.value["title"] === "string"
            ? generated.value["title"]
            : "";
        return {
          title: normalizeGeneratedSessionTitle(rawTitle, fallbackSeedTitle),
          modelName: targetRef.name,
        };
      } finally {
        for (const release of releases) {
          release();
        }
      }
    };

    const task = generateTitle()
      .then((result) => {
        if (!result || controller.signal.aborted) {
          return;
        }
        const live = this.sessions.get(sessionId);
        if (!live) {
          return;
        }
        // A name the user chose in the meantime wins over the generated one.
        if (this.store.getSession(sessionId)?.titleSource === "manual") {
          return;
        }
        live.info.title = result.title;
        live.runtimeResult.title = result.title;
        this.store.updateSession(sessionId, { title: result.title, titleSource: "llm" });
        this.callbacks.broadcastTitleUpdated?.(sessionId, result.title);
      })
      .catch((error) => {
        if (controller.signal.aborted) {
          return;
        }
        console.warn(
          "[session-title] generation failed:",
          error instanceof Error ? error.message : String(error),
        );
      })
      .finally(() => {
        if (this.titleGenerationControllers.get(sessionId) === controller) {
          this.titleGenerationControllers.delete(sessionId);
        }
        this.titleGenerationTasks.delete(task);
      });
    this.titleGenerationTasks.add(task);
  }

  private async finishTurn(
    session: ServerSession,
    generation: number,
    stopReason: TurnStopReason,
    result?: ServerTurnResult,
  ): Promise<void> {
    if (session.turnGeneration !== generation || !session.turnActive) {
      return;
    }
    const clientTurnId = session.activeClientTurnId;
    delete session.activeClientTurnId;
    session.turnActive = false;
    session.idleTicksWhileActive = 0;
    session.info.isBusy = false;
    await session.runtimeResult.persist();
    this.callbacks.broadcastTurnFinished(session.info.sessionId, stopReason, result, clientTurnId);
    this.callbacks.broadcastSnapshot(session.info.sessionId, this.snapshotForSession(session));
    this.emitSessionLifecycle(session.info.sessionId, {
      kind: "turn-finished",
      stopReason,
      ...(result ? { result } : {}),
    });
    this.settleAgentTurnWaiters(session.info.sessionId, {
      text:
        result?.kind === "completed"
          ? result.assistantText
          : result?.kind === "failed"
            ? result.error
            : "The turn was cancelled.",
      failed: stopReason !== "completed",
    });
    await this.drainQueue(session);
  }

  private async drainQueue(session: ServerSession): Promise<void> {
    const { runtime } = session.runtimeResult;
    if (session.queue.length === 0 || session.turnActive || runtime.isBusy()) {
      return;
    }
    if (runtime.hasPendingApproval() || runtime.hasPendingQuestions()) {
      return;
    }
    const next = session.queue.shift()!;
    try {
      await this.startTurn(session, next);
    } catch (err) {
      delete session.activeClientTurnId;
      session.turnActive = false;
      session.info.isBusy = false;
      const message = err instanceof Error ? err.message : String(err);
      this.callbacks.broadcastTurnFinished(
        session.info.sessionId,
        "failed",
        {
          kind: "failed",
          error: message,
          toolExecutions: [],
        },
        next.clientTurnId,
      );
      this.callbacks.log?.(`drainQueue failed: ${message}`);
      await this.drainQueue(session);
    }
  }

  abort(sessionId: string, options: { preserveAgentWriter?: boolean } = {}): void {
    const session = this.requireSession(sessionId);
    session.turnGeneration += 1;
    if (!options.preserveAgentWriter) delete session.agentWriter;
    session.runtimeResult.runtime.abort();
    const clientTurnId = session.activeClientTurnId;
    delete session.activeClientTurnId;
    session.turnActive = false;
    session.idleTicksWhileActive = 0;
    session.info.isBusy = false;
    this.callbacks.broadcastTurnFinished(sessionId, "cancelled", undefined, clientTurnId);
    this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
    this.emitSessionLifecycle(sessionId, {
      kind: "turn-finished",
      stopReason: "cancelled",
    });
    void this.serializeSession(session, async () => {
      await session.runtimeResult.persist();
      await this.drainQueue(session);
    }).catch((error: unknown) =>
      this.callbacks.broadcastRuntimeEvent(sessionId, {
        kind: "background-task-error",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  abortShell(sessionId: string, toolCallId: string): boolean {
    return this.requireSession(sessionId).runtimeResult.abortShell(toolCallId);
  }

  async moveToBackground(
    sessionId: string,
    toolCallId: string,
  ): Promise<import("@spiritagent/agent-core").BackgroundTaskRecord> {
    const session = this.requireSession(sessionId);
    const task = session.runtimeResult.runtime
      .backgroundTaskRecords()
      .find(
        (record) =>
          record.toolCallId === toolCallId &&
          record.kind === "execute" &&
          !record.background &&
          record.status !== "completed" &&
          record.status !== "failed" &&
          record.status !== "stopped" &&
          record.status !== "interrupted",
      );
    if (!task) {
      throw new Error("No foreground task call is available for the background.");
    }
    return session.runtimeResult.tasks.moveToBackground(task.id, { runtimeId: "main" });
  }

  async continueAssistantCompletion(sessionId: string): Promise<void> {
    const session = this.requireSession(sessionId);
    await this.serializeSession(session, () =>
      this.startForegroundAction(session, () =>
        session.runtimeResult.runtime.continueAssistantCompletionStreaming(),
      ),
    );
  }

  async compactHistory(sessionId: string): Promise<void> {
    const session = this.requireSession(sessionId);
    await this.serializeSession(session, () =>
      this.startForegroundAction(session, () =>
        session.runtimeResult.runtime.startManualHistoryCompaction(),
      ),
    );
  }

  private requireIdleForeground(session: ServerSession): void {
    const { runtime } = session.runtimeResult;
    if (
      runtime.isBusy() ||
      session.turnActive ||
      runtime.hasPendingApproval() ||
      runtime.hasPendingQuestions()
    ) {
      throw new Error("session is busy; wait for the current turn to finish");
    }
  }

  private async startForegroundAction<T>(
    session: ServerSession,
    action: () => Promise<T>,
    clientTurnId?: string,
  ): Promise<T> {
    this.requireIdleForeground(session);
    session.turnActive = true;
    if (clientTurnId) {
      session.activeClientTurnId = clientTurnId;
    } else {
      delete session.activeClientTurnId;
    }
    session.idleTicksWhileActive = 0;
    session.info.isBusy = true;
    const generation = ++session.turnGeneration;
    try {
      await session.runtimeResult.refreshTurnConfig();
      return await action();
    } catch (error) {
      if (session.turnGeneration === generation) {
        delete session.activeClientTurnId;
        session.turnActive = false;
        session.info.isBusy = false;
      }
      throw error;
    }
  }

  // ------------------------------------------------------- session config

  async setApprovalLevel(sessionId: string, level: ApprovalLevel): Promise<void> {
    const session = this.requireSession(sessionId);
    session.runtimeResult.setApprovalLevel(level);
    session.info.approvalLevel = level;
  }

  async setAgentMode(sessionId: string, mode: AgentMode): Promise<void> {
    const session = this.requireSession(sessionId);
    await this.serializeSession(session, async () => {
      await session.runtimeResult.setAgentMode(mode);
      session.info.agentMode = mode;
      session.createParams.agentMode = mode;
      await session.runtimeResult.persist();
    });
  }

  setLoopEnabled(sessionId: string, enabled: boolean): void {
    const session = this.requireSession(sessionId);
    session.runtimeResult.setLoopEnabled(enabled);
  }

  async rename(sessionId: string, title: string): Promise<void> {
    const session = this.requireSession(sessionId);
    const trimmed = title.trim();
    if (trimmed) {
      session.info.title = trimmed;
      session.runtimeResult.title = trimmed;
    } else {
      delete session.info.title;
      delete session.runtimeResult.title;
    }
    this.store.updateSession(sessionId, {
      title: trimmed || null,
      titleSource: trimmed ? "manual" : null,
    });
    if (trimmed) this.callbacks.broadcastTitleUpdated?.(sessionId, trimmed);
  }

  // ---------------------------------------------------- archive / restore

  async replaceFromArchive(sessionId: string, archive: unknown): Promise<void> {
    const session = this.requireSession(sessionId);
    await this.serializeSession(session, async () => {
      const { runtime } = session.runtimeResult;
      if (runtime.isBusy() || session.turnActive) {
        throw new Error("session is busy; cannot replace archive while a turn is active");
      }
      const importedTimeline =
        archive && typeof archive === "object" && "desktopMessageTimeline" in archive
          ? archive.desktopMessageTimeline
          : undefined;
      if (importedTimeline !== undefined && !Array.isArray(importedTimeline)) {
        throw new Error("desktop timeline must be an array");
      }
      await runtime.settlePendingTaskNotifications();
      runtime.replaceFromArchive(archive as never);
      session.runtimeResult.presentation.clear();
      session.runtimeResult.setActivePlanPath(
        extractActivePlanPathFromLlmHistory(runtime.history()),
      );
      // Import the matching UI baseline before any new journal events can arrive.
      if (importedTimeline) {
        this.store.replaceTimeline(sessionId, importedTimeline, {
          presentationSequence: session.runtimeResult.presentation.snapshot().sequence,
        });
      } else {
        this.store.clearTimeline(sessionId);
      }
      await session.runtimeResult.restoreTaskNotifications();
      await session.runtimeResult.persist({ initialized: true });
    });
  }

  exportArchive(sessionId: string, messages: unknown, assistantAux: unknown): unknown {
    const session = this.requireSession(sessionId);
    const presentation = session.runtimeResult.presentation.snapshot();
    const rawArchive = session.runtimeResult.runtime.toArchive(
      messages as never,
      assistantAux as never,
    );
    const stored = this.store.readTimeline(sessionId);
    const projectedMessages = projectConversationMessagesFromSession({
      timeline: stored?.turns,
      presentationEntries: presentation.entries,
      llmHistory: rawArchive.llmHistory,
      taskNotifications: (rawArchive as { backgroundTaskNotifications?: unknown[] })
        .backgroundTaskNotifications,
    });
    const archive = {
      ...rawArchive,
      presentation,
      projectedMessages,
    };
    if (!stored) {
      return archive;
    }
    return {
      ...archive,
      desktopMessageTimeline: stored.turns,
      desktopMessageTimelineRevision: stored.revision,
      desktopPresentationSequence: stored.presentationSequence,
    };
  }

  /**
   * Stores the changed turns of the timeline a client pushed and tells every attached client.
   * Turns stay opaque; only the shape of the update is checked at this boundary.
   */
  async pushDesktopTimeline(
    sessionId: string,
    update: {
      turnCount?: unknown;
      turns?: unknown;
      presentationSequence?: unknown;
      subagentTimelines?: unknown;
      retainSubagentTimelines?: unknown;
    },
  ): Promise<{ ok: true; revision: number }> {
    const session = this.requireSession(sessionId);
    const { presentationSequence } = update;
    if (typeof presentationSequence !== "number") {
      throw new Error("A presentation cursor is required for a desktop timeline.");
    }
    const timeline = readTimelineTurnsUpdate(update);
    const subagentTimelines = Object.entries(
      (update.subagentTimelines ?? {}) as Record<string, { turnCount?: unknown; turns?: unknown }>,
    ).map(([scope, turns]) => {
      if (!scope) {
        throw new Error("a subagent timeline needs its subagent session ID");
      }
      return { scope, ...readTimelineTurnsUpdate(turns ?? {}) };
    });
    const retained = update.retainSubagentTimelines;
    if (retained !== undefined && !Array.isArray(retained)) {
      throw new Error("retained subagent timelines must be a list of subagent session IDs");
    }
    return this.serializeSession(session, async () => {
      const cursor = this.store.readTimelineState(sessionId)?.presentationSequence ?? 0;
      if (presentationSequence < cursor) {
        throw new Error("The timeline is older than the saved presentation cursor.");
      }
      session.runtimeResult.presentation.acknowledge(presentationSequence);
      const revision = this.store.transaction(() => {
        for (const subagentTimeline of subagentTimelines) {
          this.store.applyTimeline(sessionId, subagentTimeline);
        }
        if (retained) {
          this.store.retainSubagentTimelines(
            sessionId,
            retained.filter((scope): scope is string => typeof scope === "string"),
          );
        }
        return this.store.applyTimeline(sessionId, { ...timeline, presentationSequence });
      });
      // A session that shows a conversation is no longer a draft, even without a model turn.
      await session.runtimeResult.persist(timeline.turnCount > 0 ? { initialized: true } : {});
      this.callbacks.broadcastDesktopTimelineUpdated?.(sessionId, revision);
      return { ok: true, revision };
    });
  }

  /**
   * Closes a session that never ran a turn and removes it from the store. A session with
   * history, or one that is busy, is left alone.
   */
  async discardDraft(sessionId: string): Promise<{ discarded: boolean }> {
    const live = this.sessions.get(sessionId);
    if (live) {
      if (live.turnActive || live.runtimeResult.isInitialized()) {
        return { discarded: false };
      }
      await this.destroySession(sessionId);
    }
    if (this.store.getSession(sessionId)?.initialized !== false) {
      return { discarded: false };
    }
    return { discarded: await this.store.deleteSession(sessionId) };
  }

  /**
   * Removes drafts no client discarded, for example because it crashed. A draft that is live
   * here, or younger than a day, may still be in use.
   */
  async collectAbandonedDrafts(now = Date.now()): Promise<number> {
    let collected = 0;
    for (const sessionId of this.store.listAbandonedDrafts(now - ABANDONED_DRAFT_AGE_MS)) {
      if (!this.sessions.has(sessionId) && (await this.store.deleteSession(sessionId))) {
        collected += 1;
      }
    }
    return collected;
  }

  getDesktopTimeline(sessionId: string): {
    revision: number;
    timeline: unknown[];
    projectedMessages: unknown[];
  } | null {
    this.requireSession(sessionId);
    const stored = this.store.readTimeline(sessionId);
    if (!stored) {
      return null;
    }
    return {
      revision: stored.revision,
      timeline: stored.turns,
      projectedMessages: projectConversationMessagesFromSession({ timeline: stored.turns }),
    };
  }

  async exportState(sessionId: string): Promise<unknown> {
    const session = this.requireSession(sessionId);
    return session.runtimeResult.exportState();
  }

  // ---------------------------------------------------------- skills / MCP

  activateSkill(sessionId: string, skill: ToolAgentActiveSkill): void {
    const session = this.requireSession(sessionId);
    const pending = session.pendingActiveSkills.filter((entry) => entry.id !== skill.id);
    pending.push(skill);
    session.pendingActiveSkills = pending;
  }

  addPendingImage(sessionId: string, path: string): void {
    this.requireSession(sessionId).runtimeResult.runtime.addPendingImage(path);
  }

  clearPendingImages(sessionId: string): number {
    const { runtime } = this.requireSession(sessionId).runtimeResult;
    const count = runtime.pendingImagePaths().length;
    runtime.clearPendingImages();
    return count;
  }

  async attachMcpResource(sessionId: string, server: string, uri: string): Promise<string> {
    return this.requireSession(sessionId).runtimeResult.runtime.attachMcpResource(server, uri);
  }

  clearPendingMcpResources(sessionId: string): number {
    const { runtime } = this.requireSession(sessionId).runtimeResult;
    const count = runtime.pendingMcpResources().length;
    runtime.clearPendingMcpResources();
    return count;
  }

  async applyMcpPrompt(
    sessionId: string,
    server: string,
    prompt: string,
    argsJson?: string,
    userMessage?: string,
  ): Promise<string> {
    const session = this.requireSession(sessionId);
    return this.serializeSession(session, () =>
      this.startForegroundAction(session, async () => {
        await session.runtimeResult.toolExecutor.refreshCaches();
        return session.runtimeResult.runtime.startApplyMcpPrompt(
          server,
          prompt,
          argsJson,
          userMessage,
        );
      }),
    );
  }

  /** MCP management/read pass-throughs to the session's tool executor. */
  async mcpCall(
    sessionId: string,
    action: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const { toolExecutor, runtime } = this.requireSession(sessionId).runtimeResult;
    switch (action) {
      case "listMcpServers":
        return toolExecutor.listMcpServers();
      case "inspectMcpServer":
        return toolExecutor.inspectMcpServer(String(params["name"] ?? ""));
      case "listMcpTools":
        return toolExecutor.listMcpTools(String(params["name"] ?? ""));
      case "listMcpResources":
        return toolExecutor.listMcpResources(String(params["name"] ?? ""));
      case "listMcpPrompts":
        return toolExecutor.listMcpPrompts(String(params["name"] ?? ""));
      case "listCachedMcpPrompts":
        return toolExecutor.listCachedMcpPrompts(String(params["name"] ?? ""));
      case "getMcpPrompt":
        return toolExecutor.getMcpPrompt(
          String(params["server"] ?? ""),
          String(params["prompt"] ?? ""),
          typeof params["argsJson"] === "string" ? params["argsJson"] : undefined,
        );
      case "callMcpTool":
        return toolExecutor.callMcpTool(
          String(params["server"] ?? ""),
          String(params["tool"] ?? ""),
          typeof params["argsJson"] === "string" ? params["argsJson"] : undefined,
        );
      case "readMcpResource":
        return toolExecutor.readMcpResource(
          String(params["server"] ?? ""),
          String(params["uri"] ?? ""),
        );
      case "mcpStatusSnapshot":
        return toolExecutor.mcpStatusSnapshot();
      case "startMcpBackgroundRefresh":
        toolExecutor.startMcpBackgroundRefresh();
        return toolExecutor.mcpStatusSnapshot();
      case "startManualMcpTool": {
        const session = this.requireSession(sessionId);
        return this.serializeSession(session, async () => {
          this.requireIdleForeground(session);
          const request = await toolExecutor.createMcpToolRequest(
            String(params["server"] ?? ""),
            String(params["tool"] ?? ""),
            typeof params["argsJson"] === "string" ? params["argsJson"] : undefined,
          );
          return runtime.startManualToolRequestDirect(request, "manual");
        });
      }
      default:
        throw new Error(`unknown mcp action: ${action}`);
    }
  }

  /** Read a `ui://` MCP App HTML resource through the session's pooled MCP service. */
  async mcpAppReadResource(
    sessionId: string,
    server: string,
    uri: string,
  ): Promise<import("@spiritagent/agent-core").McpAppResourcePayload> {
    const { toolExecutor } = this.requireSession(sessionId).runtimeResult;
    return toolExecutor.readMcpAppResource(server, uri);
  }

  /** Proxy an app-initiated `tools/call` strictly scoped to the originating MCP server. */
  async mcpAppCallTool(
    sessionId: string,
    server: string,
    toolName: string,
    args?: Record<string, unknown>,
    approved?: boolean,
  ): Promise<import("@spiritagent/api/types").McpAppCallToolResponse> {
    const { toolExecutor } = this.requireSession(sessionId).runtimeResult;
    try {
      const result = await toolExecutor.callMcpAppTool(
        server,
        toolName,
        args,
        approved === true ? { approved: true } : undefined,
      );
      return { status: "ok", result };
    } catch (error) {
      if (error instanceof McpAppToolApprovalRequiredError) {
        return {
          status: "approval-required",
          server: error.server,
          tool: error.toolName,
          ...(error.serverTitle ? { serverTitle: error.serverTitle } : {}),
          ...(error.toolTitle ? { toolTitle: error.toolTitle } : {}),
        };
      }
      throw error;
    }
  }

  /** Record or overwrite per-app model context (`ui/update-model-context`) for the next user turn. */
  mcpAppUpdateModelContext(
    sessionId: string,
    entry: import("@spiritagent/agent-core").ToolAgentMcpAppContext,
  ): void {
    const { runtime } = this.requireSession(sessionId).runtimeResult;
    runtime.setMcpAppModelContext(entry);
  }

  // -------------------------------------------------------- manual tools

  async startManualToolCommand(sessionId: string, message: string): Promise<unknown> {
    const session = this.requireSession(sessionId);
    return this.serializeSession(session, async () => {
      this.requireIdleForeground(session);
      const result = await session.runtimeResult.runtime.startManualToolCommand(message);
      return { result, snapshot: this.snapshot(sessionId) };
    });
  }

  async continuePendingManualToolApproval(
    sessionId: string,
    decision: unknown,
    requestId?: string,
  ): Promise<unknown> {
    const session = this.requireSession(sessionId);
    return this.serializeSession(session, async () => {
      const result = await session.runtimeResult.runtime.continuePendingManualToolApproval(
        decision as never,
        requestId,
      );
      return { result, snapshot: this.snapshot(sessionId) };
    });
  }

  takeCompletedManualToolCommandResult(sessionId: string): unknown {
    return (
      this.requireSession(sessionId).runtimeResult.runtime.takeCompletedManualToolCommandResult() ??
      null
    );
  }

  // ------------------------------------------------------------ subagents

  async subagentSessionArchive(
    sessionId: string,
    subagentSessionId: string,
    parentToolCallId?: string,
  ): Promise<RuntimeSubagentSessionArchiveEntry | null> {
    const parent = this.requireSession(sessionId);
    const archived = parent.runtimeResult.runtime.childSessionArchive(subagentSessionId);
    if (archived) return archived;
    const link = this.nativeSubagentLinksForTarget(subagentSessionId).find(
      (candidate) =>
        candidate.parentSessionId === sessionId &&
        (!parentToolCallId || candidate.parentToolCallId === parentToolCallId),
    );
    if (!link) return null;
    await this.resumeSession(subagentSessionId, parent.info.workspaceRoot, parent.info.hostKind);
    const target = this.requireSession(subagentSessionId);
    return this.nativeSubagentArchive(target, link);
  }

  subagentPendingAuxState(sessionId: string, subagentSessionId: string): unknown {
    const parent = this.requireSession(sessionId);
    const pending = parent.runtimeResult.runtime.childSessionPendingAuxState(subagentSessionId);
    if (pending) return pending;
    if (
      !this.nativeSubagentLinksForTarget(subagentSessionId).some(
        (candidate) => candidate.parentSessionId === sessionId,
      )
    )
      return null;
    return this.sessions.get(subagentSessionId)?.runtimeResult.runtime.pendingAuxState() ?? null;
  }

  private nativeSubagentSummariesForParent(
    parentSessionId: string,
  ): RuntimeSubagentSessionSummary[] {
    const summaries: RuntimeSubagentSessionSummary[] = [];
    const seenKeys = new Set<string>();

    const liveEntries = this.nativeSubagentSummaries.get(parentSessionId);
    if (liveEntries) {
      for (const entry of liveEntries.values()) {
        const target = this.sessions.get(entry.sessionId);
        const liveTitle = target?.info.title?.trim();
        summaries.push({
          ...entry,
          ...(liveTitle ? { title: liveTitle } : {}),
          ...(target?.info.worktreePath ? { worktreePath: target.info.worktreePath } : {}),
          ...(target?.info.worktreeBranch ? { worktreeBranch: target.info.worktreeBranch } : {}),
        });
        seenKeys.add(`${entry.sessionId}\n${entry.parentToolCallId}`);
      }
    }

    for (const stored of this.store.listSessions({ kinds: ["subagent"] })) {
      const origin = stored.origin?.subagentOrigin;
      if (!origin || origin.parentSessionId !== parentSessionId) {
        continue;
      }
      const key = `${stored.id}\n${origin.parentToolCallId}`;
      if (seenKeys.has(key)) {
        continue;
      }
      seenKeys.add(key);
      const target = this.sessions.get(stored.id);
      const status: RuntimeSubagentSessionSummary["status"] = target?.agentWriter?.blocked
        ? "blocked"
        : target && (target.turnActive || target.runtimeResult.runtime.isBusy())
          ? "running"
          : "completed";
      const worktreePath = target?.info.worktreePath ?? stored.worktreePath;
      const worktreeBranch = target?.info.worktreeBranch ?? stored.worktreeBranch;
      summaries.push({
        sessionId: stored.id,
        parentToolCallId: origin.parentToolCallId,
        title: target?.info.title?.trim() || stored.title?.trim() || "SubAgent",
        status,
        startedAtUnixMs: stored.createdAtUnixMs,
        updatedAtUnixMs: stored.updatedAtUnixMs,
        ...(status === "completed" ? { completedAtUnixMs: stored.updatedAtUnixMs } : {}),
        ...(worktreePath ? { worktreePath } : {}),
        ...(worktreeBranch ? { worktreeBranch } : {}),
      });
    }

    return summaries;
  }

  private nativeSubagentLinksForTarget(targetSessionId: string): NativeSubagentLink[] {
    const links = new Map<string, NativeSubagentLink>(
      this.nativeSubagentLinks.get(targetSessionId) ?? [],
    );
    const stored = this.store.getSession(targetSessionId);
    const origin = stored?.origin?.subagentOrigin;
    if (origin) {
      const key = `${origin.parentSessionId}\n${origin.parentToolCallId}`;
      if (!links.has(key)) {
        links.set(key, {
          parentSessionId: origin.parentSessionId,
          parentToolCallId: origin.parentToolCallId,
          title: stored.title?.trim() || "SubAgent",
        });
      }
    }
    return [...links.values()].filter((link) => {
      const parent = this.sessions.get(link.parentSessionId);
      return parent && !parent.closing;
    });
  }

  private nativeSubagentArchive(
    target: ServerSession,
    link: NativeSubagentLink,
  ): RuntimeSubagentSessionArchiveEntry {
    const taskSummary = this.nativeSubagentSummariesForParent(link.parentSessionId).find(
      (summary) =>
        summary.sessionId === target.info.sessionId &&
        summary.parentToolCallId === link.parentToolCallId,
    );
    const summary: RuntimeSubagentSessionSummary = taskSummary ?? {
      sessionId: target.info.sessionId,
      parentToolCallId: link.parentToolCallId,
      title: link.title,
      status: target.agentWriter?.blocked
        ? "blocked"
        : target.turnActive || target.runtimeResult.runtime.isBusy()
          ? "running"
          : "completed",
      startedAtUnixMs: Date.parse(target.info.createdAt),
      updatedAtUnixMs: Date.now(),
      ...(target.info.worktreePath ? { worktreePath: target.info.worktreePath } : {}),
      ...(target.info.worktreeBranch ? { worktreeBranch: target.info.worktreeBranch } : {}),
    };
    return {
      summary: {
        ...summary,
        ...(target.info.title ? { title: target.info.title } : {}),
      },
      llmHistory: [...target.runtimeResult.runtime.history()],
    };
  }

  private broadcastNativeSubagentEvents(
    target: ServerSession,
    events: RuntimeEvent<JsonValue>[],
  ): void {
    if (events.length === 0) return;
    for (const link of this.nativeSubagentLinksForTarget(target.info.sessionId)) {
      this.callbacks.broadcastSubagentEvents?.(link.parentSessionId, [
        {
          sessionId: target.info.sessionId,
          parentToolCallId: link.parentToolCallId,
          events,
          pendingAux: target.runtimeResult.runtime.pendingAuxState(),
          archive: this.nativeSubagentArchive(target, link),
        },
      ]);
    }
  }

  // ------------------------------------------------- config / hooks / mode

  /** Refresh foreground bindings while live tasks retain their original execution environment. */
  async replaceConfig(sessionId: string, modelRef?: ModelRef): Promise<void> {
    const session = this.requireSession(sessionId);
    session.runtimeResult.runtime.abort();
    await this.serializeSession(session, async () => {
      if (modelRef?.providerId?.trim() && modelRef?.name?.trim()) {
        session.createParams.modelRef = {
          providerId: modelRef.providerId.trim(),
          name: modelRef.name.trim(),
        };
      } else {
        delete session.createParams.modelRef;
      }
      delete session.createParams.effort;
      const old = session.runtimeResult;
      const mode = session.createParams.agentMode ?? old.agentModeSnapshot();
      await old.runSessionEnd("switch");
      old.runtime.abort();
      const lastInputTokens = old.lastInputTokens();

      const fresh = await old.reconfigure({
        workspaceRoot: session.createParams.workspaceRoot,
        spiritDataDir: this.spiritDataDir,
        sessionId: old.sessionId,
        agentMode: mode,
        ...(session.createParams.modelRef ? { modelRef: session.createParams.modelRef } : {}),
        mcpService: this.mcpRegistry.forWorkspace(session.createParams.workspaceRoot, {
          enableMcpApps: supportsMcpAppsForHostKind(session.createParams.hostKind),
        }),
        extensionRuntime: this.extensionRuntime,
        providerRuntime: this.providerRuntime,
        extensionHostBridge: this.extensionHostBridge,
        hostKind: session.createParams.hostKind,
        approvalLevel: session.info.approvalLevel,
        ...(session.createParams.hostUiPromptSection
          ? { hostUiPromptSection: session.createParams.hostUiPromptSection }
          : {}),
        ...(session.createParams.hostToolDescriptionHints
          ? { hostToolDescriptionHints: session.createParams.hostToolDescriptionHints }
          : {}),
        ...(lastInputTokens !== undefined ? { initialLastInputTokens: lastInputTokens } : {}),
        basicInfoHost: resolveBasicInfoHost(session.createParams),
        onEvent: (event, sequence) => this.handleRuntimeEvent(sessionId, event, sequence),
        onFileChange: (change) => this.recordFileChange(sessionId, change),
        requestWorkspaceCapabilityTrust: (request) =>
          this.requestWorkspaceCapabilityTrust(sessionId, request),
        ...(this.callbacks.log ? { log: this.callbacks.log } : {}),
      });
      fresh.setLoopEnabled(old.runtime.loopEnabled());
      await fresh.setAgentMode(mode);
      this.attachDesktopMcpUiOpener(sessionId, fresh, session.createParams.hostKind);
      this.attachMcpAccessGrants(sessionId, fresh);
      session.runtimeResult = fresh;
      session.info.model = fresh.transportConfig.model;
      if (fresh.transportConfig.instanceId) {
        session.info.providerId = fresh.transportConfig.instanceId;
      } else {
        delete session.info.providerId;
      }
      await fresh.runSessionStart("resume");
      await fresh.persist();
      session.turnActive = false;
      session.info.isBusy = false;
      session.idleTicksWhileActive = 0;
      this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
      await this.drainQueue(session);
    });
  }

  async reloadHostMetadata(sessionId: string, mode: AgentMode): Promise<void> {
    const session = this.requireSession(sessionId);
    await session.runtimeResult.reloadHostMetadata(mode);
    session.runtimeResult.toolExecutor.setAgentModeToolExposure(mode);
  }

  async runSessionStart(sessionId: string, source: "startup" | "resume" | "open"): Promise<void> {
    await this.requireSession(sessionId).runtimeResult.runSessionStart(source);
  }

  async runSessionEnd(sessionId: string, reason: "abort" | "close" | "switch"): Promise<void> {
    await this.requireSession(sessionId).runtimeResult.runSessionEnd(reason);
  }

  setWebToolExposure(sessionId: string, exposure: { webFetchEnabled?: boolean }): void {
    this.requireSession(sessionId).runtimeResult.setWebToolExposure(exposure);
  }

  // ------------------------------------------------------ interactions

  async replyPendingApproval(
    sessionId: string,
    decision: Parameters<ServerRuntimeResult["runtime"]["continuePendingApproval"]>[0],
    requestId?: string,
  ): Promise<void> {
    const session = this.requireSession(sessionId);
    if (!session.runtimeResult.runtime.currentPendingApproval(requestId)) {
      const target = [...this.sessions.values()].find(
        (candidate) =>
          candidate.agentWriter?.ownerSessionId === sessionId &&
          candidate.runtimeResult.runtime.currentPendingApproval(requestId),
      );
      if (target) {
        await target.runtimeResult.runtime.continuePendingApproval(decision, requestId);
        this.syncDelegatedInputState(target);
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
        return;
      }
    }
    // poll() can await an early-stream approval; its reply must not queue behind that poll.
    await session.runtimeResult.runtime.continuePendingApproval(decision, requestId);
    // approval-resolved mid-broadcast often sees isBusy=false (pending cleared, tool not
    // inFlight yet). Push again after continue so clients see the resumed busy edge —
    // same pattern as replyPendingQuestions.
    this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
  }

  resolveExtensionUi(sessionId: string, requestId: string, result: unknown): void {
    const pending = this.pendingExtensionUi.get(requestId);
    if (!pending || pending.sessionId !== sessionId) {
      return;
    }
    this.pendingExtensionUi.delete(requestId);
    pending.resolve({ kind: "opened", result });
  }

  /** spirit/access grants live per root session; a subagent uses its parent's set. */
  private attachMcpAccessGrants(sessionId: string, runtimeResult: ServerRuntimeResult): void {
    const parentSessionId = runtimeResult.origin?.subagentOrigin?.parentSessionId;
    const grants =
      (parentSessionId ? this.mcpAccessGrantsBySession.get(parentSessionId) : undefined) ??
      this.mcpAccessGrantsBySession.get(sessionId) ??
      new McpAccessGrants();
    this.mcpAccessGrantsBySession.set(sessionId, grants);
    runtimeResult.toolExecutor.setMcpAccessGrants(grants);
  }

  private attachDesktopMcpUiOpener(
    sessionId: string,
    runtimeResult: ServerRuntimeResult,
    hostKind: ServerClientKind,
  ): void {
    if (hostKind !== "desktop") {
      return;
    }
    runtimeResult.toolExecutor.setMcpUiOpener(this.createExtensionUiOpener(sessionId));
  }

  private createExtensionUiOpener(sessionId: string): McpUiOpener {
    return (request: McpUiOpenRequest) => {
      if (this.noClientsRemaining) {
        return Promise.resolve({ kind: "unavailable" as const, reason: "host-has-no-ui" });
      }
      return new Promise<McpUiOpenResult>((resolve) => {
        const requestId = randomUUID();
        this.pendingExtensionUi.set(requestId, { sessionId, resolve });
        this.callbacks.broadcastExtensionUiRequested?.(sessionId, {
          requestId,
          extensionId: request.extensionId,
          viewId: request.viewId,
          ...(request.params === undefined ? {} : { params: request.params }),
        });
      });
    };
  }

  private settleExtensionUiForSession(sessionId: string, result: McpUiOpenResult): void {
    for (const [requestId, pending] of this.pendingExtensionUi) {
      if (pending.sessionId !== sessionId) {
        continue;
      }
      this.pendingExtensionUi.delete(requestId);
      pending.resolve(result);
    }
  }

  async replyPendingQuestions(
    sessionId: string,
    result: Parameters<ServerRuntimeResult["runtime"]["continuePendingQuestions"]>[0],
    requestId?: string,
  ): Promise<void> {
    const session = this.requireSession(sessionId);
    if (!session.runtimeResult.runtime.currentPendingQuestions(requestId)) {
      const target = [...this.sessions.values()].find(
        (candidate) =>
          candidate.agentWriter?.ownerSessionId === sessionId &&
          candidate.runtimeResult.runtime.currentPendingQuestions(requestId),
      );
      if (target) {
        await target.runtimeResult.runtime.continuePendingQuestions(result, requestId);
        this.syncDelegatedInputState(target);
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
        return;
      }
    }
    await session.runtimeResult.runtime.continuePendingQuestions(result, requestId);
    this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
  }

  private requestWorkspaceCapabilityTrust(
    sessionId: string,
    request: WorkspaceCapabilityTrustRequestPayload,
  ): Promise<WorkspaceCapabilityTrustDecision> {
    if (this.noClientsRemaining) return Promise.resolve("deny");
    return new Promise((resolve) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => {
        this.pendingTrustRequests.delete(requestId);
        resolve("deny");
      }, TRUST_REQUEST_TIMEOUT_MS);
      timer.unref();
      this.pendingTrustRequests.set(requestId, { sessionId, resolve, timer });
      this.callbacks.broadcastTrustRequest(sessionId, requestId, request);
    });
  }

  replyWorkspaceCapabilityTrust(
    requestId: string,
    decision: WorkspaceCapabilityTrustDecision,
  ): void {
    const pending = this.pendingTrustRequests.get(requestId);
    if (!pending) {
      // Already answered (first-responder wins) or timed out.
      return;
    }
    this.pendingTrustRequests.delete(requestId);
    clearTimeout(pending.timer);
    pending.resolve(decision);
  }

  pendingTrustSessionId(requestId: string): string | undefined {
    return this.pendingTrustRequests.get(requestId)?.sessionId;
  }

  /**
   * Last client disconnected: deny/skip every pending interaction so no
   * runtime parks on input that can never arrive.
   */
  handleNoClientsRemaining(): void {
    this.noClientsRemaining = true;
    for (const session of this.sessions.values()) {
      this.denyUnattendedInputs(session);
    }
    for (const [requestId, pending] of this.pendingTrustRequests) {
      this.pendingTrustRequests.delete(requestId);
      clearTimeout(pending.timer);
      pending.resolve("deny");
    }
    for (const [requestId, pending] of this.pendingExtensionUi) {
      this.pendingExtensionUi.delete(requestId);
      pending.resolve({ kind: "unavailable", reason: "host-has-no-ui" });
    }
  }

  private denyUnattendedInputs(session: ServerSession): void {
    const { sessionId } = session.info;
    if (
      session.closing ||
      this.unattendedInputs.has(sessionId) ||
      (session.info.sessionKind === "automation" && this.sessionLifecycleListeners.has(sessionId))
    ) {
      return;
    }
    this.unattendedInputs.add(sessionId);
    void (async () => {
      const { runtime } = session.runtimeResult;
      while (this.noClientsRemaining && !session.closing) {
        const approval = runtime.currentPendingApproval();
        if (approval) {
          await this.replyPendingApproval(
            sessionId,
            {
              kind: "deny",
              resultText: "All clients disconnected.",
            },
            approval.requestId,
          );
          continue;
        }
        const questions = runtime.currentPendingQuestions();
        if (questions) {
          await this.replyPendingQuestions(sessionId, { status: "skipped" }, questions.requestId);
          continue;
        }
        break;
      }
    })()
      .catch((error) => {
        this.callbacks.log?.(
          `session ${sessionId}: unattended input failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => this.unattendedInputs.delete(sessionId));
  }

  /** Re-read installed extensions into every live session (post install/remove). */
  async refreshExtensions(): Promise<void> {
    await this.refreshHostedMcpServers();
    await this.mcpRegistry.refreshAllConfigs();
    for (const session of this.sessions.values()) {
      await session.runtimeResult.refreshExtensions();
    }
  }

  async closeSession(sessionId: string): Promise<void> {
    await this.destroySession(sessionId);
  }

  private async destroySession(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    this.failAgentTurnWaiters(sessionId, new Error("The target session was closed."));
    delete session.agentWriter;
    session.closing = true;
    this.titleGenerationControllers.get(sessionId)?.abort();
    this.titleGenerationControllers.delete(sessionId);
    this.attachments.delete(sessionId);
    this.mcpAccessGrantsBySession.delete(sessionId);
    for (const [requestId, pending] of this.pendingTrustRequests) {
      if (pending.sessionId !== sessionId) continue;
      this.pendingTrustRequests.delete(requestId);
      clearTimeout(pending.timer);
      pending.resolve("deny");
    }
    this.settleExtensionUiForSession(sessionId, { kind: "unavailable", reason: "host-has-no-ui" });
    session.turnGeneration += 1;
    session.queue = [];
    clearInterval(session.pump);
    session.runtimeResult.runtime.abort();
    await this.serializeSession(session, () => session.runtimeResult.dispose(), true);
    this.nativeSubagentSummaries.delete(sessionId);
    this.sessions.delete(sessionId);
    this.emitSessionLifecycle(sessionId, { kind: "closed" });
    this.sessionLifecycleListeners.delete(sessionId);
  }

  /** Aborts every session; called on daemon shutdown. */
  async shutdown(): Promise<void> {
    for (const controller of this.titleGenerationControllers.values()) {
      controller.abort();
    }
    this.titleGenerationControllers.clear();
    const disposals: Promise<void>[] = [];
    for (const session of this.sessions.values()) {
      session.closing = true;
      session.turnGeneration += 1;
      clearInterval(session.pump);
      session.runtimeResult.runtime.abort();
      disposals.push(this.serializeSession(session, () => session.runtimeResult.dispose(), true));
    }
    this.sessions.clear();
    for (const sessionId of Array.from(this.sessionLifecycleListeners.keys())) {
      this.emitSessionLifecycle(sessionId, { kind: "closed" });
    }
    this.sessionLifecycleListeners.clear();
    this.attachments.clear();
    for (const [requestId, pending] of this.pendingTrustRequests) {
      this.pendingTrustRequests.delete(requestId);
      clearTimeout(pending.timer);
      pending.resolve("deny");
    }
    for (const [requestId, pending] of this.pendingExtensionUi) {
      this.pendingExtensionUi.delete(requestId);
      pending.resolve({ kind: "unavailable", reason: "host-has-no-ui" });
    }
    const settled = await Promise.allSettled(disposals);
    await Promise.allSettled(this.titleGenerationTasks);
    const mcpDisposed = await Promise.allSettled([this.mcpRegistry.disposeAll()]);
    const providerDisposed = await Promise.allSettled(
      this.ownsProviderRuntime ? [this.providerRuntime.dispose()] : [],
    );
    const extensionsDisposed = await Promise.allSettled(
      this.ownsExtensionRuntime ? [this.extensionRuntime.dispose()] : [],
    );
    if (this.ownsExtensionHostBridge) {
      this.extensionHostBridge.dispose();
    }
    const owner = await Promise.allSettled(
      this.taskOwner ? [this.taskOwner.then((value) => value.close())] : [],
    );
    this.taskOwner = undefined;
    const failures = [
      ...settled,
      ...mcpDisposed,
      ...providerDisposed,
      ...extensionsDisposed,
      ...owner,
    ].flatMap((entry) => (entry.status === "rejected" ? [entry.reason] : []));
    if (failures.length) throw new AggregateError(failures, "Daemon session shutdown failed.");
  }
}

function supportsMcpAppsForHostKind(hostKind: ServerClientKind): boolean {
  return hostKind === "desktop" || hostKind === "web";
}
