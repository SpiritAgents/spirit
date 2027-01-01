import { ProcessGroupTitleService } from "./process-group-title-service.js";
import { ComposerPredictionService } from "./composer-prediction-service.js";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { homedir } from "node:os";
import path from "node:path";

import {
  isBackgroundTaskTerminal,
  createLlmMessageContentFromText,
  type AssistantAuxArchiveEntry,
  type ChatArchive,
  type JsonValue,
  type RuntimeApprovalDecision,
  type ToolAgentActiveSkill,
  type McpUiOpenRequest,
  type McpUiOpenResult,
  type McpUiOpener,
  type RuntimeEvent,
  type RuntimeSubagentSessionArchiveEntry,
  type RuntimeSubagentSessionSummary,
  type SubagentSessionOrigin,
  McpAccessGrants,
  McpAppToolApprovalRequiredError,
  llmMessageTextContent,
  senderThreadIdOfUserMessage,
} from "@spiritagent/agent-core";
import type { BridgeRuntimeSnapshot } from "@spiritagent/agent-core/host-bridge";
import { nestedThreadCallId, deriveSessionTitleFallbackSeed } from "@spiritagent/sessions";
import type {
  DesktopExtensionMoveSessionWorkspaceResult,
  DesktopExtensionSessionInfo,
  DesktopExtensionHostSessions,
  DesktopExtensionWorkspaceTarget,
} from "@spiritagent/sessions/host/extension-host-adapter";
import {
  projectConversationMessagesFromSession,
  projectSessionConversation,
  uncommittedResponseEntries,
} from "@spiritagent/sessions/host/timeline-projection";
import type { EffortToken } from "@spiritagent/provider";
import { computeInstanceConfigHash } from "@spiritagent/provider-host";
import { isProviderModelReady } from "@spiritagent/api/provider-readiness";
import { listSessionModels, sessionModelOptions } from "./session-model-catalog.js";
import type {
  SessionRewindResult,
  StoredSessionTitleSource,
  TimelineTurnsUpdate,
} from "@spiritagent/api/stored-sessions";
import type { MessageSender, SessionAbortResponse } from "@spiritagent/api/types";
import { DomainError } from "@spiritagent/api/errors";
import { prepareThreadWorktree } from "@spiritagent/workspace";
import {
  restoreHostFileChanges,
  type HostRecordedFileChange,
} from "@spiritagent/workspace/file-rewind";
import { readCurrentGitBranch } from "@spiritagent/workspace/git-workspace";
import type { ApprovalLevel } from "@spiritagent/api/approval-level";
import type {
  WorkspaceCapabilityTrustDecision,
  WorkspaceCapabilityTrustRequest,
} from "@spiritagent/api/workspace-trust";
import type { HostDreamScope, HostDreamSourceSessionRef } from "@spiritagent/automations/dreams";
import { modelRefsEqual, modelRefKey, type ModelRef } from "@spiritagent/config";
import { forkSession } from "./session-fork.js";
import type { SpiritThreadModelSelection } from "@spiritagent/extension-sdk";
import { assertRecipientModel, resolveThreadModel, threadApprovalToken } from "./thread-model.js";
import {
  applyWorkspaceCapabilityTrustDecision,
  canonicalizeWorkspaceRoot,
} from "@spiritagent/config/workspace-trust";
import {
  computeWorkspaceHooksContentHash,
  evaluateWorkspaceHooksTrustGate,
  loadHooksConfig,
  type WorkspaceCapabilityTrustReply,
} from "@spiritagent/hooks";
import {
  applyWorkspaceMcpTrustDecision,
  computeWorkspaceMcpContentHash,
  evaluateWorkspaceMcpTrustGate,
  readWorkspaceMcpRawText,
} from "@spiritagent/mcp/trust";
import {
  createBackgroundTaskOwner,
  createSessionId,
  type BackgroundTaskOwner,
} from "@spiritagent/sessions";
import {
  openSessionStore,
  type SessionStore,
  type StoredSessionOrigin,
  type StoredSession,
  type StoredSessionModel,
} from "@spiritagent/sessions/store/session-store";

import {
  createServerRuntime,
  type ServerClientKind,
  type ServerRuntimeResult,
  type ServerSessionKind,
} from "./runtime-factory.js";
import { collectHostedMcpServerTargets } from "@spiritagent/extensions";
import { BackgroundSessions } from "./background-sessions.js";
import { ExtensionHostBridge } from "./extension-host-bridge.js";
import { ExtensionMcpHub } from "./extension-mcp-hub.js";
import { DaemonExtensionRuntime } from "./extension-runtime.js";
import { WorkspaceMcpServiceCache } from "@spiritagent/mcp/workspace-service-cache";
import { createExtensionMcpExtraConfigs } from "./mcp-registry.js";
import { invokeModelTool } from "./runtime-factory/model-capabilities.js";
import { DaemonProviderRuntime } from "./provider-runtime.js";
import { buildServerSnapshot } from "./snapshot-projector.js";
import { SessionTitleService } from "./session-title-service.js";
import type {
  SessionWorkspaceChangedParams,
  SessionModelOptions,
  SessionModelSelection,
} from "./protocol/methods.js";
import {
  normalizeWorkspaceCatalogKey,
  WorkspaceCatalogService,
  type WorkspaceCatalogEntry,
} from "./workspace-catalog.js";
import {
  SessionTurnScheduler,
  type QueuedUserTurn,
  type ServerTurnResult,
  type SubmitUserTurnOutcome,
  type SubmitUserTurnParams,
  type TurnStopReason,
  type UserTurnBroadcast,
} from "./session-turn-scheduler.js";

export type {
  QueuedUserTurn,
  ServerTurnResult,
  SubmitUserTurnOutcome,
  SubmitUserTurnParams,
  TurnRewindTarget,
  TurnStopReason,
} from "./session-turn-scheduler.js";

export type SessionLifecycleEvent =
  | {
      kind: "turn-finished";
      stopReason: TurnStopReason;
      result?: ServerTurnResult;
    }
  | {
      kind: "approval-requested";
      sessionId?: string;
      requestId?: string;
      requireConfirmation?: boolean;
    }
  | {
      kind: "questions-requested";
      sessionId?: string;
      requestId?: string;
    }
  | {
      kind: "closed";
    };

export type SessionLifecycleListener = (event: SessionLifecycleEvent) => void;

type SessionConfigChange =
  | { modelRef: ModelRef | undefined; preserveThreadModel: boolean; selection?: never }
  | { modelRef?: never; preserveThreadModel?: never; selection: SessionModelSelection };

export interface ServerSessionInfo {
  sessionId: string;
  workspaceRoot: string;
  hostKind: ServerClientKind;
  createdAt: string;
  title?: string;
  isBusy: boolean;
  approvalLevel: ApprovalLevel;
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
  initialized?: boolean;
  webFetchEnabled?: boolean;
  configLocked?: boolean;
}

export type WorkspaceCapabilityTrustRequestPayload = WorkspaceCapabilityTrustRequest;

export type { WorkspaceCapabilityTrustDecision };

export interface SessionWorkspaceTrustOutcome {
  /**
   * Explicit workspace hooks gate: `true` when trusted, `false` when explicitly denied,
   * hash-mismatched, or in no-workspace (`"none"`), and `undefined` when absent so future
   * hooks added to the workspace can still be evaluated.
   */
  allowWorkspaceHooks: boolean | undefined;
  /**
   * Whether workspace `.spirit/mcp.json` should remain included for this session (`true` when
   * trusted or absent; `false` when explicitly denied, hash-mismatched, or no-workspace).
   */
  allowWorkspaceMcp: boolean;
  /** True only when workspace MCP servers exist and are allowed (so discovery must be awaited). */
  workspaceMcpActive: boolean;
  untrustedCapabilitiesSkipped: boolean;
}

interface PendingTrustRequest {
  /** Session the prompt was routed to (parent/root session for subagents). */
  sessionId: string;
  /** Session that originated the trust check (may differ from `sessionId` for subagents). */
  requesterSessionId: string;
  resolve: (reply: WorkspaceCapabilityTrustReply) => void;
  timer: NodeJS.Timeout;
}

interface ServerSession {
  /** Only the latest contiguous write can be served as a suffix. Never retain its payload. */
  timelineChange?: { revision: number; start: number };
  processTitles?: ProcessGroupTitleService;
  predictions: ComposerPredictionService;
  isolatedMcp?: boolean;
  activeAcpMcp?: ReturnType<import("./acp-mcp.js").AcpMcpBinding>;
  pendingConfigChanges: number;
  info: ServerSessionInfo;
  runtimeResult: ServerRuntimeResult;
  /** A background run owns runtimes it opened, including work detached by the child. */
  backgroundParentId?: string;
  childBlocked?: boolean;
  childError?: string;
  agentTurn?: boolean;
  /** Single writer for active foreground turn state, queue, and turn lifecycle transitions. */
  turns: SessionTurnScheduler;
  pump: NodeJS.Timeout | undefined;
  pumpDirty: boolean;
  polling: boolean;
  cancellingBackgroundWork?: boolean;
  closing: boolean;
  operations: Promise<void>;
  /** Skills activated out-of-turn (slash); consumed by the next turn. */
  pendingActiveSkills: ToolAgentActiveSkill[];
  createParams: CreateSessionParams;
  /** Effective workspace scope / trust gates preserved across `replaceConfig()`. */
  includeWorkspaceScope: boolean;
  allowWorkspaceHooks: boolean | undefined;
  includeWorkspaceMcp: boolean;
  /** Monotonic counter bumped on active-turn / session abort to cancel in-flight workspace moves. */
  abortGeneration: number;
  /** Serializes rewind bookkeeping of tool-written file changes. */
  fileChanges: Promise<unknown>;
  /** Serializes concurrent moveSessionWorkspace calls on this session without deadlocking turn ticks. */
  workspaceMoves: Promise<unknown>;
}

type ArchiveSenders = Pick<RuntimeSubagentSessionArchiveEntry, "externalSenders">;

interface NativeSubagentLink {
  parentSessionId: string;
  parentToolCallId: string;
  stored: StoredSession;
}

export interface SessionManagerCallbacks {
  broadcastComposerPrediction?: (
    sessionId: string,
    prediction: import("@spiritagent/api/types").ComposerPrediction | null,
  ) => void;
  /** Route runtime events to clients attached to this session. */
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
      userTurn?: { text: string; sender?: MessageSender };
    }>,
  ) => void;
  /** Publish user rows at the same boundary as the presentation journal. */
  broadcastUserTurnSubmitted?: (
    sessionId: string,
    turn: UserTurnBroadcast,
    presentationSequence?: number,
    sender?: MessageSender,
  ) => void;
  broadcastTurnFinished: (
    sessionId: string,
    stopReason: TurnStopReason,
    result?: ServerTurnResult,
    clientTurnId?: string,
    options?: { queued?: boolean },
  ) => void;
  /** Broadcast a fresh session projection (throttled by the caller). */
  broadcastSnapshot: (sessionId: string, snapshot: BridgeRuntimeSnapshot) => void;
  /**
   * Route a workspace capability trust prompt to clients; first reply wins.
   * Returning `false` signals that zero recipients received the prompt so the
   * session manager can fail fast with a synthetic denial instead of waiting for timeout.
   */
  broadcastTrustRequest: (
    sessionId: string,
    requestId: string,
    request: WorkspaceCapabilityTrustRequestPayload,
  ) => boolean | void;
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
  broadcastFileChange: (sessionId: string, change: unknown) => void;
  broadcastDesktopTimelineUpdated?: (sessionId: string, revision: number, reset?: boolean) => void;
  /** Session title changes, including automatic and explicit renames. */
  broadcastTitleUpdated?: (
    sessionId: string,
    title: string,
    titleSource?: StoredSessionTitleSource,
  ) => void;
  /** Broadcast when a non-subagent session changes workspace. */
  broadcastSessionWorkspaceChanged?: (params: SessionWorkspaceChangedParams) => void;
  keepAlive?: () => () => void;
  onBackgroundSessionChanged?: (sessionId: string, running: boolean) => void;
  broadcastWorkspacesChanged?: (workspaces: WorkspaceCatalogEntry[]) => void;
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
  deferCatalogRefresh?: boolean;
  title?: string;
  workLocation?: import("@spiritagent/api/work-location").WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  approvalLevel?: ApprovalLevel;
  webFetchEnabled?: boolean;
  modelRef?: StoredSessionModel;
  expectedInstanceHash?: string;
  effort?: EffortToken;
  sessionKind?: ServerSessionKind;
  /** Where the session came from; stored when the session is created. */
  origin?: StoredSessionOrigin;
  dreamScope?: HostDreamScope;
  dreamSourceSession?: HostDreamSourceSessionRef;
  /** Host UI Markdown / rendering hints (Desktop Mermaid). CLI omits. */
  hostUiPromptSection?: string;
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

const TRUST_REQUEST_TIMEOUT_MS = 120_000;
const MCP_TRUST_REFRESH_TIMEOUT_MS = 15_000;
const ABANDONED_DRAFT_AGE_MS = 24 * 60 * 60 * 1000;
const PUMP_INTERVAL_MS = 25;
const WORKTREE_START_TIMEOUT_MS = 60_000;

async function waitForBoundedToolingCache(
  mcpService: { ensureToolingCache(): Promise<void> },
  timeoutMs = MCP_TRUST_REFRESH_TIMEOUT_MS,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      mcpService.ensureToolingCache().catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
  }
}

/**
 * Each live session polls through transient idle windows such as pending approval resolution.
 * Attached clients receive interactive prompts and the first reply wins. When all clients
 * disconnect, release pending interactions so the runtime can continue.
 */
