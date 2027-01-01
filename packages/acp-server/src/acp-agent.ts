import type * as acp from "@agentclientprotocol/sdk";
import { product } from "@spiritagent/product";
import type * as schema from "@agentclientprotocol/sdk";
import { RequestError } from "@agentclientprotocol/sdk";
import type { JsonValue, ToolAgentActiveSkill, RuntimeEvent } from "@spiritagent/agent-core";
import { bodyAfterUserMessageMeta, llmMessageTextContent } from "@spiritagent/agent-core";
import type { AuthState } from "./auth/auth-state.js";
import { buildAuthMethods } from "./auth/build-auth-methods.js";
import { TERMINAL_AUTH_METHOD_ID } from "./auth/constants.js";
import { hasResolvableCredentialsAsync } from "./auth/session-auth.js";
import { ClientMcp } from "./client-mcp.js";
import { AcpDaemonConnection } from "./daemon-client.js";
import {
  mapRuntimeEventToUpdate,
  createEventMapperState,
  forgetToolCall,
  type EventMapperState,
} from "./event-mapper.js";
import {
  handleApprovalRequest,
  handleQuestionsRequest,
  handleWorkspaceTrustRequest,
  type WorkspaceTrustRequestPayload,
} from "./permission-bridge.js";
import { buildAvailableCommands, parseSlashCommand } from "./skill-bridge.js";
import { extractPromptImages } from "./prompt-images.js";
import {
  SESSION_MODEL_OPTIONS,
  SESSION_SELECT_MODEL,
  type SessionModelOptions,
} from "@spiritagent/server";
import { configOptions, modelSelection } from "./session-config.js";
import { SessionManager } from "./session-manager.js";
import { mapSessionSetupError } from "./transport/map-setup-error.js";
import type { AcpServerConfig } from "./types.js";
import { SessionUpdateCoalescer } from "./update-coalescer.js";

export class SpiritAcpAgent implements acp.Agent {
  private readonly connection: acp.AgentSideConnection;
  private readonly daemon: AcpDaemonConnection;
  private readonly ownsDaemon: boolean;
  private readonly sessionManager: SessionManager;
  private readonly authState: AuthState;
  private readonly mapperStates = new Map<string, EventMapperState>();
  private readonly updateCoalescer: SessionUpdateCoalescer;
  /** Per-session prompt generation counter to prevent stale turn results */
  private readonly promptGenerations = new Map<string, number>();
  private readonly clientMcp = new Map<string, ClientMcp>();
  private supportsForms = false;
  private readonly loadingSessions = new Set<string>();

  constructor(
    connection: acp.AgentSideConnection,
    config: AcpServerConfig,
    authState: AuthState,
    daemon?: AcpDaemonConnection,
  ) {
    this.connection = connection;
    this.authState = authState;
    this.ownsDaemon = daemon === undefined;
    this.daemon =
      daemon ??
      new AcpDaemonConnection({
        dataDir: config.spiritDataDir,
        workspaceRoot: config.workspaceRoot,
      });
    this.updateCoalescer = new SessionUpdateCoalescer((update) =>
      this.connection.sessionUpdate(update),
    );
    this.sessionManager = new SessionManager(config, this.daemon, {
      onSessionDropped: (sessionId) => {
        this.forgetClientMcp(sessionId);
        this.mapperStates.delete(sessionId);
        this.promptGenerations.delete(sessionId);
        this.updateCoalescer.deleteSession(sessionId);
      },
    });
  }

