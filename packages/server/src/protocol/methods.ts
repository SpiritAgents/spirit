/**
 * Spirit Server protocol surface (Phase 1: server lifecycle).
 *
 * Method names are camelCase JSON-RPC methods. Server→client streaming
 * arrives as notifications, never as RPC responses.
 */

import type {
  DesktopTimelinePush,
  StoredSessionKind,
  StoredSessionOrigin,
} from "@spiritagent/api/stored-sessions";

export const PROTOCOL_VERSION = 1;

/** RPC: client handshake after WS connect. */
export const SERVER_INITIALIZE = "server.initialize";
/** RPC: liveness + build info. */
export const SERVER_HEALTH = "server.health";
/** Notification: first frame the server sends after a successful upgrade. */
export const SERVER_CONNECTED = "server.connected";

/** RPC: open a session: returns the live one, restores a stored one, or creates it. */
export const SESSION_CREATE = "session.create";
/** RPC: join a live session by ID (refcount + snapshot). */
export const SESSION_ATTACH = "session.attach";
/** RPC: release a session attachment; destroys when refcount hits zero. */
export const SESSION_DETACH = "session.detach";
/** RPC: list live sessions. */
export const SESSION_LIST = "session.list";
/** RPC: release this client's attachment (alias of detach); destroys at refcount zero. */
export const SESSION_CLOSE = "session.close";
/** RPC: submit a user turn; streaming arrives via `runtime.event`. */
export const SESSION_SUBMIT_USER_TURN = "session.submitUserTurn";
/** RPC: approve the recorded plan, switch to Agent mode, and submit the shared implementation prompt. */
export const SESSION_START_IMPLEMENTING = "session.startImplementing";
/** RPC: abort the current turn. */
export const SESSION_ABORT = "session.abort";
/** RPC: abort a running daemon shell by tool call id. */
export const SESSION_ABORT_SHELL = "session.abortShell";
export const SESSION_MOVE_TO_BACKGROUND = "session.moveToBackground";
/** RPC: set approval level (default | bypass-approval). */
export const SESSION_SET_APPROVAL_LEVEL = "session.setApprovalLevel";
/** RPC: answer a pending tool approval. */
export const SESSION_REPLY_PENDING_APPROVAL = "session.replyPendingApproval";
/** RPC: answer pending questions. */
export const SESSION_REPLY_PENDING_QUESTIONS = "session.replyPendingQuestions";
/** RPC: resolve a spirit/ui/open Dialog without yielding the turn. */
export const SESSION_RESOLVE_EXTENSION_UI = "session.resolveExtensionUi";
/** RPC: switch agent mode (agent | plan | ask | debug). */
export const SESSION_SET_MODE = "session.setMode";
/** RPC: toggle loop mode. */
export const SESSION_SET_LOOP_ENABLED = "session.setLoopEnabled";
/** RPC: clear history and abort any work in flight. */
export const SESSION_RESET = "session.reset";
/** RPC: set a display title (live sessions only). */
export const SESSION_RENAME = "session.rename";
/** RPC: continue assistant completion from history tail. */
export const SESSION_CONTINUE_COMPLETION = "session.continueAssistantCompletion";
/** RPC: run manual history compaction. */
export const SESSION_COMPACT_HISTORY = "session.compactHistory";
/** RPC: pull the current session projection (watchdog / headless). */
export const SESSION_POLL = "session.poll";
/** RPC: answer a workspace capability trust prompt (first reply wins). */
export const SESSION_REPLY_TRUST = "session.replyWorkspaceCapabilityTrust";
/** RPC: restore a session from a chat archive. */
export const SESSION_REPLACE_FROM_ARCHIVE = "session.replaceFromArchive";
/** RPC: export the session as a chat archive. */
export const SESSION_EXPORT_ARCHIVE = "session.exportArchive";
/** RPC: push the authoritative desktop timeline snapshot for a session. */
export const SESSION_PUSH_DESKTOP_TIMELINE = "session.pushDesktopTimeline";
/** RPC: pull the current desktop timeline snapshot for a session. */
export const SESSION_GET_DESKTOP_TIMELINE = "session.getDesktopTimeline";
/** RPC: export api messages + request trace + system prompts. */
export const SESSION_EXPORT_STATE = "session.exportState";
/** RPC: activate a skill for the next turn (slash). */
export const SESSION_ACTIVATE_SKILL = "session.activateSkill";
/** RPC: queue an image for the next turn. */
export const SESSION_ADD_PENDING_IMAGE = "session.addPendingImage";
export const SESSION_CLEAR_PENDING_IMAGES = "session.clearPendingImages";
/** RPC: attach an MCP resource to the next turn. */
export const SESSION_ATTACH_MCP_RESOURCE = "session.attachMcpResource";
export const SESSION_CLEAR_PENDING_MCP_RESOURCES = "session.clearPendingMcpResources";
/** RPC: apply an MCP prompt as a turn. */
export const SESSION_APPLY_MCP_PROMPT = "session.applyMcpPrompt";
/** RPC: MCP management/read pass-through (`action` selects the operation). */
export const SESSION_MCP = "session.mcp";
/** RPC: read a `ui://` MCP App HTML resource through the session's pooled MCP service. */
export const SESSION_MCP_APP_READ_RESOURCE = "session.mcpAppReadResource";
/** RPC: execute a server-scoped tool call requested by a mounted MCP App. */
export const SESSION_MCP_APP_CALL_TOOL = "session.mcpAppCallTool";
/** RPC: update pending `<mcp_app_context>` for the session's next user turn. */
export const SESSION_MCP_APP_UPDATE_MODEL_CONTEXT = "session.mcpAppUpdateModelContext";
/** RPC: manual tool command (`!command` / MCP tool run). */
export const SESSION_START_MANUAL_TOOL_COMMAND = "session.startManualToolCommand";
export const SESSION_CONTINUE_MANUAL_APPROVAL = "session.continuePendingManualToolApproval";
export const SESSION_TAKE_MANUAL_RESULT = "session.takeCompletedManualToolCommandResult";
/** RPC: subagent archive / aux state accessors. */
export const SESSION_SUBAGENT_ARCHIVE = "session.subagentSessionArchive";
export const SESSION_SUBAGENT_AUX = "session.subagentPendingAuxState";
/** RPC: re-resolve transport from config.json, preserving history. */
export const SESSION_REPLACE_CONFIG = "session.replaceConfig";
/** RPC: re-run rules/skills/plan discovery. */
export const SESSION_RELOAD_METADATA = "session.reloadHostMetadata";
/** RPC: run the sessionStart hook (startup | resume | open). */
export const SESSION_RUN_SESSION_START = "session.runSessionStart";
/** RPC: run the sessionEnd hook (abort | close | switch). */
export const SESSION_RUN_SESSION_END = "session.runSessionEnd";
/** RPC: web tool exposure toggles applied live to future turns. */
export const SESSION_SET_WEB_TOOL_EXPOSURE = "session.setWebToolExposure";

