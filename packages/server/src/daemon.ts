import { randomUUID } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import type { Socket } from "node:net";
import { PRODUCT_BUILD_ID } from "@spiritagent/product";
import { domainErrorPayload } from "@spiritagent/api/errors";

import { configureLlmClientVersion } from "@spiritagent/agent-core";
import { normalizeEffortToken, type EffortToken } from "@spiritagent/provider";
import { isSessionId } from "@spiritagent/sessions";

import { loadOrCreateToken, readCurrentToken, tokenEquals } from "./auth-token.js";
import {
  registerInstance,
  unregisterInstance,
  type ServerInstanceRecord,
} from "./instance-registry.js";
import {
  EXTENSION_HOST_ATTACH,
  EXTENSION_HOST_DETACH,
  EXTENSION_HOST_EVENT,
  EXTENSION_HOST_REPLY,
  JSON_RPC_INTERNAL_ERROR,
  JSON_RPC_INVALID_REQUEST,
  JSON_RPC_METHOD_NOT_FOUND,
  JSON_RPC_PARSE_ERROR,
  PROTOCOL_VERSION,
  RUNTIME_EVENT,
  SERVER_CONNECTED,
  SERVER_HEALTH,
  SERVER_INITIALIZE,
  SESSION_ABORT,
  SESSION_ABORT_SHELL,
  SESSION_MOVE_TO_BACKGROUND,
  SESSION_ACTIVATE_SKILL,
  SESSION_ADD_PENDING_IMAGE,
  SESSION_APPLY_MCP_PROMPT,
  SESSION_ATTACH,
  SESSION_ATTACH_MCP_RESOURCE,
  SESSION_CLEAR_PENDING_IMAGES,
  SESSION_CLEAR_PENDING_MCP_RESOURCES,
  SESSION_CLOSE,
  SESSION_COMPACT_HISTORY,
  SESSION_CONTINUE_COMPLETION,
  SESSION_CONTINUE_MANUAL_APPROVAL,
  SESSION_CREATE,
  SESSION_DETACH,
  SESSION_DESKTOP_TIMELINE_UPDATED,
  SESSION_EXPORT_ARCHIVE,
  SESSION_EXPORT_STATE,
  SESSION_GET_DESKTOP_TIMELINE,
  SESSION_LIST,
  SESSION_MCP,
  SESSION_MCP_APP_READ_RESOURCE,
  SESSION_MCP_APP_CALL_TOOL,
  SESSION_MCP_APP_UPDATE_MODEL_CONTEXT,
  SESSION_POLL,
  SESSION_PUSH_DESKTOP_TIMELINE,
  SESSION_REPLY_PENDING_APPROVAL,
  SESSION_REPLY_PENDING_QUESTIONS,
  SESSION_RESOLVE_EXTENSION_UI,
  SESSION_REPLY_TRUST,
  SESSION_REPLACE_CONFIG,
  SESSION_REPLACE_FROM_ARCHIVE,
  SESSION_RUN_SESSION_START,
  SESSION_RUN_SESSION_END,
  SESSION_RELOAD_METADATA,
  SESSION_SET_APPROVAL_LEVEL,
  SESSION_SET_WEB_TOOL_EXPOSURE,
  SESSION_SET_LOOP_ENABLED,
  SESSION_SET_MODE,
  SESSION_SNAPSHOT,
  SESSION_START_MANUAL_TOOL_COMMAND,
  SESSION_SUBAGENT_ARCHIVE,
  SESSION_SUBAGENT_AUX,
  SESSION_SUBAGENT_EVENTS,
  SESSION_SUBMIT_USER_TURN,
  SESSION_START_IMPLEMENTING,
  SESSION_TAKE_MANUAL_RESULT,
  SESSION_TURN_FINISHED,
  SESSION_USER_TURN_SUBMITTED,
  SESSION_FILE_CHANGED,
  SESSION_TITLE_UPDATED,
  SESSION_EXTENSION_UI_REQUESTED,
  SERVER_SET_LLM_CLIENT_VERSION,
  WORKSPACE_TRUST_REQUESTED,
  errorResponse,
  isJsonRpcRequest,
  notification,
  successResponse,
  type ClientKind,
  type ExtensionHostCapability,
  type ExtensionHostReplyParams,
  type ServerHealthResult,
  type ServerInitializeResult,
} from "./protocol/index.js";
import type { StoredSessionOrigin } from "@spiritagent/api/stored-sessions";

import type { ServerSessionKind } from "./runtime-factory.js";
import { SessionManager, type TurnRewindTarget } from "./session-manager.js";
import { HostService, HOST_METHODS } from "./host-service.js";
import {
  ExtensionHostBridge,
  isExtensionHostCapability,
  type ExtensionHostClientChannel,
  type ExtensionHostClientEvent,
} from "./extension-host-bridge.js";
import { isProviderContractError } from "@spiritagent/provider";
import {
  ProviderCapabilityUnsupportedError,
  ProviderInstanceUnavailableError,
  ProviderLoopbackUnavailableError,
  ProviderModelNotFoundError,
} from "@spiritagent/provider-host";
import { DaemonExtensionRuntime } from "./extension-runtime.js";
import { DaemonProviderRuntime } from "./provider-runtime.js";
import { handleProviderRpc, PROVIDER_METHODS } from "./provider-rpc.js";
import {
  normalizeHostToolDescriptionHints,
  normalizeHostUiPromptSection,
} from "./host-ui-prompt.js";