  async initialize(params: schema.InitializeRequest): Promise<schema.InitializeResponse> {
    this.supportsForms = !!params.clientCapabilities?.elicitation?.form;
    const authMethods = buildAuthMethods();

    return {
      protocolVersion: 1, // PROTOCOL_VERSION
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: { http: true },
        auth: {
          logout: {},
        },
        promptCapabilities: {
          image: true,
        },
        sessionCapabilities: {
          close: {},
          delete: {},
        },
      },
      agentInfo: {
        name: "spirit",
        title: product.name,
        version: "1.0.0-alpha.0",
      },
      authMethods,
    };
  }

  async newSession(params: schema.NewSessionRequest): Promise<schema.NewSessionResponse> {
    if (!this.authState.isAuthenticated()) {
      throw RequestError.authRequired(
        undefined,
        "Authentication required before creating a session",
      );
    }

    const workspaceRoot = params.cwd;
    const clientMcp = params.mcpServers.length ? new ClientMcp(params.mcpServers) : undefined;

    let result;
    try {
      result = await this.sessionManager.createSession(
        workspaceRoot,
        (sessionId, event) => this.handleRuntimeEvent(sessionId, event),
        {
          onTrustRequest: (sessionId, requestId, request) =>
            this.handleTrustRequest(sessionId, requestId, request),
          onTitleUpdated: (sessionId, title) => this.handleTitleUpdated(sessionId, title),
        },
      );
    } catch (err) {
      throw mapSessionSetupError(err);
    }

    if (clientMcp) this.clientMcp.set(result.sessionId, clientMcp);
    const options = await this.readConfigOptions(result.sessionId);
    this.mapperStates.set(result.sessionId, createEventMapperState());

    // Wait for session/new to return its ID before sending notifications or trust prompts.
    this.advertiseCommandsDeferred(result.sessionId, result.enabledSkillCatalog);
    this.runSessionStartHookDeferred(result.sessionId, "startup");

    return {
      sessionId: result.sessionId,
      configOptions: options,
    };
  }

  private async readConfigOptions(sessionId: string): Promise<schema.SessionConfigOption[]> {
    try {
      return configOptions(
        await this.daemon.call<SessionModelOptions>(SESSION_MODEL_OPTIONS, { sessionId }),
      );
    } catch (error) {
      // A catalog lookup failure must not orphan an already-attached thread.
      console.error("[acp-server] Failed to load session model options:", error);
      return [];
    }
  }

  async setSessionConfigOption(
    params: schema.SetSessionConfigOptionRequest,
  ): Promise<schema.SetSessionConfigOptionResponse> {
    if (!this.authState.isAuthenticated()) throw RequestError.authRequired();
    const { sessionId } = params;
    if (!this.sessionManager.getSession(sessionId))
      throw RequestError.invalidParams({ sessionId }, "Session not found.");
    const current = await this.daemon.call<SessionModelOptions>(SESSION_MODEL_OPTIONS, {
      sessionId,
    });
    const selection = modelSelection(current, params);
    const updated = await this.daemon.call<SessionModelOptions>(SESSION_SELECT_MODEL, {
      sessionId,
      ...selection,
    });
    return { configOptions: configOptions(updated) };
  }

  async authenticate(
    params: schema.AuthenticateRequest,
  ): Promise<schema.AuthenticateResponse | void> {
    if (params.methodId !== TERMINAL_AUTH_METHOD_ID) {
      throw RequestError.invalidParams(
        { methodId: params.methodId, expected: TERMINAL_AUTH_METHOD_ID },
        `Unsupported authentication method: ${params.methodId}`,
      );
    }

    if (!(await hasResolvableCredentialsAsync(this.daemon))) {
      throw RequestError.authRequired(
        { reason: "missing_credentials" },
        "Provider credentials are not configured. Run setup in the terminal first.",
      );
    }
    this.authState.markAuthenticated();
    return {};
  }

  async loadSession(params: schema.LoadSessionRequest): Promise<schema.LoadSessionResponse> {
    if (!this.authState.isAuthenticated()) {
      throw RequestError.authRequired();
    }
    const clientMcp = params.mcpServers.length ? new ClientMcp(params.mcpServers) : undefined;
    this.loadingSessions.add(params.sessionId);
    try {
      const loaded = await this.sessionManager.loadSession(
        params.sessionId,
        params.cwd,
        (sessionId, event) => this.handleRuntimeEvent(sessionId, event),
        {
          onTrustRequest: (sessionId, requestId, request) =>
            this.handleTrustRequest(sessionId, requestId, request),
          onTitleUpdated: (sessionId, title) => this.handleTitleUpdated(sessionId, title),
          verifyLiveCredentials: () => hasResolvableCredentialsAsync(this.daemon),
        },
      );

      this.forgetClientMcp(params.sessionId);
      if (clientMcp) this.clientMcp.set(params.sessionId, clientMcp);
      await this.updateCoalescer.flush(params.sessionId);
      const mapper = createEventMapperState();
      this.mapperStates.set(params.sessionId, mapper);
      const noticeContents = new Set(
        loaded.backgroundTaskNotifications.map((notice) => notice.content),
      );
      const taskCalls = new Map(loaded.backgroundTasks.map((task) => [task.toolCallId, task]));

      for (const message of loaded.history) {
        const raw = llmMessageTextContent(message.content);
        if (noticeContents.has(raw)) continue;
        const text = message.role === "user" ? (bodyAfterUserMessageMeta(raw) ?? raw) : raw;
        if ((message.role === "user" || message.role === "assistant") && text) {
          await this.connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: message.role === "user" ? "user_message_chunk" : "agent_message_chunk",
              content: { type: "text", text },
            },
          });
        }
        for (const call of message.toolCalls ?? []) {
          const update = mapRuntimeEventToUpdate(
            {
              kind: "streaming-tool-preview",
              toolCallId: call.id,
              toolName: call.name,
              argumentsJson: call.argumentsJson,
            },
            params.sessionId,
            mapper,
          );
          if (update) await this.connection.sessionUpdate(update);
        }
        if (message.role === "tool" && message.toolCallId) {
          const task = taskCalls.get(message.toolCallId);
          const failed =
            task && !task.background && ["failed", "stopped", "interrupted"].includes(task.status);
          forgetToolCall(mapper, message.toolCallId);
          await this.connection.sessionUpdate({
            sessionId: params.sessionId,
            update: {
              sessionUpdate: "tool_call_update",
              toolCallId: message.toolCallId,
              status: failed ? "failed" : "completed",
              content: [{ type: "content", content: { type: "text", text } }],
            },
          });
        }
      }
      // Clear replay-only tool call tracking so reused IDs in subsequent live turns are never
      // suppressed by deduplication against replayed historical previews.
      mapper.announcedToolCalls.clear();
      mapper.startedToolCalls.clear();
      mapper.lastToolPreviews.clear();

      for (const notice of loaded.backgroundTaskNotifications) {
        const update = mapRuntimeEventToUpdate(
          { kind: "background-task-notification", ...notice },
          params.sessionId,
          mapper,
        );
        if (update) await this.connection.sessionUpdate(update);
      }

      const options = await this.readConfigOptions(params.sessionId);
      this.advertiseCommandsDeferred(params.sessionId, loaded.enabledSkillCatalog);
      this.runSessionStartHookDeferred(params.sessionId, "resume");

      return { configOptions: options };
    } catch (error) {
      throw mapSessionSetupError(error);
    } finally {
      this.loadingSessions.delete(params.sessionId);
    }
  }

  async unstable_logout(_params: schema.LogoutRequest): Promise<schema.LogoutResponse | void> {
    for (const id of this.clientMcp.keys()) this.forgetClientMcp(id);
    this.authState.logout();
    return {};
  }

  private forgetClientMcp(sessionId: string): void {
    this.clientMcp.get(sessionId)?.cancel();
    this.clientMcp.delete(sessionId);
  }

  async prompt(params: schema.PromptRequest): Promise<schema.PromptResponse> {
    const session = this.sessionManager.requireSession(params.sessionId);

    const generation = (this.promptGenerations.get(params.sessionId) ?? 0) + 1;
    this.promptGenerations.set(params.sessionId, generation);

    let userInput = extractPromptText(params.prompt);

    const parsed = parseSlashCommand(userInput);
    let activeSkillsForTurn: ToolAgentActiveSkill[] = [];
    if (parsed) {
      const entry = session.enabledSkillCatalog.find((s) => s.name === parsed.skillName);
      if (entry) {
        try {
          const payload = await this.sessionManager.resolveActiveSkill(params.sessionId, entry);
          activeSkillsForTurn = [payload];
          userInput =
            parsed.remainingText ||
            `Please follow the activated skill "${parsed.skillName}" to handle the current task.`;
        } catch (err) {
          console.error(`Failed to activate skill "${parsed.skillName}":`, err);
        }
      }
    }

    const mapper = this.mapperStates.get(params.sessionId) ?? createEventMapperState();
    mapper.sentThinkingLength = 0;
    this.mapperStates.set(params.sessionId, mapper);

    try {
      const { paths: explicitImages, cleanup: cleanupImages } = await extractPromptImages(
        params.prompt,
      );

      try {
        if (this.promptGenerations.get(params.sessionId) !== generation) {
          return { stopReason: "cancelled" };
        }
        const { sessionId } = params;
        const clientMcp = this.clientMcp.get(sessionId);
        const acpMcp = clientMcp
          ? await clientMcp.authorize(this.connection, sessionId, session.workspaceRoot)
          : undefined;
        if (
          acpMcp === "cancelled" ||
          this.promptGenerations.get(sessionId) !== generation ||
          this.clientMcp.get(sessionId) !== clientMcp
        )
          return { stopReason: "cancelled" };
        const stopReason = await this.sessionManager.runPrompt(
          params.sessionId,
          userInput,
          explicitImages,
          activeSkillsForTurn,
          acpMcp,
        );

        if (this.promptGenerations.get(params.sessionId) !== generation) {
          return { stopReason: "cancelled" };
        }

        return { stopReason };
      } finally {
        await this.updateCoalescer.flush(params.sessionId);
        // Image files may be read at any point during the turn.
        await cleanupImages();
      }
    } catch (err) {
      if (this.promptGenerations.get(params.sessionId) !== generation) {
        return { stopReason: "cancelled" };
      }

      throw err;
    }
  }

  async cancel(params: schema.CancelNotification): Promise<void> {
    this.promptGenerations.set(
      params.sessionId,
      (this.promptGenerations.get(params.sessionId) ?? 0) + 1,
    );
    this.clientMcp.get(params.sessionId)?.cancel();
    await this.sessionManager.cancel(params.sessionId);
    await this.updateCoalescer.flush(params.sessionId);
  }

  async closeSession(
    params: schema.CloseSessionRequest,
  ): Promise<schema.CloseSessionResponse | void> {
    this.forgetClientMcp(params.sessionId);
    await this.sessionManager.closeSession(params.sessionId);
    await this.updateCoalescer.flush(params.sessionId);
    this.updateCoalescer.deleteSession(params.sessionId);
    this.mapperStates.delete(params.sessionId);
    this.promptGenerations.delete(params.sessionId);
    return {};
  }

  async deleteSession(params: schema.DeleteSessionRequest): Promise<schema.DeleteSessionResponse> {
    try {
      await this.sessionManager.deleteSession(params.sessionId);
      return {};
    } catch (error) {
      throw mapSessionSetupError(error);
    } finally {
      if (!this.sessionManager.getSession(params.sessionId)) {
        await this.updateCoalescer.flush(params.sessionId);
        this.updateCoalescer.deleteSession(params.sessionId);
        this.forgetClientMcp(params.sessionId);
        this.mapperStates.delete(params.sessionId);
        this.promptGenerations.delete(params.sessionId);
      }
    }
  }

  async shutdown(): Promise<void> {
    for (const id of this.clientMcp.keys()) this.forgetClientMcp(id);
    try {
      await this.sessionManager.shutdown();
    } finally {
      try {
        await this.updateCoalescer.flushAll();
      } finally {
        this.updateCoalescer.dispose();
        if (this.ownsDaemon) {
          this.daemon.close();
        }
        this.mapperStates.clear();
        this.promptGenerations.clear();
      }
    }
  }

  private advertiseCommandsDeferred(
    sessionId: string,
    enabledSkillCatalog: import("@spiritagent/agent-core").ToolAgentEnabledSkillCatalogEntry[],
  ): void {
    const commands = buildAvailableCommands(enabledSkillCatalog);
    if (commands.length === 0) {
      return;
    }
    setTimeout(() => {
      if (!this.sessionManager.getSession(sessionId)) {
        return;
      }
      this.updateCoalescer.enqueue({
        sessionId,
        update: {
          sessionUpdate: "available_commands_update",
          availableCommands: commands,
        },
      });
    }, 0);
  }

  private runSessionStartHookDeferred(sessionId: string, source: "startup" | "resume"): void {
    setTimeout(() => {
      void this.sessionManager.runSessionStartHook(sessionId, source);
    }, 0);
  }

  private handleTitleUpdated(sessionId: string, title: string): void {
    this.updateCoalescer.enqueue({
      sessionId,
      update: {
        sessionUpdate: "session_info_update",
        title,
      },
    });
  }

  private handleTrustRequest(
    sessionId: string,
    requestId: string,
    request: WorkspaceTrustRequestPayload,
  ): void {
    void this.updateCoalescer
      .flush(sessionId)
      .then(() => handleWorkspaceTrustRequest(this.connection, sessionId, request))
      .then((decision) => this.sessionManager.replyWorkspaceTrust(requestId, decision, sessionId))
      .catch((error: unknown) => {
        this.sessionManager.releaseInteractionRequest(sessionId, "trust", requestId);
        console.error("Failed to apply ACP workspace trust response:", error);
      });
  }

  private handleRuntimeEvent(sessionId: string, event: RuntimeEvent<JsonValue>): void {
    if (event.kind === "background-task-notification" && this.loadingSessions.has(sessionId)) {
      return;
    }

    if (event.kind === "approval-requested") {
      const requestId = event.approval.requestId;
      if (!requestId) {
        return;
      }
      void this.updateCoalescer
        .flush(sessionId)
        .then(() => handleApprovalRequest(this.connection, sessionId, event.approval))
        .then((decision) =>
          this.sessionManager.replyPendingApproval(sessionId, decision, requestId),
        )
        .catch((error: unknown) => {
          this.sessionManager.releaseInteractionRequest(sessionId, "approval", requestId);
          console.error("Failed to apply ACP permission response:", error);
        });
      return;
    }

    if (event.kind === "questions-requested") {
      const requestId = event.questions.requestId;
      if (!requestId) {
        return;
      }
      void this.updateCoalescer
        .flush(sessionId)
        .then(() =>
          handleQuestionsRequest(
            this.connection,
            sessionId,
            event.questions.questions,
            event.questions.toolCallId,
            this.supportsForms,
          ),
        )
        .then((result) => this.sessionManager.replyPendingQuestions(sessionId, result, requestId))
        .catch((error: unknown) => {
          this.sessionManager.releaseInteractionRequest(sessionId, "questions", requestId);
          console.error("Failed to apply ACP questionnaire response:", error);
        });
      return;
    }

    if (event.kind === "background-task-error") {
      console.error("[acp-server]", event.error);
    }
    let mapperState = this.mapperStates.get(sessionId);
    if (!mapperState) {
      mapperState = createEventMapperState();
      this.mapperStates.set(sessionId, mapperState);
    }
    const update = mapRuntimeEventToUpdate(event, sessionId, mapperState);
    if (update) {
      this.updateCoalescer.enqueue(update);
    }
  }
}

function extractPromptText(prompt: schema.ContentBlock[]): string {
  const parts: string[] = [];

  for (const block of prompt) {
    if (block.type === "text") {
      parts.push(block.text);
    } else if (block.type === "resource" && "text" in block.resource) {
      const resource = block.resource as { uri?: string; text?: string };
      parts.push(`[File: ${resource.uri ?? "unknown"}]\n${resource.text ?? ""}`);
    } else if (block.type === "resource_link") {
      const link = block as { uri?: string; name?: string };
      parts.push(`[Link: ${link.name ?? link.uri ?? "unknown"}]`);
    }
  }

  return parts.join("\n\n");
}