/**
 * Reverse Host RPC capabilities an attached UI client can provide to Daemon-hosted extensions.
 * Daemon routes strictly by declared capabilities, never by client kind.
 */
export const EXTENSION_HOST_CAPABILITIES = [
  "ui",
  "tabs",
  "showMessageBox",
  "openExternal",
  "automationTriggers",
  "webViews",
] as const;

export type ExtensionHostCapability = (typeof EXTENSION_HOST_CAPABILITIES)[number];

/** RPC: client -> daemon: register capabilities this connection serves for extensions. */
export const EXTENSION_HOST_ATTACH = "extensionHost.attach";
/** RPC: client -> daemon: unregister this connection as an extension host. */
export const EXTENSION_HOST_DETACH = "extensionHost.detach";
/** RPC: client -> daemon: reply to a daemon-initiated `extensionHost.call`. */
export const EXTENSION_HOST_REPLY = "extensionHost.reply";
/** Notification: daemon -> client: invoke a host capability API on an attached client. */
export const EXTENSION_HOST_CALL = "extensionHost.call";
/**
 * Bidirectional extension-host event channel:
 * - client -> daemon RPC: view.result, webViews.change, webViews.debugger.{event,detach,downloads}
 * - daemon -> client notification: view.update, view.close, webViews.unsubscribe
 */
