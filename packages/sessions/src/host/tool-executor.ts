import {
  type DreamHostToolName,
  createLlmImageContentPart,
  createLlmVideoContentPart,
  createLlmTextContentPart,
  filterContributedToolDefinitionsForAgentMode,
  AuthorizationDecision,
  createToolExecutionTextOutput,
  JsonValue,
  type McpService,
  McpStatusSnapshot,
  type McpUiOpener,
  TOOL_CALL_TOOL_NAME,
  authorizeLazyToolGatewayRequest,
  lookupMcpToolCallTarget,
  resolveMcpToolCallApprovalAnnotations,
  createBuiltInLazyToolGatewayBackendWithCall,
  createCompositeLazyToolGatewayBackend,
  createMcpLazyToolGatewayBackend,
  executeLazyToolGatewayCall,
  LAZY_BUILT_IN_SERVER_DESKTOP,
  LAZY_TOOL_PROVIDER_BUILT_IN,
  mergeLazyToolCatalogSnapshots,
  parseBuiltInLazyToolCallArguments,
  parseLazyToolGatewayArguments,
  type LazyToolGatewayToolRequest,
  type LspDiagnosticsToolRequest,
  type BuiltInLazyToolIndexEntry,
  type McpToolRequest,
  type PermissionMemoryTarget,
  type ToolAgentMcpToolCatalogSnapshot,
  type ToolApprovalRequest,
  type ToolExecutionOutput,
  ToolRequestExecutionMetadata,
  executeGetDiagnostics,
  GET_DIAGNOSTICS_TOOL_NAME,
} from "@spiritagent/agent-core";
import { LspService, appendLspDiagnosticsAfterWriteIfNeeded } from "@spiritagent/lsp";
import {
  CREATE_AUTOMATION_TOOL_NAME,
  toBuiltInLazyToolIndexEntry,
} from "@spiritagent/automations/automation-host-tool";
import { normalizeApprovalLevel } from "@spiritagent/permissions/approval-level";
import {
  createAutomationContributedTool,
  previewCreateAutomationFromArguments,
  type AutomationTriggerToolContribution,
  type AutomationTriggerValidator,
  type HostAutomationDefinition,
} from "@spiritagent/automations";
import { type HostAutomationCreateDefaults } from "@spiritagent/tools/tools";
import {
  type HostDreamScope,
  type HostDreamSourceSessionRef,
} from "@spiritagent/automations/dreams";
import {
  type HostGeneratedImageFile,
  type HostGeneratedImageSaveRequest,
  type HostGeneratedVideoFile,
  type HostGeneratedVideoSaveRequest,
  type HostBuiltinToolDefinitionEnvironment,
  type HostOperatingSystemInfo,
} from "@spiritagent/api/tools";
import { type HostFileChangeObserver } from "@spiritagent/workspace";
import { type ApprovalLevel } from "@spiritagent/api/approval-level";
import { NodeHostToolService, createNoopMcpAdapter } from "@spiritagent/tools";
import { createHostMcpService } from "@spiritagent/mcp/mcp-config-source";

import type { AskQuestionsQuestionSpec } from "@spiritagent/api/types";
import { spiritDataDir } from "./storage.js";
import type { DesktopAgentMode } from "@spiritagent/api/composer";
import type { DesktopToolRequest } from "@spiritagent/api/commands";

export type FetchMcpResourceToolRequest = Parameters<
  McpService["executeFetchMcpResourceToolRequest"]
>[0];

export type DesktopExecutableToolRequest =
  | DesktopToolRequest
  | FetchMcpResourceToolRequest
  | LazyToolGatewayToolRequest
  | McpToolRequest
  | LspDiagnosticsToolRequest;

export function isFetchMcpResourceRequest(
  request: DesktopExecutableToolRequest,
): request is FetchMcpResourceToolRequest {
  return (
    typeof request === "object" &&
    request !== null &&
    "kind" in request &&
    request.kind === "fetchMcpResource" &&
    typeof request.server === "string" &&
    typeof request.uri === "string"
  );
}

export function isLazyToolGatewayRequest(
  request: DesktopExecutableToolRequest,
): request is LazyToolGatewayToolRequest {
  return (
    typeof request === "object" &&
    request !== null &&
    "kind" in request &&
    request.kind === "lazyToolGateway" &&
    typeof request.name === "string" &&
    typeof request.argumentsJson === "string"
  );
}