const SESSION_METHODS = new Set([
  SESSION_CREATE,
  SESSION_ATTACH,
  SESSION_DETACH,
  SESSION_LIST,
  SESSION_CLOSE,
  SESSION_SUBMIT_USER_TURN,
  SESSION_START_IMPLEMENTING,
  SESSION_ABORT,
  SESSION_ABORT_SHELL,
  SESSION_MOVE_TO_BACKGROUND,
  SESSION_SET_APPROVAL_LEVEL,
  SESSION_SET_MODE,
  SESSION_SET_LOOP_ENABLED,
  SESSION_CONTINUE_COMPLETION,
  SESSION_COMPACT_HISTORY,
  SESSION_POLL,
  SESSION_REPLY_PENDING_APPROVAL,
  SESSION_REPLY_PENDING_QUESTIONS,
  SESSION_RESOLVE_EXTENSION_UI,
  SESSION_REPLY_TRUST,
  SESSION_REPLACE_FROM_ARCHIVE,
  SESSION_EXPORT_ARCHIVE,
  SESSION_EXPORT_STATE,
  SESSION_PUSH_DESKTOP_TIMELINE,
  SESSION_GET_DESKTOP_TIMELINE,
  SESSION_ACTIVATE_SKILL,
  SESSION_ADD_PENDING_IMAGE,
  SESSION_CLEAR_PENDING_IMAGES,
  SESSION_ATTACH_MCP_RESOURCE,
  SESSION_CLEAR_PENDING_MCP_RESOURCES,
  SESSION_APPLY_MCP_PROMPT,
  SESSION_MCP,
  SESSION_MCP_APP_READ_RESOURCE,
  SESSION_MCP_APP_CALL_TOOL,
  SESSION_MCP_APP_UPDATE_MODEL_CONTEXT,
  SESSION_START_MANUAL_TOOL_COMMAND,
  SESSION_CONTINUE_MANUAL_APPROVAL,
  SESSION_TAKE_MANUAL_RESULT,
  SESSION_SUBAGENT_ARCHIVE,
  SESSION_SUBAGENT_AUX,
  SESSION_REPLACE_CONFIG,
  SESSION_RELOAD_METADATA,
  SESSION_RUN_SESSION_START,
  SESSION_RUN_SESSION_END,
  SESSION_SET_WEB_TOOL_EXPOSURE,
]);

import {
  acceptUpgrade,
  encodeTextFrame,
  isWebSocketUpgrade,
  rejectUpgrade,
  type WebSocketConnection,
} from "./ws/websocket-server.js";

/** After the last client disconnects, wait this long before exiting (multi-host handoff). */
export const DEFAULT_IDLE_EXIT_GRACE_MS = 2_500;

function safeStderrLog(message: string): void {
  try {
    console.error(message);
  } catch {
    // Parent host may die first and break the forwarded stderr pipe (EPIPE).
  }
}

export interface DaemonOptions {
  /** Bind hostname; defaults to loopback. Pass 0.0.0.0 only for explicit remote access. */
  host?: string;
  /** 0 lets the OS pick a free port (default). */
  port?: number;
  dataDir: string;
  version: string;
  log?: (message: string) => void;
  /**
   * Idle-exit grace after the last client disconnects.
   * - number: wait that many ms then close (default {@link DEFAULT_IDLE_EXIT_GRACE_MS})
   * - null: never auto-exit (tests / keep-alive)
   * Startup with zero clients never schedules idle-exit; only a drop from N≥1 → 0 does.
   */
  idleExitGraceMs?: number | null;
  /** Called after an idle-exit `close()` finishes (e.g. `process.exit(0)` in the serve entry). */
  onIdleExit?: () => void;
  /** Optional override for the persistent DaemonExtensionRuntime (primarily for tests). */
  extensionRuntime?: DaemonExtensionRuntime;
  /** Optional override for the persistent DaemonProviderRuntime (primarily for tests). */
  providerRuntime?: DaemonProviderRuntime;
}

export interface RunningDaemon {
  readonly instanceId: string;
  readonly host: string;
  readonly port: number;
  readonly pid: number;
  readonly startedAt: string;
  readonly url: string;
  close(): Promise<void>;
}

interface ClientState {
  clientKind?: ClientKind;
  clientId?: string;
  extensionHostClientId?: string;
  extensionHostChannel?: ExtensionHostClientChannel;
  workspaceRoot?: string;
  attachedSessionIds?: Set<string>;
}

function extractPresentedToken(headerValue: string | undefined, url: string | undefined): string {
  if (typeof headerValue === "string") {
    const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
    if (match?.[1]) {
      return match[1].trim();
    }
  }
  if (url) {
    try {
      const parsed = new URL(url, "http://localhost");
      return parsed.searchParams.get("token")?.trim() ?? "";
    } catch {
      return "";
    }
  }
  return "";
}

