import type { StoredSessionOrigin } from "@spiritagent/api/stored-sessions";
import { normalizeEffortToken, type EffortToken } from "@spiritagent/provider";
import { isSessionId } from "@spiritagent/sessions";

import { createAcpMcpBinding } from "../acp-mcp.js";
import { normalizeHostUiPromptSection } from "../host-ui-prompt.js";
import {
  SESSION_ABORT,
  SESSION_ABORT_SHELL,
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
  SESSION_EXPORT_ARCHIVE,
  SESSION_READ_PRESENTATION,
  SESSION_READ_CONVERSATION,
  SESSION_READ_REPLAY,
  SESSION_EXPORT_STATE,
  SESSION_GENERATE_WORKTREE_NAMES,
  SESSION_GET_DESKTOP_TIMELINE,
  SESSION_LIST,
  SESSION_MCP,
  SESSION_MCP_APP_CALL_TOOL,
  SESSION_MCP_APP_READ_RESOURCE,
  SESSION_MCP_APP_UPDATE_MODEL_CONTEXT,
  SESSION_MOVE_TO_BACKGROUND,
  SESSION_SET_COMPOSER_PREDICTION_INTEREST,
  SESSION_POLL,
  SESSION_PUSH_DESKTOP_TIMELINE,
  SESSION_RELOAD_METADATA,
  SESSION_MODEL_OPTIONS,
  SESSION_SELECT_MODEL,
  SESSION_REPLACE_CONFIG,
  SESSION_REPLACE_FROM_ARCHIVE,
  SESSION_REPLY_PENDING_APPROVAL,
  SESSION_REPLY_PENDING_QUESTIONS,
  SESSION_REPLY_TRUST,
  SESSION_RESOLVE_EXTENSION_UI,
  SESSION_RUN_SESSION_END,
  SESSION_RUN_SESSION_START,
  SESSION_SET_APPROVAL_LEVEL,
  SESSION_SET_WEB_TOOL_EXPOSURE,
  SESSION_SET_WORKTREE_STARTING,
  SESSION_START_MANUAL_TOOL_COMMAND,
  SESSION_SUBAGENT_ARCHIVE,
  SESSION_SUBAGENT_AUX,
  SESSION_SUBMIT_USER_TURN,
  SESSION_TAKE_MANUAL_RESULT,
} from "../protocol/index.js";
import type { ServerSessionKind } from "../runtime-factory.js";
import type { SessionManager, TurnRewindTarget } from "../session-manager.js";
import type { WebSocketConnection } from "../ws/websocket-server.js";
import type { DaemonConnectionRegistry } from "./connection-registry.js";
import {
  parseActiveSkill,
  parseActiveSkills,
  parseApprovalDecision,
  parseArchiveAssistantAux,
  parseArchiveMessages,
  parseAskQuestionsResult,
  parseChatArchive,
  parsePendingWorkspaceFiles,
} from "./rpc-validators.js";

export const SESSION_METHODS = new Set([
  SESSION_CREATE,
  SESSION_ATTACH,
  SESSION_DETACH,
  SESSION_LIST,
  SESSION_CLOSE,
  SESSION_SUBMIT_USER_TURN,
  SESSION_ABORT,
  SESSION_ABORT_SHELL,
  SESSION_MOVE_TO_BACKGROUND,
  SESSION_SET_APPROVAL_LEVEL,
  SESSION_CONTINUE_COMPLETION,
  SESSION_COMPACT_HISTORY,
  SESSION_SET_COMPOSER_PREDICTION_INTEREST,
  SESSION_POLL,
  SESSION_REPLY_PENDING_APPROVAL,
  SESSION_REPLY_PENDING_QUESTIONS,
  SESSION_RESOLVE_EXTENSION_UI,
  SESSION_REPLY_TRUST,
  SESSION_REPLACE_FROM_ARCHIVE,
  SESSION_EXPORT_ARCHIVE,
  SESSION_READ_PRESENTATION,
  SESSION_READ_CONVERSATION,
  SESSION_READ_REPLAY,
  SESSION_EXPORT_STATE,
  SESSION_PUSH_DESKTOP_TIMELINE,
  SESSION_SET_WORKTREE_STARTING,
  SESSION_GENERATE_WORKTREE_NAMES,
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
  SESSION_MODEL_OPTIONS,
  SESSION_SELECT_MODEL,
  SESSION_REPLACE_CONFIG,
  SESSION_RELOAD_METADATA,
  SESSION_RUN_SESSION_START,
  SESSION_RUN_SESSION_END,
  SESSION_SET_WEB_TOOL_EXPOSURE,
]);