export function isMcpDirectToolRequest(
  request: DesktopExecutableToolRequest,
): request is McpToolRequest {
  return (
    typeof request === "object" &&
    request !== null &&
    "kind" in request &&
    request.kind === "mcpTool" &&
    typeof request.name === "string" &&
    typeof request.server === "string" &&
    typeof request.displayName === "string" &&
    typeof request.toolName === "string" &&
    "arguments" in request
  );
}

export function isLspDiagnosticsRequest(
  request: DesktopExecutableToolRequest,
): request is LspDiagnosticsToolRequest {
  return (
    typeof request === "object" &&
    request !== null &&
    "name" in request &&
    request.name === GET_DIAGNOSTICS_TOOL_NAME &&
    "paths" in request &&
    Array.isArray(request.paths) &&
    request.paths.some((entry: unknown) => typeof entry === "string" && entry.trim().length > 0)
  );
}

type DesktopDreamToolMode = "read-only" | "collector";

const READ_ONLY_DREAM_TOOL_NAMES = new Set<DreamHostToolName>(["dream_list", "dream_read"]);

function isDreamToolRequest(
  request: DesktopToolRequest,
): request is Extract<DesktopToolRequest, { name: DreamHostToolName }> {
  return typeof request?.name === "string" && request.name.startsWith("dream_");
}

export class DesktopToolExecutor {
  private readonly tools: NodeHostToolService<AskQuestionsQuestionSpec>;
  private readonly mcp: McpService;
  private readonly lsp: LspService | undefined;
  private readonly dreamScope: HostDreamScope | undefined;
  private readonly dreamToolMode: DesktopDreamToolMode | undefined;
  private readonly hostContributedToolsEnabled: boolean;
  private agentMode: DesktopAgentMode = "agent";
  private approvalLevel: ApprovalLevel = "default";
  private readonly mcpUiOpener: McpUiOpener | undefined;
  private readonly automationTriggerContributions:
    | (() => readonly AutomationTriggerToolContribution[])
    | undefined;
  private readonly validateAutomationTrigger: AutomationTriggerValidator | undefined;

  constructor(
    workspaceRoot: string,
    options: {
      mcp?: McpService;
      lsp?: LspService;
      fileChangeObserver?: HostFileChangeObserver;
      dreamScope?: HostDreamScope;
      dreamToolMode?: DesktopDreamToolMode;
      dreamSourceSession?: HostDreamSourceSessionRef;
      /** Declare the todo tools; the daemon runs them against the session store. */
      todoToolsEnabled?: boolean;
      hostContributedToolsEnabled?: boolean;
      /** User opt-out (agents.webFetch.enabled=false); defaults to exposed. */
      webFetchEnabled?: boolean;
      getAutomationCreateDefaults?: () => HostAutomationCreateDefaults;
      onAutomationCreated?: (definition: HostAutomationDefinition) => void;
      automationTriggerContributions?: () => readonly AutomationTriggerToolContribution[];
      validateAutomationTrigger?: AutomationTriggerValidator;
      mcpUiOpener?: McpUiOpener;
    } = {},
  ) {
    this.mcp = options.mcp ?? createHostMcpService(workspaceRoot, spiritDataDir());
    this.mcpUiOpener = options.mcpUiOpener;
    this.automationTriggerContributions = options.automationTriggerContributions;
    this.validateAutomationTrigger = options.validateAutomationTrigger;
    this.lsp = options.lsp;
    this.hostContributedToolsEnabled = options.hostContributedToolsEnabled === true;
    this.dreamScope = options.dreamScope;
    this.dreamToolMode = options.dreamScope ? (options.dreamToolMode ?? "collector") : undefined;
    this.tools = new NodeHostToolService<AskQuestionsQuestionSpec>(
      {
        workspaceRoot,
        spiritDataDir: spiritDataDir(),
      },
      {
        mcp: createNoopMcpAdapter(),
        getApprovalLevel: () => this.approvalLevel,
        ...(options.fileChangeObserver ? { fileChangeObserver: options.fileChangeObserver } : {}),
        ...(options.dreamScope ? { dreamScope: options.dreamScope } : {}),
        ...(options.dreamSourceSession ? { dreamSourceSession: options.dreamSourceSession } : {}),
        ...(options.getAutomationCreateDefaults
          ? { getAutomationCreateDefaults: options.getAutomationCreateDefaults }
          : {}),
        ...(options.onAutomationCreated
          ? { onAutomationCreated: options.onAutomationCreated }
          : {}),
        ...(options.validateAutomationTrigger
          ? { validateAutomationTrigger: options.validateAutomationTrigger }
          : {}),
      },
    );
  }