export class SessionManager {
  private readonly sessions = new Map<string, ServerSession>();
  /** Immediate parentSessionId -> known subagent child session IDs (includes uninitialized drafts). */
  private readonly knownSubagentChildrenByParent = new Map<string, Set<string>>();
  /** Cached subagent origin per sessionId to avoid SQLite lookups during ancestor/link walks. */
  private readonly subagentOriginCache = new Map<string, SubagentSessionOrigin | null>();
  /** Cached stored row for live or recently inspected subagent sessions. */
  private readonly storedSubagentRowCache = new Map<string, StoredSession>();
  /** Lazily loaded index of initialized stored subagent sessions (matches listSessions({ kinds: ["subagent"] })). */
  private storedSubagentIndex:
    | {
        byId: Map<string, StoredSession>;
        byParent: Map<string, StoredSession[]>;
      }
    | undefined;
  /** parentSessionId -> childSessionIds whose full archive has already been pushed to current clients. */
  private readonly announcedSubagentArchives = new Map<string, Set<string>>();
  private catalogRevision = 0;
  private readonly attachments = new Map<string, Set<string>>();
  private noClientsRemaining = false;
  private readonly backgroundSessions: BackgroundSessions;
  private readonly unattendedInputs = new Set<string>();
  /** Threads whose client holds the first prompt while it creates a worktree, with an expiry time. */
  private readonly worktreeStarts = new Map<string, number>();
  private readonly pendingTrustRequests = new Map<string, PendingTrustRequest>();
  private readonly titleService = new SessionTitleService();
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
  /** Single authoritative source of existing workspaces (recent + stored sessions). */
  readonly workspaceCatalog: WorkspaceCatalogService;
  private readonly creatingBySessionId = new Map<string, Promise<ServerSessionInfo>>();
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
    this.workspaceCatalog = new WorkspaceCatalogService({
      spiritDataDir,
      store: this.store,
      ...(callbacks.broadcastWorkspacesChanged
        ? { onChanged: callbacks.broadcastWorkspacesChanged }
        : {}),
      ...(callbacks.log ? { log: callbacks.log } : {}),
    });
    this.backgroundSessions = new BackgroundSessions({
      sessions: this,
      exists: (id) =>
        this.sessions.has(id) || this.creatingBySessionId.has(id) || !!this.store.getSession(id),
      keepAlive: () => callbacks.keepAlive?.() ?? (() => {}),
      changed: (sessionId, running) => callbacks.onBackgroundSessionChanged?.(sessionId, running),
      hasPendingWork: (sessionId) => this.hasPendingWork(sessionId),
      release: (sessionId, cancelled) => this.releaseBackgroundSession(sessionId, cancelled),
    });
    this.extensionHostBridge.setDomainHost({
      background: this.backgroundSessions,
      storage: { getDataDirectory: () => this.spiritDataDir },
      models: {
        invoke: async (sender, token, extensionId) => {
          const source = this.requireSession(sender).runtimeResult;
          const call = source.mcpService.takeSessionCall(token, sender);
          if (call.extensionId !== extensionId) throw new Error("Model call owner changed.");
          return invokeModelTool(this.providerRuntime, call);
        },
        list: async (sessionId) =>
          listSessionModels(
            this.providerRuntime,
            sessionId ? this.requireSession(sessionId).runtimeResult : undefined,
          ),
        getSessionModel: async (sessionId) => {
          const session = this.sessions.get(sessionId);
          if (!session || session.closing || session.runtimeResult.unconfiguredReason)
            return undefined;
          const { transportConfig, lastInputTokens } = session.runtimeResult;
          const { instanceId, model, profile } = transportConfig;
          if (!instanceId || !model || (profile && !profile.capabilities.includes("languageModel")))
            return undefined;
          const effort =
            session.runtimeResult.modelRef?.options?.effort ??
            transportConfig.resolveKnobs(lastInputTokens()).effort;
          return {
            modelRef: { providerId: instanceId, name: model },
            ...(effort ? { effort } : {}),
          };
        },
      },
      workspaces: {
        list: () => this.workspaceCatalog.list(),
        onChange: (listener) => this.workspaceCatalog.onChange(listener),
      },
      sessions: {
        get: async (sessionId) => this.getSessionInfo(sessionId),
        setThreadTitle: async (sender, token, title) => {
          const source = this.requireSession(sender).runtimeResult;
          const call = source.mcpService.takeSessionCall(token, sender);
          call.signal?.throwIfAborted();
          if (
            call.toolName !== "set_thread_title" ||
            !isDeepStrictEqual(call.args, { title }) ||
            typeof title !== "string" ||
            !title.trim()
          )
            throw new Error("Invalid thread title request.");
          await this.rename(sender, title);
        },
        createThread: async (sender, token, request) => {
          const source = this.requireSession(sender).runtimeResult;
          const call = source.mcpService.takeSessionCall(token, sender);
          if (call.toolName !== "create_thread" || !isDeepStrictEqual(call.args, request))
            throw new Error("Thread request changed.");
          return this.createThread(sender, call.toolCallId, request, call.signal);
        },
        messageTarget: async (...args) => (await this.messageTarget(...args)).review,
        sendMessage: async (sender, token, request) => {
          const source = this.requireSession(sender).runtimeResult;
          const call = source.mcpService.takeSessionCall(token, sender);
          if (call.toolName !== "send_message" || !isDeepStrictEqual(call.args, request))
            throw new Error("Message request changed.");
          await this.sendMessage(sender, request.thread_id.trim(), request.message, request, call);
        },
        moveWorkspace: (sessionId, target) => this.moveSessionWorkspace(sessionId, target),
      },
    });
  }

  /** Extension-hosted MCP servers running directly in Daemon's single HostExtensionManager. */
  readonly extensionMcpHub = new ExtensionMcpHub();
  private readonly mcpAccessGrantsBySession = new Map<string, McpAccessGrants>();
  private readonly sessionLifecycleListeners = new Map<string, Set<SessionLifecycleListener>>();
  private extensionsReadyPromise: Promise<void> | undefined;
  private readonly extensionLifecycle = new AbortController();
  private readonly extensionOperations = new Set<Promise<void>>();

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

  /** Stored origins describe history. Only live delegation or work it started owns a policy. */
  private backgroundOwner(sessionId: string): string | undefined {
    let current: string | undefined = sessionId;
    const visited = new Set<string>();
    while (current && !visited.has(current)) {
      if (this.backgroundSessions.has(current)) return current;
      visited.add(current);
      const session = this.sessions.get(current);
      current = session?.backgroundParentId;
    }
    return undefined;
  }

  private sessionMcpService(
    sessionId: string,
    workspaceRoot: string,
    hostKind: ServerClientKind,
    includeWorkspace: boolean,
    owner = this.backgroundOwner(sessionId),
  ) {
    // A run may temporarily trust a workspace config. Never put its servers into the
    // shared service, even if the run and an interactive client use the same host kind.
    const trust = owner
      ? {
          sessionId,
          contentHash: () => {
            // Discovery starts before a new or restored session is registered.
            const active = this.sessions.has(sessionId) ? this.backgroundOwner(sessionId) : owner;
            return active
              ? this.backgroundSessions.mcpGrants(active)?.get(path.resolve(workspaceRoot))
              : undefined;
          },
        }
      : undefined;
    return this.mcpRegistry.forWorkspace(workspaceRoot, {
      enableMcpApps: supportsMcpAppsForHostKind(hostKind),
      ...(this.sessions.get(sessionId)?.isolatedMcp ? { isolatedSessionId: sessionId } : {}),
      includeWorkspace,
      ...(trust ? { trust } : {}),
    });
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

  private async trackExtensionOperation(run: () => Promise<void>): Promise<void> {
    if (this.extensionLifecycle.signal.aborted) return;
    const operation = run();
    this.extensionOperations.add(operation);
    try {
      await operation;
    } finally {
      this.extensionOperations.delete(operation);
    }
  }

  /** Startup extensions must be live with no renderer or foreground session attached. */
  startExtensions(): Promise<void> {
    return this.trackExtensionOperation(async () => {
      await this.ensureExtensionsReady();
      await this.activateStartupExtensions();
    });
  }

  private async activateStartupExtensions(): Promise<void> {
    const { signal } = this.extensionLifecycle;
    if (signal.aborted) return;
    const manager = this.extensionRuntime.manager;
    const installed = await manager.list();
    for (const item of installed) {
      if (signal.aborted) return;
      if (
        !item.enabled ||
        !item.manifest.main ||
        !item.manifest.activationEvents?.includes("onStartup")
      )
        continue;
      try {
        await manager.run({
          id: item.id,
          host: this.extensionHostBridge.createHostProxy(item.id),
          logger: console,
          signal,
        });
      } catch (error) {
        if (signal.aborted) return;
        this.callbacks.log?.(
          `[extension:${item.id}] startup failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  /** Serves all enabled `extension`-transport MCP servers directly in Daemon with reverse-RPC host proxies. */
  refreshHostedMcpServers(): Promise<void> {
    return this.trackExtensionOperation(async () => {
      const { signal } = this.extensionLifecycle;
      await this.extensionRuntime.ensureSeeded();
      if (signal.aborted) return;
      const installed = await this.extensionRuntime.manager.list();
      if (signal.aborted) return;
      const isProviderInstanceConfigured =
        await this.providerRuntime.buildProviderInstanceConfiguredPredicate(installed);
      if (signal.aborted) return;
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
      if (
        !moved ||
        live.turns.isTurnActive() ||
        live.runtimeResult.isInitialized() ||
        this.backgroundSessions.has(sessionId) ||
        live.turns.queuedCount() > 0
      ) {
        return this.projectInfo(live);
      }
      await this.destroySession(sessionId);
    }
    return this.createSessionInner(params, params.requireExisting === true);
  }

  private forkDreamCollector(sessionId: string, params: CreateSessionParams) {
    const ref = params.dreamSourceSession;
    const scope = params.dreamScope;
    const source = ref && this.store.getSession(ref.sessionId);
    const route = source?.requestSource;
    // A collector has its own instructions and dream-only tools. Fork the
    // answering model, never the model selected for the source's next turn.
    if (
      !ref ||
      !scope ||
      !source ||
      !route ||
      source.updatedAtUnixMs !== ref.savedAtUnixMs ||
      source.gitBranch !== scope.gitBranch ||
      canonicalizeWorkspaceRoot(source.workspaceRoot) !==
        canonicalizeWorkspaceRoot(scope.workspaceRoot) ||
      canonicalizeWorkspaceRoot(source.workspaceRoot) !==
        canonicalizeWorkspaceRoot(params.workspaceRoot) ||
      !modelRefsEqual(route.model, params.modelRef) ||
      this.sessions.get(source.id)?.turns.isBusy() ||
      this.store.getSession(sessionId)
    ) {
      throw new Error("The dream source or its model changed. Retry collection.");
    }
    const fork = forkSession({
      target: "dream-collector",
      sourceSessionId: source.id,
      targetSessionId: sessionId,
      ...(source.origin?.promptCacheKey ? { promptCacheKey: source.origin.promptCacheKey } : {}),
      snapshot: () => route,
    });
    return {
      origin: { sourceSessionId: source.id, promptCacheKey: fork.promptCacheKey },
      modelRef: fork.snapshot.model,
      expectedInstanceHash: fork.snapshot.instanceHash,
      dreamKnobs: fork.snapshot.knobs,
      requireConfiguredModel: true,
    };
  }

  private async createSessionInner(
    params: CreateSessionParams,
    requireExisting = false,
    backgroundOwner?: string,
  ): Promise<ServerSessionInfo> {
    const sessionId = params.sessionId?.trim() || createSessionId();
    const dream =
      params.sessionKind === "dream-collector" && !requireExisting
        ? this.forkDreamCollector(sessionId, params)
        : undefined;
    if (params.sessionKind !== "dream-collector") {
      await this.ensureExtensionsReady();
    }
    const isNoWorkspace = this.workspaceCatalog.isNoWorkspaceRoot(params.workspaceRoot);
    const includeWorkspaceScope = !isNoWorkspace;
    const allowWorkspaceHooks: boolean | undefined = isNoWorkspace ? false : undefined;
    const includeWorkspaceMcp = !isNoWorkspace;
    const catalogRevision = this.catalogRevision;
    const runtimeResult = await createServerRuntime({
      workspaceRoot: params.workspaceRoot,
      spiritDataDir: this.spiritDataDir,
      sessionId,
      threadId: this.owningThread(sessionId, params.origin?.subagentOrigin),
      ...(params.title?.trim() ? { title: params.title.trim() } : {}),
      ...(requireExisting ? { requireExisting: true } : {}),
      ...(params.requireConfiguredModel ? { requireConfiguredModel: true } : {}),
      ...(params.deferCatalogRefresh ? { deferCatalogRefresh: true } : {}),
      ...(params.origin ? { origin: params.origin } : {}),
      ...(params.workLocation ? { workLocation: params.workLocation } : {}),
      ...(params.worktreePath ? { worktreePath: params.worktreePath } : {}),
      ...(params.worktreeBranch ? { worktreeBranch: params.worktreeBranch } : {}),
      taskOwner: await (this.taskOwner ??= createBackgroundTaskOwner(this.spiritDataDir)),
      ...(params.modelRef ? { modelRef: params.modelRef } : {}),
      ...(params.expectedInstanceHash ? { expectedInstanceHash: params.expectedInstanceHash } : {}),
      ...(!dream && params.effort !== undefined ? { effort: params.effort } : {}),
      ...dream,
      ...(params.sessionKind === "dream-collector"
        ? {
            providerRuntime: this.providerRuntime,
          }
        : {
            mcpService: this.sessionMcpService(
              sessionId,
              params.workspaceRoot,
              params.hostKind,
              includeWorkspaceMcp,
              backgroundOwner,
            ),
            extensionRuntime: this.extensionRuntime,
            providerRuntime: this.providerRuntime,
            extensionHostBridge: this.extensionHostBridge,
          }),
      includeWorkspaceScope,
      ...(allowWorkspaceHooks !== undefined ? { allowWorkspaceHooks } : {}),
      hostKind: params.hostKind,
      approvalLevel: params.approvalLevel ?? "default",
      ...(params.webFetchEnabled !== undefined ? { webFetchEnabled: params.webFetchEnabled } : {}),
      ...(params.sessionKind ? { sessionKind: params.sessionKind } : {}),
      ...(params.dreamScope ? { dreamScope: params.dreamScope } : {}),
      ...(params.dreamSourceSession ? { dreamSourceSession: params.dreamSourceSession } : {}),
      ...(params.hostUiPromptSection ? { hostUiPromptSection: params.hostUiPromptSection } : {}),
      basicInfoHost: resolveBasicInfoHost(params),
      onEvent: (event, sequence) => this.handleRuntimeEvent(sessionId, event, sequence),
      onFileChange: (change) => this.recordFileChange(sessionId, change),
      onPersisted: () => {
        if (this.sessions.get(sessionId)?.info.sessionKind === "subagent") {
          this.syncStoredSubagentFromStore(sessionId);
        }
      },
      requestWorkspaceCapabilityTrust: (request) =>
        this.requestWorkspaceCapabilityTrust(sessionId, request),
      ...(this.callbacks.log ? { log: this.callbacks.log } : {}),
    }).catch(async (error: unknown) => {
      await this.mcpRegistry.disposeSession(sessionId);
      throw error;
    });
    this.attachDesktopMcpUiOpener(sessionId, runtimeResult, params.hostKind);

    const subagentOrigin = runtimeResult.origin?.subagentOrigin;
    const info: ServerSessionInfo = {
      sessionId,
      workspaceRoot: runtimeResult.workspaceRoot,
      hostKind: params.hostKind,
      createdAt: new Date().toISOString(),
      ...(runtimeResult.title ? { title: runtimeResult.title } : {}),
      isBusy: false,
      approvalLevel: params.approvalLevel ?? "default",
      ...(runtimeResult.transportConfig.instanceId
        ? { providerId: runtimeResult.transportConfig.instanceId }
        : {}),
      model: runtimeResult.transportConfig.model,
      queuedTurns: 0,
      attachmentCount: 0,
      restoredFromDisk: runtimeResult.restoredFromDisk,
      initialized: runtimeResult.isInitialized(),
      webFetchEnabled: runtimeResult.transportConfig.webFetchEnabled !== false,
      workLocation: runtimeResult.workLocation,
      ...(runtimeResult.worktreePath ? { worktreePath: runtimeResult.worktreePath } : {}),
      ...(runtimeResult.worktreeBranch ? { worktreeBranch: runtimeResult.worktreeBranch } : {}),
      sessionKind: runtimeResult.sessionKind,
      ...(subagentOrigin ? { subagentOrigin } : {}),
    };
    const session: ServerSession = {
      info,
      runtimeResult,
      ...(backgroundOwner ? { backgroundParentId: backgroundOwner } : {}),
      pendingConfigChanges: 0,
      predictions: new ComposerPredictionService({
        readSource: () => this.store.readComposerPredictionSource(sessionId),
        writeSource: (source) => this.store.setComposerPredictionSource(sessionId, source),
        ready: (needsModel) =>
          !session.closing &&
          !session.pendingConfigChanges &&
          !session.turns.isBusy() &&
          !session.turns.queuedCount() &&
          !session.turns.hasPendingInput() &&
          !session.runtimeResult.runtime.hasPendingBackgroundTaskNotifications() &&
          (!needsModel || !session.runtimeResult.unconfiguredReason) &&
          session.runtimeResult.runtime.history().length > 0,
        enabled: async () => {
          const config = await this.providerRuntime.readConfig();
          return config.kind === "extension" && config.config["composerPredictions"] !== false;
        },
        sample: (signal, completed) =>
          session.runtimeResult.predictComposerMessage(
            signal,
            completed,
            session.runtimeResult.requestSource,
          ),
        publish: (prediction) =>
          this.callbacks.broadcastComposerPrediction?.(sessionId, prediction),
      }),
      turns: this.createTurnScheduler(sessionId, () => session),
      pump: undefined,
      pumpDirty: false,
      polling: false,
      closing: false,
      operations: Promise.resolve(),
      pendingActiveSkills: [],
      createParams: {
        ...params,
        ...(runtimeResult.modelRef ? { modelRef: runtimeResult.modelRef } : {}),
        workspaceRoot: runtimeResult.workspaceRoot,
        workLocation: runtimeResult.workLocation,
        ...(runtimeResult.worktreePath ? { worktreePath: runtimeResult.worktreePath } : {}),
        ...(runtimeResult.worktreeBranch ? { worktreeBranch: runtimeResult.worktreeBranch } : {}),
      },
      includeWorkspaceScope,
      allowWorkspaceHooks,
      includeWorkspaceMcp,
      abortGeneration: 0,
      fileChanges: Promise.resolve(),
      workspaceMoves: Promise.resolve(),
    };
    if (
      (info.hostKind === "web" || info.hostKind === "desktop") &&
      (info.sessionKind === "default" || info.sessionKind === "side-chat")
    ) {
      session.processTitles = new ProcessGroupTitleService({
        read: () => this.store.readProcessGroupTitles(sessionId),
        sequence: () => this.store.processGroupSequence(sessionId),
        capture: () =>
          session.closing || session.pendingConfigChanges
            ? undefined
            : session.runtimeResult.captureProcessGroupSampler(),
        publish: (entry) => {
          if (session.closing || this.sessions.get(sessionId) !== session) return;
          this.store.saveProcessGroupTitle(sessionId, entry);
          this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
        },
      });
    }
    runtimeResult.runtime.setThreadMessageSource(() => session.turns.takeThreadMessages());
    this.sessions.set(sessionId, session);
    if (info.sessionKind === "subagent" || info.subagentOrigin) {
      this.syncStoredSubagentFromStore(sessionId);
    }
    this.bindSessionAccess(session, runtimeResult);
    this.syncPump(session);
    // Discovery can finish between the initial archive read and registration in sessions.
    if (runtimeResult.unconfiguredError && catalogRevision !== this.catalogRevision) {
      await this.rebindReadySessions([session]).catch((error: unknown) => {
        this.callbacks.log?.(
          `[spirit-server] session refresh after catalog update failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
    return { ...info };
  }

  setComposerPredictionInterest(sessionId: string, clientId: string, active: boolean): void {
    this.requireSession(sessionId).predictions.interest(clientId, active);
  }

  private createTurnScheduler(
    sessionId: string,
    getSession: () => ServerSession,
  ): SessionTurnScheduler {
    return new SessionTurnScheduler({
      getRuntimeResult: () => getSession().runtimeResult,
      serialize: (action, allowClosing) =>
        this.serializeSession(getSession(), action, allowClosing),
      rebindModel: async (isStillCurrent, change) => {
        const session = getSession();
        const model = change?.model ?? session.runtimeResult.modelRef;
        if (!model) throw new Error("No active model configured.");
        const ensureCurrent = () => {
          if (session.closing || !isStillCurrent()) throw new Error("The message was cancelled.");
          assertRecipientModel(change ? change.previous : model, session.runtimeResult.modelRef);
        };
        ensureCurrent();
        session.predictions.stop();
        session.processTitles?.stop();
        const fresh = await this.reconfigureSessionWorkspace(session, session.info.workspaceRoot, {
          model,
          includeWorkspaceScope: session.includeWorkspaceScope,
          ...(session.allowWorkspaceHooks !== undefined
            ? { allowWorkspaceHooks: session.allowWorkspaceHooks }
            : {}),
          includeWorkspaceMcp: session.includeWorkspaceMcp,
          beforeReplace: ensureCurrent,
        });
        session.runtimeResult = fresh;
        session.createParams.modelRef = model;
        delete session.createParams.effort;
        session.info.model = model.name;
        session.info.providerId = model.providerId;
        await fresh.persist();
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
      },
      onTurnStarting: (turn) => {
        const session = getSession();
        if (turn.acpMcp) {
          if (session.info.sessionKind === "dream-collector")
            throw new Error("Cannot bind MCP servers to this session.");
          session.isolatedMcp = true;
        }
        if (
          !turn.threadMessage &&
          (this.backgroundSessions.takeOver(sessionId) || session.backgroundParentId)
        ) {
          delete session.backgroundParentId;
          return this.restoreSessionBindings(session);
        }
        if (turn.acpMcp) return this.syncSessionMcpService(session);
      },
      prepareUserTurnStart: async (turn, isStillCurrent, signal) => {
        const session = getSession();
        if (session.info.sessionKind !== "dream-collector") {
          const { mcpService } = session.runtimeResult;
          if (turn.acpMcp) {
            if (!isStillCurrent()) return null;
            session.activeAcpMcp = turn.acpMcp(mcpService, session.info.workspaceRoot);
          }
          await mcpService.waitForInitialToolingCache(undefined, signal);
          if (!isStillCurrent()) {
            return null;
          }
        }
        await session.runtimeResult.toolExecutor.refreshCaches();
        if (!isStillCurrent()) {
          return null;
        }
        // Skills activated out-of-turn (slash) merge with per-turn activations.
        const pending = turn.threadMessage ? [] : (session.pendingActiveSkills ?? []);
        const merged = [...pending, ...(turn.activeSkills ?? [])];
        const seen = new Set<string>();
        const activeSkills = merged.filter((skill) => {
          if (seen.has(skill.id)) {
            return false;
          }
          seen.add(skill.id);
          return true;
        });
        const daemonTitled = await this.recordTurnStart(session, turn);
        if (!isStillCurrent()) {
          return null;
        }
        if (!turn.threadMessage) session.pendingActiveSkills = [];
        // Arm the title fork before streaming starts. Some transports emit
        // immediately and others defer even opening the request until a poll.
        const profile = session.runtimeResult.transportConfig.profile;
        if (daemonTitled && (!profile || profile.capabilities.includes("languageModel"))) {
          this.scheduleSessionTitleGenerationIfNeeded(session);
        }
        return { activeSkills };
      },
      messageSender: (senderThreadId) => this.messageSender(senderThreadId, sessionId),
      onUserTurnBroadcast: (turn, presentationSequence, sender) => {
        if (sender?.kind !== "internal") getSession().processTitles?.finish();
        const { acpMcp: _privateBinding, ...visible } = turn;
        this.callbacks.broadcastUserTurnSubmitted?.(
          sessionId,
          visible,
          presentationSequence,
          sender,
        );
        const session = getSession();
        if (
          session.info.subagentOrigin &&
          session.runtimeResult.runtime.history().some((m) => m.role === "user")
        ) {
          // Preserve the boundary between the preceding function outputs and this user row.
          this.broadcastNativeSubagentEvents(session, session.runtimeResult.runtime.drainEvents(), {
            text: turn.text,
            ...(sender ? { sender } : {}),
          });
        }
      },
      onUserTurnStarted: (turn) => {
        const session = getSession();
        session.agentTurn = Boolean(turn.threadMessage);
        delete session.childError;
        this.notifyAncestors(session);
        if (session.agentTurn && session.info.sessionKind === "default")
          this.callbacks.onBackgroundSessionChanged?.(sessionId, true);
      },
      onActiveTurnFinished: (stopReason, result, clientTurnId, manualSummary) => {
        const session = getSession();
        session.processTitles?.finish();
        if (
          result?.kind === "completed" &&
          result.assistantText.trim() &&
          session.info.sessionKind !== "dream-collector"
        ) {
          this.store.saveForkPoint(sessionId, result.assistantText);
        } else if (manualSummary?.trim()) {
          this.store.saveForkPoint(sessionId, { compaction: manualSummary });
        }
        if (session.info.sessionKind === "subagent") {
          this.syncStoredSubagentFromStore(sessionId);
        }
        this.callbacks.broadcastTurnFinished(sessionId, stopReason, result, clientTurnId);
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
        this.emitSessionLifecycle(sessionId, {
          kind: "turn-finished",
          stopReason,
          ...(result ? { result } : {}),
        });
        if (result?.kind === "failed") session.childError = result.error;
        if (session.info.subagentOrigin) {
          this.broadcastNativeSubagentEvents(
            session,
            session.runtimeResult.runtime.drainEvents(),
            undefined,
            { includeArchive: true },
          );
        }
        this.notifyAncestors(session);
        if (session.agentTurn && session.info.sessionKind === "default")
          this.callbacks.onBackgroundSessionChanged?.(sessionId, false);
        if (
          !session.closing &&
          !session.agentTurn &&
          !session.backgroundParentId &&
          (session.info.sessionKind === "default" || session.info.sessionKind === "side-chat") &&
          !session.turns.queuedCount() &&
          (session.runtimeResult.requestSource ||
            (result?.kind === "completed" && result.suggestion !== undefined))
        ) {
          session.predictions.settled(
            result?.kind === "completed",
            result?.kind === "completed" ? result.suggestion : undefined,
          );
        }
        delete session.agentTurn;
        this.syncPump(session);
      },
      onQueuedTurnFinished: (stopReason, result, clientTurnId, options) => {
        const session = getSession();
        this.callbacks.broadcastTurnFinished(sessionId, stopReason, result, clientTurnId, options);
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
        this.syncPump(session);
      },
      onSnapshotChanged: () => {
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(getSession()));
      },
      onBusyChanged: (isBusy) => {
        const session = getSession();
        const wasBusy = session.info.isBusy;
        session.info.isBusy = isBusy;
        if (isBusy) {
          session.predictions.invalidate();
          session.runtimeResult.clearAgentRequest();
          this.ensurePump(session);
        } else if (wasBusy) {
          session.activeAcpMcp?.release();
          delete session.activeAcpMcp;
          // A cancelled or locally handled turn may never contact the provider.
          session.runtimeResult.cancelPendingRequestFork();
          session.runtimeResult.requestSource = session.runtimeResult.captureRequestSource();
        }
      },
      onPersistError: (error) => {
        this.callbacks.broadcastRuntimeEvent(sessionId, {
          kind: "background-task-error",
          error: error instanceof Error ? error.message : String(error),
        });
      },
      ...(this.callbacks.log ? { log: this.callbacks.log } : {}),
    });
  }

  private async startSubagentHooks(parent: ServerSession, child: ServerSession, message: string) {
    const runtime = parent.runtimeResult.runtime;
    const task = {
      subagentSessionId: child.info.sessionId,
      subagentType: "generalPurpose",
      task: message,
      workspaceRoot: child.info.workspaceRoot,
    };
    await runtime.runSubagentStartHook(task);
    const stop = this.watchSessionLifecycle(child.info.sessionId, (event) => {
      if (event.kind !== "turn-finished" && event.kind !== "closed") return;
      stop();
      const result = event.kind === "turn-finished" ? event.result : undefined;
      void this.trackExtensionOperation(() =>
        runtime.runSubagentEndHook({
          ...task,
          status:
            event.kind === "closed" || event.stopReason === "cancelled"
              ? "aborted"
              : event.stopReason === "failed"
                ? "error"
                : "completed",
          ...(result
            ? { summary: result.kind === "completed" ? result.assistantText : result.error }
            : {}),
        }),
      ).catch((error) => this.callbacks.log?.("Subagent end hook failed: " + String(error)));
    });
  }

  messageSender(senderId: string, recipientId: string): MessageSender {
    // A user thread made by `create_thread` shares its creator's root but is its own owner.
    const threadId = this.owningThread(senderId);
    if (threadId === this.owningThread(recipientId)) return { kind: "internal" };
    const title = this.threadTitle(threadId);
    return { kind: "thread", threadId, ...(title ? { title } : {}) };
  }

  /**
   * Resolves a sender found in model history. A fork inherits messages from the source's subagents,
   * which it does not own, so the fork records them.
   */
  historySender(senderId: string, recipientId: string): MessageSender {
    const inherited = this.originFor(recipientId)?.internalSenders?.includes(senderId);
    return inherited ? { kind: "internal" } : this.messageSender(senderId, recipientId);
  }

  /** Threads of other owners that wrote to `recipientId`. A missing sender is internal. */
  externalSenders(
    history: RuntimeSubagentSessionArchiveEntry["llmHistory"],
    recipientId: string,
  ): ArchiveSenders {
    const seen = new Set<string>();
    const externalSenders: NonNullable<RuntimeSubagentSessionArchiveEntry["externalSenders"]> = {};
    for (const message of history) {
      if (message.role !== "user") continue;
      const senderId = senderThreadIdOfUserMessage(llmMessageTextContent(message.content));
      if (!senderId || seen.has(senderId)) continue;
      seen.add(senderId);
      const sender = this.messageSender(senderId, recipientId);
      if (sender.kind === "thread") {
        const { kind: _kind, ...thread } = sender;
        externalSenders[senderId] = thread;
      }
    }
    return Object.keys(externalSenders).length ? { externalSenders } : {};
  }

  threadTitle(threadId: string): string | undefined {
    const session = this.sessions.get(threadId);
    return (session?.info.title ?? this.store.getSession(threadId)?.title)?.trim() || undefined;
  }

  private threadRoot(sessionId: string): string {
    return this.originFor(sessionId)?.threadRootId ?? sessionId;
  }

  private originFor(sessionId: string) {
    return (
      this.sessions.get(sessionId)?.runtimeResult.origin ?? this.store.getSession(sessionId)?.origin
    );
  }

  private recipient(senderId: string, targetId: string) {
    this.requireSession(senderId);
    const target = this.sessions.get(targetId);
    const saved = target ? undefined : this.store.getSession(targetId);
    if (
      (!target && !saved) ||
      target?.closing ||
      (target?.info.sessionKind ?? saved?.kind) === "dream-collector"
    ) {
      throw new Error("Unknown recipient thread.");
    }
    return { target, saved };
  }

  private async messageTarget(
    senderId: string,
    targetId: string,
    input: SpiritThreadModelSelection = {},
    signal?: AbortSignal,
  ) {
    const { target, saved } = this.recipient(senderId, targetId);
    const title = target?.info.title ?? saved?.title;
    const current =
      target?.turns.pendingThreadModel() ?? target?.runtimeResult.modelRef ?? saved?.modelRef;
    const change = await resolveThreadModel(
      this.providerRuntime,
      input,
      current,
      target?.runtimeResult.lastInputTokens(),
      signal,
    );
    const changesProvider =
      change &&
      (current?.providerId !== change.model.providerId ||
        current.instanceHash !== change.model.instanceHash);
    const sameTree = this.threadRoot(senderId) === this.threadRoot(targetId);
    return {
      change,
      review: {
        sameTree,
        ...(title ? { title } : {}),
        ...(changesProvider
          ? {
              providerChange: {
                provider: change.providerDisplayName,
                model: change.modelDisplayName,
              },
            }
          : {}),
        ...(!sameTree || changesProvider
          ? {
              approvalToken: threadApprovalToken(senderId, targetId, current, change),
            }
          : {}),
      },
    };
  }

  async sendMessage(
    senderId: string,
    targetId: string,
    message: string,
    selection: SpiritThreadModelSelection = {},
    authorization?: { approved: boolean; approvalToken?: string; signal?: AbortSignal },
  ): Promise<void> {
    this.recipient(senderId, targetId);
    if (!message.trim()) throw new Error("A message is required.");
    if (!this.sessions.has(targetId)) {
      const sender = this.requireSession(senderId);
      await this.resumeSession(targetId, sender.info.workspaceRoot, sender.info.hostKind);
    }
    const target = this.requireSession(targetId);
    await target.turns.receiveThreadMessage(
      message,
      senderId,
      async () => {
        const { review, change } = await this.messageTarget(
          senderId,
          targetId,
          selection,
          authorization?.signal,
        );
        // This runs inside the recipient's delivery queue. An earlier message can change
        // the effective provider while the caller is waiting for approval.
        if (authorization?.approvalToken && authorization.approvalToken !== review.approvalToken)
          throw new Error("The recipient changed. Request approval again.");
        if (review.providerChange && (!authorization?.approved || !authorization.approvalToken))
          throw new Error("Changing the recipient's provider requires explicit approval.");
        if (
          !review.sameTree &&
          authorization &&
          !authorization.approved &&
          this.requireSession(senderId).runtimeResult.approvalLevelSnapshot() !== "bypass-approval"
        )
          throw new Error("Cross-tree messaging requires approval.");
        return change;
      },
      authorization?.signal,
    );
    this.ensurePump(target, { immediate: true });
  }

  async createThread(
    parentSessionId: string,
    parentToolCallId: string,
    request: Parameters<DesktopExtensionHostSessions["createThread"]>[2],
    signal?: AbortSignal,
  ): Promise<DesktopExtensionSessionInfo> {
    signal?.throwIfAborted();
    const parent = this.requireSession(parentSessionId);
    if (
      !parentToolCallId.trim() ||
      !request.message.trim() ||
      !["user", "subagent"].includes(request.kind)
    )
      throw new Error("Invalid thread request.");
    const current = parent.runtimeResult.modelRef;
    const selection = await resolveThreadModel(
      this.providerRuntime,
      request,
      current,
      undefined,
      signal,
    );
    signal?.throwIfAborted();
    const inheritedModel = selection?.model ?? current;
    if (!inheritedModel) throw new Error("Choose an exact model ID from tools.spirit.models.");
    const backgroundOwner = this.backgroundOwner(parentSessionId);
    const child = request.kind === "subagent";
    const target = await this.createSessionInner(
      {
        workspaceRoot: parent.info.workspaceRoot,
        hostKind: parent.info.hostKind,
        sessionKind: child ? "subagent" : "default",
        requireConfiguredModel: true,
        ...(request.title?.trim() ? { title: request.title.trim() } : {}),
        origin: {
          threadRootId: this.threadRoot(parentSessionId),
          ...(child ? { subagentOrigin: { parentSessionId, parentToolCallId } } : {}),
        },
        modelRef: { ...inheritedModel, selectedByThread: true },
        approvalLevel: parent.runtimeResult.approvalLevelSnapshot(),
        ...(parent.createParams.hostUiPromptSection
          ? { hostUiPromptSection: parent.createParams.hostUiPromptSection }
          : {}),
        ...(parent.createParams.basicInfoHost
          ? { basicInfoHost: parent.createParams.basicInfoHost }
          : {}),
      },
      false,
      backgroundOwner,
    );
    const session = this.requireSession(target.sessionId);
    try {
      const submit = async () => {
        signal?.throwIfAborted();
        if (child) {
          await this.startSubagentHooks(parent, session, request.message);
          signal?.throwIfAborted();
        }
        const threadMessage = await session.runtimeResult.runtime.prepareThreadMessage(
          request.message,
          parentSessionId,
        );
        await session.turns.startUserTurn(
          {
            threadMessage,
            text: request.message,
            explicitImages: [],
            explicitWorkspaceFiles: [],
            activeSkills: [],
          },
          signal,
        );
      };
      await this.serializeSession(session, async () => {
        if (request.worktree) {
          await this.setSessionWorktree(target.sessionId, {
            task: request.message,
            ...(signal ? { signal } : {}),
            submit,
          });
        } else {
          await submit();
        }
      });
      this.syncPump(session);
      if (child) parent.processTitles?.confirmSubagent(parentToolCallId);
      return this.projectExtensionSessionInfo(session);
    } catch (error) {
      await this.destroySession(target.sessionId);
      await this.store.deleteSession(target.sessionId);
      this.removeStoredSubagentFromIndex(target.sessionId);
      throw error;
    }
  }

  /** Workspace discovery, tool execution and prompt assembly share the same service. */
  private async syncSessionMcpService(session: ServerSession): Promise<void> {
    const { sessionId, workspaceRoot, hostKind } = session.info;
    const owner = this.backgroundOwner(sessionId);
    const service = this.sessionMcpService(
      sessionId,
      workspaceRoot,
      hostKind,
      session.includeWorkspaceMcp,
      owner,
    );
    if (session.runtimeResult.mcpService === service) return;
    session.runtimeResult = await this.reconfigureSessionWorkspace(session, workspaceRoot, {
      includeWorkspaceScope: session.includeWorkspaceScope,
      ...(session.allowWorkspaceHooks !== undefined
        ? { allowWorkspaceHooks: session.allowWorkspaceHooks }
        : {}),
      includeWorkspaceMcp: session.includeWorkspaceMcp,
    });
    if (!owner && !session.isolatedMcp) await this.mcpRegistry.disposeSession(sessionId);
  }

  private async restoreSessionBindings(session: ServerSession): Promise<void> {
    const previous = session.runtimeResult.approvalLevelSnapshot();
    this.bindSessionAccess(session, session.runtimeResult);
    if (session.runtimeResult.approvalLevelSnapshot() !== previous) {
      await session.runtimeResult.persist();
    }
    await this.syncSessionMcpService(session);
  }

  setWorktreeStarting(sessionId: string, active: boolean): void {
    const session = this.requireSession(sessionId);
    if (!active) {
      this.worktreeStarts.delete(sessionId);
      return;
    }
    if (session.turns.isBusy()) throw new Error("Cannot start a worktree during an active turn.");
    // Reopening the draft in its new workspace replaces the session before the first prompt.
    this.worktreeStarts.set(sessionId, Date.now() + WORKTREE_START_TIMEOUT_MS);
  }

  async generateWorktreeNames(
    sessionId: string,
    input: { task: string; baseBranch: string; repoRoot: string },
  ) {
    const session = this.requireSession(sessionId);
    if (session.turns.isBusy()) throw new Error("Cannot name a worktree during an active turn.");
    this.worktreeStarts.set(sessionId, Infinity);
    try {
      const names = await session.runtimeResult.generateWorktreeNames(
        input,
        session.runtimeResult.requestSource,
      );
      // The client submits the prompt next, unless creating the worktree fails.
      this.worktreeStarts.set(sessionId, Date.now() + WORKTREE_START_TIMEOUT_MS);
      return names;
    } catch (error) {
      this.worktreeStarts.delete(sessionId);
      throw error;
    }
  }

  async setSessionWorktree(
    sessionId: string,
    options: { task?: string; signal?: AbortSignal; submit?: () => Promise<void> } = {},
  ): Promise<ServerSessionInfo> {
    options.signal?.throwIfAborted();
    const session = this.requireSession(sessionId);
    if (session.info.workLocation === "worktree" && session.info.worktreePath) {
      await options.submit?.();
      return session.info;
    }
    if (session.turns.isBusy()) {
      throw new Error("The target session is busy; wait for the current turn to finish.");
    }
    const boot = await prepareThreadWorktree({
      parentWorkspaceRoot: session.info.workspaceRoot,
      generateWorktreeNames: (request) =>
        session.runtimeResult.generateWorktreeNames(request, session.runtimeResult.requestSource),
      task: options.task?.trim() || session.info.title?.trim() || "Continue session",
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const previousRoot = session.info.workspaceRoot;
    let switched = false;
    try {
      options.signal?.throwIfAborted();
      const fresh = await this.reconfigureSessionWorkspace(session, boot.worktreePath, {
        beforeReplace: () => options.signal?.throwIfAborted(),
      });
      switched = true;
      session.runtimeResult = fresh;
      session.info.workspaceRoot = boot.worktreePath;
      session.info.workLocation = "worktree";
      session.info.worktreePath = boot.worktreePath;
      session.info.worktreeBranch = boot.branchName;
      session.createParams.workspaceRoot = boot.worktreePath;
      session.createParams.workLocation = "worktree";
      session.createParams.worktreePath = boot.worktreePath;
      session.createParams.worktreeBranch = boot.branchName;
      fresh.workLocation = "worktree";
      fresh.worktreePath = boot.worktreePath;
      fresh.worktreeBranch = boot.branchName;
      await fresh.persist();
      if (session.info.sessionKind === "subagent") {
        this.syncStoredSubagentFromStore(sessionId);
      }
      // A new thread only owns its checkout once its first prompt is accepted.
      await options.submit?.();
      boot.markStarted();
    } catch (error) {
      const cleanup: Promise<unknown>[] = [boot.rollback()];
      if (switched) {
        cleanup.push(
          this.reconfigureSessionWorkspace(session, previousRoot).then(async (restored) => {
            session.runtimeResult = restored;
            session.info.workspaceRoot = previousRoot;
            session.info.workLocation = "local";
            delete session.info.worktreePath;
            delete session.info.worktreeBranch;
            session.createParams.workspaceRoot = previousRoot;
            session.createParams.workLocation = "local";
            delete session.createParams.worktreePath;
            delete session.createParams.worktreeBranch;
            restored.workLocation = "local";
            delete restored.worktreePath;
            delete restored.worktreeBranch;
            await restored.persist();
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

  private projectExtensionSessionInfo(session: ServerSession): DesktopExtensionSessionInfo {
    const isNoWorkspace = this.workspaceCatalog.isNoWorkspaceRoot(session.info.workspaceRoot);
    return {
      sessionId: session.info.sessionId,
      sessionKind: session.info.sessionKind,
      workspaceRoot: session.info.workspaceRoot,
      workspaceBinding: isNoWorkspace ? "none" : "workspace",
      workLocation: session.info.workLocation === "worktree" ? "worktree" : "local",
      ...(session.info.worktreePath ? { worktreePath: session.info.worktreePath } : {}),
      ...(session.info.worktreeBranch ? { worktreeBranch: session.info.worktreeBranch } : {}),
    };
  }

  getSessionInfo(sessionId: string): DesktopExtensionSessionInfo | undefined {
    const trimmed = sessionId.trim();
    if (!trimmed) {
      return undefined;
    }
    const session = this.sessions.get(trimmed);
    if (!session || session.closing) {
      return undefined;
    }
    return this.projectExtensionSessionInfo(session);
  }

  /**
   * Moves a live session (including mid-turn / inside Code Mode or a subagent session) to another
   * existing workspace root or to no-workspace (`homedir()`).
   */
  async moveSessionWorkspace(
    sessionId: string,
    target: DesktopExtensionWorkspaceTarget,
  ): Promise<DesktopExtensionMoveSessionWorkspaceResult> {
    const session = this.requireSession(sessionId);
    const run = session.workspaceMoves.then(
      () => this.moveSessionWorkspaceExclusive(session, target),
      () => this.moveSessionWorkspaceExclusive(session, target),
    );
    session.workspaceMoves = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  private async moveSessionWorkspaceExclusive(
    session: ServerSession,
    target: DesktopExtensionWorkspaceTarget,
  ): Promise<DesktopExtensionMoveSessionWorkspaceResult> {
    if (session.closing) {
      throw new DomainError("session_not_found", `Session is closing: ${session.info.sessionId}`);
    }
    const sessionId = session.info.sessionId;
    const abortGenAtStart = session.abortGeneration;
    const previousWorkspaceRoot = session.info.workspaceRoot;
    const previousWorkspaceBinding: "workspace" | "none" = this.workspaceCatalog.isNoWorkspaceRoot(
      previousWorkspaceRoot,
    )
      ? "none"
      : "workspace";

    let targetRoot: string;
    let isNoWorkspace: boolean;
    if (target.kind === "none") {
      targetRoot = path.resolve(homedir());
      isNoWorkspace = true;
    } else {
      const requested = target.workspaceRoot?.trim();
      if (!requested) {
        throw new DomainError("invalid_workspace", "Target workspace path is required.");
      }
      const requestedKey = normalizeWorkspaceCatalogKey(requested);
      const existing = await this.workspaceCatalog.list();
      if (session.closing) {
        throw new DomainError(
          "session_not_found",
          `Session closed during workspace move: ${sessionId}`,
        );
      }
      if (session.abortGeneration !== abortGenAtStart) {
        throw new DomainError("aborted", `Workspace move aborted: ${sessionId}`);
      }
      const matched = existing.find(
        (entry) => normalizeWorkspaceCatalogKey(entry.path) === requestedKey,
      );
      if (!matched) {
        throw new DomainError(
          "invalid_workspace",
          `Workspace does not exist in known workspaces: ${requested}`,
          { workspaceRoot: requested },
        );
      }
      targetRoot = matched.path;
      isNoWorkspace = false;
    }

    const sameRoot =
      normalizeWorkspaceCatalogKey(previousWorkspaceRoot) ===
      normalizeWorkspaceCatalogKey(targetRoot);
    if (sameRoot && session.info.workLocation !== "worktree") {
      return {
        unchanged: true,
        previousWorkspaceRoot,
        previousWorkspaceBinding,
        session: this.projectExtensionSessionInfo(session),
      };
    }

    let allowWorkspaceHooks: boolean | undefined = isNoWorkspace ? false : undefined;
    let includeWorkspaceMcp = !isNoWorkspace;
    let workspaceMcpActive = false;
    let untrustedCapabilitiesSkipped = false;

    if (!isNoWorkspace) {
      const trust = await this.ensureSessionWorkspaceTrust(sessionId, targetRoot);
      allowWorkspaceHooks = trust.allowWorkspaceHooks;
      includeWorkspaceMcp = trust.allowWorkspaceMcp;
      workspaceMcpActive = trust.workspaceMcpActive;
      untrustedCapabilitiesSkipped = trust.untrustedCapabilitiesSkipped;
    }

    if (session.closing) {
      throw new DomainError(
        "session_not_found",
        `Session closed during workspace move: ${sessionId}`,
      );
    }
    if (session.abortGeneration !== abortGenAtStart) {
      throw new DomainError("aborted", `Workspace move aborted: ${sessionId}`);
    }

    const fresh = await this.reconfigureSessionWorkspace(session, targetRoot, {
      allowWhileBusy: true,
      includeWorkspaceScope: !isNoWorkspace,
      ...(allowWorkspaceHooks !== undefined ? { allowWorkspaceHooks } : {}),
      includeWorkspaceMcp,
      workLocation: "local",
      beforeReplace: () => {
        if (session.closing) {
          throw new DomainError(
            "session_not_found",
            `Session closed during workspace move: ${sessionId}`,
          );
        }
        if (session.abortGeneration !== abortGenAtStart) {
          throw new DomainError("aborted", `Workspace move aborted: ${sessionId}`);
        }
      },
    });

    // Swap live session metadata synchronously right after runtime.replaceHostOptions landed,
    // before any further await so pump/snapshot/dispose never observe stale bindings.
    session.runtimeResult = fresh;
    session.info.workspaceRoot = targetRoot;
    session.info.workLocation = "local";
    delete session.info.worktreePath;
    delete session.info.worktreeBranch;
    session.createParams.workspaceRoot = targetRoot;
    session.createParams.workLocation = "local";
    delete session.createParams.worktreePath;
    delete session.createParams.worktreeBranch;
    fresh.workLocation = "local";
    delete fresh.worktreePath;
    delete fresh.worktreeBranch;

    if (session.closing) {
      throw new DomainError(
        "session_not_found",
        `Session closed during workspace move: ${sessionId}`,
      );
    }

    if (workspaceMcpActive) {
      await waitForBoundedToolingCache(fresh.mcpService);
      if (session.closing) {
        throw new DomainError(
          "session_not_found",
          `Session closed during workspace move: ${sessionId}`,
        );
      }
      await fresh.toolExecutor.refreshCaches();
      if (session.closing) {
        throw new DomainError(
          "session_not_found",
          `Session closed during workspace move: ${sessionId}`,
        );
      }
    }

    const gitBranch = isNoWorkspace
      ? undefined
      : await readCurrentGitBranch(targetRoot).catch(() => undefined);
    if (session.closing) {
      throw new DomainError(
        "session_not_found",
        `Session closed during workspace move: ${sessionId}`,
      );
    }
    const updatedAtUnixMs = Date.now();
    await fresh.persist();
    if (session.closing) {
      throw new DomainError(
        "session_not_found",
        `Session closed during workspace move: ${sessionId}`,
      );
    }
    this.store.updateSession(sessionId, {
      workspaceRoot: targetRoot,
      workLocation: "local",
      worktreePath: null,
      worktreeBranch: null,
      gitBranch: gitBranch ?? null,
      updatedAtUnixMs,
    });
    if (session.info.sessionKind === "subagent") {
      this.syncStoredSubagentFromStore(sessionId);
    }

    this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
    if (session.info.sessionKind !== "subagent") {
      this.callbacks.broadcastSessionWorkspaceChanged?.({
        sessionId,
        sessionKind: session.info.sessionKind,
        previousWorkspaceRoot,
        workspaceRoot: targetRoot,
        workspaceBinding: isNoWorkspace ? "none" : "project",
        workLocation: "local",
        ...(gitBranch ? { gitBranch } : {}),
        updatedAtUnixMs,
      });
    }
    void this.workspaceCatalog.notifyIfChanged().catch(() => {});

    return {
      unchanged: false,
      previousWorkspaceRoot,
      previousWorkspaceBinding,
      session: this.projectExtensionSessionInfo(session),
      ...(untrustedCapabilitiesSkipped ? { untrustedCapabilitiesSkipped: true } : {}),
    };
  }

  private async reconfigureSessionWorkspace(
    session: ServerSession,
    workspaceRoot: string,
    options: {
      allowWhileBusy?: boolean;
      includeWorkspaceScope?: boolean;
      allowWorkspaceHooks?: boolean;
      includeWorkspaceMcp?: boolean;
      workLocation?: import("@spiritagent/api/work-location").WorkLocationKind;
      beforeReplace?: () => void;
      model?: StoredSessionModel;
    } = {},
  ): Promise<ServerRuntimeResult> {
    session.processTitles?.stop();
    const current = session.runtimeResult;
    const isNoWorkspace = this.workspaceCatalog.isNoWorkspaceRoot(workspaceRoot);
    const includeWorkspaceScope = options.includeWorkspaceScope ?? !isNoWorkspace;
    const allowWorkspaceHooks =
      includeWorkspaceScope === false ? false : options.allowWorkspaceHooks;
    const includeWorkspaceMcp =
      includeWorkspaceScope === false
        ? false
        : (options.includeWorkspaceMcp ?? includeWorkspaceScope);
    const lastInputTokens = current.lastInputTokens();
    const modelRef = options.model ?? current.modelRef;
    const mcpService = this.sessionMcpService(
      session.info.sessionId,
      workspaceRoot,
      session.createParams.hostKind,
      includeWorkspaceMcp,
    );
    const fresh = await current.reconfigure(
      {
        workspaceRoot,
        spiritDataDir: this.spiritDataDir,
        sessionId: current.sessionId,
        ...(session.info.title ? { title: session.info.title } : {}),
        ...(modelRef ? { modelRef } : {}),
        ...(options.model ? { requireConfiguredModel: true } : {}),
        mcpService,
        extensionRuntime: this.extensionRuntime,
        providerRuntime: this.providerRuntime,
        extensionHostBridge: this.extensionHostBridge,
        hostKind: session.createParams.hostKind,
        approvalLevel: session.info.approvalLevel,
        ...(current.transportConfig.webFetchEnabled !== undefined
          ? { webFetchEnabled: current.transportConfig.webFetchEnabled }
          : {}),
        includeWorkspaceScope,
        ...(allowWorkspaceHooks !== undefined ? { allowWorkspaceHooks } : {}),
        ...(options.workLocation ? { workLocation: options.workLocation } : {}),
        ...(session.createParams.hostUiPromptSection
          ? { hostUiPromptSection: session.createParams.hostUiPromptSection }
          : {}),
        ...(lastInputTokens !== undefined ? { initialLastInputTokens: lastInputTokens } : {}),
        basicInfoHost: resolveBasicInfoHost(session.createParams),
        onEvent: (event, sequence) =>
          this.handleRuntimeEvent(session.info.sessionId, event, sequence),
        onFileChange: (change) => this.recordFileChange(session.info.sessionId, change),
        requestWorkspaceCapabilityTrust: (request) =>
          this.requestWorkspaceCapabilityTrust(session.info.sessionId, request),
        ...(this.callbacks.log ? { log: this.callbacks.log } : {}),
      },
      {
        ...(options.allowWhileBusy ? { allowWhileBusy: true } : {}),
        ...(options.beforeReplace ? { beforeReplace: options.beforeReplace } : {}),
      },
    );
    session.includeWorkspaceScope = includeWorkspaceScope;
    session.allowWorkspaceHooks = allowWorkspaceHooks;
    session.includeWorkspaceMcp = includeWorkspaceMcp;
    this.attachDesktopMcpUiOpener(session.info.sessionId, fresh, session.createParams.hostKind);
    this.bindSessionAccess(session, fresh);
    return fresh;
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
    return this.createSession({
      workspaceRoot: saved?.workspaceRoot ?? workspaceRoot,
      hostKind,
      sessionId: trimmed,
      requireExisting: true,
      ...(saved?.modelRef ? { modelRef: saved.modelRef } : {}),
      ...(saved?.approvalLevel ? { approvalLevel: saved.approvalLevel } : {}),
    });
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
    // A newly attached client may not yet have seen active child archives pushed before attach.
    this.announcedSubagentArchives.delete(sessionId);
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
    const session = this.sessions.get(sessionId);
    session?.predictions.interest(clientId, false);
    if (session?.activeAcpMcp?.clientId === clientId) {
      session.activeAcpMcp.release();
      delete session.activeAcpMcp;
    }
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
    if (wasAttached) {
      this.cancelPendingTrustRequests((pending) => pending.sessionId === sessionId);
    }
    if (options.closeIfUnattached === true && !this.backgroundOwner(sessionId)) {
      const live = this.sessions.get(sessionId);
      if (live && !live.closing) {
        // An unattached caller cleaning up after a failed attach must never destroy
        // an already-live session that is actively running a turn or background tasks.
        if (!wasAttached && (live.turns.isBusy() || this.hasActiveBackgroundTasks(sessionId))) {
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

  private hasPendingWork(sessionId: string): boolean {
    const session = this.sessions.get(sessionId);
    return (
      !!session &&
      (session.turns.isBusy() ||
        session.turns.queuedCount() > 0 ||
        // A prompt can wait behind this change before it reaches the queue.
        session.pendingConfigChanges > 0 ||
        this.hasActiveBackgroundTasks(sessionId) ||
        session.runtimeResult.runtime.hasPendingBackgroundTaskNotifications() ||
        this.backgroundChildren(sessionId).length > 0)
    );
  }

  /** Threads that would lose work if the daemon stopped now. */
  activeThreadCount(): number {
    const now = Date.now();
    const active = [
      ...[...this.sessions.keys()].filter((id) => this.hasPendingWork(id)),
      ...this.backgroundSessions.ids(),
    ];
    for (const [id, expiresAt] of this.worktreeStarts) {
      if (expiresAt > now) active.push(id);
      else this.worktreeStarts.delete(id);
    }
    return new Set(active.map((id) => this.owningThread(id))).size;
  }

  private backgroundChildren(sessionId: string): ServerSession[] {
    return [...this.sessions.values()].filter(
      (session) => session.backgroundParentId === sessionId,
    );
  }

  private async releaseBackgroundSession(sessionId: string, cancelled: boolean): Promise<void> {
    const session = this.sessions.get(sessionId);
    try {
      if (session && !session.closing) await this.releaseOwnedSession(session, cancelled);
    } finally {
      await Promise.all(
        this.backgroundChildren(sessionId).map((child) =>
          this.releaseOwnedSession(child, cancelled),
        ),
      );
    }
  }

  private async releaseOwnedSession(session: ServerSession, cancelled: boolean): Promise<void> {
    if (session.closing) return;
    const { sessionId } = session.info;
    if (!this.attachments.get(sessionId)?.size && !session.turns.queuedCount()) {
      await this.closeSession(sessionId);
      return;
    }
    if (cancelled) {
      // Abort can unblock the current poll. Reserve the next serialized operation
      // before abort schedules a queue drain, and consume terminal notices without
      // dispatching a new model request on behalf of the cancelled run.
      session.cancellingBackgroundWork = true;
      try {
        const stopping = this.serializeSession(session, async () => {
          const { runtime, tasks, restoreTaskNotifications, persist } = session.runtimeResult;
          await tasks.cancelOwnedWork();
          await runtime.settlePendingTaskNotifications();
          await restoreTaskNotifications();
          await persist();
        });
        await Promise.all([this.abort(sessionId), stopping]);
      } finally {
        delete session.cancellingBackgroundWork;
      }
    }
    if (session.backgroundParentId) {
      delete session.backgroundParentId;
      await this.serializeSession(session, () => this.restoreSessionBindings(session));
    } else {
      await session.runtimeResult.mcpService.refreshConfig();
    }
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
    const delegated = this.liveDescendants(session.info.sessionId);
    if (session.processTitles?.titles.length)
      snapshot.processGroupTitles = session.processTitles.titles;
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
    // for the whole turn while a foreground turn is active.
    if (session.turns.isTurnActive() && !snapshot.isBusy) {
      return { ...snapshot, isBusy: true };
    }
    return snapshot;
  }

  private *ancestors(session: ServerSession): Iterable<ServerSession> {
    const visited = new Set([session.info.sessionId]);
    let id = session.info.subagentOrigin?.parentSessionId;
    while (id && !visited.has(id)) {
      visited.add(id);
      const parent = this.sessions.get(id);
      if (parent && !parent.closing) yield parent;
      id = this.subagentOriginFor(id)?.parentSessionId;
    }
  }

  /** The thread a person can open. A subagent's commands belong to the thread that started it. */
  private owningThread(
    sessionId: string,
    origin: SubagentSessionOrigin | undefined = this.subagentOriginFor(sessionId),
  ): string {
    const visited = new Set([sessionId]);
    let id = sessionId;
    let parent = origin?.parentSessionId;
    while (parent && !visited.has(parent)) {
      visited.add(parent);
      id = parent;
      parent = this.subagentOriginFor(id)?.parentSessionId;
    }
    return id;
  }

  private liveDescendants(parentSessionId: string): ServerSession[] {
    const index = this.ensureStoredSubagentIndex();
    const initialStored = index.byParent.get(parentSessionId);
    const initialKnown = this.knownSubagentChildrenByParent.get(parentSessionId);
    if (!initialStored?.length && !initialKnown?.size) {
      return [];
    }
    const descendants: ServerSession[] = [];
    const queue = [parentSessionId];
    const visited = new Set<string>([parentSessionId]);
    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const currentId = queue[cursor]!;
      const storedChildren = index.byParent.get(currentId);
      if (storedChildren) {
        for (const child of storedChildren) {
          if (visited.has(child.id)) continue;
          visited.add(child.id);
          queue.push(child.id);
          const live = this.sessions.get(child.id);
          if (live && !live.closing) descendants.push(live);
        }
      }
      const knownChildren = this.knownSubagentChildrenByParent.get(currentId);
      if (knownChildren) {
        for (const childId of knownChildren) {
          if (visited.has(childId)) continue;
          visited.add(childId);
          queue.push(childId);
          const live = this.sessions.get(childId);
          if (live && !live.closing) descendants.push(live);
        }
      }
    }
    return descendants;
  }

  private notifyAncestors(session: ServerSession): void {
    for (const parent of this.ancestors(session)) {
      this.callbacks.broadcastSnapshot(parent.info.sessionId, this.snapshotForSession(parent));
    }
  }

  private syncDelegatedInputState(session: ServerSession): void {
    if (!session.info.subagentOrigin) return;
    const blocked = session.turns.hasPendingInput();
    if (session.childBlocked === blocked) return;
    session.childBlocked = blocked;
    this.notifyAncestors(session);
  }

  private projectInfo(session: ServerSession): ServerSessionInfo {
    return {
      ...session.info,
      isBusy: session.turns.isBusy(),
      approvalLevel: session.runtimeResult.approvalLevelSnapshot(),
      initialized: session.runtimeResult.isInitialized(),
      webFetchEnabled: session.runtimeResult.transportConfig.webFetchEnabled !== false,
      queuedTurns: session.turns.queuedCount(),
      attachmentCount: this.attachments.get(session.info.sessionId)?.size ?? 0,
      ...(session.backgroundParentId || this.backgroundSessions.has(session.info.sessionId)
        ? { configLocked: true }
        : {}),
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
    if (session && !session.closing) {
      const pump = session.runtimeResult.streamDiagnostics?.pump;
      if (pump && presentationSequence !== undefined) {
        pump.lastBroadcastAt = Date.now();
        pump.broadcastSequence = presentationSequence;
      }
      session.processTitles?.observe(event);
      this.ensurePump(session, { immediate: event.kind === "background-task-changed" });
    }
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
    if (event.kind === "approval-requested" || event.kind === "questions-requested") {
      const { requestId } = event.kind === "approval-requested" ? event.approval : event.questions;
      const request =
        event.kind === "approval-requested" ? event.approval.prompt.request : undefined;
      const interaction = {
        kind: event.kind,
        ...(requestId ? { requestId } : {}),
        ...(request?.kind === "mcp_access" && request.requireConfirmation === true
          ? { requireConfirmation: true }
          : {}),
      };
      this.emitSessionLifecycle(sessionId, interaction);
      const owner = this.backgroundOwner(sessionId);
      if (owner && owner !== sessionId) {
        this.emitSessionLifecycle(owner, { ...interaction, sessionId });
      }
    }
  }

  // Pump

  private needsPump(session: ServerSession): boolean {
    if (session.closing) {
      return false;
    }
    const { sessionId } = session.info;
    const { runtime } = session.runtimeResult;
    return (
      session.turns.isBusy() ||
      session.turns.queuedCount() > 0 ||
      session.turns.hasPendingInput() ||
      this.hasActiveBackgroundTasks(sessionId) ||
      runtime.hasPendingBackgroundTaskNotifications() ||
      Boolean(session.backgroundParentId) ||
      this.backgroundSessions.has(sessionId)
    );
  }

  private ensurePump(session: ServerSession, options?: { immediate?: boolean }): void {
    if (session.closing || this.sessions.get(session.info.sessionId) !== session) {
      return;
    }
    if (session.polling) {
      session.pumpDirty = true;
    }
    if (!session.pump) {
      session.pump = setInterval(() => this.tickSession(session), PUMP_INTERVAL_MS);
      session.pump.unref();
      if (options?.immediate && !session.polling) {
        queueMicrotask(() => {
          if (!session.closing && this.sessions.get(session.info.sessionId) === session) {
            this.tickSession(session);
          }
        });
      }
    }
  }

  private stopPump(session: ServerSession): void {
    if (session.pump) {
      clearInterval(session.pump);
      session.pump = undefined;
    }
  }

  private syncPump(session: ServerSession, options?: { immediate?: boolean }): void {
    if (this.needsPump(session)) {
      this.ensurePump(session, options);
    } else if (!session.polling && !session.pumpDirty) {
      this.stopPump(session);
    }
  }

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
    const diagnostics = session.runtimeResult.streamDiagnostics;
    diagnostics?.poll("queued");
    session.pumpDirty = false;
    void this.serializeSession(
      session,
      async () => {
        if (this.sessions.get(session.info.sessionId) !== session || session.closing) return;
        const { runtime } = session.runtimeResult;
        diagnostics?.poll("refresh-caches");
        await session.runtimeResult.toolExecutor.refreshCaches();
        diagnostics?.poll("runtime-poll");
        await runtime.poll({ allowBackgroundWakeup: false });
        diagnostics?.poll("sync-input");
        this.syncDelegatedInputState(session);
        // The bridge had clients drive this on a timer; the daemon pump owns it now.
        diagnostics?.poll("timeout-check");
        runtime.handleStreamStallTimeout();
        diagnostics?.poll("drain");
        const drainedEvents = runtime.drainEvents();
        this.broadcastNativeSubagentEvents(session, drainedEvents);

        diagnostics?.poll("advance");
        if (!session.cancellingBackgroundWork) await session.turns.advanceAfterPoll();
        this.backgroundSessions.afterPoll(session.info.sessionId);
      },
      true,
    )
      .then(async () => {
        // A child can finish after its parent has become interactive. Close it
        // outside its own serialized poll so disposal can acquire the same queue.
        if (
          session.backgroundParentId &&
          !session.cancellingBackgroundWork &&
          !session.closing &&
          !this.hasPendingWork(session.info.sessionId)
        ) {
          await this.releaseOwnedSession(session, false);
        }
      })
      .catch((err) => {
        this.callbacks.log?.(
          `session ${session.info.sessionId} pump error: ${err instanceof Error ? err.message : String(err)}`,
        );
      })
      .finally(() => {
        diagnostics?.poll("idle");
        session.polling = false;
        if (session.closing || this.sessions.get(session.info.sessionId) !== session) {
          this.stopPump(session);
        } else if (!session.pumpDirty && !this.needsPump(session)) {
          this.stopPump(session);
        }
      });
  }

  // Turns

  async submitUserTurn(
    sessionId: string,
    params: SubmitUserTurnParams,
  ): Promise<SubmitUserTurnOutcome> {
    const session = this.requireSession(sessionId);
    const outcome = await session.turns.submitUserTurn(params);
    this.worktreeStarts.delete(sessionId);
    this.syncPump(session);
    return outcome;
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
      (session.info.sessionKind === "default" || session.info.sessionKind === "subagent") &&
      (!session.runtimeResult.title || titleSource === "seed" || titleSource === "llm");
    if (daemonTitled && !session.runtimeResult.title) {
      const title = deriveSessionTitleFallbackSeed(turn.text);
      if (title) {
        session.info.title = title;
        session.runtimeResult.title = title;
        this.store.updateSession(sessionId, { title, titleSource: "seed" });
        this.callbacks.broadcastTitleUpdated?.(sessionId, title, "seed");
      }
    }
    const gitBranch = await readCurrentGitBranch(session.info.workspaceRoot).catch(() => undefined);
    this.store.updateSession(sessionId, {
      updatedAtUnixMs: Date.now(),
      gitBranch: gitBranch ?? null,
    });
    if (session.info.sessionKind === "subagent") {
      this.syncStoredSubagentFromStore(sessionId);
    }
    void this.workspaceCatalog.notifyIfChanged().catch(() => {});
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
  async rewind(sessionId: string, messageId: number, conversation = false) {
    const session = this.requireSession(sessionId);
    return this.serializeSession(session, async () => {
      const { runtime } = session.runtimeResult;
      if (session.turns.isBusy()) {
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
      this.titleService.cancel(sessionId);
      session.predictions.invalidate();
      session.processTitles?.stop();
      const restored = await this.store.rewindToCheckpoint(sessionId, checkpoint.id);
      session.processTitles?.reload();
      session.runtimeResult.clearAgentRequest();
      session.runtimeResult.requestSource = this.store.getSession(sessionId)?.requestSource;
      runtime.replaceFromArchive(restored.archive);
      session.runtimeResult.presentation.clear();
      await session.runtimeResult.restoreTaskNotifications();
      await session.runtimeResult.persist({ initialized: true });
      this.syncPump(session);
      delete session.timelineChange;
      this.callbacks.broadcastDesktopTimelineUpdated?.(sessionId, restored.timeline.revision, true);
      this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
      const common = {
        desktopMessageTimelineRevision: restored.timeline.revision,
        presentationSequence: session.runtimeResult.presentation.sequence,
        todos: restored.todos,
        rewindableMessageIds: restored.checkpoints.map((entry) => entry.messageId),
        restored: files.restored,
        skipped: files.skipped,
        warnings: files.warnings,
      };
      if (conversation) {
        return {
          ...common,
          turnCount: restored.timeline.turns.length,
          projectedMessages: projectConversationMessagesFromSession({
            timeline: restored.timeline.turns,
            llmHistory: restored.archive.llmHistory,
            taskNotifications: restored.archive.backgroundTaskNotifications,
            resolveSender: (senderId) => this.historySender(senderId, sessionId),
            threadTitle: (threadId) => this.threadTitle(threadId),
          }),
        };
      }
      return {
        ...common,
        desktopMessageTimeline: restored.timeline.turns,
      } satisfies SessionRewindResult;
    });
  }

  private scheduleSessionTitleGenerationIfNeeded(session: ServerSession): void {
    const sessionId = session.info.sessionId;
    this.titleService.scheduleIfNeeded({
      sessionId,
      previousHistory: session.runtimeResult.runtime.history(),
      generate: session.runtimeResult.generateSessionTitle,
      onGenerated: (title) => {
        const live = this.sessions.get(sessionId);
        if (!live) {
          return;
        }
        // A name the user chose in the meantime wins over the generated one.
        if (this.store.getSession(sessionId)?.titleSource === "manual") {
          return;
        }
        live.info.title = title;
        live.runtimeResult.title = title;
        this.store.updateSession(sessionId, { title, titleSource: "llm" });
        if (live.info.sessionKind === "subagent") {
          this.syncStoredSubagentFromStore(sessionId);
        }
        this.callbacks.broadcastTitleUpdated?.(sessionId, title, "llm");
        this.notifyAncestors(live);
        if (live.info.sessionKind === "default" && live.runtimeResult.origin?.threadRootId)
          this.callbacks.onBackgroundSessionChanged?.(sessionId, live.turns.isBusy());
      },
    });
  }

  async abort(
    sessionId: string,
    options: { clientTurnId?: string } = {},
  ): Promise<SessionAbortResponse> {
    const session = this.requireSession(sessionId);
    const targetClientTurnId = options.clientTurnId?.trim() || undefined;
    const response = await session.turns.abort({
      ...(targetClientTurnId ? { clientTurnId: targetClientTurnId } : {}),
      onActiveAborted: () => {
        session.abortGeneration += 1;
        this.cancelPendingTrustRequests(
          (pending) => pending.sessionId === sessionId || pending.requesterSessionId === sessionId,
        );
      },
    });
    this.syncPump(session);
    return response;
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
    const moved = await session.runtimeResult.tasks.moveToBackground(task.id, {
      runtimeId: "main",
    });
    this.ensurePump(session, { immediate: true });
    return moved;
  }

  async continueAssistantCompletion(sessionId: string): Promise<void> {
    const session = this.requireSession(sessionId);
    await this.serializeSession(session, () =>
      session.turns.startForegroundAction(() =>
        session.runtimeResult.runtime.continueAssistantCompletionStreaming(),
      ),
    );
    this.syncPump(session);
  }

  async compactHistory(sessionId: string): Promise<void> {
    const session = this.requireSession(sessionId);
    await this.serializeSession(session, async () => {
      await session.turns.startForegroundAction(() =>
        session.runtimeResult.runtime.startManualForegroundCompaction(),
      );
      this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
    });
    this.syncPump(session);
  }

  // Session config

  async setApprovalLevel(sessionId: string, level: ApprovalLevel): Promise<void> {
    const session = this.requireSession(sessionId);
    session.info.approvalLevel = level;
    this.bindSessionAccess(session, session.runtimeResult);
    this.backgroundSessions.setApprovalLevel(sessionId, level);
    const updates: Promise<unknown>[] = [session.runtimeResult.persist()];
    if (level === "default" && this.backgroundSessions.has(sessionId)) {
      const affected = [...this.sessions.values()].filter(
        (target) => this.backgroundOwner(target.info.sessionId) === sessionId,
      );
      for (const target of affected) {
        if (target !== session) {
          this.bindSessionAccess(target, target.runtimeResult);
          if (target.backgroundParentId && !target.info.restoredFromDisk) {
            target.info.approvalLevel = level;
            updates.push(target.runtimeResult.persist());
          }
        }
        updates.push(target.runtimeResult.mcpService.refreshConfig());
      }
    }
    await Promise.all(updates);
  }

  async rename(sessionId: string, title: string): Promise<void> {
    const session = this.requireSession(sessionId);
    this.titleService.cancel(sessionId);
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
    if (session.info.sessionKind === "subagent") {
      this.syncStoredSubagentFromStore(sessionId);
    }
    if (trimmed) this.callbacks.broadcastTitleUpdated?.(sessionId, trimmed, "manual");
  }

  // Archive / restore

  async replaceFromArchive(
    sessionId: string,
    archive: ChatArchive & { desktopMessageTimeline?: unknown[] },
  ): Promise<void> {
    const session = this.requireSession(sessionId);
    await this.serializeSession(session, async () => {
      const { runtime } = session.runtimeResult;
      if (session.turns.isBusy()) {
        throw new Error("session is busy; cannot replace archive while a turn is active");
      }
      const importedTimeline = archive.desktopMessageTimeline;
      if (importedTimeline !== undefined && !Array.isArray(importedTimeline)) {
        throw new Error("desktop timeline must be an array");
      }
      await runtime.settlePendingTaskNotifications();
      this.titleService.cancel(sessionId);
      session.predictions.invalidate();
      session.runtimeResult.clearAgentRequest();
      session.runtimeResult.requestSource = undefined;
      session.processTitles?.stop();
      this.store.clearProcessGroupTitles(sessionId);
      session.processTitles?.reload();
      runtime.replaceFromArchive(archive);
      session.runtimeResult.presentation.clear();
      // Import the matching UI baseline before any new journal events can arrive.
      if (importedTimeline) {
        this.store.replaceTimeline(sessionId, importedTimeline, {
          presentationSequence: session.runtimeResult.presentation.sequence,
        });
      } else {
        this.store.clearTimeline(sessionId);
      }
      await session.runtimeResult.restoreTaskNotifications();
      await session.runtimeResult.persist({ initialized: true });
      delete session.timelineChange;
      this.callbacks.broadcastDesktopTimelineUpdated?.(
        sessionId,
        this.store.readTimelineRevision(sessionId),
        true,
      );
      this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
      this.syncPump(session);
    });
  }

  /** ACP replays text and tool identities. Never expose provider state or inline media. */
  readReplay(sessionId: string) {
    const { runtime } = this.requireSession(sessionId).runtimeResult;
    return {
      llmHistory: runtime.history().map(({ role, content, toolCallId, toolCalls }) => ({
        role,
        content: createLlmMessageContentFromText(llmMessageTextContent(content)),
        ...(toolCallId !== undefined ? { toolCallId } : {}),
        ...(toolCalls
          ? {
              toolCalls: toolCalls.map(({ id, name, argumentsJson }) => ({
                id,
                name,
                argumentsJson,
              })),
            }
          : {}),
      })),
    };
  }

  /** A Workbench already holding the stored revision needs just the unacknowledged journal. */
  readPresentation(sessionId: string, revision?: unknown) {
    const { runtime, presentation } = this.requireSession(sessionId).runtimeResult;
    const state = presentation.truncated ? undefined : this.store.readTimelineState(sessionId);
    const journal = presentation.snapshotForPersistence();
    const backgroundTaskNotifications = runtime.backgroundTaskNotifications();
    const baseline = state && state.revision === revision;
    const turns = baseline ? undefined : state ? this.store.readTimelineSuffix(sessionId, 0) : [];
    const desktopMessageTimelineRevision =
      state?.revision ?? this.store.readTimelineRevision(sessionId);
    const rewindableMessageIds = this.store
      .listRewindCheckpoints(sessionId)
      .map((entry) => entry.messageId);
    const history = runtime.history();
    const rebuild =
      presentation.truncated ||
      (!baseline &&
        !turns?.length &&
        history.length &&
        !journal.entries.some((entry) => entry.kind === "user" && entry.startsConversation));
    if (rebuild) {
      return {
        presentation: {
          sequence: journal.sequence,
          entries: structuredClone(uncommittedResponseEntries(journal.entries, history)),
        },
        desktopMessageTimelineRevision,
        rewindableMessageIds,
        projectedMessages: projectConversationMessagesFromSession({
          llmHistory: [...history],
          taskNotifications: backgroundTaskNotifications,
          resolveSender: (senderId) => this.historySender(senderId, sessionId),
          threadTitle: (threadId) => this.threadTitle(threadId),
        }),
        backgroundTaskNotifications,
      };
    }
    return {
      presentation: presentation.snapshot(),
      rewindableMessageIds,
      ...(turns ? { desktopMessageTimeline: turns } : {}),
      desktopPresentationSequence: state?.presentationSequence ?? 0,
      desktopMessageTimelineRevision,
      backgroundTaskNotifications,
    };
  }

  /** The TUI renders a single projection, including events newer than the stored timeline. */
  readConversation(sessionId: string, sinceRevision?: unknown) {
    const session = this.requireSession(sessionId);
    const { runtime, presentation } = session.runtimeResult;
    const change = session.timelineChange;
    const { entries } = presentation.snapshotForPersistence();
    if (
      change &&
      change.start > 0 &&
      sinceRevision === change.revision - 1 &&
      !presentation.truncated &&
      entries.length === 0 &&
      this.store.readTimelineState(sessionId)?.revision === change.revision
    ) {
      const [anchor, ...suffix] = this.store.readTimelineSuffix(sessionId, change.start - 1);
      const retainThrough = projectConversationMessagesFromSession({ timeline: [anchor] }).at(
        -1,
      )?.id;
      if (retainThrough !== undefined) {
        return {
          revision: change.revision,
          retainThrough,
          turnCount: change.start + suffix.length,
          presentationSequence: presentation.sequence,
          hasHistory: runtime.history().length > 0,
          projectedMessages: projectConversationMessagesFromSession({ timeline: suffix }),
        };
      }
    }
    const stored = presentation.truncated ? undefined : this.store.readTimeline(sessionId);
    const { projectedMessages, storedMessageCount } = projectSessionConversation({
      timeline: stored?.turns,
      presentationEntries: entries,
      llmHistory: [...runtime.history()],
      taskNotifications: runtime.backgroundTaskNotifications(),
      resolveSender: (senderId) => this.historySender(senderId, sessionId),
      threadTitle: (threadId) => this.threadTitle(threadId),
    });
    return {
      revision: stored?.revision ?? this.store.readTimelineRevision(sessionId),
      turnCount: stored?.turns.length ?? 0,
      presentationSequence: presentation.sequence,
      hasHistory: runtime.history().length > 0,
      projectedMessages,
      ...(entries.length ? { storedMessageCount } : {}),
    };
  }

  exportArchive(
    sessionId: string,
    messages: ChatArchive["messages"] = [],
    assistantAux: AssistantAuxArchiveEntry[] = [],
  ): unknown {
    const session = this.requireSession(sessionId);
    const presentationTruncated = session.runtimeResult.presentation.truncated;
    const presentation = presentationTruncated
      ? { sequence: session.runtimeResult.presentation.sequence, entries: [] }
      : session.runtimeResult.presentation.snapshot();
    const rawArchive = session.runtimeResult.runtime.toArchive(messages, assistantAux);
    const stored = presentationTruncated ? undefined : this.store.readTimeline(sessionId);
    const projectedMessages = projectConversationMessagesFromSession({
      timeline: stored?.turns,
      presentationEntries: presentation.entries,
      llmHistory: rawArchive.llmHistory,
      taskNotifications: (rawArchive as { backgroundTaskNotifications?: unknown[] })
        .backgroundTaskNotifications,
      resolveSender: (senderId) => this.historySender(senderId, sessionId),
      threadTitle: (threadId) => this.threadTitle(threadId),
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
      const pump = session.runtimeResult.streamDiagnostics?.pump;
      if (pump) {
        pump.lastAckAt = Date.now();
        pump.ackSequence = presentationSequence;
      }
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
      session.timelineChange = {
        revision,
        start: timeline.turns.reduce(
          (start, { position }) => Math.min(start, position),
          timeline.turnCount,
        ),
      };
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
      if (live.turns.isTurnActive() || live.runtimeResult.isInitialized()) {
        return { discarded: false };
      }
      await this.destroySession(sessionId);
    }
    if (this.store.getSession(sessionId)?.initialized !== false) {
      return { discarded: false };
    }
    const discarded = await this.store.deleteSession(sessionId);
    if (discarded) {
      this.removeStoredSubagentFromIndex(sessionId);
    }
    return { discarded };
  }

  /**
   * Removes drafts no client discarded, for example because it crashed. A draft that is live
   * here, or younger than a day, may still be in use.
   */
  async collectAbandonedDrafts(now = Date.now()): Promise<number> {
    let collected = 0;
    for (const sessionId of this.store.listAbandonedDrafts(now - ABANDONED_DRAFT_AGE_MS)) {
      if (!this.sessions.has(sessionId) && (await this.store.deleteSession(sessionId))) {
        this.removeStoredSubagentFromIndex(sessionId);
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
      projectedMessages: projectConversationMessagesFromSession({
        timeline: stored.turns,
        threadTitle: (threadId) => this.threadTitle(threadId),
      }),
    };
  }

  async exportState(sessionId: string): Promise<unknown> {
    const session = this.requireSession(sessionId);
    return session.runtimeResult.exportState();
  }

  // skills / MCP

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
    this.assertManualMcpAccess(sessionId, server);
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
    this.assertManualMcpAccess(sessionId, server);
    const session = this.requireSession(sessionId);
    const applied = await this.serializeSession(session, () =>
      session.turns.startForegroundAction(async () => {
        await session.runtimeResult.toolExecutor.refreshCaches();
        return session.runtimeResult.runtime.startApplyMcpPrompt(
          server,
          prompt,
          argsJson,
          userMessage,
        );
      }),
    );
    this.syncPump(session);
    return applied;
  }

  /** Client-provided servers are reachable only through the submitting turn's tool executor. */
  private assertManualMcpAccess(sessionId: string, server: string): void {
    if (this.sessions.get(sessionId)?.activeAcpMcp?.servers.has(server.trim())) {
      throw new Error("Manual access to editor MCP servers is unavailable.");
    }
  }

  /** MCP management/read pass-throughs to the session's tool executor. */
  async mcpCall(
    sessionId: string,
    action: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    this.assertManualMcpAccess(sessionId, String(params["server"] ?? ""));
    this.assertManualMcpAccess(sessionId, String(params["name"] ?? ""));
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
          session.turns.assertIdleForeground();
          const request = await toolExecutor.createMcpToolRequest(
            String(params["server"] ?? ""),
            String(params["tool"] ?? ""),
            typeof params["argsJson"] === "string" ? params["argsJson"] : undefined,
          );
          const started = await runtime.startManualToolRequestDirect(request, "manual");
          this.ensurePump(session, { immediate: true });
          return started;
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
    this.assertManualMcpAccess(sessionId, server);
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
    this.assertManualMcpAccess(sessionId, server);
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

  // Manual tools

  async startManualToolCommand(sessionId: string, message: string): Promise<unknown> {
    const session = this.requireSession(sessionId);
    return this.serializeSession(session, async () => {
      session.turns.assertIdleForeground();
      const result = await session.runtimeResult.runtime.startManualToolCommand(message);
      this.ensurePump(session, { immediate: true });
      return { result, snapshot: this.snapshot(sessionId) };
    });
  }

  async continuePendingManualToolApproval(
    sessionId: string,
    decision: RuntimeApprovalDecision,
    requestId?: string,
  ): Promise<unknown> {
    const session = this.requireSession(sessionId);
    return this.serializeSession(session, async () => {
      const result = await session.runtimeResult.runtime.continuePendingManualToolApproval(
        decision,
        requestId,
      );
      this.ensurePump(session, { immediate: true });
      return { result, snapshot: this.snapshot(sessionId) };
    });
  }

  takeCompletedManualToolCommandResult(sessionId: string): unknown {
    return (
      this.requireSession(sessionId).runtimeResult.runtime.takeCompletedManualToolCommandResult() ??
      null
    );
  }

  // Subagents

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
    if (!this.sessions.has(subagentSessionId) && !this.store.getSession(subagentSessionId)) {
      this.removeStoredSubagentFromIndex(subagentSessionId);
      return null;
    }
    await this.resumeSession(subagentSessionId, parent.info.workspaceRoot, parent.info.hostKind);
    const target = this.requireSession(subagentSessionId);
    return this.nativeSubagentArchive(target, link);
  }

  subagentPendingAuxState(sessionId: string, subagentSessionId: string): unknown {
    this.requireSession(sessionId);
    if (
      !this.nativeSubagentLinksForTarget(subagentSessionId).some(
        (candidate) => candidate.parentSessionId === sessionId,
      )
    )
      return null;
    return this.sessions.get(subagentSessionId)?.runtimeResult.runtime.pendingAuxState() ?? null;
  }

  private nativeSubagentSummary(
    stored: StoredSession,
    parentToolCallId: string,
  ): RuntimeSubagentSessionSummary {
    const target = this.sessions.get(stored.id);
    const status: RuntimeSubagentSessionSummary["status"] = target?.turns.hasPendingInput()
      ? "blocked"
      : target?.childError
        ? "failed"
        : target &&
            (target.turns.isBusy() ||
              target.turns.queuedCount() ||
              this.hasActiveBackgroundTasks(stored.id))
          ? "running"
          : "completed";
    const worktreePath = target?.info.worktreePath ?? stored.worktreePath;
    const worktreeBranch = target?.info.worktreeBranch ?? stored.worktreeBranch;
    return {
      sessionId: stored.id,
      parentToolCallId,
      title: target?.info.title?.trim() || stored.title?.trim() || "SubAgent",
      status,
      startedAtUnixMs: stored.createdAtUnixMs,
      updatedAtUnixMs: stored.updatedAtUnixMs,
      ...(status === "completed" ? { completedAtUnixMs: stored.updatedAtUnixMs } : {}),
      ...(worktreePath ? { worktreePath } : {}),
      ...(worktreeBranch ? { worktreeBranch } : {}),
    };
  }

  private recordKnownSubagentLink(
    sessionId: string,
    origin: SubagentSessionOrigin | undefined,
  ): void {
    this.subagentOriginCache.set(sessionId, origin ?? null);
    const parentId = origin?.parentSessionId;
    if (!parentId) {
      return;
    }
    let children = this.knownSubagentChildrenByParent.get(parentId);
    if (!children) {
      children = new Set();
      this.knownSubagentChildrenByParent.set(parentId, children);
    }
    children.add(sessionId);
  }

  private ensureStoredSubagentIndex(): {
    byId: Map<string, StoredSession>;
    byParent: Map<string, StoredSession[]>;
  } {
    if (this.storedSubagentIndex) {
      return this.storedSubagentIndex;
    }
    const byId = new Map<string, StoredSession>();
    const byParent = new Map<string, StoredSession[]>();
    const rows = this.store.listSessions({ kinds: ["subagent"] });
    for (const row of rows) {
      byId.set(row.id, row);
      this.storedSubagentRowCache.set(row.id, row);
      const origin = row.origin?.subagentOrigin;
      this.recordKnownSubagentLink(row.id, origin);
      const parentId = origin?.parentSessionId;
      if (!parentId) continue;
      const siblings = byParent.get(parentId);
      if (siblings) siblings.push(row);
      else byParent.set(parentId, [row]);
    }
    this.storedSubagentIndex = { byId, byParent };
    return this.storedSubagentIndex;
  }

  private upsertStoredSubagentRow(row: StoredSession): void {
    this.storedSubagentRowCache.set(row.id, row);
    const origin = row.origin?.subagentOrigin;
    this.recordKnownSubagentLink(row.id, origin);
    const index = this.storedSubagentIndex;
    if (!index) {
      return;
    }
    const previous = index.byId.get(row.id);
    const previousParentId = previous?.origin?.subagentOrigin?.parentSessionId;
    const nextParentId =
      row.kind === "subagent" && row.initialized ? origin?.parentSessionId : undefined;
    if (previous && previousParentId && previousParentId !== nextParentId) {
      const oldSiblings = index.byParent.get(previousParentId);
      if (oldSiblings) {
        const filtered = oldSiblings.filter((entry) => entry.id !== row.id);
        if (filtered.length > 0) index.byParent.set(previousParentId, filtered);
        else index.byParent.delete(previousParentId);
      }
    }
    if (row.kind !== "subagent" || !row.initialized) {
      index.byId.delete(row.id);
      return;
    }
    index.byId.set(row.id, row);
    if (!nextParentId) {
      return;
    }
    const siblings = index.byParent.get(nextParentId);
    if (!siblings) {
      index.byParent.set(nextParentId, [row]);
      return;
    }
    const existingIndex = siblings.findIndex((entry) => entry.id === row.id);
    if (existingIndex >= 0) {
      siblings[existingIndex] = row;
    } else {
      siblings.push(row);
    }
    siblings.sort((a, b) => b.updatedAtUnixMs - a.updatedAtUnixMs || a.id.localeCompare(b.id));
  }

  /** Keeps cached subagent topology/rows synchronized when stored-session RPCs mutate offline rows. */
  onStoredSessionUpdated(sessionId: string): void {
    const row = this.store.getSession(sessionId);
    if (!row) {
      this.removeStoredSubagentFromIndex(sessionId);
      return;
    }
    if (
      row.kind === "subagent" ||
      this.storedSubagentIndex?.byId.has(sessionId) ||
      this.storedSubagentRowCache.has(sessionId) ||
      this.subagentOriginCache.has(sessionId)
    ) {
      this.upsertStoredSubagentRow(row);
    }
  }

  /** Evicts cached subagent topology/rows immediately when stored-session RPCs delete a session. */
  onStoredSessionDeleted(sessionId: string): void {
    this.removeStoredSubagentFromIndex(sessionId);
  }

  private syncStoredSubagentFromStore(sessionId: string): void {
    const row = this.store.getSession(sessionId);
    if (row) {
      this.upsertStoredSubagentRow(row);
    } else {
      this.removeStoredSubagentFromIndex(sessionId);
    }
  }

  private removeStoredSubagentFromIndex(sessionId: string): void {
    const index = this.storedSubagentIndex;
    const parentId =
      index?.byId.get(sessionId)?.origin?.subagentOrigin?.parentSessionId ??
      this.subagentOriginCache.get(sessionId)?.parentSessionId;
    if (index) {
      index.byId.delete(sessionId);
      if (parentId) {
        const siblings = index.byParent.get(parentId);
        if (siblings) {
          const filtered = siblings.filter((entry) => entry.id !== sessionId);
          if (filtered.length > 0) index.byParent.set(parentId, filtered);
          else index.byParent.delete(parentId);
        }
      }
    }
    if (parentId) {
      const known = this.knownSubagentChildrenByParent.get(parentId);
      if (known) {
        known.delete(sessionId);
        if (known.size === 0) this.knownSubagentChildrenByParent.delete(parentId);
      }
    }
    this.storedSubagentRowCache.delete(sessionId);
    this.subagentOriginCache.delete(sessionId);
  }

  private subagentOriginFor(sessionId: string): SubagentSessionOrigin | undefined {
    const live = this.sessions.get(sessionId);
    if (live) {
      return live.info.subagentOrigin;
    }
    const cached = this.subagentOriginCache.get(sessionId);
    if (cached !== undefined) {
      return cached ?? undefined;
    }
    const indexed = this.storedSubagentIndex?.byId.get(sessionId);
    if (indexed) {
      const origin = indexed.origin?.subagentOrigin;
      this.recordKnownSubagentLink(sessionId, origin);
      return origin;
    }
    const stored = this.store.getSession(sessionId);
    if (stored) {
      this.storedSubagentRowCache.set(sessionId, stored);
      this.recordKnownSubagentLink(sessionId, stored.origin?.subagentOrigin);
      return stored.origin?.subagentOrigin;
    }
    this.subagentOriginCache.set(sessionId, null);
    return undefined;
  }

  private storedSubagentRowFor(sessionId: string): StoredSession | undefined {
    const indexed = this.storedSubagentIndex?.byId.get(sessionId);
    if (indexed) {
      return indexed;
    }
    const cached = this.storedSubagentRowCache.get(sessionId);
    if (cached) {
      return cached;
    }
    const stored = this.store.getSession(sessionId);
    if (stored) {
      this.storedSubagentRowCache.set(sessionId, stored);
      this.recordKnownSubagentLink(sessionId, stored.origin?.subagentOrigin);
    }
    return stored;
  }

  nativeSubagentSummariesForParent(parentSessionId: string): RuntimeSubagentSessionSummary[] {
    const { byParent } = this.ensureStoredSubagentIndex();
    if (!byParent.has(parentSessionId)) {
      return [];
    }
    const summaries: RuntimeSubagentSessionSummary[] = [];
    const pending = [parentSessionId];
    const seen = new Set<string>();
    for (let cursor = 0; cursor < pending.length; cursor += 1) {
      const id = pending[cursor]!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const child of byParent.get(id) ?? []) {
        const call = child.origin!.subagentOrigin!.parentToolCallId;
        summaries.push(
          this.nativeSubagentSummary(
            child,
            id === parentSessionId ? call : nestedThreadCallId(id, call),
          ),
        );
        pending.push(child.id);
      }
    }
    return summaries;
  }

  private nativeSubagentLinksForTarget(targetSessionId: string): NativeSubagentLink[] {
    const stored = this.storedSubagentRowFor(targetSessionId);
    const origin =
      this.sessions.get(targetSessionId)?.info.subagentOrigin ?? stored?.origin?.subagentOrigin;
    if (!origin || !stored) return [];
    const links: NativeSubagentLink[] = [];
    let id: string | undefined = origin.parentSessionId;
    const seen = new Set([targetSessionId]);
    while (id && !seen.has(id)) {
      seen.add(id);
      const parent = this.sessions.get(id);
      if (parent && !parent.closing)
        links.push({
          parentSessionId: id,
          parentToolCallId:
            id === origin.parentSessionId
              ? origin.parentToolCallId
              : nestedThreadCallId(origin.parentSessionId, origin.parentToolCallId),
          stored,
        });
      id = this.subagentOriginFor(id)?.parentSessionId;
    }
    return links;
  }

  private nativeSubagentArchive(
    target: ServerSession,
    link: NativeSubagentLink,
    broadcast?: { senders?: ArchiveSenders },
  ): RuntimeSubagentSessionArchiveEntry {
    const llmHistory = [...target.runtimeResult.runtime.history()];
    const backgroundTaskNotifications = target.runtimeResult.runtime.backgroundTaskNotifications();
    const summary = this.nativeSubagentSummary(link.stored, link.parentToolCallId);
    const senders = broadcast?.senders ?? this.externalSenders(llmHistory, target.info.sessionId);
    if (broadcast) broadcast.senders = senders;
    return {
      ...(backgroundTaskNotifications.length ? { backgroundTaskNotifications } : {}),
      summary,
      llmHistory,
      // Callbacks own their sender records, including the nested thread titles.
      ...(broadcast && senders.externalSenders ? structuredClone(senders) : senders),
    };
  }

  private broadcastNativeSubagentEvents(
    target: ServerSession,
    events: RuntimeEvent<JsonValue>[],
    userTurn?: { text: string; sender?: MessageSender },
    options?: { includeArchive?: boolean },
  ): void {
    const includeArchiveRequested = options?.includeArchive === true;
    if (!target.info.subagentOrigin || (!events.length && !userTurn && !includeArchiveRequested)) {
      return;
    }
    const links = this.nativeSubagentLinksForTarget(target.info.sessionId);
    // All ancestors see the same sender identities for this drain. Re-resolve on the next one.
    const broadcast = links.length > 1 ? {} : undefined;
    for (const link of links) {
      let announced = this.announcedSubagentArchives.get(link.parentSessionId);
      const firstForParent = !announced?.has(target.info.sessionId);
      const includeArchive = includeArchiveRequested || Boolean(userTurn) || firstForParent;
      if (includeArchive) {
        if (!announced) {
          announced = new Set();
          this.announcedSubagentArchives.set(link.parentSessionId, announced);
        }
        announced.add(target.info.sessionId);
      }
      this.callbacks.broadcastSubagentEvents?.(link.parentSessionId, [
        {
          sessionId: target.info.sessionId,
          parentToolCallId: link.parentToolCallId,
          events,
          pendingAux: target.runtimeResult.runtime.pendingAuxState(),
          ...(includeArchive
            ? { archive: this.nativeSubagentArchive(target, link, broadcast) }
            : {}),
          ...(userTurn ? { userTurn } : {}),
        },
      ]);
    }
  }

  // Config / hooks / mode

  async modelOptions(sessionId: string): Promise<SessionModelOptions> {
    const session = this.requireSession(sessionId);
    const catalog = await listSessionModels(this.providerRuntime);
    return sessionModelOptions(catalog, session.runtimeResult.modelRef);
  }

  async selectModel(sessionId: string, selection: SessionModelSelection): Promise<void> {
    await this.refreshSessionConfig(this.requireSession(sessionId), { selection });
  }

  /** Refresh foreground bindings while live tasks retain their original execution environment. */
  async replaceConfig(
    sessionId: string,
    modelRef?: ModelRef,
    preserveThreadModel = false,
  ): Promise<void> {
    await this.refreshSessionConfig(this.requireSession(sessionId), {
      modelRef,
      preserveThreadModel,
    });
  }

  private async refreshSessionConfig(
    session: ServerSession,
    options: SessionConfigChange,
  ): Promise<void> {
    // Interest may arrive while a provider is rebinding, including during cold resume.
    session.pendingConfigChanges++;
    try {
      await this.replaceSessionConfig(session, options);
    } finally {
      session.pendingConfigChanges--;
    }
    if (!session.pendingConfigChanges) session.predictions.schedule();
  }

  private async replaceSessionConfig(
    session: ServerSession,
    options: SessionConfigChange,
  ): Promise<void> {
    const { sessionId } = session.info;
    const { modelRef, preserveThreadModel, selection } = options;
    const assertAvailable = () => {
      if (this.backgroundSessions.has(sessionId) || session.backgroundParentId) {
        throw new DomainError(
          "session_busy",
          "Session configuration is in use by a background or delegated turn.",
          { sessionId },
        );
      }
      if (session.turns.isBusy() || session.turns.hasPendingInput()) {
        throw new DomainError("session_busy", "Cannot change models during an active turn.", {
          sessionId,
        });
      }
    };
    assertAvailable();
    await this.serializeSession(session, async () => {
      // Another client can submit between the viewer's attach and this serialized change.
      assertAvailable();
      // A catalog refresh or passive viewer cannot opt the recipient out of its
      // selection. Read it under the session lock, after any in-flight switch.
      const selected = session.runtimeResult.modelRef;
      let nextModel: StoredSessionModel | undefined;
      if (selection) {
        const { model, effort, mode } = selection;
        const optionsOnly = effort !== undefined || mode !== undefined;
        if (optionsOnly && (!selected || modelRefKey(selected) !== model)) {
          throw new Error("The thread model changed. Refresh the model options.");
        }
        const previous = mode === null && selected ? structuredClone(selected) : selected;
        if (mode === null && previous?.options) delete previous.options.mode;
        const change = await resolveThreadModel(
          this.providerRuntime,
          {
            model,
            ...(effort !== undefined ? { effort } : {}),
            ...(mode != null ? { mode } : {}),
          },
          previous,
          session.runtimeResult.lastInputTokens(),
        );
        if (!change) throw new Error("No model selected.");
        // A model key can survive an endpoint change. Only explicit model selection can rebind it.
        if (optionsOnly && selected?.instanceHash !== change.model.instanceHash) {
          throw new Error("The selected provider changed. Select the model again.");
        }
        nextModel = change.model;
        assertAvailable();
      } else if (
        preserveThreadModel &&
        selected &&
        (selected.selectedByThread || !modelRef || modelRefsEqual(selected, modelRef))
      ) {
        nextModel = selected;
      } else if (modelRef?.providerId?.trim() && modelRef?.name?.trim()) {
        nextModel = {
          providerId: modelRef.providerId.trim(),
          name: modelRef.name.trim(),
          ...(selected?.selectedByThread && modelRefsEqual(selected, modelRef)
            ? {
                selectedByThread: true,
                ...(selected.generationOptions
                  ? { generationOptions: selected.generationOptions }
                  : {}),
              }
            : {}),
        };
      }
      session.predictions.stop();
      session.processTitles?.stop();
      const old = session.runtimeResult;
      await old.runSessionEnd("switch");
      old.runtime.abort();
      const lastInputTokens = old.lastInputTokens();

      const fresh = await old.reconfigure({
        workspaceRoot: session.createParams.workspaceRoot,
        spiritDataDir: this.spiritDataDir,
        sessionId: old.sessionId,
        ...(nextModel ? { modelRef: nextModel } : {}),
        ...(selection ? { requireConfiguredModel: true } : {}),
        mcpService: this.sessionMcpService(
          sessionId,
          session.createParams.workspaceRoot,
          session.createParams.hostKind,
          session.includeWorkspaceMcp,
        ),
        extensionRuntime: this.extensionRuntime,
        providerRuntime: this.providerRuntime,
        extensionHostBridge: this.extensionHostBridge,
        hostKind: session.createParams.hostKind,
        approvalLevel: session.info.approvalLevel,
        includeWorkspaceScope: session.includeWorkspaceScope,
        ...(session.allowWorkspaceHooks !== undefined
          ? { allowWorkspaceHooks: session.allowWorkspaceHooks }
          : {}),
        ...(session.createParams.hostUiPromptSection
          ? { hostUiPromptSection: session.createParams.hostUiPromptSection }
          : {}),
        ...(lastInputTokens !== undefined ? { initialLastInputTokens: lastInputTokens } : {}),
        basicInfoHost: resolveBasicInfoHost(session.createParams),
        onEvent: (event, sequence) => this.handleRuntimeEvent(sessionId, event, sequence),
        onFileChange: (change) => this.recordFileChange(sessionId, change),
        requestWorkspaceCapabilityTrust: (request) =>
          this.requestWorkspaceCapabilityTrust(sessionId, request),
        ...(this.callbacks.log ? { log: this.callbacks.log } : {}),
      });
      this.attachDesktopMcpUiOpener(sessionId, fresh, session.createParams.hostKind);
      this.bindSessionAccess(session, fresh);
      if (nextModel) session.createParams.modelRef = nextModel;
      else delete session.createParams.modelRef;
      delete session.createParams.effort;
      session.runtimeResult = fresh;
      session.info.model = fresh.transportConfig.model;
      if (fresh.transportConfig.instanceId) {
        session.info.providerId = fresh.transportConfig.instanceId;
      } else {
        delete session.info.providerId;
      }
      await fresh.runSessionStart("resume");
      await fresh.persist();
      await session.turns.resetAfterReconfigure();
      this.syncPump(session);
      if (selection) this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
    });
  }

  async reloadHostMetadata(sessionId: string): Promise<void> {
    const session = this.requireSession(sessionId);
    await session.runtimeResult.reloadHostMetadata();
  }

  async runSessionStart(sessionId: string, source: "startup" | "resume" | "open"): Promise<void> {
    const session = this.requireSession(sessionId);
    const trust = await this.ensureSessionWorkspaceTrust(sessionId, session.info.workspaceRoot);
    if (session.closing) {
      return;
    }
    if (trust.workspaceMcpActive) {
      await waitForBoundedToolingCache(session.runtimeResult.mcpService);
      if (session.closing) {
        return;
      }
      await session.runtimeResult.toolExecutor.refreshCaches();
      if (session.closing) {
        return;
      }
    }
    await session.runtimeResult.runSessionStart(source);
  }

  async runSessionEnd(sessionId: string, reason: "abort" | "close" | "switch"): Promise<void> {
    await this.requireSession(sessionId).runtimeResult.runSessionEnd(reason);
  }

  setWebToolExposure(sessionId: string, exposure: { webFetchEnabled?: boolean }): void {
    this.requireSession(sessionId).runtimeResult.setWebToolExposure(exposure);
  }

  // Interactions

  async replyPendingApproval(
    sessionId: string,
    decision: Parameters<ServerRuntimeResult["runtime"]["continuePendingApproval"]>[0],
    requestId?: string,
  ): Promise<void> {
    const session = this.requireSession(sessionId);
    if (!session.runtimeResult.runtime.currentPendingApproval(requestId)) {
      const target = this.liveDescendants(sessionId).find((candidate) =>
        candidate.runtimeResult.runtime.currentPendingApproval(requestId),
      );
      if (target) {
        await target.runtimeResult.runtime.continuePendingApproval(decision, requestId);
        this.ensurePump(target, { immediate: true });
        this.syncDelegatedInputState(target);
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
        return;
      }
    }
    // poll() can await an early-stream approval; its reply must not queue behind that poll.
    await session.runtimeResult.runtime.continuePendingApproval(decision, requestId);
    this.ensurePump(session, { immediate: true });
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

  /** Sending a message never replaces the recipient’s grants. */
  private sessionMcpAccessGrants(sessionId: string): McpAccessGrants {
    const session = this.sessions.get(sessionId);
    if (session?.backgroundParentId) {
      const parentGrants = this.mcpAccessGrantsBySession.get(session.backgroundParentId);
      if (parentGrants) return parentGrants;
    }
    let grants = this.mcpAccessGrantsBySession.get(sessionId);
    if (!grants) {
      grants = new McpAccessGrants();
      this.mcpAccessGrantsBySession.set(sessionId, grants);
    }
    return grants;
  }

  private bindSessionAccess(session: ServerSession, runtimeResult: ServerRuntimeResult): void {
    const { sessionId, approvalLevel } = session.info;
    const owner = this.backgroundOwner(sessionId);
    // A restricted run must remain restricted through model and workspace changes.
    const restricted = owner && this.sessions.get(owner)?.info.approvalLevel === "default";
    runtimeResult.setApprovalLevel(restricted ? "default" : approvalLevel);
    runtimeResult.toolExecutor.setMcpAccessGrants(this.sessionMcpAccessGrants(sessionId));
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
      const target = this.liveDescendants(sessionId).find((candidate) =>
        candidate.runtimeResult.runtime.currentPendingQuestions(requestId),
      );
      if (target) {
        await target.runtimeResult.runtime.continuePendingQuestions(result, requestId);
        this.ensurePump(target, { immediate: true });
        this.syncDelegatedInputState(target);
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
        return;
      }
    }
    await session.runtimeResult.runtime.continuePendingQuestions(result, requestId);
    this.ensurePump(session, { immediate: true });
    this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(session));
  }

  /**
   * Ask once about workspace hooks and MCP, then recheck content hashes before granting trust.
   * Subagent requests go to clients attached to the parent session.
   */
  async ensureSessionWorkspaceTrust(
    sessionId: string,
    workspaceRoot: string,
  ): Promise<SessionWorkspaceTrustOutcome> {
    if (this.workspaceCatalog.isNoWorkspaceRoot(workspaceRoot)) {
      return {
        allowWorkspaceHooks: false,
        allowWorkspaceMcp: false,
        workspaceMcpActive: false,
        untrustedCapabilitiesSkipped: false,
      };
    }

    const loadedHooks = loadHooksConfig({
      spiritDataDir: this.spiritDataDir,
      workspaceRoot,
    });
    const [hooksGate, mcpGate] = await Promise.all([
      evaluateWorkspaceHooksTrustGate({
        spiritDataDir: this.spiritDataDir,
        workspaceRoot,
        loaded: loadedHooks,
      }),
      evaluateWorkspaceMcpTrustGate({
        spiritDataDir: this.spiritDataDir,
        workspaceRoot,
      }),
    ]);

    const hooksNeedsPrompt = hooksGate.status === "needsPrompt";
    const mcpNeedsPrompt = mcpGate.status === "needsPrompt";

    let allowWorkspaceHooks: boolean | undefined =
      hooksGate.status === "allow" ? true : hooksGate.status === "denied" ? false : undefined;
    let allowWorkspaceMcp = mcpGate.status !== "denied";
    let workspaceMcpActive = mcpGate.status === "allow";
    let untrustedCapabilitiesSkipped = hooksGate.status === "denied" || mcpGate.status === "denied";

    if (!hooksNeedsPrompt && !mcpNeedsPrompt) {
      return {
        allowWorkspaceHooks,
        allowWorkspaceMcp,
        workspaceMcpActive,
        untrustedCapabilitiesSkipped,
      };
    }

    const combinedRequest: WorkspaceCapabilityTrustRequest = {
      workspaceRoot: hooksNeedsPrompt
        ? hooksGate.request.workspaceRoot
        : canonicalizeWorkspaceRoot(workspaceRoot),
      contentHash: hooksNeedsPrompt ? hooksGate.request.contentHash : "",
      hashChanged: hooksNeedsPrompt ? hooksGate.request.hashChanged : false,
      hooks: hooksNeedsPrompt ? hooksGate.request.hooks : [],
      ...(mcpNeedsPrompt ? { mcp: mcpGate.mcp } : {}),
    };

    const { decision, synthetic } = await this.requestWorkspaceCapabilityTrust(
      sessionId,
      combinedRequest,
    );

    if (hooksNeedsPrompt) {
      if (decision === "deny") {
        if (!synthetic) {
          await applyWorkspaceCapabilityTrustDecision({
            spiritDataDir: this.spiritDataDir,
            kind: "hooks",
            workspaceRoot: hooksGate.request.workspaceRoot,
            contentHash: hooksGate.request.contentHash,
            decision: "deny",
          });
        }
        allowWorkspaceHooks = false;
        untrustedCapabilitiesSkipped = true;
      } else {
        const freshHooks = loadHooksConfig({
          spiritDataDir: this.spiritDataDir,
          workspaceRoot,
        });
        const currentHash = computeWorkspaceHooksContentHash(freshHooks);
        if (currentHash && currentHash === hooksGate.request.contentHash) {
          if (!synthetic) {
            await applyWorkspaceCapabilityTrustDecision({
              spiritDataDir: this.spiritDataDir,
              kind: "hooks",
              workspaceRoot: hooksGate.request.workspaceRoot,
              contentHash: currentHash,
              decision,
            });
          }
          allowWorkspaceHooks = true;
        } else {
          this.callbacks.log?.(
            `session ${sessionId}: skipping workspace hooks: content hash changed while awaiting trust decision.`,
          );
          allowWorkspaceHooks = false;
          untrustedCapabilitiesSkipped = true;
        }
      }
    }

    if (mcpNeedsPrompt) {
      if (decision === "deny") {
        if (!synthetic) {
          await applyWorkspaceMcpTrustDecision({
            spiritDataDir: this.spiritDataDir,
            workspaceRoot,
            contentHash: mcpGate.mcp.contentHash,
            decision: "deny",
          });
        }
        allowWorkspaceMcp = false;
        workspaceMcpActive = false;
        untrustedCapabilitiesSkipped = true;
      } else {
        const freshRawText = readWorkspaceMcpRawText(workspaceRoot);
        if (
          freshRawText !== undefined &&
          computeWorkspaceMcpContentHash(freshRawText) === mcpGate.mcp.contentHash
        ) {
          if (synthetic) {
            const owner = this.backgroundOwner(sessionId);
            const grants = owner && this.backgroundSessions.mcpGrants(owner);
            if (!grants) {
              return {
                allowWorkspaceHooks,
                allowWorkspaceMcp: false,
                workspaceMcpActive: false,
                untrustedCapabilitiesSkipped: true,
              };
            }
            grants.set(path.resolve(workspaceRoot), mcpGate.mcp.contentHash);
            await this.sessions.get(sessionId)?.runtimeResult.mcpService.refreshConfig();
          } else {
            await applyWorkspaceMcpTrustDecision({
              spiritDataDir: this.spiritDataDir,
              workspaceRoot,
              contentHash: mcpGate.mcp.contentHash,
              decision,
            });
            await this.mcpRegistry.refreshWorkspaceConfig(workspaceRoot);
          }
          allowWorkspaceMcp = true;
          workspaceMcpActive = true;
        } else {
          this.callbacks.log?.(
            `session ${sessionId}: skipping workspace MCP servers: content hash changed while awaiting trust decision.`,
          );
          allowWorkspaceMcp = false;
          workspaceMcpActive = false;
          untrustedCapabilitiesSkipped = true;
        }
      }
    }

    return {
      allowWorkspaceHooks,
      allowWorkspaceMcp,
      workspaceMcpActive,
      untrustedCapabilitiesSkipped,
    };
  }

  /** Routes subagent trust prompts to the attached parent/root session so clients can answer them. */
  private resolveTrustPromptSessionId(sessionId: string): string {
    const session = this.sessions.get(sessionId);
    if (!session || this.attachments.get(sessionId)?.size) return sessionId;
    let current = sessionId;
    for (const parent of this.ancestors(session)) {
      current = parent.info.sessionId;
      if (this.attachments.get(current)?.size) break;
    }
    return current;
  }

  private cancelPendingTrustRequests(predicate: (pending: PendingTrustRequest) => boolean): void {
    for (const [requestId, pending] of this.pendingTrustRequests) {
      if (!predicate(pending)) {
        continue;
      }
      this.pendingTrustRequests.delete(requestId);
      clearTimeout(pending.timer);
      pending.resolve({ decision: "deny", synthetic: true });
    }
  }

  private requestWorkspaceCapabilityTrust(
    sessionId: string,
    request: WorkspaceCapabilityTrustRequestPayload,
  ): Promise<WorkspaceCapabilityTrustReply> {
    const owner = this.backgroundOwner(sessionId);
    const decision = owner && this.backgroundSessions.trustDecision(owner);
    if (decision) return Promise.resolve({ decision, synthetic: true });
    if (this.noClientsRemaining) {
      return Promise.resolve({ decision: "deny", synthetic: true });
    }
    const targetSessionId = this.resolveTrustPromptSessionId(sessionId);
    return new Promise((resolve) => {
      const requestId = randomUUID();
      const timer = setTimeout(() => {
        this.pendingTrustRequests.delete(requestId);
        resolve({ decision: "deny", synthetic: true });
      }, TRUST_REQUEST_TIMEOUT_MS);
      timer.unref();
      this.pendingTrustRequests.set(requestId, {
        sessionId: targetSessionId,
        requesterSessionId: sessionId,
        resolve,
        timer,
      });
      const delivered = this.callbacks.broadcastTrustRequest(targetSessionId, requestId, request);
      if (delivered === false) {
        const stillPending = this.pendingTrustRequests.get(requestId);
        if (stillPending) {
          this.pendingTrustRequests.delete(requestId);
          clearTimeout(stillPending.timer);
          stillPending.resolve({ decision: "deny", synthetic: true });
        }
      }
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
    pending.resolve({ decision });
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
    this.cancelPendingTrustRequests(() => true);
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
      this.backgroundOwner(sessionId)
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
  refreshExtensions(changedInstanceId?: string): Promise<void> {
    return this.trackExtensionOperation(async () => {
      const { signal } = this.extensionLifecycle;
      await this.extensionRuntime.manager.refreshContributionPoints(signal);
      this.extensionRuntime.notifyStateChanged();
      await this.refreshHostedMcpServers();
      await this.activateStartupExtensions();
      if (signal.aborted) return;
      await this.mcpRegistry.refreshAllConfigs();
      for (const session of this.sessions.values()) {
        if (signal.aborted) return;
        await session.runtimeResult.refreshExtensions();
      }
      // An installed capability can make an existing model usable even if its
      // provider catalog did not change while the thread was open.
      if (!signal.aborted) await this.rebindUnconfiguredSessions(changedInstanceId);
    });
  }

  /**
   * Rebind idle sessions whose provider binding previously failed (e.g. historical active model
   * absent from catalog) once their target model returns to a ready inspected provider instance.
   */
  async rebindUnconfiguredSessions(instanceId?: string): Promise<void> {
    this.catalogRevision += 1;
    const candidates = Array.from(this.sessions.values()).filter(
      (session) =>
        !session.closing &&
        session.runtimeResult.unconfiguredError !== undefined &&
        !session.turns.isBusy(),
    );
    await this.rebindReadySessions(candidates, instanceId);
  }

  private async rebindReadySessions(
    candidates: ServerSession[],
    instanceId?: string,
  ): Promise<void> {
    if (candidates.length === 0) {
      return;
    }
    const extConfig = await this.providerRuntime.readExtensionConfigOrEmpty();
    const inspected = await this.providerRuntime.registry.inspectInstances(extConfig);
    for (const session of candidates) {
      const { sessionId } = session.info;
      if (
        session.closing ||
        this.sessions.get(sessionId) !== session ||
        session.runtimeResult.unconfiguredError === undefined ||
        session.backgroundParentId ||
        this.backgroundSessions.has(sessionId) ||
        session.turns.isBusy()
      ) {
        continue;
      }
      const targetRef: StoredSessionModel | undefined =
        session.runtimeResult.modelRef ?? session.createParams.modelRef ?? extConfig.activeModel;
      if (!targetRef || (instanceId !== undefined && targetRef.providerId !== instanceId)) continue;
      if (!isProviderModelReady(inspected, targetRef)) continue;
      const instance = extConfig.providers.find((entry) => entry.id === targetRef.providerId);
      if (
        !instance ||
        (targetRef.instanceHash && targetRef.instanceHash !== computeInstanceConfigHash(instance))
      )
        continue;
      await this.replaceConfig(sessionId, targetRef, true);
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
    const backgroundParentId = session.backgroundParentId;
    session.closing = true;
    session.predictions.stop();
    session.processTitles?.stop();
    this.titleService.cancel(sessionId);
    this.attachments.delete(sessionId);
    this.announcedSubagentArchives.delete(sessionId);
    for (const children of this.announcedSubagentArchives.values()) {
      children.delete(sessionId);
    }
    this.mcpAccessGrantsBySession.delete(sessionId);
    this.cancelPendingTrustRequests(
      (pending) => pending.sessionId === sessionId || pending.requesterSessionId === sessionId,
    );
    this.settleExtensionUiForSession(sessionId, { kind: "unavailable", reason: "host-has-no-ui" });
    this.stopPump(session);
    session.turns.dispose();
    await this.serializeSession(session, () => session.runtimeResult.dispose(), true);
    await this.mcpRegistry.disposeSession(sessionId);
    this.sessions.delete(sessionId);
    if (session.info.sessionKind === "subagent") {
      this.syncStoredSubagentFromStore(sessionId);
    }
    if (backgroundParentId) {
      this.backgroundSessions.afterPoll(backgroundParentId);
      const bgParent = this.sessions.get(backgroundParentId);
      if (bgParent) {
        this.syncPump(bgParent, { immediate: true });
      }
    }
    this.emitSessionLifecycle(sessionId, { kind: "closed" });
    this.sessionLifecycleListeners.delete(sessionId);
  }

  /** Aborts every session; called on daemon shutdown. */
  async shutdown(): Promise<void> {
    this.extensionLifecycle.abort();
    await Promise.allSettled([this.backgroundSessions.shutdown(), ...this.extensionOperations]);
    const titleShutdown = this.titleService.shutdown();
    const disposals: Promise<void>[] = [];
    for (const session of this.sessions.values()) {
      session.closing = true;
      this.stopPump(session);
      session.turns.dispose();
      disposals.push(this.serializeSession(session, () => session.runtimeResult.dispose(), true));
    }
    this.sessions.clear();
    this.announcedSubagentArchives.clear();
    this.knownSubagentChildrenByParent.clear();
    this.subagentOriginCache.clear();
    this.storedSubagentRowCache.clear();
    this.storedSubagentIndex = undefined;
    for (const sessionId of Array.from(this.sessionLifecycleListeners.keys())) {
      this.emitSessionLifecycle(sessionId, { kind: "closed" });
    }
    this.sessionLifecycleListeners.clear();
    this.attachments.clear();
    this.cancelPendingTrustRequests(() => true);
    for (const [requestId, pending] of this.pendingExtensionUi) {
      this.pendingExtensionUi.delete(requestId);
      pending.resolve({ kind: "unavailable", reason: "host-has-no-ui" });
    }
    const settled = await Promise.allSettled(disposals);
    await titleShutdown;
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