function readSessionId(params: Record<string, unknown>): string {
  const sessionId = params["sessionId"];
  if (typeof sessionId !== "string" || !sessionId.trim()) {
    throw new Error("missing sessionId");
  }
  return sessionId;
}

function readTurnRewindTarget(value: unknown): { rewind: TurnRewindTarget } | undefined {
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
}

function readSessionKind(params: Record<string, unknown>): ServerSessionKind | undefined {
  const kind = params["kind"] ?? params["sessionKind"];
  return kind === "default" ||
    kind === "side-chat" ||
    kind === "automation" ||
    kind === "subagent" ||
    kind === "dream-collector"
    ? kind
    : undefined;
}

function readSessionOrigin(params: Record<string, unknown>): StoredSessionOrigin | undefined {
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
}

export interface SessionRpcDeps {
  registry: DaemonConnectionRegistry;
  sessionManager: SessionManager;
}

export function createSessionRpcHandler(deps: SessionRpcDeps) {
  const { registry, sessionManager } = deps;

  return async (
    conn: WebSocketConnection,
    method: string,
    rawParams: unknown,
  ): Promise<unknown> => {
    const params = (rawParams ?? {}) as Record<string, unknown>;
    const clientState = registry.getClientState(conn);
    const clientId = registry.resolveClientId(clientState);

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
        const title = params["title"];
        const sessionKind = readSessionKind(params);
        const origin = readSessionOrigin(params);
        const workLocation = params["workLocation"];
        const worktreePath = params["worktreePath"];
        const worktreeBranch = params["worktreeBranch"];
        const dreamScopeRaw = params["dreamScope"];
        const dreamSourceSessionRaw = params["dreamSourceSession"];
        const hostUiPromptSection = normalizeHostUiPromptSection(params["hostUiPromptSection"]);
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
        return sessionManager.createSession({
          workspaceRoot,
          hostKind: clientState?.clientKind ?? "cli",
          ...(typeof requestedSessionId === "string"
            ? { sessionId: requestedSessionId.trim() }
            : {}),
          ...(params["requireExisting"] === true ? { requireExisting: true } : {}),
          ...(params["requireConfiguredModel"] === true ? { requireConfiguredModel: true } : {}),
          ...(params["deferCatalogRefresh"] === true ? { deferCatalogRefresh: true } : {}),
          ...(typeof title === "string" && title.trim() ? { title: title.trim() } : {}),
          ...(approvalLevel === "bypass-approval" || approvalLevel === "default"
            ? { approvalLevel }
            : {}),
          ...(typeof params["webFetchEnabled"] === "boolean"
            ? { webFetchEnabled: params["webFetchEnabled"] }
            : {}),
          ...(modelRef &&
          typeof modelRef === "object" &&
          typeof (modelRef as Record<string, unknown>)["providerId"] === "string" &&
          typeof (modelRef as Record<string, unknown>)["name"] === "string"
            ? {
                modelRef: {
                  providerId: (modelRef as Record<string, unknown>)["providerId"] as string,
                  name: (modelRef as Record<string, unknown>)["name"] as string,
                },
              }
            : {}),
          ...(effort !== undefined ? { effort } : {}),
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
          ...(basicInfoHost ? { basicInfoHost } : {}),
        });
      }
      case SESSION_ATTACH: {
        const result = sessionManager.attachSession(clientId, {
          sessionId: readSessionId(params),
        });
        registry.trackAttachment(conn, result.session.sessionId);
        return result;
      }
      case SESSION_DETACH: {
        const sessionId = readSessionId(params);
        const result = await sessionManager.detachSession(clientId, sessionId, {
          closeIfUnattached: params["closeIfUnattached"] === true,
        });
        registry.untrackAttachment(conn, sessionId);
        return result;
      }
      case SESSION_CLOSE: {
        const sessionId = readSessionId(params);
        await sessionManager.closeSession(sessionId);
        registry.untrackSessionForAll(sessionId);
        return { ok: true, closed: true };
      }
      case SESSION_LIST:
        return { sessions: sessionManager.listSessions() };
      case SESSION_SUBMIT_USER_TURN: {
        const text = params["text"];
        if (typeof text !== "string") {
          throw new Error("missing text");
        }
        const sessionId = readSessionId(params);
        let acpMcp;
        if (params["acpMcp"] !== undefined) {
          if (clientState?.clientKind !== "acp") throw new Error("ACP client required.");
          registry.requireAttachedToSession(clientState, sessionId);
          acpMcp = createAcpMcpBinding(
            params["acpMcp"],
            clientId,
            () =>
              registry.getClientState(conn) === clientState &&
              clientState.attachedSessionIds?.has(sessionId) === true,
          );
        }
        return sessionManager.submitUserTurn(sessionId, {
          text,
          ...(acpMcp ? { acpMcp } : {}),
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
          ...(params["explicitWorkspaceFiles"] !== undefined
            ? {
                explicitWorkspaceFiles: parsePendingWorkspaceFiles(
                  params["explicitWorkspaceFiles"],
                ),
              }
            : {}),
          ...(params["activeSkills"] !== undefined
            ? { activeSkills: parseActiveSkills(params["activeSkills"]) }
            : {}),
          ...readTurnRewindTarget(params["rewind"]),
        });
      }
      case SESSION_ABORT: {
        const rawClientTurnId = params["clientTurnId"];
        let clientTurnId: string | undefined;
        if (rawClientTurnId !== undefined) {
          if (typeof rawClientTurnId !== "string" || !rawClientTurnId.trim()) {
            throw new Error("invalid clientTurnId");
          }
          clientTurnId = rawClientTurnId.trim();
        }
        return sessionManager.abort(
          readSessionId(params),
          clientTurnId ? { clientTurnId } : undefined,
        );
      }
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
        registry.requireAttachedToSession(clientState, sessionId);
        const requestId = params["requestId"];
        if (typeof requestId !== "string" || !requestId) throw new Error("missing requestId");
        await sessionManager.replyPendingApproval(
          sessionId,
          parseApprovalDecision(params["decision"]),
          requestId,
        );
        return { ok: true };
      }
      case SESSION_REPLY_PENDING_QUESTIONS: {
        const sessionId = readSessionId(params);
        registry.requireAttachedToSession(clientState, sessionId);
        const requestId = params["requestId"];
        if (typeof requestId !== "string" || !requestId) throw new Error("missing requestId");
        await sessionManager.replyPendingQuestions(
          sessionId,
          parseAskQuestionsResult(params["result"]),
          requestId,
        );
        return { ok: true };
      }
      case SESSION_RESOLVE_EXTENSION_UI: {
        const sessionId = readSessionId(params);
        registry.requireAttachedToSession(clientState, sessionId);
        const requestId = params["requestId"];
        if (typeof requestId !== "string" || !requestId) {
          throw new Error("missing requestId");
        }
        sessionManager.resolveExtensionUi(sessionId, requestId, params["result"]);
        return { ok: true };
      }
      case SESSION_CONTINUE_COMPLETION:
        await sessionManager.continueAssistantCompletion(readSessionId(params));
        return { accepted: true };
      case SESSION_COMPACT_HISTORY:
        await sessionManager.compactHistory(readSessionId(params));
        return { accepted: true };
      case SESSION_SET_WORKTREE_STARTING: {
        const sessionId = readSessionId(params);
        registry.requireAttachedToSession(clientState, sessionId);
        if (typeof params["active"] !== "boolean") throw new Error("Expected boolean active");
        sessionManager.setWorktreeStarting(sessionId, params["active"]);
        return { ok: true };
      }
      case SESSION_GENERATE_WORKTREE_NAMES: {
        const sessionId = readSessionId(params);
        registry.requireAttachedToSession(clientState, sessionId);
        const { task, baseBranch, repoRoot } = params;
        if (
          typeof task !== "string" ||
          typeof baseBranch !== "string" ||
          !baseBranch.trim() ||
          typeof repoRoot !== "string" ||
          !repoRoot.trim()
        )
          throw new Error("Expected a task, base branch and repository root.");
        return sessionManager.generateWorktreeNames(sessionId, { task, baseBranch, repoRoot });
      }
      case SESSION_SET_COMPOSER_PREDICTION_INTEREST: {
        const sessionId = readSessionId(params);
        registry.requireAttachedToSession(clientState, sessionId);
        if (typeof params["active"] !== "boolean") throw new Error("Expected boolean active");
        sessionManager.setComposerPredictionInterest(sessionId, clientId, params["active"]);
        return { ok: true };
      }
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
        registry.requireAttachedToSession(clientState, sessionId);
        sessionManager.replyWorkspaceCapabilityTrust(requestId, decision);
        return { ok: true };
      }
      case SESSION_REPLACE_FROM_ARCHIVE:
        await sessionManager.replaceFromArchive(
          readSessionId(params),
          parseChatArchive(params["archive"]),
        );
        return { ok: true };
      case SESSION_READ_REPLAY:
        return sessionManager.readReplay(readSessionId(params));
      case SESSION_READ_PRESENTATION:
        return sessionManager.readPresentation(readSessionId(params), params["revision"]);
      case SESSION_READ_CONVERSATION:
        return sessionManager.readConversation(readSessionId(params), params["sinceRevision"]);
      case SESSION_EXPORT_ARCHIVE:
        return sessionManager.exportArchive(
          readSessionId(params),
          parseArchiveMessages(params["messages"]),
          parseArchiveAssistantAux(params["assistantAux"]),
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
        sessionManager.activateSkill(readSessionId(params), parseActiveSkill(params["skill"]));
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
          parseApprovalDecision(params["decision"]),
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
      case SESSION_MODEL_OPTIONS:
      case SESSION_SELECT_MODEL: {
        const sessionId = readSessionId(params);
        registry.requireAttachedToSession(clientState, sessionId);
        if (method === SESSION_SELECT_MODEL) {
          const model = params["model"];
          const mode = params["mode"];
          const effort = normalizeEffortToken(params["effort"]);
          if (typeof model !== "string" || !model.trim()) throw new Error("Invalid model ID.");
          if (params["effort"] !== undefined && !effort) throw new Error("Invalid effort.");
          if (mode !== undefined && mode !== null && (typeof mode !== "string" || !mode.trim()))
            throw new Error("Invalid model mode.");
          await sessionManager.selectModel(sessionId, {
            model,
            ...(effort ? { effort } : {}),
            ...(mode !== undefined ? { mode } : {}),
          });
        }
        return sessionManager.modelOptions(sessionId);
      }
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
          params["preserveThreadModel"] === true,
        );
        return { ok: true };
      }
      case SESSION_RELOAD_METADATA: {
        await sessionManager.reloadHostMetadata(readSessionId(params));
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
}