export async function startDaemon(options: DaemonOptions): Promise<RunningDaemon> {
  const host = options.host?.trim() || "127.0.0.1";
  const requestedPort = options.port ?? 0;
  const dataDir = options.dataDir;
  const version = options.version;
  const log = options.log ?? safeStderrLog;
  const idleExitGraceMs =
    options.idleExitGraceMs === undefined ? DEFAULT_IDLE_EXIT_GRACE_MS : options.idleExitGraceMs;

  // Ensure the home-level token exists before the first handshake arrives.
  await loadOrCreateToken(dataDir);

  const instanceId = randomUUID();
  const startedAt = new Date().toISOString();
  const connections = new Set<WebSocketConnection>();
  const clientStates = new Map<WebSocketConnection, ClientState>();
  const sessionSubscribers = new Map<string, Set<WebSocketConnection>>();
  let closed = false;
  let idleExitTimer: ReturnType<typeof setTimeout> | undefined;
  let closeDaemon: () => Promise<void> = async () => {};

  const cancelIdleExit = (): void => {
    if (idleExitTimer === undefined) {
      return;
    }
    clearTimeout(idleExitTimer);
    idleExitTimer = undefined;
  };

  const scheduleIdleExit = (): void => {
    if (idleExitGraceMs === null || closed) {
      return;
    }
    cancelIdleExit();
    const graceMs = Math.max(0, idleExitGraceMs);
    idleExitTimer = setTimeout(() => {
      idleExitTimer = undefined;
      if (closed || connections.size > 0) {
        return;
      }
      log(`[spirit-server] no clients remaining after ${graceMs}ms; shutting down`);
      void closeDaemon().then(() => {
        options.onIdleExit?.();
      });
    }, graceMs);
    idleExitTimer.unref?.();
  };

  const extensionRuntime =
    options.extensionRuntime ??
    options.providerRuntime?.extensionRuntime ??
    new DaemonExtensionRuntime({ spiritDataDir: dataDir });
  const extensionHostBridge = new ExtensionHostBridge(log);
  const providerRuntime =
    options.providerRuntime ??
    new DaemonProviderRuntime({
      spiritDataDir: dataDir,
      extensionRuntime,
      log,
      extensionHost: extensionHostBridge.createUnboundHostProxy(),
    });

  const onClientGone = (conn: WebSocketConnection): void => {
    if (closed) {
      return;
    }
    const state = clientStates.get(conn);
    if (state?.extensionHostClientId) {
      extensionHostBridge.detachClient(state.extensionHostClientId, state.extensionHostChannel);
      delete state.extensionHostClientId;
      delete state.extensionHostChannel;
    }
    const attached = state?.attachedSessionIds;
    if (attached && attached.size > 0) {
      for (const sessionId of attached) {
        const subscribers = sessionSubscribers.get(sessionId);
        if (subscribers) {
          subscribers.delete(conn);
          if (subscribers.size === 0) {
            sessionSubscribers.delete(sessionId);
          }
        }
        void sessionManager.detachSession(resolveClientId(state), sessionId);
      }
      attached.clear();
    }
    if (state?.clientId?.trim()) {
      void hostService.cancelRemoteControlOwner(state.clientId.trim());
    }
    clientStates.delete(conn);
    log(`[spirit-server] client disconnected (${connections.size} remaining)`);
    if (connections.size > 0) {
      return;
    }
    // Nobody left to answer: release parked approvals / questions / trust.
    sessionManager.handleNoClientsRemaining();
    scheduleIdleExit();
  };

  const handleExtensionHostRpc = (
    conn: WebSocketConnection,
    method: string,
    rawParams: unknown,
  ): unknown => {
    const params = (rawParams ?? {}) as Record<string, unknown>;
    let state = clientStates.get(conn);
    if (!state) {
      state = {};
      clientStates.set(conn, state);
    }
    if (method === EXTENSION_HOST_ATTACH) {
      const requestedClientId =
        typeof params["clientId"] === "string" && params["clientId"].trim()
          ? params["clientId"].trim()
          : undefined;
      const clientId = requestedClientId ?? resolveClientId(state);
      if (state.extensionHostClientId && state.extensionHostClientId !== clientId) {
        extensionHostBridge.detachClient(state.extensionHostClientId, state.extensionHostChannel);
        delete state.extensionHostChannel;
      }
      state.extensionHostClientId = clientId;
      if (!state.extensionHostChannel || state.extensionHostChannel.clientId !== clientId) {
        state.extensionHostChannel = {
          clientId,
          notify: (notificationMethod, notificationParams) =>
            conn.send(JSON.stringify(notification(notificationMethod, notificationParams))),
        };
      }
      const rawCapabilities = Array.isArray(params["capabilities"]) ? params["capabilities"] : [];
      const capabilities: ExtensionHostCapability[] = [];
      for (const entry of rawCapabilities) {
        if (isExtensionHostCapability(entry) && !capabilities.includes(entry)) {
          capabilities.push(entry);
        }
      }
      extensionHostBridge.attachClient(state.extensionHostChannel, capabilities);
      return { clientId, capabilities };
    }
    if (method === EXTENSION_HOST_DETACH) {
      if (state.extensionHostClientId) {
        extensionHostBridge.detachClient(state.extensionHostClientId, state.extensionHostChannel);
        delete state.extensionHostClientId;
        delete state.extensionHostChannel;
      }
      return { ok: true };
    }
    const clientId = state.extensionHostClientId ?? resolveClientId(state);
    if (method === EXTENSION_HOST_REPLY) {
      const callId = params["callId"];
      if (typeof callId !== "string" || !callId.trim()) {
        throw new Error("missing callId");
      }
      if (typeof params["ok"] !== "boolean") {
        throw new Error("missing ok");
      }
      extensionHostBridge.handleReply(clientId, params as unknown as ExtensionHostReplyParams);
      return null;
    }
    if (method === EXTENSION_HOST_EVENT) {
      if (typeof params["kind"] !== "string" || !params["kind"].trim()) {
        throw new Error("missing event kind");
      }
      extensionHostBridge.handleClientEvent(
        clientId,
        params as unknown as ExtensionHostClientEvent,
      );
      return null;
    }
    throw new Error(`unknown extensionHost method: ${method}`);
  };

  const resolveClientId = (state: ClientState | undefined): string => {
    if (state?.clientId?.trim()) {
      return state.clientId.trim();
    }
    const generated = `client_${randomUUID().replaceAll("-", "")}`;
    if (state) {
      state.clientId = generated;
    }
    return generated;
  };

  const trackAttachment = (conn: WebSocketConnection, sessionId: string): void => {
    let state = clientStates.get(conn);
    if (!state) {
      state = {};
      clientStates.set(conn, state);
    }
    if (!state.attachedSessionIds) {
      state.attachedSessionIds = new Set();
    }
    state.attachedSessionIds.add(sessionId);
    let subscribers = sessionSubscribers.get(sessionId);
    if (!subscribers) {
      subscribers = new Set();
      sessionSubscribers.set(sessionId, subscribers);
    }
    subscribers.add(conn);
  };

  const untrackAttachment = (conn: WebSocketConnection, sessionId: string): void => {
    clientStates.get(conn)?.attachedSessionIds?.delete(sessionId);
    const subscribers = sessionSubscribers.get(sessionId);
    if (subscribers) {
      subscribers.delete(conn);
      if (subscribers.size === 0) {
        sessionSubscribers.delete(sessionId);
      }
    }
  };

  const requireAttachedToSession = (
    clientState: ClientState | undefined,
    sessionId: string,
  ): void => {
    if (!clientState?.attachedSessionIds?.has(sessionId)) {
      throw new Error("client is not attached to session");
    }
  };

  const broadcastAll = (method: string, params: unknown): void => {
    if (connections.size === 0) {
      return;
    }
    const frame = encodeTextFrame(JSON.stringify(notification(method, params)));
    for (const conn of connections) {
      conn.sendEncodedFrame(frame);
    }
  };

  const broadcastToSession = (sessionId: string, method: string, params: unknown): void => {
    const subscribers = sessionSubscribers.get(sessionId);
    if (!subscribers || subscribers.size === 0) {
      return;
    }
    const frame = encodeTextFrame(JSON.stringify(notification(method, params)));
    for (const conn of subscribers) {
      conn.sendEncodedFrame(frame);
    }
  };

  const sessionManager = new SessionManager(dataDir, {
    broadcastRuntimeEvent: (sessionId, event, presentationSequence) => {
      broadcastToSession(sessionId, RUNTIME_EVENT, { sessionId, event, presentationSequence });
    },
    broadcastSubagentEvents: (sessionId, drains) => {
      broadcastToSession(sessionId, SESSION_SUBAGENT_EVENTS, { sessionId, drains });
    },
    broadcastUserTurnSubmitted: (sessionId, turn, presentationSequence) => {
      broadcastToSession(sessionId, SESSION_USER_TURN_SUBMITTED, {
        sessionId,
        text: turn.text,
        presentationSequence,
        ...(turn.clientTurnId ? { clientTurnId: turn.clientTurnId } : {}),
        ...(turn.explicitWorkspaceFiles.length > 0
          ? { explicitWorkspaceFiles: turn.explicitWorkspaceFiles }
          : {}),
      });
    },
    broadcastTurnFinished: (sessionId, stopReason, result, clientTurnId) => {
      broadcastToSession(sessionId, SESSION_TURN_FINISHED, {
        sessionId,
        stopReason,
        ...(result ? { result } : {}),
        ...(clientTurnId ? { clientTurnId } : {}),
      });
    },
    broadcastSnapshot: (sessionId, snapshot) => {
      broadcastToSession(sessionId, SESSION_SNAPSHOT, { sessionId, snapshot });
    },
    broadcastTrustRequest: (sessionId, requestId, request) => {
      broadcastToSession(sessionId, WORKSPACE_TRUST_REQUESTED, { sessionId, requestId, request });
    },
    broadcastExtensionUiRequested: (sessionId, request) => {
      broadcastToSession(sessionId, SESSION_EXTENSION_UI_REQUESTED, { sessionId, ...request });
    },
    broadcastFileChange: (sessionId, change) => {
      broadcastToSession(sessionId, SESSION_FILE_CHANGED, { sessionId, change });
    },
    broadcastDesktopTimelineUpdated: (sessionId, revision) => {
      broadcastToSession(sessionId, SESSION_DESKTOP_TIMELINE_UPDATED, { sessionId, revision });
    },
    broadcastTitleUpdated: (sessionId, title) => {
      broadcastToSession(sessionId, SESSION_TITLE_UPDATED, { sessionId, title });
    },
    extensionRuntime,
    providerRuntime,
    extensionHostBridge,
    log,
  });

  void sessionManager.collectAbandonedDrafts().then(
    (collected) => {
      if (collected > 0) log(`[spirit-server] removed ${collected} abandoned draft session(s)`);
    },
    (error: unknown) => {
      log(
        `[spirit-server] abandoned draft cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  );

  const startupExtensionsPromise = sessionManager
    .ensureExtensionsReady()
    .then(() => {
      if (closed) {
        return;
      }
      // Background catalog refresh for configured extension-provider instances only (never writes config.json).
      void providerRuntime.refreshConfiguredCatalogsInBackground().catch((error: unknown) => {
        if (!closed) {
          log(
            `[spirit-server] background provider catalog refresh failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      });
    })
    .catch((error: unknown) => {
      if (!closed) {
        log(
          `[spirit-server] hosted MCP servers unavailable: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
  const hostService = new HostService(
    dataDir,
    sessionManager,
    (method, params) => broadcastAll(method, params),
    { extensionRuntime, extensionHostBridge },
  );
  await hostService.initializeRemoteControl();

  /** Params readers with strict-but-minimal validation at the RPC boundary. */
  const readSessionId = (params: Record<string, unknown>): string => {
    const sessionId = params["sessionId"];
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      throw new Error("missing sessionId");
    }
    return sessionId;
  };

  const readTurnRewindTarget = (value: unknown): { rewind: TurnRewindTarget } | undefined => {
    if (typeof value !== "object" || value === null) {
      return undefined;
    }
    const { messageId, messageIndex, timelineTurns } = value as Record<string, unknown>;
    if (
      !Number.isSafeInteger(messageId) ||
      !Number.isSafeInteger(messageIndex) ||
      !Number.isSafeInteger(timelineTurns) ||
      Number(timelineTurns) < 0
    ) {
      throw new Error("invalid rewind target");
    }
    return {
      rewind: {
        messageId: Number(messageId),
        messageIndex: Number(messageIndex),
        timelineTurns: Number(timelineTurns),
      },
    };
  };

  const readSessionKind = (params: Record<string, unknown>): ServerSessionKind | undefined => {
    const kind = params["kind"] ?? params["sessionKind"];
    return kind === "default" ||
      kind === "side-chat" ||
      kind === "automation" ||
      kind === "subagent" ||
      kind === "dream-collector"
      ? kind
      : undefined;
  };

  const readSessionOrigin = (params: Record<string, unknown>): StoredSessionOrigin | undefined => {
    const origin: StoredSessionOrigin = {};
    const text = (value: unknown): string | undefined =>
      typeof value === "string" && value.trim() ? value.trim() : undefined;
    const raw = params["origin"];
    if (typeof raw === "object" && raw !== null) {
      const fields = raw as Record<string, unknown>;
      const automationId = text(fields["automationId"]);
      const automationRunId = text(fields["automationRunId"]);
      const sourceSessionId = text(fields["sourceSessionId"]);
      if (automationId) origin.automationId = automationId;
      if (automationRunId) origin.automationRunId = automationRunId;
      if (sourceSessionId) origin.sourceSessionId = sourceSessionId;
    }
    const subagent = params["subagentOrigin"];
    if (typeof subagent === "object" && subagent !== null) {
      const fields = subagent as Record<string, unknown>;
      const parentSessionId = text(fields["parentSessionId"]);
      const parentToolCallId = text(fields["parentToolCallId"]);
      if (parentSessionId && parentToolCallId) {
        origin.subagentOrigin = { parentSessionId, parentToolCallId };
      }
    }
    return Object.keys(origin).length > 0 ? origin : undefined;
  };

  /** Session RPC surface; `conn` provides the client kind from initialize. */
  const handleSessionRpc = async (
    conn: WebSocketConnection,
    method: string,
    rawParams: unknown,
  ): Promise<unknown> => {
    const params = (rawParams ?? {}) as Record<string, unknown>;
    const clientState = clientStates.get(conn);
    const clientId = resolveClientId(clientState);
    switch (method) {
      case SESSION_CREATE: {
        const workspaceRoot =
          typeof params["workspaceRoot"] === "string" && params["workspaceRoot"].trim()
            ? params["workspaceRoot"]
            : undefined;
        if (!workspaceRoot) {
          throw new Error("missing workspaceRoot");
        }
        const approvalLevel = params["approvalLevel"];
        const modelRef = params["modelRef"];
        const effortRaw = params["effort"];
        let effort: EffortToken | undefined;
        if (effortRaw !== undefined) {
          const normalizedEffort = normalizeEffortToken(effortRaw);
          if (!normalizedEffort) {
            throw new Error("invalid effort");
          }
          effort = normalizedEffort;
        }
        const agentMode = params["agentMode"];
        const title = params["title"];
        const sessionKind = readSessionKind(params);
        const origin = readSessionOrigin(params);
        const workLocation = params["workLocation"];
        const worktreePath = params["worktreePath"];
        const worktreeBranch = params["worktreeBranch"];
        const dreamScopeRaw = params["dreamScope"];
        const dreamSourceSessionRaw = params["dreamSourceSession"];
        const hostUiPromptSection = normalizeHostUiPromptSection(params["hostUiPromptSection"]);
        const hostToolDescriptionHints = normalizeHostToolDescriptionHints(
          params["hostToolDescriptionHints"],
        );
        const basicInfoHostRaw = params["basicInfoHost"];
        let basicInfoHost:
          | { kind: "Desktop" | "CLI" | "Web" | "ACP Server"; url?: string }
          | undefined;
        if (basicInfoHostRaw && typeof basicInfoHostRaw === "object") {
          const raw = basicInfoHostRaw as Record<string, unknown>;
          const kind = raw["kind"];
          if (kind === "Desktop" || kind === "CLI" || kind === "Web" || kind === "ACP Server") {
            basicInfoHost = { kind };
            if (typeof raw["url"] === "string" && raw["url"].trim()) {
              basicInfoHost.url = raw["url"].trim();
            }
          }
        }
        const dreamScope =
          dreamScopeRaw &&
          typeof dreamScopeRaw === "object" &&
          typeof (dreamScopeRaw as Record<string, unknown>)["workspaceRoot"] === "string" &&
          typeof (dreamScopeRaw as Record<string, unknown>)["gitBranch"] === "string"
            ? {
                workspaceRoot: String(
                  (dreamScopeRaw as Record<string, unknown>)["workspaceRoot"],
                ).trim(),
                gitBranch: String((dreamScopeRaw as Record<string, unknown>)["gitBranch"]).trim(),
              }
            : undefined;
        let dreamSourceSession:
          | { sessionId: string; displayName?: string; savedAtUnixMs?: number }
          | undefined;
        if (
          dreamSourceSessionRaw &&
          typeof dreamSourceSessionRaw === "object" &&
          typeof (dreamSourceSessionRaw as Record<string, unknown>)["sessionId"] === "string"
        ) {
          const raw = dreamSourceSessionRaw as Record<string, unknown>;
          dreamSourceSession = {
            sessionId: String(raw["sessionId"]).trim(),
          };
          if (typeof raw["displayName"] === "string" && raw["displayName"].trim()) {
            dreamSourceSession.displayName = raw["displayName"].trim();
          }
          if (typeof raw["savedAtUnixMs"] === "number") {
            dreamSourceSession.savedAtUnixMs = raw["savedAtUnixMs"];
          }
        }
        const requestedSessionId = params["sessionId"];
        if (requestedSessionId !== undefined) {
          if (typeof requestedSessionId !== "string" || !isSessionId(requestedSessionId.trim())) {
            throw new Error("invalid sessionId");
          }
        }
        const info = await sessionManager.createSession({
          workspaceRoot,
          hostKind: clientState?.clientKind ?? "cli",
          ...(typeof requestedSessionId === "string"
            ? { sessionId: requestedSessionId.trim() }
            : {}),
          ...(params["requireExisting"] === true ? { requireExisting: true } : {}),
          ...(params["requireConfiguredModel"] === true ? { requireConfiguredModel: true } : {}),
          ...(typeof title === "string" && title.trim() ? { title: title.trim() } : {}),
          ...(approvalLevel === "bypass-approval" || approvalLevel === "default"
            ? { approvalLevel }
            : {}),
          ...(modelRef &&
          typeof modelRef === "object" &&
          typeof (modelRef as Record<string, unknown>)["providerId"] === "string" &&
          typeof (modelRef as Record<string, unknown>)["name"] === "string"
            ? { modelRef: modelRef as never }
            : {}),
          ...(effort !== undefined ? { effort } : {}),
          ...(agentMode === "plan" || agentMode === "ask" || agentMode === "debug"
            ? { agentMode }
            : {}),
          ...(sessionKind ? { sessionKind } : {}),
          ...(origin ? { origin } : {}),
          ...(workLocation === "local" || workLocation === "worktree" ? { workLocation } : {}),
          ...(typeof worktreePath === "string" && worktreePath.trim()
            ? { worktreePath: worktreePath.trim() }
            : {}),
          ...(typeof worktreeBranch === "string" && worktreeBranch.trim()
            ? { worktreeBranch: worktreeBranch.trim() }
            : {}),
          ...(dreamScope ? { dreamScope } : {}),
          ...(dreamSourceSession ? { dreamSourceSession } : {}),
          ...(hostUiPromptSection ? { hostUiPromptSection } : {}),
          ...(hostToolDescriptionHints ? { hostToolDescriptionHints } : {}),
          ...(basicInfoHost ? { basicInfoHost } : {}),
        });
        return info;
      }
      case SESSION_ATTACH: {
        const result = sessionManager.attachSession(clientId, {
          sessionId: readSessionId(params),
        });
        trackAttachment(conn, result.session.sessionId);
        return result;
      }
      case SESSION_DETACH: {
        const sessionId = readSessionId(params);
        const result = await sessionManager.detachSession(clientId, sessionId, {
          closeIfUnattached: params["closeIfUnattached"] === true,
        });
        untrackAttachment(conn, sessionId);
        return result;
      }
      case SESSION_CLOSE: {
        const sessionId = readSessionId(params);
        await sessionManager.closeSession(sessionId);
        for (const connection of connections.values()) untrackAttachment(connection, sessionId);
        return { ok: true, closed: true };
      }
      case SESSION_LIST:
        return { sessions: sessionManager.listSessions() };
      case SESSION_START_IMPLEMENTING:
        return sessionManager.startImplementing(readSessionId(params), {
          ...(typeof params["clientTurnId"] === "string" && params["clientTurnId"].trim()
            ? { clientTurnId: params["clientTurnId"].trim() }
            : {}),
          ...readTurnRewindTarget(params["rewind"]),
        });
      case SESSION_SUBMIT_USER_TURN: {
        const text = params["text"];
        if (typeof text !== "string") {
          throw new Error("missing text");
        }
        const outcome = await sessionManager.submitUserTurn(readSessionId(params), {
          text,
          ...(typeof params["clientTurnId"] === "string" && params["clientTurnId"].trim()
            ? { clientTurnId: params["clientTurnId"].trim() }
            : {}),
          ...(Array.isArray(params["explicitImages"])
            ? {
                explicitImages: params["explicitImages"].filter(
                  (v): v is string => typeof v === "string",
                ),
              }
            : {}),
          ...(Array.isArray(params["explicitWorkspaceFiles"])
            ? { explicitWorkspaceFiles: params["explicitWorkspaceFiles"] as never }
            : {}),
          ...(Array.isArray(params["activeSkills"])
            ? { activeSkills: params["activeSkills"] as never }
            : {}),
          ...readTurnRewindTarget(params["rewind"]),
        });
        return outcome;
      }
      case SESSION_ABORT:
        sessionManager.abort(readSessionId(params));
        return { ok: true };
      case SESSION_ABORT_SHELL:
        return {
          aborted: sessionManager.abortShell(
            readSessionId(params),
            String(params["toolCallId"] ?? ""),
          ),
        };
      case SESSION_MOVE_TO_BACKGROUND:
        return sessionManager.moveToBackground(
          readSessionId(params),
          String(params["toolCallId"] ?? ""),
        );
      case SESSION_SET_APPROVAL_LEVEL: {
        const level = params["approvalLevel"];
        if (level !== "default" && level !== "bypass-approval") {
          throw new Error("invalid approvalLevel");
        }
        await sessionManager.setApprovalLevel(readSessionId(params), level);
        return { ok: true };
      }
      case SESSION_REPLY_PENDING_APPROVAL: {
        const sessionId = readSessionId(params);
        requireAttachedToSession(clientState, sessionId);
        const requestId = params["requestId"];
        if (typeof requestId !== "string" || !requestId) throw new Error("missing requestId");
        await sessionManager.replyPendingApproval(
          sessionId,
          params["decision"] as never,
          requestId,
        );
        return { ok: true };
      }
      case SESSION_REPLY_PENDING_QUESTIONS: {
        const sessionId = readSessionId(params);
        requireAttachedToSession(clientState, sessionId);
        const requestId = params["requestId"];
        if (typeof requestId !== "string" || !requestId) throw new Error("missing requestId");
        await sessionManager.replyPendingQuestions(sessionId, params["result"] as never, requestId);
        return { ok: true };
      }
      case SESSION_RESOLVE_EXTENSION_UI: {
        const sessionId = readSessionId(params);
        requireAttachedToSession(clientState, sessionId);
        const requestId = params["requestId"];
        if (typeof requestId !== "string" || !requestId) {
          throw new Error("missing requestId");
        }
        sessionManager.resolveExtensionUi(sessionId, requestId, params["result"]);
        return { ok: true };
      }
      case SESSION_SET_MODE: {
        const mode = params["mode"];
        if (mode !== "agent" && mode !== "plan" && mode !== "ask" && mode !== "debug") {
          throw new Error("invalid mode");
        }
        await sessionManager.setAgentMode(readSessionId(params), mode);
        return { ok: true };
      }
      case SESSION_SET_LOOP_ENABLED:
        sessionManager.setLoopEnabled(readSessionId(params), params["enabled"] === true);
        return { ok: true };
      case SESSION_CONTINUE_COMPLETION:
        await sessionManager.continueAssistantCompletion(readSessionId(params));
        return { accepted: true };
      case SESSION_COMPACT_HISTORY:
        await sessionManager.compactHistory(readSessionId(params));
        return { accepted: true };
      case SESSION_POLL:
        return { snapshot: sessionManager.snapshot(readSessionId(params)) };
      case SESSION_REPLY_TRUST: {
        const requestId = params["requestId"];
        const decision = params["decision"];
        if (typeof requestId !== "string" || !requestId) {
          throw new Error("missing requestId");
        }
        if (decision !== "allowOnce" && decision !== "deny" && decision !== "alwaysTrust") {
          throw new Error("invalid decision");
        }
        const sessionId = sessionManager.pendingTrustSessionId(requestId);
        if (!sessionId) {
          throw new Error("unknown trust requestId");
        }
        requireAttachedToSession(clientState, sessionId);
        sessionManager.replyWorkspaceCapabilityTrust(requestId, decision);
        return { ok: true };
      }
      case SESSION_REPLACE_FROM_ARCHIVE:
        await sessionManager.replaceFromArchive(readSessionId(params), params["archive"]);
        return { ok: true };
      case SESSION_EXPORT_ARCHIVE:
        return sessionManager.exportArchive(
          readSessionId(params),
          params["messages"],
          params["assistantAux"],
        );
      case SESSION_PUSH_DESKTOP_TIMELINE:
        return sessionManager.pushDesktopTimeline(readSessionId(params), {
          turnCount: params["turnCount"],
          turns: params["turns"],
          presentationSequence: params["presentationSequence"],
          subagentTimelines: params["subagentTimelines"],
          retainSubagentTimelines: params["retainSubagentTimelines"],
        });
      case SESSION_GET_DESKTOP_TIMELINE:
        return sessionManager.getDesktopTimeline(readSessionId(params));
      case SESSION_EXPORT_STATE:
        return sessionManager.exportState(readSessionId(params));
      case SESSION_ACTIVATE_SKILL:
        sessionManager.activateSkill(readSessionId(params), params["skill"] as never);
        return { ok: true };
      case SESSION_ADD_PENDING_IMAGE:
        sessionManager.addPendingImage(readSessionId(params), String(params["path"] ?? ""));
        return { ok: true };
      case SESSION_CLEAR_PENDING_IMAGES:
        return { cleared: sessionManager.clearPendingImages(readSessionId(params)) };
      case SESSION_ATTACH_MCP_RESOURCE:
        return {
          label: await sessionManager.attachMcpResource(
            readSessionId(params),
            String(params["server"] ?? ""),
            String(params["uri"] ?? ""),
          ),
        };
      case SESSION_CLEAR_PENDING_MCP_RESOURCES:
        return { cleared: sessionManager.clearPendingMcpResources(readSessionId(params)) };
      case SESSION_APPLY_MCP_PROMPT:
        return {
          notice: await sessionManager.applyMcpPrompt(
            readSessionId(params),
            String(params["server"] ?? ""),
            String(params["prompt"] ?? ""),
            typeof params["argsJson"] === "string" ? params["argsJson"] : undefined,
            typeof params["userMessage"] === "string" ? params["userMessage"] : undefined,
          ),
        };
      case SESSION_MCP:
        return sessionManager.mcpCall(
          readSessionId(params),
          String(params["action"] ?? ""),
          (params["params"] ?? {}) as Record<string, unknown>,
        );
      case SESSION_MCP_APP_READ_RESOURCE:
        return sessionManager.mcpAppReadResource(
          readSessionId(params),
          String(params["server"] ?? ""),
          String(params["uri"] ?? ""),
        );
      case SESSION_MCP_APP_CALL_TOOL: {
        const rawArgs = params["arguments"];
        const args =
          rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : undefined;
        return sessionManager.mcpAppCallTool(
          readSessionId(params),
          String(params["server"] ?? ""),
          String(params["tool"] ?? ""),
          args,
          params["approved"] === true,
        );
      }
      case SESSION_MCP_APP_UPDATE_MODEL_CONTEXT: {
        const rawStructured = params["structuredContent"];
        const structuredContent =
          rawStructured && typeof rawStructured === "object" && !Array.isArray(rawStructured)
            ? (rawStructured as Record<string, unknown>)
            : undefined;
        const toolName =
          typeof params["toolName"] === "string" && params["toolName"].trim()
            ? params["toolName"].trim()
            : undefined;
        const text = typeof params["text"] === "string" ? params["text"] : undefined;
        sessionManager.mcpAppUpdateModelContext(readSessionId(params), {
          appId: String(params["appId"] ?? ""),
          server: String(params["server"] ?? ""),
          ...(toolName ? { toolName } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(structuredContent ? { structuredContent } : {}),
        });
        return { ok: true };
      }
      case SESSION_START_MANUAL_TOOL_COMMAND:
        return sessionManager.startManualToolCommand(
          readSessionId(params),
          String(params["message"] ?? ""),
        );
      case SESSION_CONTINUE_MANUAL_APPROVAL: {
        const requestId = params["requestId"];
        if (typeof requestId !== "string" || !requestId) throw new Error("missing requestId");
        return sessionManager.continuePendingManualToolApproval(
          readSessionId(params),
          params["decision"],
          requestId,
        );
      }
      case SESSION_TAKE_MANUAL_RESULT:
        return sessionManager.takeCompletedManualToolCommandResult(readSessionId(params));
      case SESSION_SUBAGENT_ARCHIVE:
        return sessionManager.subagentSessionArchive(
          readSessionId(params),
          String(params["subagentSessionId"] ?? ""),
          typeof params["parentToolCallId"] === "string" ? params["parentToolCallId"] : undefined,
        );
      case SESSION_SUBAGENT_AUX:
        return sessionManager.subagentPendingAuxState(
          readSessionId(params),
          String(params["subagentSessionId"] ?? ""),
        );
      case SESSION_REPLACE_CONFIG: {
        const modelRef = params["modelRef"];
        await sessionManager.replaceConfig(
          readSessionId(params),
          modelRef &&
            typeof modelRef === "object" &&
            typeof (modelRef as Record<string, unknown>)["providerId"] === "string" &&
            typeof (modelRef as Record<string, unknown>)["name"] === "string"
            ? (modelRef as { providerId: string; name: string })
            : undefined,
        );
        return { ok: true };
      }
      case SESSION_RELOAD_METADATA: {
        const mode = params["mode"];
        await sessionManager.reloadHostMetadata(
          readSessionId(params),
          mode === "plan" || mode === "ask" || mode === "debug" ? mode : "agent",
        );
        return { ok: true };
      }
      case SESSION_RUN_SESSION_START: {
        const source = params["source"];
        if (source !== "startup" && source !== "resume" && source !== "open") {
          throw new Error("invalid source");
        }
        await sessionManager.runSessionStart(readSessionId(params), source);
        return { ok: true };
      }
      case SESSION_RUN_SESSION_END: {
        const reason = params["reason"];
        if (reason !== "abort" && reason !== "close" && reason !== "switch") {
          throw new Error("invalid reason");
        }
        await sessionManager.runSessionEnd(readSessionId(params), reason);
        return { ok: true };
      }
      case SESSION_SET_WEB_TOOL_EXPOSURE: {
        const exposure: { webFetchEnabled?: boolean } = {};
        const webFetchEnabled = params["webFetchEnabled"];
        if (webFetchEnabled !== undefined) {
          if (typeof webFetchEnabled !== "boolean") {
            throw new Error("invalid webFetchEnabled");
          }
          exposure.webFetchEnabled = webFetchEnabled;
        }
        sessionManager.setWebToolExposure(readSessionId(params), exposure);
        return { ok: true };
      }
      default:
        throw new Error(`unknown session method: ${method}`);
    }
  };

  const handleRpc = async (conn: WebSocketConnection, raw: string | Buffer): Promise<void> => {
    if (typeof raw !== "string") {
      conn.send(
        JSON.stringify(
          errorResponse(null, JSON_RPC_INVALID_REQUEST, "binary frames are not JSON-RPC"),
        ),
      );
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      conn.send(JSON.stringify(errorResponse(null, JSON_RPC_PARSE_ERROR, "parse error")));
      return;
    }
    if (!isJsonRpcRequest(parsed)) {
      conn.send(JSON.stringify(errorResponse(null, JSON_RPC_INVALID_REQUEST, "invalid request")));
      return;
    }
    try {
      switch (parsed.method) {
        case SERVER_HEALTH: {
          const result: ServerHealthResult = {
            ok: true,
            productBuildId: PRODUCT_BUILD_ID,
            instanceId,
            pid: process.pid,
            version,
            startedAt,
            uptimeMs: Math.round(process.uptime() * 1000),
            connections: connections.size,
          };
          conn.send(JSON.stringify(successResponse(parsed.id, result)));
          return;
        }
        case SERVER_INITIALIZE: {
          const params = (parsed.params ?? {}) as Record<string, unknown>;
          const existing = clientStates.get(conn);
          const state: ClientState = {
            ...(existing?.extensionHostClientId
              ? { extensionHostClientId: existing.extensionHostClientId }
              : {}),
            ...(existing?.attachedSessionIds
              ? { attachedSessionIds: existing.attachedSessionIds }
              : {}),
          };
          if (
            params["clientKind"] === "cli" ||
            params["clientKind"] === "desktop" ||
            params["clientKind"] === "web" ||
            params["clientKind"] === "acp"
          ) {
            state.clientKind = params["clientKind"];
          }
          if (typeof params["clientId"] === "string") {
            state.clientId = params["clientId"];
          }
          if (typeof params["workspaceRoot"] === "string") {
            state.workspaceRoot = params["workspaceRoot"];
          }
          clientStates.set(conn, state);
          const result: ServerInitializeResult = {
            protocolVersion: PROTOCOL_VERSION,
            instanceId,
            version,
            startedAt,
            dataDir,
          };
          conn.send(JSON.stringify(successResponse(parsed.id, result)));
          return;
        }
        case EXTENSION_HOST_ATTACH:
        case EXTENSION_HOST_DETACH:
        case EXTENSION_HOST_REPLY:
        case EXTENSION_HOST_EVENT: {
          const result = handleExtensionHostRpc(conn, parsed.method, parsed.params);
          conn.send(JSON.stringify(successResponse(parsed.id, result ?? null)));
          return;
        }
        default:
          if (parsed.method === SERVER_SET_LLM_CLIENT_VERSION) {
            const params = (parsed.params ?? {}) as Record<string, unknown>;
            if (typeof params["clientVersion"] === "string") {
              configureLlmClientVersion(params["clientVersion"]);
            }
            conn.send(JSON.stringify(successResponse(parsed.id, null)));
            return;
          }
          if (SESSION_METHODS.has(parsed.method)) {
            const result = await handleSessionRpc(conn, parsed.method, parsed.params);
            conn.send(JSON.stringify(successResponse(parsed.id, result ?? null)));
            return;
          }
          if (PROVIDER_METHODS.has(parsed.method)) {
            await sessionManager.ensureExtensionsReady();
            const result = await handleProviderRpc(parsed.method, parsed.params, {
              providerRuntime,
              onProvidersChanged: () => sessionManager.refreshExtensions(),
            });
            conn.send(JSON.stringify(successResponse(parsed.id, result ?? null)));
            return;
          }
          if (HOST_METHODS.has(parsed.method)) {
            const state = clientStates.get(conn);
            const clientId = state?.extensionHostClientId ?? resolveClientId(state);
            const result = await hostService.handle(parsed.method, parsed.params, { clientId });
            conn.send(JSON.stringify(successResponse(parsed.id, result ?? null)));
            return;
          }
          conn.send(
            JSON.stringify(
              errorResponse(
                parsed.id,
                JSON_RPC_METHOD_NOT_FOUND,
                `unknown method: ${parsed.method}`,
              ),
            ),
          );
      }
    } catch (err) {
      const domainError = domainErrorPayload(err);
      const providerError = serializeProviderHostError(err);
      const errorData =
        domainError || providerError
          ? {
              ...(domainError ? { domainError } : {}),
              ...(providerError ? { providerError } : {}),
            }
          : undefined;
      conn.send(
        JSON.stringify(
          errorResponse(
            parsed.id,
            JSON_RPC_INTERNAL_ERROR,
            err instanceof Error ? err.message : String(err),
            errorData,
          ),
        ),
      );
    }
  };

  const httpServer: HttpServer = createServer((_req, res) => {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  httpServer.on("upgrade", (req, rawSocket, head) => {
    void head;
    // WS upgrades always ride on a net.Socket (or TLSSocket); @types/node
    // widens the event signature to Duplex.
    const socket = rawSocket as Socket;
    if (!isWebSocketUpgrade(req)) {
      rejectUpgrade(socket, 400, "Bad Request");
      return;
    }
    void (async () => {
      const expected = await readCurrentToken(dataDir);
      const presented = extractPresentedToken(req.headers["authorization"], req.url);
      if (!expected || !tokenEquals(presented, expected)) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      const conn = acceptUpgrade(req, socket);
      if (!conn) {
        return;
      }
      cancelIdleExit();
      connections.add(conn);
      conn.send(
        JSON.stringify(
          notification(SERVER_CONNECTED, {
            protocolVersion: PROTOCOL_VERSION,
            instanceId,
            version,
          }),
        ),
      );
      conn.on("message", (data: string | Buffer) => {
        void handleRpc(conn, data);
      });
      conn.on("close", () => {
        connections.delete(conn);
        onClientGone(conn);
      });
      conn.on("error", () => {
        connections.delete(conn);
        onClientGone(conn);
      });
    })();
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(requestedPort, host, () => resolve());
  });

  const address = httpServer.address();
  if (typeof address !== "object" || address === null) {
    throw new Error("failed to resolve listening address");
  }
  const port = address.port;

  const record: ServerInstanceRecord = {
    instanceId,
    pid: process.pid,
    host,
    port,
    startedAt,
    version,
  };
  await registerInstance(dataDir, record);

  closeDaemon = async (): Promise<void> => {
    if (closed) {
      return;
    }
    closed = true;
    cancelIdleExit();
    await sessionManager.shutdown();
    await providerRuntime.dispose();
    await extensionRuntime.dispose();
    await startupExtensionsPromise;
    extensionHostBridge.dispose();
    for (const conn of connections) {
      conn.close(1001, "server shutting down");
    }
    connections.clear();
    clientStates.clear();
    sessionSubscribers.clear();
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
      httpServer.closeAllConnections();
    });
    await unregisterInstance(dataDir, instanceId);
  };

  log(
    `[spirit-server] listening on ws://${host}:${port} (instance ${instanceId}, pid ${process.pid})`,
  );

  return {
    instanceId,
    host,
    port,
    pid: process.pid,
    startedAt,
    url: `ws://${host}:${port}`,
    close: () => closeDaemon(),
  };
}

function serializeProviderHostError(err: unknown): Record<string, unknown> | undefined {
  if (err instanceof ProviderInstanceUnavailableError) {
    return {
      name: err.name,
      instanceId: err.instanceId,
      reason: err.reason,
      ...(err.detail !== undefined ? { detail: err.detail } : {}),
    };
  }
  if (err instanceof ProviderModelNotFoundError) {
    return {
      name: err.name,
      instanceId: err.instanceId,
      modelName: err.modelName,
    };
  }
  if (err instanceof ProviderCapabilityUnsupportedError) {
    return {
      name: err.name,
      instanceId: err.instanceId,
      capability: err.capability,
    };
  }
  if (err instanceof ProviderLoopbackUnavailableError) {
    return {
      name: err.name,
    };
  }
  if (isProviderContractError(err)) {
    return {
      name: "ProviderContractError",
      kind: err.kind,
      retryable: err.retryable,
      ...(err.detail !== undefined ? { detail: err.detail } : {}),
    };
  }
  return undefined;
}
