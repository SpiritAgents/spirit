/** The server streams events to clients as JSON-RPC notifications. */

import type { StoredSessionKind } from "@spiritagent/api/stored-sessions";
import type {
  SessionAbortOutcome,
  SessionAbortRequest,
  SessionAbortResponse,
} from "@spiritagent/api/types";

export { parseAcpMcpServers, type AcpMcpServer } from "./acp-mcp.js";
export type { SessionAbortOutcome, SessionAbortRequest, SessionAbortResponse };

export const PROTOCOL_VERSION = 1;

/** RPC: client handshake after WS connect. */
export const SERVER_INITIALIZE = "server.initialize";
/** RPC: liveness + build info. */
export const SERVER_HEALTH = "server.health";
/** Notification: first frame the server sends after a successful upgrade. */
export const SERVER_CONNECTED = "server.connected";

/** RPC: open a session: returns the live one, restores a stored one, or creates it. */
export const SESSION_CREATE = "session.create";
/** Attach to a live session and receive its current snapshot. */
export const SESSION_ATTACH = "session.attach";
/** Release this attachment. With closeIfUnattached the last client can also close the session. */
export const SESSION_DETACH = "session.detach";
/** RPC: list live sessions. */
export const SESSION_LIST = "session.list";
/** Notification: a daemon-owned background session entered or left a turn. */
export const SESSION_BACKGROUND_CHANGED = "session.backgroundChanged";
/** Close the live session for every attached client. */
export const SESSION_CLOSE = "session.close";
/** RPC: submit a user turn; streaming arrives via `runtime.event`. */
export const SESSION_SUBMIT_USER_TURN = "session.submitUserTurn";
/** RPC: abort the current turn, or cancel a specific queued/active turn by clientTurnId. */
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
/** RPC: continue assistant completion from history tail. */
export const SESSION_CONTINUE_COMPLETION = "session.continueAssistantCompletion";
/** RPC: run manual history compaction. */
export const SESSION_COMPACT_HISTORY = "session.compactHistory";
/** RPC: keep the daemon active while the attached client prepares a worktree for its first turn. */
export const SESSION_SET_WORKTREE_STARTING = "session.setWorktreeStarting";
/** RPC: name a new worktree on a read-only fork of the attached session. */
export const SESSION_GENERATE_WORKTREE_NAMES = "session.generateWorktreeNames";
export const SESSION_SET_COMPOSER_PREDICTION_INTEREST = "session.setComposerPredictionInterest";
export const SESSION_COMPOSER_PREDICTION = "session.composerPrediction";
/** RPC: pull the current session projection (watchdog / headless). */
export const SESSION_POLL = "session.poll";
/** RPC: answer a workspace capability trust prompt (first reply wins). */
export const SESSION_REPLY_TRUST = "session.replyWorkspaceCapabilityTrust";
/** RPC: restore a session from a chat archive. */
export const SESSION_REPLACE_FROM_ARCHIVE = "session.replaceFromArchive";
/** Read only the data required to restore a client view. */
export const SESSION_READ_PRESENTATION = "session.readPresentation";
export const SESSION_READ_CONVERSATION = "session.readConversation";
export const SESSION_READ_REPLAY = "session.readReplay";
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
/** Read the conversation models and per-thread options without exposing provider config. */
export const SESSION_MODEL_OPTIONS = "session.modelOptions";
/** Validate and bind a model or its options to one idle, attached thread. */
export const SESSION_SELECT_MODEL = "session.selectModel";

export interface SessionModelOptions {
  models: Array<{ id: string; name: string; provider: string }>;
  currentModel?: string;
  effort?: { values: readonly import("@spiritagent/provider").EffortToken[]; current?: string };
  mode?: { values: readonly string[]; current?: string };
}

export interface SessionModelSelection {
  model: string;
  effort?: import("@spiritagent/provider").EffortToken;
  /** null clears the per-thread override. */
  mode?: string | null;
}

/** RPC: re-resolve transport from config.json, preserving history. */
export const SESSION_REPLACE_CONFIG = "session.replaceConfig";
/** RPC: re-run rules/skills discovery. */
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
  "notifications",
  "openExternal",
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