export const EXTENSION_HOST_EVENT = "extensionHost.event";

export interface ExtensionHostAttachParams {
  clientId?: string;
  capabilities: ExtensionHostCapability[];
}

export interface ExtensionHostCallParams {
  callId: string;
  extensionId: string;
  capability: ExtensionHostCapability;
  method: string;
  params?: unknown;
  windowId?: string;
}

export interface ExtensionHostReplyParams {
  callId: string;
  ok: boolean;
  result?: unknown;
  error?: {
    message: string;
    code?: string;
    domainError?: import("@spiritagent/api/errors").DomainErrorPayload;
  };
}

/** RPC: offline permission rule check for a shell command or read_file path. */
export const HOST_CHECK_PERMISSION = "host.checkPermission";

/** RPC: process-global LLM client version (matches the legacy bridge semantics). */
export const SERVER_SET_LLM_CLIENT_VERSION = "server.setLlmClientVersion";

/** RPC: list static provider contributions from installed extensions (0 activation). */
export const PROVIDER_LIST_CATALOG = "provider.listCatalog";
/** RPC: inspect configured provider instances statically (0 activation). */
export const PROVIDER_LIST_INSTANCES = "provider.listInstances";
/** RPC: connect or reconnect a provider instance. */
export const PROVIDER_CONNECT = "provider.connect";
/** RPC: update an existing provider instance's config, credentials, or models. */
export const PROVIDER_UPDATE_INSTANCE = "provider.updateInstance";
/** RPC: disconnect a provider instance and wipe its credentials + model archive. */
export const PROVIDER_DISCONNECT = "provider.disconnect";
/** RPC: test connectivity for a configured provider instance. */
export const PROVIDER_TEST_CONNECTION = "provider.testConnection";
/** RPC: list configured and catalog models for a provider instance. */
export const PROVIDER_MODELS_LIST = "provider.models.list";
/** RPC: refresh a provider instance's model profile archive without writing config.json. */
export const PROVIDER_MODELS_REFRESH = "provider.models.refresh";
/** RPC: add models to a provider instance. */
export const PROVIDER_MODELS_ADD = "provider.models.add";
/** RPC: remove a model from a provider instance (preserving 0-model instances). */
export const PROVIDER_MODELS_REMOVE = "provider.models.remove";
/** RPC: update one model's knobs or profile override on a provider instance. */
export const PROVIDER_MODELS_UPDATE = "provider.models.update";
/** RPC: inspect optional provider-supplied metadata for a model ID (manual model hints). */
export const PROVIDER_MODELS_DESCRIBE = "provider.models.describe";
/** RPC: start a headless provider authorization session. */
export const PROVIDER_AUTH_BEGIN = "provider.auth.begin";
/** RPC: advance or inspect an active provider authorization session. */
export const PROVIDER_AUTH_POLL = "provider.auth.poll";
/** RPC: cancel an active provider authorization session. */
export const PROVIDER_AUTH_CANCEL = "provider.auth.cancel";
/** RPC: generate image(s) through a configured provider instance. */
export const PROVIDER_MEDIA_GENERATE_IMAGE = "provider.media.generateImage";
/** RPC: generate video(s) through a configured provider instance. */
export const PROVIDER_MEDIA_GENERATE_VIDEO = "provider.media.generateVideo";
/** RPC: run code completion via Daemon provider host. */
export const PROVIDER_CODE_COMPLETION_REQUEST = "provider.codeCompletion.request";
/** RPC: abort an in-flight code completion request on the Daemon provider host. */
export const PROVIDER_CODE_COMPLETION_ABORT = "provider.codeCompletion.abort";
/** RPC: generate git worktree and branch names via Daemon provider host. */
export const PROVIDER_WORKTREE_GENERATE_NAMES = "provider.worktree.generateNames";

