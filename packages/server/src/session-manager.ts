import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";

import {
  buildParentSubagentToolResultText,
  createToolExecutionTextOutput,
  isBackgroundTaskTerminal,
  prependSubagentWorktreeMeta,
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
  McpAccessGrants,
  McpAppToolApprovalRequiredError,
  type SubagentSessionExecutionRequest,
  type SessionTaskContext,
  type SessionTaskResult,
} from "@spiritagent/agent-core";
import type { BridgeRuntimeSnapshot } from "@spiritagent/agent-core/host-bridge";
import { resolveModelProfile } from "@spiritagent/sessions/host/model-config-access";
import { resolveSecondaryLanguageModelProfile } from "@spiritagent/sessions/host/secondary-language-model";
import { deriveSessionTitleFallbackSeed } from "@spiritagent/sessions";
import type {
  DesktopExtensionMoveSessionWorkspaceResult,
  DesktopExtensionSessionInfo,
  DesktopExtensionWorkspaceTarget,
} from "@spiritagent/sessions/host/extension-host-adapter";
import { projectConversationMessagesFromSession } from "@spiritagent/sessions/host/timeline-projection";
import type { EffortToken } from "@spiritagent/provider";
import { listResolvedSubagentModelSelectors } from "@spiritagent/provider-host";
import type {
  SessionRewindResult,
  StoredSessionTitleSource,
  TimelineTurnsUpdate,
} from "@spiritagent/api/stored-sessions";
import type { SessionAbortResponse } from "@spiritagent/api/types";
import { DomainError } from "@spiritagent/api/errors";
import { createSubagentWorkspaceBootstrap } from "@spiritagent/workspace";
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
import {
  emptyModelRef,
  isEmptyModelRef,
  modelRefKey,
  modelRefsEqual,
  type ModelRef,
} from "@spiritagent/config";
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
import { BackgroundSessions } from "./background-sessions.js";
import { ExtensionHostBridge } from "./extension-host-bridge.js";
import { ExtensionMcpHub } from "./extension-mcp-hub.js";
import { DaemonExtensionRuntime } from "./extension-runtime.js";
import { WorkspaceMcpServiceCache } from "@spiritagent/mcp/workspace-service-cache";
import { createExtensionMcpExtraConfigs } from "./mcp-registry.js";
import { DaemonProviderRuntime } from "./provider-runtime.js";
import { generateWorktreeNamesWithProvider } from "./provider-rpc.js";
import { buildServerSnapshot } from "./snapshot-projector.js";
import { SessionTitleService } from "./session-title-service.js";
import type { SessionWorkspaceChangedParams } from "./protocol/methods.js";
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
  info: ServerSessionInfo;
  runtimeResult: ServerRuntimeResult;
  /** A background run owns runtimes it opened, including work detached by the child. */
  backgroundParentId?: string;
  agentWriter?: {
    ownerSessionId: string;
    mcpAccessGrants: McpAccessGrants;
    toolCallId: string;
    context: SessionTaskContext;
    blocked: boolean;
    cancelled?: boolean;
  };
  /** Single writer for active foreground turn state, queue, and turn lifecycle transitions. */
  turns: SessionTurnScheduler;
  pump: NodeJS.Timeout;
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
  /** Fingerprint of childSessions summaries; used to push archives when membership/status changes. */
  childSessionsFingerprint?: string;
}

interface NativeSubagentLink {
  parentSessionId: string;
  parentToolCallId: string;
  title: string;
}