/** RPC: set the process-global LLM client version string. */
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
/** RPC: list effective models (catalog + manual + preferences) for a provider instance. */
export const PROVIDER_MODELS_LIST = "provider.models.list";
/** RPC: refresh a provider instance's model profile archive without writing config.json. */
export const PROVIDER_MODELS_REFRESH = "provider.models.refresh";
/** RPC: add explicit manual models to a manual-capable provider instance. */
export const PROVIDER_MANUAL_MODELS_ADD = "provider.manualModels.add";
/** RPC: remove an explicit manual model from a provider instance (catalog models cannot be removed). */
export const PROVIDER_MANUAL_MODELS_REMOVE = "provider.manualModels.remove";
/** RPC: patch sparse per-model preferences under `providers[].modelPreferences`. */
export const PROVIDER_MODELS_UPDATE_PREFERENCES = "provider.models.updatePreferences";
/** RPC: inspect optional provider-supplied metadata for a model ID (manual model hints). */
export const PROVIDER_MODELS_DESCRIBE = "provider.models.describe";
/** Notification: provider config, credentials, or catalog models changed on the Daemon. */
export const PROVIDER_CHANGED = "provider.changed";
/** RPC: start a headless provider authorization session. */
export const PROVIDER_AUTH_BEGIN = "provider.auth.begin";
/** RPC: advance or inspect an active provider authorization session. */
export const PROVIDER_AUTH_POLL = "provider.auth.poll";
/** RPC: cancel an active provider authorization session. */
export const PROVIDER_AUTH_CANCEL = "provider.auth.cancel";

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
/** Notify attached clients of a workspace capability trust request. */
export const WORKSPACE_TRUST_REQUESTED = "workspace.trustRequested";
/** Notification: extension MCP asked to open an owned Desktop view. Not a RuntimeEvent. */
export const SESSION_EXTENSION_UI_REQUESTED = "session.extensionUiRequested";
/** Notification: a tool wrote/changed a file (rewind bookkeeping). */
export const SESSION_FILE_CHANGED = "session.fileChanged";
/** Notification: the session's display title changed. */
export const SESSION_TITLE_UPDATED = "session.titleUpdated";
/** Notification: a non-subagent session moved to another workspace (or no-workspace). */
export const SESSION_WORKSPACE_CHANGED = "session.workspaceChanged";

export interface SessionWorkspaceChangedParams {
  sessionId: string;
  sessionKind: StoredSessionKind;
  previousWorkspaceRoot: string;
  workspaceRoot: string;
  workspaceBinding: "project" | "none";
  workLocation: "local";
  gitBranch?: string;
  updatedAtUnixMs: number;
}

/** RPC: list authoritative existing workspaces (recent + stored sessions, existing on disk). */
export const WORKSPACES_LIST = "workspaces.list";
/** RPC: remember a workspace root in config.recentWorkspaces and return the updated catalog. */
export const WORKSPACES_REMEMBER = "workspaces.remember";
/** RPC: forget a workspace root from config.recentWorkspaces and return the updated catalog. */
export const WORKSPACES_FORGET = "workspaces.forget";
/** Notification: the authoritative Daemon workspace catalog changed. */
export const WORKSPACES_CHANGED = "workspaces.changed";

export type ClientKind = "cli" | "desktop" | "web" | "acp";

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
  /** Threads with a turn, queued prompt, worktree startup or background task in progress. */
  activeThreads: number;
}

export type SessionApprovalLevel = "default" | "bypass-approval";

export interface SessionAttachResult {
  session: SessionInfo;
  snapshot: unknown;
}

export interface SessionInfo {
  sessionId: string;
  workspaceRoot: string;
  hostKind: ClientKind;
  createdAt: string;
  isBusy: boolean;
  approvalLevel: SessionApprovalLevel;
  providerId?: string;
  model: string;
  queuedTurns?: number;
  sessionKind: StoredSessionKind;
  subagentOrigin?: import("@spiritagent/agent-core").SubagentSessionOrigin;
  workLocation?: import("@spiritagent/api/work-location").WorkLocationKind;
  worktreePath?: string;
  worktreeBranch?: string;
  attachmentCount: number;
  restoredFromDisk?: boolean;
}

export type TurnStopReason = "completed" | "failed" | "cancelled";

export interface SessionTurnFinishedParams {
  sessionId: string;
  stopReason: TurnStopReason;
  clientTurnId?: string;
  /** True when a queued turn was cancelled before starting while another turn remained active. */
  queued?: boolean;
  result?:
    | { kind: "completed"; assistantText: string; toolExecutions: unknown[] }
    | {
        kind: "failed";
        error: string;
        providerError?: import("@spiritagent/provider").ProviderErrorDetail;
        toolExecutions: unknown[];
      };
}