/** Notification: one agent-core RuntimeEvent for a session. */
export const RUNTIME_EVENT = "runtime.event";
/** Notification: a submitted turn reached a terminal state. */
export const SESSION_TURN_FINISHED = "session.turnFinished";
/** Notification: a user turn started (clients create a shared timeline boundary). */
export const SESSION_USER_TURN_SUBMITTED = "session.userTurnSubmitted";
/** Notification: drained child-session runtime events and pending aux state. */
export const SESSION_SUBAGENT_EVENTS = "session.subagentEvents";
/** Notification: throttled session projection at interaction boundaries. */
export const SESSION_SNAPSHOT = "session.snapshot";
/** Notification: a client pushed a new desktop timeline snapshot for the session. */
export const SESSION_DESKTOP_TIMELINE_UPDATED = "session.desktopTimelineUpdated";
/** Notification: hooks ask for workspace capability trust. */
export const WORKSPACE_TRUST_REQUESTED = "workspace.trustRequested";
/** Notification: extension MCP asked to open an owned Desktop view. Not a RuntimeEvent. */
export const SESSION_EXTENSION_UI_REQUESTED = "session.extensionUiRequested";
/** Notification: a tool wrote/changed a file (rewind bookkeeping). */
export const SESSION_FILE_CHANGED = "session.fileChanged";
/** Notification: LLM-generated display title for the first user turn. */
export const SESSION_TITLE_UPDATED = "session.titleUpdated";

export type ClientKind = "cli" | "desktop" | "web" | "acp";

export interface ServerInitializeParams {
  clientKind: ClientKind;
  /** Opaque client identifier (e.g. pid + random suffix), for diagnostics. */
  clientId?: string;
  /** Workspace the client intends to work in; used for registry matching. */
  workspaceRoot?: string;
}

export interface ServerInitializeResult {
  protocolVersion: number;
  instanceId: string;
  version: string;
  startedAt: string;
  dataDir: string;
}

export interface ServerHealthResult {
  ok: true;
  productBuildId: string;
  instanceId: string;
  pid: number;
  version: string;
  startedAt: string;
  uptimeMs: number;
  connections: number;
}

export interface ServerConnectedParams {
  protocolVersion: number;
  instanceId: string;
  version: string;
}

export type SessionApprovalLevel = "default" | "bypass-approval";

/** Host identity for `<basic_info>` (distinct from extension ClientKind mapping). */
export type SessionBasicInfoHostKind = "Desktop" | "CLI" | "Web" | "ACP Server";

export interface SessionBasicInfoHost {
  kind: SessionBasicInfoHostKind;
  /** Browser page URL when kind is Web. */
  url?: string;
}