export interface SessionManagerCallbacks {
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
    }>,
  ) => void;
  /** Send before starting the runtime so attached clients open the same turn boundary. */
  broadcastUserTurnSubmitted?: (
    sessionId: string,
    turn: QueuedUserTurn,
    presentationSequence?: number,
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
  broadcastDesktopTimelineUpdated?: (sessionId: string, revision: number) => void;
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
  /** Optional session title generator; defaults to a SessionTitleService backed by providerRuntime. */
  titleService?: SessionTitleService;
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
  webFetchEnabled?: boolean;
  modelRef?: ModelRef;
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
  private readonly attachments = new Map<string, Set<string>>();
  private noClientsRemaining = false;
  private readonly backgroundSessions: BackgroundSessions;
  private readonly unattendedInputs = new Set<string>();
  private readonly pendingTrustRequests = new Map<string, PendingTrustRequest>();
  private readonly titleService: SessionTitleService;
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
    this.titleService =
      callbacks.titleService ?? new SessionTitleService({ providerRuntime: this.providerRuntime });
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
        getDefault: async (role) => {
          const config = await this.providerRuntime.readExtensionConfigOrEmpty();
          const profile =
            role === "secondary"
              ? resolveSecondaryLanguageModelProfile({
                  ...config,
                  activeModel: config.activeModel ?? emptyModelRef(),
                })?.profile
              : resolveModelProfile(config, config.activeModel);
          return profile
            ? { modelRef: profile.ref, ...(profile.effort ? { effort: profile.effort } : {}) }
            : undefined;
        },
      },
      workspaces: {
        list: () => this.workspaceCatalog.list(),
        onChange: (listener) => this.workspaceCatalog.onChange(listener),
      },
      sessions: {
        get: async (sessionId) => this.getSessionInfo(sessionId),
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
      current = session?.agentWriter?.ownerSessionId ?? session?.backgroundParentId;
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
        live.agentWriter
      ) {
        return this.projectInfo(live);
      }
      await this.destroySession(sessionId);
    }
    return this.createSessionInner(params, params.requireExisting === true);
  }

  private async createSessionInner(
    params: CreateSessionParams,
    requireExisting = false,
    backgroundOwner?: string,
  ): Promise<ServerSessionInfo> {
    const sessionId = params.sessionId?.trim() || createSessionId();
    if (params.sessionKind !== "dream-collector") {
      await this.ensureExtensionsReady();
    }
    const isNoWorkspace = this.workspaceCatalog.isNoWorkspaceRoot(params.workspaceRoot);
    const includeWorkspaceScope = !isNoWorkspace;
    const allowWorkspaceHooks: boolean | undefined = isNoWorkspace ? false : undefined;
    const includeWorkspaceMcp = !isNoWorkspace;
    const runtimeResult = await createServerRuntime({
      workspaceRoot: params.workspaceRoot,
      spiritDataDir: this.spiritDataDir,
      sessionId,
      ...(params.title?.trim() ? { title: params.title.trim() } : {}),
      setThreadTitle: (title) => this.rename(sessionId, title),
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
      turns: this.createTurnScheduler(sessionId, () => session),
      pump: setInterval(() => this.tickSession(session), PUMP_INTERVAL_MS),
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
      includeWorkspaceScope,
      allowWorkspaceHooks,
      includeWorkspaceMcp,
      abortGeneration: 0,
      fileChanges: Promise.resolve(),
      workspaceMoves: Promise.resolve(),
    };
    runtimeResult.runtime.setThreadMessageSource(() => session.turns.takeThreadMessages());
    session.pump.unref();
    this.sessions.set(sessionId, session);
    this.bindSessionAccess(session, runtimeResult);
    return { ...info };
  }

  private createTurnScheduler(
    sessionId: string,
    getSession: () => ServerSession,
  ): SessionTurnScheduler {
    return new SessionTurnScheduler({
      getRuntimeResult: () => getSession().runtimeResult,
      serialize: (action, allowClosing) =>
        this.serializeSession(getSession(), action, allowClosing),
      onClientTurnStarting: () => {
        const session = getSession();
        if (
          this.backgroundSessions.takeOver(sessionId) ||
          session.backgroundParentId ||
          session.agentWriter
        ) {
          delete session.agentWriter;
          delete session.backgroundParentId;
          return this.restoreSessionBindings(session);
        }
      },
      prepareUserTurnStart: async (turn, isStillCurrent) => {
        const session = getSession();
        if (session.info.sessionKind !== "dream-collector") {
          await session.runtimeResult.mcpService.waitForInitialToolingCache();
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
        return { activeSkills, daemonTitled };
      },
      onUserTurnBroadcast: (turn, presentationSequence) => {
        this.callbacks.broadcastUserTurnSubmitted?.(sessionId, turn, presentationSequence);
      },
      onUserTurnStarted: (turn, daemonTitled) => {
        if (daemonTitled) {
          this.scheduleSessionTitleGenerationIfNeeded(getSession(), turn.text);
        }
      },
      onActiveTurnFinished: (stopReason, result, clientTurnId) => {
        this.callbacks.broadcastTurnFinished(sessionId, stopReason, result, clientTurnId);
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(getSession()));
        this.emitSessionLifecycle(sessionId, {
          kind: "turn-finished",
          stopReason,
          ...(result ? { result } : {}),
        });
        this.settleAgentTurnWaiters(sessionId, {
          text:
            result?.kind === "completed"
              ? result.assistantText
              : result?.kind === "failed"
                ? result.error
                : "The turn was cancelled.",
          failed: stopReason !== "completed",
        });
      },
      onQueuedTurnFinished: (stopReason, result, clientTurnId, options) => {
        this.callbacks.broadcastTurnFinished(sessionId, stopReason, result, clientTurnId, options);
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(getSession()));
      },
      onSnapshotChanged: () => {
        this.callbacks.broadcastSnapshot(sessionId, this.snapshotForSession(getSession()));
      },
      onBusyChanged: (isBusy) => {
        getSession().info.isBusy = isBusy;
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
      const allowedSelectors = listResolvedSubagentModelSelectors(inspected);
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
    const backgroundOwner = this.backgroundOwner(parentSessionId);
    const target = request.sessionId
      ? await this.resumeSession(
          request.sessionId,
          parent.info.workspaceRoot,
          parent.info.hostKind,
          backgroundOwner,
        )
      : await this.createSessionInner(
          {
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
            approvalLevel: parent.info.approvalLevel,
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
    const targetSession = this.requireSession(target.sessionId);
    if (
      this.backgroundSessions.has(target.sessionId) ||
      (targetSession.backgroundParentId && targetSession.backgroundParentId !== backgroundOwner)
    ) {
      throw new Error("The target session is running a background turn.");
    }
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
      mcpAccessGrants: this.sessionMcpAccessGrants(parentSessionId),
      toolCallId: request.parentToolCallId,
      context: request.context,
      blocked: false,
    };
    targetSession.agentWriter = writer;
    const assertWriter = () => {
      request.context.signal.throwIfAborted();
      if (writer.cancelled || targetSession.agentWriter !== writer) {
        throw new Error("The delegated turn was cancelled.");
      }
    };
    const cancel = () => {
      const target = this.sessions.get(targetSession.info.sessionId);
      if (target?.agentWriter === writer && !target.closing)
        this.abort(target.info.sessionId, { preserveAgentWriter: true });
    };
    request.context.signal.addEventListener("abort", cancel, { once: true });
    let completion: Promise<{ text: string; failed: boolean }> | undefined;
    try {
      assertWriter();
      const transcript = resolveSessionTranscriptFilePath(this.spiritDataDir, target.sessionId);
      if (targetSession.turns.isBusy()) {
        this.abort(target.sessionId, { preserveAgentWriter: true });
        await targetSession.operations;
      }
      if (request.sessionId && selectedModel) {
        const storedModel = targetSession.createParams.modelRef;
        if (!storedModel || !modelRefsEqual(storedModel, selectedModel)) {
          await this.replaceSessionConfig(targetSession, selectedModel, writer);
        }
      }
      const effectiveModel = targetSession.createParams.modelRef ?? activeModelFallback;
      await this.serializeSession(targetSession, async () => {
        assertWriter();
        if (backgroundOwner) await this.syncSessionMcpService(targetSession);
        this.bindSessionAccess(targetSession, targetSession.runtimeResult);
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
        assertWriter();
        completion = this.waitForAgentTurn(target.sessionId);
        await targetSession.turns.startUserTurn(
          {
            text: request.prompt,
            explicitImages: [],
            explicitWorkspaceFiles: [],
            activeSkills: [],
          },
          "agent",
        );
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
      if (targetSession.agentWriter === writer && !targetSession.closing) {
        delete targetSession.agentWriter;
        if (targetSession.backgroundParentId) {
          if (!this.hasPendingWork(target.sessionId)) {
            await this.releaseOwnedSession(targetSession, false);
          }
        } else {
          await this.serializeSession(targetSession, async () => {
            if (!targetSession.agentWriter) await this.restoreSessionBindings(targetSession);
          });
        }
      }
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
    if (!owner) await this.mcpRegistry.disposeSession(sessionId);
  }

  private async restoreSessionBindings(session: ServerSession): Promise<void> {
    const previous = session.runtimeResult.approvalLevelSnapshot();
    this.bindSessionAccess(session, session.runtimeResult);
    if (session.runtimeResult.approvalLevelSnapshot() !== previous) {
      await session.runtimeResult.persist();
    }
    await this.syncSessionMcpService(session);
  }

  async setSessionWorktree(
    sessionId: string,
    options: { task?: string; signal?: AbortSignal } = {},
  ): Promise<ServerSessionInfo> {
    const session = this.requireSession(sessionId);
    if (session.info.workLocation === "worktree" && session.info.worktreePath) {
      return session.info;
    }
    if (session.turns.isBusy()) {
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
            restored.workLocation = "local";
            delete restored.worktreePath;
            delete restored.worktreeBranch;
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
    } = {},
  ): Promise<ServerRuntimeResult> {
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
        ...(session.createParams.modelRef ? { modelRef: session.createParams.modelRef } : {}),
        ...(session.createParams.effort !== undefined
          ? { effort: session.createParams.effort }
          : {}),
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
    backgroundOwner?: string,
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
      backgroundOwner,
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
        this.hasActiveBackgroundTasks(sessionId) ||
        session.runtimeResult.runtime.hasPendingBackgroundTaskNotifications() ||
        this.backgroundChildren(sessionId).length > 0)
    );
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
    // for the whole turn while a foreground turn is active.
    if (session.turns.isTurnActive() && !snapshot.isBusy) {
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
      isBusy: session.turns.isBusy(),
      approvalLevel: session.runtimeResult.approvalLevelSnapshot(),
      initialized: session.runtimeResult.isInitialized(),
      webFetchEnabled: session.runtimeResult.transportConfig.webFetchEnabled !== false,
      queuedTurns: session.turns.queuedCount(),
      attachmentCount: this.attachments.get(session.info.sessionId)?.size ?? 0,
      ...(session.agentWriter ||
      session.backgroundParentId ||
      this.backgroundSessions.has(session.info.sessionId)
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
      const interaction = { kind: event.kind, ...(requestId ? { requestId } : {}) };
      this.emitSessionLifecycle(sessionId, interaction);
      const owner = this.backgroundOwner(sessionId);
      if (owner && owner !== sessionId) {
        this.emitSessionLifecycle(owner, { ...interaction, sessionId });
      }
    }
  }

  // Pump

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
          !session.agentWriter &&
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
        session.polling = false;
      });
  }

  // Turns

  async submitUserTurn(
    sessionId: string,
    params: SubmitUserTurnParams,
  ): Promise<SubmitUserTurnOutcome> {
    const session = this.requireSession(sessionId);
    return session.turns.submitUserTurn(params);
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
        this.callbacks.broadcastTitleUpdated?.(sessionId, title, "seed");
      }
    }
    const gitBranch = await readCurrentGitBranch(session.info.workspaceRoot).catch(() => undefined);
    this.store.updateSession(sessionId, {
      updatedAtUnixMs: Date.now(),
      gitBranch: gitBranch ?? null,
    });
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
  async rewind(sessionId: string, messageId: number): Promise<SessionRewindResult> {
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
      const restored = await this.store.rewindToCheckpoint(sessionId, checkpoint.id);
      runtime.replaceFromArchive(restored.archive);
      session.runtimeResult.presentation.clear();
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
    const sessionId = session.info.sessionId;
    this.titleService.scheduleIfNeeded({
      sessionId,
      history: session.runtimeResult.runtime.history(),
      userText,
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
        this.callbacks.broadcastTitleUpdated?.(sessionId, title, "llm");
      },
    });
  }

  abort(
    sessionId: string,
    options: { preserveAgentWriter?: boolean; clientTurnId?: string } = {},
  ): Promise<SessionAbortResponse> {
    const session = this.requireSession(sessionId);
    const targetClientTurnId = options.clientTurnId?.trim() || undefined;
    return session.turns.abort({
      ...(targetClientTurnId ? { clientTurnId: targetClientTurnId } : {}),
      onActiveAborted: () => {
        session.abortGeneration += 1;
        this.cancelPendingTrustRequests(
          (pending) => pending.sessionId === sessionId || pending.requesterSessionId === sessionId,
        );
        if (!options.preserveAgentWriter && session.agentWriter) {
          // Keep the writer until its finally block restores the target's grants.
          session.agentWriter.cancelled = true;
        }
      },
    });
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
      session.turns.startForegroundAction(() =>
        session.runtimeResult.runtime.continueAssistantCompletionStreaming(),
      ),
    );
  }

  async compactHistory(sessionId: string): Promise<void> {
    const session = this.requireSession(sessionId);
    await this.serializeSession(session, () =>
      session.turns.startForegroundAction(() =>
        session.runtimeResult.runtime.startManualHistoryCompaction(),
      ),
    );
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
      runtime.replaceFromArchive(archive);
      session.runtimeResult.presentation.clear();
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

  exportArchive(
    sessionId: string,
    messages: ChatArchive["messages"] = [],
    assistantAux: AssistantAuxArchiveEntry[] = [],
  ): unknown {
    const session = this.requireSession(sessionId);
    const presentation = session.runtimeResult.presentation.snapshot();
    const rawArchive = session.runtimeResult.runtime.toArchive(messages, assistantAux);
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
      if (live.turns.isTurnActive() || live.runtimeResult.isInitialized()) {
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
          session.turns.assertIdleForeground();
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

  // Manual tools

  async startManualToolCommand(sessionId: string, message: string): Promise<unknown> {
    const session = this.requireSession(sessionId);
    return this.serializeSession(session, async () => {
      session.turns.assertIdleForeground();
      const result = await session.runtimeResult.runtime.startManualToolCommand(message);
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
        : target && target.turns.isBusy()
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
        : target.turns.isBusy()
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

  // Config / hooks / mode

  /** Refresh foreground bindings while live tasks retain their original execution environment. */
  async replaceConfig(sessionId: string, modelRef?: ModelRef): Promise<void> {
    return this.replaceSessionConfig(this.requireSession(sessionId), modelRef);
  }

  private async replaceSessionConfig(
    session: ServerSession,
    modelRef?: ModelRef,
    writer?: ServerSession["agentWriter"],
  ): Promise<void> {
    const { sessionId } = session.info;
    const assertAvailable = () => {
      if (
        this.backgroundSessions.has(sessionId) ||
        (session.backgroundParentId && !writer) ||
        session.agentWriter !== writer
      ) {
        throw new Error("Session configuration is in use by a background or delegated turn.");
      }
    };
    assertAvailable();
    session.runtimeResult.runtime.abort();
    await this.serializeSession(session, async () => {
      assertAvailable();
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
      await old.runSessionEnd("switch");
      old.runtime.abort();
      const lastInputTokens = old.lastInputTokens();

      const fresh = await old.reconfigure({
        workspaceRoot: session.createParams.workspaceRoot,
        spiritDataDir: this.spiritDataDir,
        sessionId: old.sessionId,
        ...(session.createParams.modelRef ? { modelRef: session.createParams.modelRef } : {}),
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

  /** The private set survives role changes. A writer borrows its current root's grants. */
  private sessionMcpAccessGrants(sessionId: string): McpAccessGrants {
    const session = this.sessions.get(sessionId);
    if (session?.agentWriter) return session.agentWriter.mcpAccessGrants;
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
    const visited = new Set<string>();
    let current = sessionId;
    while (!visited.has(current)) {
      visited.add(current);
      if ((this.attachments.get(current)?.size ?? 0) > 0) {
        return current;
      }
      const session = this.sessions.get(current);
      const parentId =
        session?.agentWriter?.ownerSessionId ?? session?.info.subagentOrigin?.parentSessionId;
      if (!parentId || !this.sessions.has(parentId)) {
        break;
      }
      current = parentId;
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
  refreshExtensions(): Promise<void> {
    return this.trackExtensionOperation(async () => {
      const { signal } = this.extensionLifecycle;
      await this.extensionRuntime.manager.refreshContributionPoints(signal);
      await this.refreshHostedMcpServers();
      await this.activateStartupExtensions();
      if (signal.aborted) return;
      await this.mcpRegistry.refreshAllConfigs();
      for (const session of this.sessions.values()) {
        if (signal.aborted) return;
        await session.runtimeResult.refreshExtensions();
      }
    });
  }

  /**
   * Rebind idle sessions whose provider binding previously failed (e.g. historical active model
   * absent from catalog) once their target model returns to a ready inspected provider instance.
   */
  async rebindUnconfiguredSessions(instanceId?: string): Promise<void> {
    const candidates = Array.from(this.sessions.entries()).filter(
      ([, session]) =>
        !session.closing &&
        session.runtimeResult.unconfiguredError !== undefined &&
        !session.turns.isBusy(),
    );
    if (candidates.length === 0) {
      return;
    }
    const extConfig = await this.providerRuntime.readExtensionConfigOrEmpty();
    const inspected = await this.providerRuntime.registry.inspectInstances(extConfig);
    for (const [sessionId, session] of candidates) {
      if (
        session.closing ||
        !this.sessions.has(sessionId) ||
        session.runtimeResult.unconfiguredError === undefined ||
        session.turns.isBusy()
      ) {
        continue;
      }
      const targetRef = session.createParams.modelRef ?? extConfig.activeModel;
      if (!targetRef?.providerId?.trim() || !targetRef?.name?.trim()) {
        continue;
      }
      if (instanceId !== undefined && targetRef.providerId !== instanceId) {
        continue;
      }
      const readyInstance = inspected.find(
        (item) =>
          item.id === targetRef.providerId &&
          item.enabled &&
          item.status === "ready" &&
          item.models.some((model) => model.name === targetRef.name),
      );
      if (!readyInstance) {
        continue;
      }
      await this.replaceConfig(sessionId, session.createParams.modelRef);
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
    this.titleService.cancel(sessionId);
    this.attachments.delete(sessionId);
    this.mcpAccessGrantsBySession.delete(sessionId);
    this.cancelPendingTrustRequests(
      (pending) => pending.sessionId === sessionId || pending.requesterSessionId === sessionId,
    );
    this.settleExtensionUiForSession(sessionId, { kind: "unavailable", reason: "host-has-no-ui" });
    clearInterval(session.pump);
    session.turns.dispose();
    await this.serializeSession(session, () => session.runtimeResult.dispose(), true);
    await this.mcpRegistry.disposeSession(sessionId);
    this.nativeSubagentSummaries.delete(sessionId);
    this.sessions.delete(sessionId);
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
      clearInterval(session.pump);
      session.turns.dispose();
      disposals.push(this.serializeSession(session, () => session.runtimeResult.dispose(), true));
    }
    this.sessions.clear();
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