  setApprovalLevel(level: ApprovalLevel): void {
    this.approvalLevel = normalizeApprovalLevel(level);
  }

  setLoopToolExposure(_loopEnabled: boolean): void {}

  setAgentModeToolExposure(agentMode: DesktopAgentMode): void {
    this.agentMode = agentMode;
  }

  approvalLevelSnapshot(): ApprovalLevel {
    return this.approvalLevel;
  }

  toolDefinitionEnvironment(): HostBuiltinToolDefinitionEnvironment {
    return this.tools.toolDefinitionEnvironment();
  }

  operatingSystemInfo(): HostOperatingSystemInfo {
    return this.tools.operatingSystemInfo();
  }

  matchesDreamAccess(
    dreamScope: HostDreamScope | undefined,
    dreamToolMode: DesktopDreamToolMode | undefined,
  ): boolean {
    return (
      this.dreamToolMode === dreamToolMode &&
      this.dreamScope?.workspaceRoot === dreamScope?.workspaceRoot &&
      this.dreamScope?.gitBranch === dreamScope?.gitBranch
    );
  }

  lspServiceSnapshot(): LspService | undefined {
    return this.lsp?.enabled ? this.lsp : undefined;
  }

  async parseCommand(_message: string): Promise<DesktopToolRequest> {
    throw new Error("The current desktop host does not implement manual tool command parsing.");
  }

  async authorize(request: DesktopExecutableToolRequest): Promise<AuthorizationDecision> {
    if (isFetchMcpResourceRequest(request)) {
      return { kind: "allowed" };
    }
    if (isLazyToolGatewayRequest(request)) {
      return this.authorizeLazyToolGateway(request);
    }
    if (isMcpDirectToolRequest(request)) {
      await this.mcp.authorizeToolRequest(request);
      return { kind: "allowed" };
    }
    if (isLspDiagnosticsRequest(request)) {
      return { kind: "allowed" };
    }
    this.assertAllowedDreamToolRequest(request);
    return this.tools.authorize(request);
  }

  /**
   * Only built-in host tools carry approval descriptors; MCP / lazy-gateway / LSP requests have
   * no rich approval form and keep the hook message-only form.
   */
  async describeApproval(
    request: DesktopExecutableToolRequest,
  ): Promise<ToolApprovalRequest | undefined> {
    if (
      isFetchMcpResourceRequest(request) ||
      isLazyToolGatewayRequest(request) ||
      isMcpDirectToolRequest(request) ||
      isLspDiagnosticsRequest(request)
    ) {
      return undefined;
    }
    return this.tools.describeApproval(request);
  }

  async rememberApproval(
    target: PermissionMemoryTarget,
    scope: "session" | "config",
  ): Promise<void> {
    await this.tools.rememberApproval(target, scope);
  }

  async execute(request: DesktopExecutableToolRequest): Promise<ToolExecutionOutput> {
    if (isFetchMcpResourceRequest(request)) {
      return createToolExecutionTextOutput(
        await this.mcp.executeFetchMcpResourceToolRequest(request),
      );
    }
    if (isLazyToolGatewayRequest(request)) {
      return createToolExecutionTextOutput(
        await executeLazyToolGatewayCall(
          request.name,
          request.argumentsJson,
          this.lazyToolGatewayBackend(),
        ),
      );
    }
    if (isMcpDirectToolRequest(request)) {
      return createToolExecutionTextOutput(
        await this.mcp.executeToolRequest(
          request,
          this.mcpUiOpener ? { uiOpener: this.mcpUiOpener } : undefined,
        ),
      );
    }
    if (isLspDiagnosticsRequest(request)) {
      if (!this.lsp?.enabled) {
        throw new Error(
          "get_diagnostics is not available because no language server is installed for this workspace",
        );
      }
      const result = await executeGetDiagnostics(this.lsp, request.paths);
      return createToolExecutionTextOutput(result);
    }

    this.assertAllowedDreamToolRequest(request);
    const output = await this.tools.execute(request);
    const normalized =
      typeof output === "string"
        ? createToolExecutionTextOutput(output)
        : {
            summaryText: output.summaryText,
            content: output.content.map((part) => {
              if (part.type === "text") {
                return createLlmTextContentPart(part.text);
              }
              if (part.type === "video") {
                return createLlmVideoContentPart(part.path);
              }
              return createLlmImageContentPart(part.path);
            }),
          };
    const withLsp = await appendLspDiagnosticsAfterWriteIfNeeded(
      this.lsp,
      request as JsonValue,
      normalized,
    );
    return withLsp;
  }