export interface SessionCreateParams {
  workspaceRoot: string;
  sessionId?: string;
  /** Restore only an existing live or stored session; reject missing or workspace-mismatched sessions. */
  requireExisting?: boolean;
  /** Reject session creation if no configured active model with resolvable credentials is available. */
  requireConfiguredModel?: boolean;
  title?: string;
  approvalLevel?: SessionApprovalLevel;
  modelRef?: { providerId: string; name: string };
  agentMode?: "agent" | "plan" | "ask" | "debug";
  /** Stored on the session when it is created; an existing session keeps its kind. */
  kind?: StoredSessionKind;
  /** Same as `kind`. */
  sessionKind?: StoredSessionKind;
  /** Where the session came from; stored when the session is created. */
  origin?: Pick<StoredSessionOrigin, "automationId" | "automationRunId" | "sourceSessionId">;
  subagentOrigin?: import("@spiritagent/agent-core").SubagentSessionOrigin;
  workLocation?: import("@spiritagent/api/work-location").WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  dreamScope?: { workspaceRoot: string; gitBranch: string };
  dreamSourceSession?: { sessionId: string; displayName?: string; savedAtUnixMs?: number };
  /**
   * Optional host UI Markdown / rendering hints (e.g. Desktop Mermaid).
   * Plain English; appended to the tool-agent system message. CLI / ACP omit this.
   */
  hostUiPromptSection?: string;
  /**
   * Host-contributed, tool-targeted description hints (e.g. Desktop Mermaid
   * rendering on create_plan content). agent-core merges them into the matching
   * tool / parameter descriptions; CLI / ACP omit this.
   */
  hostToolDescriptionHints?: Array<{ toolName: string; parameterName?: string; text: string }>;
  /** Optional override for `<basic_info>` Current host (e.g. Desktop Web + page URL). */
  basicInfoHost?: SessionBasicInfoHost;
}

export interface SessionAttachParams {
  sessionId: string;
}

export interface SessionAttachResult {
  session: SessionInfo;
  snapshot: unknown;
}

export interface SessionDetachResult {
  /** True when the last attachment was released and the session was destroyed. */
  closed: boolean;
}

export interface SessionInfo {
  sessionId: string;
  workspaceRoot: string;
  hostKind: ClientKind;
  createdAt: string;
  isBusy: boolean;
  approvalLevel: SessionApprovalLevel;
  agentMode: "agent" | "plan" | "ask" | "debug";
  providerId?: string;
  model: string;
  sessionKind: StoredSessionKind;
  subagentOrigin?: import("@spiritagent/agent-core").SubagentSessionOrigin;
  workLocation?: import("@spiritagent/api/work-location").WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  attachmentCount: number;
  restoredFromDisk?: boolean;
}

export interface SessionSubmitUserTurnParams {
  sessionId: string;
  text: string;
  clientTurnId?: string;
  /**
   * The user message this turn belongs to. When present, the daemon records a rewind
   * checkpoint of the session as it is right before the turn starts.
   */
  rewind?: { messageId: number; messageIndex: number; timelineTurns: number };
  explicitImages?: string[];
  explicitWorkspaceFiles?: unknown[];
  activeSkills?: unknown[];
}

export interface SessionStartImplementingParams {
  sessionId: string;
  clientTurnId?: string;
  /** The user message of the implementation turn; see `SessionSubmitUserTurnParams.rewind`. */
  rewind?: { messageId: number; messageIndex: number; timelineTurns: number };
}

export interface RuntimeEventNotificationParams {
  sessionId: string;
  event: unknown;
}

export type TurnStopReason = "completed" | "failed" | "cancelled";

export interface SessionTurnFinishedParams {
  sessionId: string;
  stopReason: TurnStopReason;
  clientTurnId?: string;
  result?:
    | { kind: "completed"; assistantText: string; toolExecutions: unknown[] }
    | {
        kind: "failed";
        error: string;
        providerError?: import("@spiritagent/provider").ProviderErrorDetail;
        toolExecutions: unknown[];
      };
}

export interface SessionUserTurnSubmittedParams {
  sessionId: string;
  text: string;
  clientTurnId?: string;
  explicitWorkspaceFiles?: unknown[];
}

export type SessionPushDesktopTimelineParams = DesktopTimelinePush;

export interface SessionPushDesktopTimelineResult {
  ok: true;
  revision: number;
}

export interface SessionGetDesktopTimelineResult {
  revision: number;
  timeline: unknown[];
}

export interface SessionDesktopTimelineUpdatedParams {
  sessionId: string;
  revision: number;
}

export interface SessionTitleUpdatedParams {
  sessionId: string;
  title: string;
}
