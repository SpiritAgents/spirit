import type * as acp from "@agentclientprotocol/sdk";
import { product } from "@spiritagent/product";
import type * as schema from "@agentclientprotocol/sdk";
import { RequestError } from "@agentclientprotocol/sdk";
import type { JsonValue, ToolAgentActiveSkill, RuntimeEvent } from "@spiritagent/agent-core";
import { bodyAfterUserMessageMeta, llmMessageTextContent } from "@spiritagent/agent-core";
import type { AuthState } from "./auth/auth-state.js";
import { buildAuthMethods } from "./auth/build-auth-methods.js";
import { TERMINAL_AUTH_METHOD_ID } from "./auth/constants.js";
import { canCreateSessionAsync, hasResolvableCredentialsAsync } from "./auth/session-auth.js";
import { AcpDaemonConnection } from "./daemon-client.js";
import {
  mapRuntimeEventToUpdate,
  createEventMapperState,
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
import { SessionManager } from "./session-manager.js";
import { mapSessionSetupError } from "./transport/map-setup-error.js";
import type { AcpServerConfig } from "./types.js";

export class SpiritAcpAgent implements acp.Agent {
  private readonly connection: acp.AgentSideConnection;
  private readonly config: AcpServerConfig;
  private readonly daemon: AcpDaemonConnection;
  private readonly ownsDaemon: boolean;
  private readonly sessionManager: SessionManager;
  private readonly authState: AuthState;
  private readonly mapperStates = new Map<string, EventMapperState>();
  /** Per-session prompt generation counter to prevent stale turn results */
  private readonly promptGenerations = new Map<string, number>();
  private readonly loadingSessions = new Set<string>();

  constructor(
    connection: acp.AgentSideConnection,
    config: AcpServerConfig,
    authState: AuthState,
    daemon?: AcpDaemonConnection,
  ) {
    this.connection = connection;
    this.config = config;
    this.authState = authState;
    this.ownsDaemon = daemon === undefined;
    this.daemon =
      daemon ??
      new AcpDaemonConnection({
        dataDir: config.spiritDataDir,
        workspaceRoot: config.workspaceRoot,
      });
    this.sessionManager = new SessionManager(config, this.daemon);
  }

  async initialize(_params: schema.InitializeRequest): Promise<schema.InitializeResponse> {
    const authMethods = buildAuthMethods();

    return {
      protocolVersion: 1, // PROTOCOL_VERSION
      agentCapabilities: {
        loadSession: true,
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
    if (!(await canCreateSessionAsync(this.config, this.authState, this.daemon))) {
      throw RequestError.authRequired(
        undefined,
        "Authentication required before creating a session",
      );
    }

    const workspaceRoot = params.cwd;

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

    this.mapperStates.set(result.sessionId, createEventMapperState());

    // Wait for session/new to return its ID before sending notifications or trust prompts.
    this.advertiseCommandsDeferred(result.sessionId, result.enabledSkillCatalog);
    this.runSessionStartHookDeferred(result.sessionId, "startup");

    return {
      sessionId: result.sessionId,
    };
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
    if (!(await canCreateSessionAsync(this.config, this.authState, this.daemon))) {
      throw RequestError.authRequired();
    }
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
        },
      );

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

      for (const notice of loaded.backgroundTaskNotifications) {
        const update = mapRuntimeEventToUpdate(
          { kind: "background-task-notification", ...notice },
          params.sessionId,
          mapper,
        );
        if (update) await this.connection.sessionUpdate(update);
      }

      this.advertiseCommandsDeferred(params.sessionId, loaded.enabledSkillCatalog);
      this.runSessionStartHookDeferred(params.sessionId, "resume");

      return {};
    } catch (error) {
      throw mapSessionSetupError(error);
    } finally {
      this.loadingSessions.delete(params.sessionId);
    }
  }

  async unstable_logout(_params: schema.LogoutRequest): Promise<schema.LogoutResponse | void> {
    this.authState.logout();
    return {};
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
        const stopReason = await this.sessionManager.runPrompt(
          params.sessionId,
          userInput,
          explicitImages,
          activeSkillsForTurn,
        );

        if (this.promptGenerations.get(params.sessionId) !== generation) {
          return { stopReason: "cancelled" };
        }

        return { stopReason };
      } finally {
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
    await this.sessionManager.cancel(params.sessionId);
  }

  async closeSession(
    params: schema.CloseSessionRequest,
  ): Promise<schema.CloseSessionResponse | void> {
    await this.sessionManager.closeSession(params.sessionId);
    this.mapperStates.delete(params.sessionId);
    this.promptGenerations.delete(params.sessionId);
    return {};
  }

  async deleteSession(params: schema.DeleteSessionRequest): Promise<schema.DeleteSessionResponse> {
    try {
      await this.sessionManager.deleteSession(params.sessionId);
    } catch (error) {
      throw mapSessionSetupError(error);
    }
    this.mapperStates.delete(params.sessionId);
    this.promptGenerations.delete(params.sessionId);
    return {};
  }

  async shutdown(): Promise<void> {
    await this.sessionManager.shutdown();
    if (this.ownsDaemon) {
      this.daemon.close();
    }
    this.mapperStates.clear();
    this.promptGenerations.clear();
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
      this.connection
        .sessionUpdate({
          sessionId,
          update: {
            sessionUpdate: "available_commands_update",
            availableCommands: commands,
          },
        })
        .catch((err) => {
          console.error("Failed to send available commands:", err);
        });
    }, 0);
  }

  private runSessionStartHookDeferred(sessionId: string, source: "startup" | "resume"): void {
    setTimeout(() => {
      void this.sessionManager.runSessionStartHook(sessionId, source);
    }, 0);
  }

  private handleTitleUpdated(sessionId: string, title: string): void {
    this.connection
      .sessionUpdate({
        sessionId,
        update: {
          sessionUpdate: "session_info_update",
          title,
        },
      })
      .catch((err) => {
        console.error("Failed to send session title update:", err);
      });
  }

  private handleTrustRequest(
    sessionId: string,
    requestId: string,
    request: WorkspaceTrustRequestPayload,
  ): void {
    void handleWorkspaceTrustRequest(this.connection, sessionId, request)
      .then((decision) => this.sessionManager.replyWorkspaceTrust(requestId, decision))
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
      void handleApprovalRequest(this.connection, sessionId, event.approval)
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
      const description = event.questions.questions.title ?? event.questions.toolName;
      void handleQuestionsRequest(this.connection, sessionId, { prompt: description })
        .then((allowed) =>
          this.sessionManager.replyPendingQuestions(
            sessionId,
            allowed ? { status: "answered", answers: [] } : { status: "skipped" },
            requestId,
          ),
        )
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
      this.connection.sessionUpdate(update).catch((err) => {
        console.error("Failed to send session update:", err);
      });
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