  async saveGeneratedImage(
    request: HostGeneratedImageSaveRequest,
  ): Promise<HostGeneratedImageFile> {
    return this.tools.saveGeneratedImage(request);
  }

  async saveGeneratedVideo(
    request: HostGeneratedVideoSaveRequest,
  ): Promise<HostGeneratedVideoFile> {
    return this.tools.saveGeneratedVideo(request);
  }

  attachRequestMetadata(
    request: DesktopToolRequest,
    metadata: ToolRequestExecutionMetadata,
  ): DesktopToolRequest {
    return this.tools.attachRequestMetadata(request, metadata);
  }

  shouldExecuteInBackground(request: DesktopExecutableToolRequest): boolean {
    if (isFetchMcpResourceRequest(request)) {
      return true;
    }
    if (isLazyToolGatewayRequest(request)) {
      return request.name === TOOL_CALL_TOOL_NAME;
    }
    if (isMcpDirectToolRequest(request)) {
      return true;
    }
    if (isLspDiagnosticsRequest(request)) {
      return false;
    }

    return this.tools.shouldExecuteInBackground?.(request) ?? false;
  }

  backgroundStatusText(request: DesktopExecutableToolRequest): string | undefined {
    if (isMcpDirectToolRequest(request)) {
      return this.mcp.backgroundStatusText(request);
    }
    if (
      isFetchMcpResourceRequest(request) ||
      isLazyToolGatewayRequest(request) ||
      isLspDiagnosticsRequest(request)
    ) {
      return undefined;
    }

    return this.tools.backgroundStatusText?.(request);
  }

  abortRunningShell(): void {
    this.tools.abortRunningShell();
  }

  abortShell(toolCallId: string): boolean {
    return this.tools.abortShell(toolCallId);
  }

  startMcpBackgroundRefresh(): void {
    this.mcp.startBackgroundRefreshInBackground(true);
  }

  /** Await MCP tool catalog before the first LLM round (background refresh alone is too late). */
  async ensureMcpToolingReady(): Promise<void> {
    if (this.mcp.statusSnapshot().configuredServers === 0) {
      return;
    }
    await this.mcp.ensureToolingCache();
  }

  mcpStatusSnapshot(): McpStatusSnapshot {
    return this.mcp.statusSnapshot();
  }

  mcpToolDisplayTitles(
    serverName: string,
    toolName: string,
  ): { serverTitle?: string; toolTitle?: string } | undefined {
    return this.mcp.lookupToolDisplayTitles(serverName, toolName);
  }

  mcpToolCatalogSnapshot(): ToolAgentMcpToolCatalogSnapshot {
    return mergeLazyToolCatalogSnapshots(this.mcp.catalogSnapshot(), this.builtInLazyToolIndex());
  }

  mcpCatalogRevision(): number {
    return this.mcp.catalogRevision();
  }

  async addMcpServer(name: string, config: JsonValue): Promise<string> {
    return this.tools.addMcpServer(name, config);
  }

  async listMcpServers(): Promise<unknown[]> {
    return this.mcp.listServers();
  }

  async inspectMcpServer(name: string): Promise<unknown> {
    return this.mcp.inspectServer(name);
  }

  async listMcpTools(name: string): Promise<unknown[]> {
    return this.mcp.listTools(name);
  }

  async listMcpResources(name: string): Promise<unknown[]> {
    return this.mcp.listResources(name);
  }

  private builtInLazyToolIndex(): BuiltInLazyToolIndexEntry[] {
    if (!this.hostContributedToolsEnabled) {
      return [];
    }

    return filterContributedToolDefinitionsForAgentMode(
      [createAutomationContributedTool(this.automationTriggerContributions?.() ?? [])],
      this.agentMode,
    ).map((definition) => toBuiltInLazyToolIndexEntry(definition));
  }

  private lazyToolGatewayBackend() {
    return createCompositeLazyToolGatewayBackend({
      mcp: createMcpLazyToolGatewayBackend(
        this.mcp,
        this.mcpUiOpener ? { uiOpener: this.mcpUiOpener } : undefined,
      ),
      builtIn: createBuiltInLazyToolGatewayBackendWithCall(
        this.builtInLazyToolIndex(),
        async (callRequest) => {
          if (
            callRequest.provider !== LAZY_TOOL_PROVIDER_BUILT_IN ||
            callRequest.server !== LAZY_BUILT_IN_SERVER_DESKTOP ||
            callRequest.tool !== CREATE_AUTOMATION_TOOL_NAME
          ) {
            throw new Error(`Unknown built-in tool: ${callRequest.server}/${callRequest.tool}`);
          }

          const args = parseBuiltInLazyToolCallArguments(callRequest);
          const hostRequest = await this.tools.requestFromFunctionCall(
            CREATE_AUTOMATION_TOOL_NAME,
            JSON.stringify(args),
          );
          const output = await this.tools.execute(hostRequest);
          return typeof output === "string" ? output : output.summaryText;
        },
      ),
    });
  }

  private async authorizeLazyToolGateway(
    request: LazyToolGatewayToolRequest,
  ): Promise<AuthorizationDecision> {
    if (request.name === TOOL_CALL_TOOL_NAME && this.approvalLevel !== "bypass-approval") {
      const parsed = parseLazyToolGatewayArguments(request.name, request.argumentsJson);
      if (
        parsed.provider === LAZY_TOOL_PROVIDER_BUILT_IN &&
        parsed.server === LAZY_BUILT_IN_SERVER_DESKTOP &&
        parsed.tool === CREATE_AUTOMATION_TOOL_NAME &&
        "arguments" in parsed
      ) {
        try {
          const preview = await previewCreateAutomationFromArguments(
            parseBuiltInLazyToolCallArguments(parsed),
            this.validateAutomationTrigger,
          );
          return {
            kind: "need-approval",
            approval: {
              kind: "create_automation",
              title: preview.title,
              trigger: preview.trigger as JsonValue,
              approvalLevel: preview.approval_level,
              overview: preview.overview,
              overviewChars: [...preview.overview].length,
            },
          };
        } catch {
          // Fall through to generic lazy gateway authorization.
        }
      }
    }

    return authorizeLazyToolGatewayRequest(
      request,
      this.approvalLevel,
      resolveMcpToolCallApprovalAnnotations(request, (server, tool) =>
        this.mcp.lookupToolApprovalAnnotations(server, tool),
      ),
      lookupMcpToolCallTarget(request, (server, tool) =>
        this.mcp.lookupToolDisplayTitles(server, tool),
      ),
    );
  }

  private assertAllowedDreamToolRequest(request: DesktopToolRequest): void {
    if (!isDreamToolRequest(request)) {
      return;
    }
    if (!this.dreamToolMode) {
      throw new Error(`Dream tools are not enabled for this runtime: ${request.name}`);
    }
    if (this.dreamToolMode === "read-only" && !READ_ONLY_DREAM_TOOL_NAMES.has(request.name)) {
      throw new Error(`Dream tool is not available in read-only mode: ${request.name}`);
    }
  }

  async readMcpResource(name: string, uri: string): Promise<JsonValue> {
    return this.mcp.readResource(name, uri);
  }

  async listCachedMcpPrompts(name: string): Promise<unknown[]> {
    return this.mcp.listCachedPrompts(name);
  }

  async listMcpPrompts(name: string): Promise<unknown[]> {
    return this.mcp.listPrompts(name);
  }

  async getMcpPrompt(name: string, prompt: string, _argsJson?: string): Promise<JsonValue> {
    return this.mcp.getPrompt(name, prompt, _argsJson);
  }
}
