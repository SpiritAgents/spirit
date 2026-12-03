import type { CodeModeToolDescriptor } from "@spiritagent/code-mode";
import { EXECUTE_TOOL_NAME } from "../code-mode-config.js";
import {
  buildCodeModeToolDescriptors,
  buildExecuteHostToolDefinition,
  isExecuteToolRequest,
  parseCodeModeLazyCanonicalName,
  parseExecuteToolRequest,
} from "../code-mode.js";
import type {
  AuthorizationDecision,
  GeneratedImageFile,
  GeneratedImageSaveRequest,
  JsonValue,
  McpStatusSnapshot,
  PermissionMemoryTarget,
  ToolApprovalRequest,
  ToolExecutionHostUi,
  ToolExecutionOutput,
  ToolRequestExecutionMetadata,
  ToolExecutor,
} from "../ports.js";
import { createLlmMessageContentFromText, createToolExecutionTextOutput } from "../ports.js";
import type { LlmTransportConfig } from "../provider-config.js";
import type { AgentMode } from "../ports.js";
import {
  buildApplyPatchFunctionToolDefinition,
  filterLegacyHostFileToolDefinitions,
  shouldUseApplyPatchFileTools,
} from "../open-responses/apply-patch-eligibility.js";
import {
  buildProviderToolOutputSchema,
  executeProviderToolCall,
} from "../provider-tools/execute.js";
import {
  EMPTY_RESOLVED_PROVIDER_TOOLS,
  resolveDeclaredProviderToolsSync,
  type ResolvedProviderTools,
} from "../provider-tools/runtime.js";
import {
  applyHostToolDescriptionHints,
  applySubagentLanguageModelSelectors,
  assertAgentModeAllowsHostTool,
  assertFinishTaskToolAllowed,
  buildBuiltinHostToolDefinitions,
  buildFinishTaskHostToolDefinitions,
  buildPlanModeHostToolDefinitions,
  filterHostToolDefinitionsForAgentMode,
  isPlanAgentMode,
  type BuiltinHostToolDefinitionEnvironment,
  type HostToolDescriptionHint,
} from "../host-tools.js";
import { throwUnknownToolError, toolNamesFromDefinitions } from "../unknown-tool-error.js";
import { buildLspHostToolDefinitions } from "../lsp/tool-definitions.js";
import { executeGetDiagnostics } from "../lsp/execute-diagnostics.js";
import {
  isLspDiagnosticsToolRequest,
  requestFromGetDiagnosticsFunctionCall,
} from "../lsp/tool-request.js";
import type { LspDiagnosticsToolRequest } from "../lsp/types.js";
import type { LspHostBindings, LspHostServiceInstance } from "./lsp-host-bindings.js";
import { McpAccessGrants } from "../mcp/access.js";
import { McpService, type McpCallToolOptions, type McpToolRequest } from "../mcp/service.js";
import { parseLazyToolGatewayArguments } from "../tool-gateway/parse.js";
import type { McpUiOpener } from "../mcp/spirit-ui.js";
import { TOOL_CALL_TOOL_NAME } from "../tool-gateway/definitions.js";
import {
  findBuiltInLazyToolIndexEntry,
  mergeLazyToolCatalogSnapshots,
} from "../tool-gateway/built-in-catalog.js";
import { type BuiltInLazyToolIndexEntry } from "../tool-gateway/types.js";
import {
  authorizeLazyToolGatewayRequest,
  lookupMcpToolCallTarget,
  resolveMcpToolCallApprovalAnnotations,
  type LazyToolGatewayApprovalLevel,
} from "../tool-gateway/authorize.js";
import { JsonRpcPeer } from "./framing.js";

interface HostToolRequestMetadata {
  backgroundExecution?: boolean;
  backgroundStatusText?: string;
  toolCallId?: string;
  toolName?: string;
  subagentSessionId?: string;
  subagentTitle?: string;
  userInitiated?: boolean;
}

export interface LocalHostToolService {
  toolDefinitionEnvironment(): BuiltinHostToolDefinitionEnvironment;
  operatingSystemInfo?(): { name: string; version: string };
  parseCommand(message: string): Promise<JsonValue>;
  requestFromFunctionCall(name: string, argumentsJson: string): Promise<JsonValue>;
  authorize(request: JsonValue): Promise<AuthorizationDecision>;
  /** See ToolExecutor.describeApproval; absent on services that cannot describe approvals. */
  describeApproval?(request: JsonValue): Promise<ToolApprovalRequest | undefined>;
  rememberApproval(target: PermissionMemoryTarget, scope: "session" | "config"): Promise<void>;
  execute(request: JsonValue): Promise<ToolExecutionOutput | string>;
  saveGeneratedImage?(request: GeneratedImageSaveRequest): Promise<GeneratedImageFile>;
  saveGeneratedVideo?(
    request: import("../ports.js").GeneratedVideoSaveRequest,
  ): Promise<import("../ports.js").GeneratedVideoFile>;
  attachRequestMetadata?(request: JsonValue, metadata: ToolRequestExecutionMetadata): JsonValue;
  shouldExecuteInBackground?(request: JsonValue): boolean;
  backgroundStatusText?(request: JsonValue): string | undefined;
  abortRunningShell?(): void;
  setTodoScope?(scope: { sessionId: string } | undefined): void;
  /** Canonical absolute path `read_file` would read for `path`. */
  resolveReadFilePath?(path: string): Promise<string>;
}

export class HostToolExecutorProxy implements ToolExecutor<JsonValue> {
  private mcpAccessGrants = new McpAccessGrants();
  private readonly mcpAccessPaths = new WeakMap<object, Record<string, string | string[]>>();
  private hostToolDefinitionsCache: JsonValue = [];
  private todoToolDefinitionsCache: JsonValue[] = [];
  private dreamToolDefinitionsCache: JsonValue[] = [];
  private dreamOnlyToolSurface = false;
  private loopToolDefinitionsCache: JsonValue[] = [];
  private loopToolExposureEnabled = false;
  private agentMode: AgentMode = "agent";
  private hostToolDefinitionsLoaded = false;
  private backgroundTasksEnabled = false;
  private subagentEnabled = true;
  private builtInLazyToolsCache: BuiltInLazyToolIndexEntry[] = [];
  private codeModeToolDescriptorsCache: CodeModeToolDescriptor[] = [];
  private toolDefinitionsCache: JsonValue = [];
  private readonly requestMetadata = new WeakMap<object, HostToolRequestMetadata>();
  private readonly mcp: McpService;
  private lspBindings: LspHostBindings | undefined;
  private lsp: LspHostServiceInstance | undefined;
  private localHostService: LocalHostToolService | undefined;
  private imageGenerationAvailable = false;
  private videoGenerationAvailable = false;
  private approvalLevel: LazyToolGatewayApprovalLevel = "default";
  private transportConfigForToolDefinitions: LlmTransportConfig | undefined;
  private modelProfileForToolDefinitions:
    | import("@spiritagent/provider").ResolvedModelProfile
    | undefined;
  private webFetchEnabledOverride: boolean | undefined;
  private resolvedProviderToolsCache: ResolvedProviderTools = EMPTY_RESOLVED_PROVIDER_TOOLS;
  private hostToolDescriptionHints: HostToolDescriptionHint[] = [];
  private subagentLanguageModelSelectorResolver: (() => readonly string[]) | undefined;
  private subagentLanguageModelSelectors: readonly string[] = [];
  private mcpCatalogRevision = -1;
  private mcpUiOpener: McpUiOpener | undefined;

  constructor(
    protected readonly peer: JsonRpcPeer,
    mcp?: McpService,
  ) {
    // Hosts inject file-backed MCP configuration. The SDK-only default is empty.
    this.mcp = mcp ?? new McpService();
  }

  setTransportConfigForToolDefinitions(config: LlmTransportConfig | undefined): void {
    this.transportConfigForToolDefinitions = config;
    this.refreshMergedToolDefinitions();
  }

  /** Sets the resolved model profile used to drive declaration-based tool selection (`apply_patch`). */
  setModelProfile(profile: import("@spiritagent/provider").ResolvedModelProfile | undefined): void {
    this.modelProfileForToolDefinitions = profile;
    this.refreshMergedToolDefinitions();
  }

  /** Explicitly toggles `web_fetch` tool exposure without coupling to a legacy transport config. */
  setWebFetchEnabled(enabled: boolean): void {
    this.webFetchEnabledOverride = enabled;
    this.refreshMergedToolDefinitions();
  }

  setBuiltInLazyTools(entries: readonly BuiltInLazyToolIndexEntry[] | undefined): void {
    this.builtInLazyToolsCache = Array.isArray(entries) ? [...entries] : [];
    this.refreshMergedToolDefinitions();
  }

  codeModeToolDescriptors(): readonly CodeModeToolDescriptor[] {
    this.refreshSubagentLanguageModelSelectors();
    if (this.mcp.catalogRevision() !== this.mcpCatalogRevision) {
      this.refreshMergedToolDefinitions();
    }
    return this.codeModeToolDescriptorsCache;
  }

  /** Host-contributed description hints (e.g. Desktop Mermaid), merged at assembly. */
  setHostToolDescriptionHints(hints: HostToolDescriptionHint[] | undefined): void {
    this.hostToolDescriptionHints = Array.isArray(hints) ? [...hints] : [];
    this.refreshMergedToolDefinitions();
  }

  /** Resolve the current provider catalog whenever model-visible tool definitions are read. */
  setSubagentLanguageModelSelectorResolver(resolver: (() => readonly string[]) | undefined): void {
    this.subagentLanguageModelSelectorResolver = resolver;
    this.refreshSubagentLanguageModelSelectors();
  }

  setLocalHostService(service: LocalHostToolService | undefined): void {
    this.localHostService = service;
    this.hostToolDefinitionsLoaded = false;
    this.hostToolDefinitionsCache = [];
    this.refreshMergedToolDefinitions();
  }

  setImageGenerationAvailable(available: boolean): void {
    this.imageGenerationAvailable = available;
    this.refreshMergedToolDefinitions();
  }

  setVideoGenerationAvailable(available: boolean): void {
    this.videoGenerationAvailable = available;
    this.refreshMergedToolDefinitions();
  }

  setTodoToolDefinitions(definitions: JsonValue[] | undefined): void {
    this.todoToolDefinitionsCache = Array.isArray(definitions) ? [...definitions] : [];
    this.refreshMergedToolDefinitions();
  }

  setDreamToolDefinitions(definitions: JsonValue[] | undefined): void {
    this.dreamToolDefinitionsCache = Array.isArray(definitions) ? [...definitions] : [];
    this.refreshMergedToolDefinitions();
  }

  /** When enabled, `execute` exposes only `dreamToolDefinitionsCache` (no MCP/lazy/provider tools). */
  setDreamOnlyToolSurface(enabled: boolean): void {
    this.dreamOnlyToolSurface = enabled;
    this.refreshMergedToolDefinitions();
  }

  setLoopToolExposure(loopEnabled: boolean): void {
    this.loopToolExposureEnabled = loopEnabled;
    this.loopToolDefinitionsCache = loopEnabled ? buildFinishTaskHostToolDefinitions() : [];
    this.refreshMergedToolDefinitions();
  }

  setBackgroundTaskExposure(enabled: boolean): void {
    this.backgroundTasksEnabled = enabled;
    this.hostToolDefinitionsLoaded = false;
  }

  setSubagentExposure(enabled: boolean): void {
    this.subagentEnabled = enabled;
    this.hostToolDefinitionsLoaded = false;
  }

  setAgentModeToolExposure(agentMode: AgentMode): void {
    this.agentMode = agentMode;
    this.refreshMergedToolDefinitions();
  }

  setPlanModeToolExposure(planMode: boolean): void {
    this.setAgentModeToolExposure(planMode ? "plan" : "agent");
  }

  setApprovalLevel(level: LazyToolGatewayApprovalLevel): void {
    this.approvalLevel = level;
  }

  /** Per-session UI opener passed into each callTool; never stored on the shared McpService. */
  setMcpUiOpener(opener: McpUiOpener | undefined): void {
    this.mcpUiOpener = opener;
  }

  setLspHostBindings(bindings: LspHostBindings | undefined): void {
    this.lspBindings = bindings;
  }

  async setLspWorkspaceRoot(workspaceRoot: string): Promise<void> {
    await this.lsp?.dispose();
    this.lsp = undefined;
    if (!this.lspBindings) {
      this.refreshMergedToolDefinitions();
      return;
    }
    const lsp = new this.lspBindings.LspService(workspaceRoot);
    await lsp.probe();
    this.lsp = lsp.enabled ? lsp : undefined;
    this.refreshMergedToolDefinitions();
  }

  lspServiceSnapshot(): LspHostServiceInstance | undefined {
    return this.lsp;
  }

  async disposeLsp(): Promise<void> {
    await this.lsp?.dispose();
    this.lsp = undefined;
    this.refreshMergedToolDefinitions();
  }

  async refreshCaches(): Promise<void> {
    if (this.dreamOnlyToolSurface) {
      this.refreshMergedToolDefinitions();
      return;
    }
    if (!this.hostToolDefinitionsLoaded) {
      this.hostToolDefinitionsCache = buildBuiltinHostToolDefinitions({
        ...(this.localHostService
          ? this.localHostService.toolDefinitionEnvironment()
          : parseBuiltinHostToolDefinitionEnvironment(
              await this.peer.call<JsonValue>("host.builtinToolDefinitionEnvironment"),
            )),
        backgroundTasksEnabled: this.backgroundTasksEnabled,
        subagentEnabled: this.subagentEnabled,
      });
      this.hostToolDefinitionsLoaded = true;
    }

    this.mcp.ensureToolingCacheInBackground();
    this.refreshMergedToolDefinitions();
  }

  toolDefinitionsJson(): JsonValue {
    this.refreshSubagentLanguageModelSelectors();
    if (this.mcp.catalogRevision() !== this.mcpCatalogRevision) {
      this.refreshMergedToolDefinitions();
    }
    return this.toolDefinitionsCache;
  }

  async parseCommand(message: string): Promise<JsonValue> {
    if (this.localHostService) {
      return this.unwrapHostToolRequest(await this.localHostService.parseCommand(message));
    }

    return this.unwrapHostToolRequest(
      await this.peer.call<JsonValue>("host.parseCommand", { message }),
    );
  }

  private findCodeModeToolDescriptor(name: string): CodeModeToolDescriptor | undefined {
    const trimmed = name.trim();
    if (!trimmed) {
      return undefined;
    }
    const stripped = trimmed.startsWith("tools.") ? trimmed.slice("tools.".length) : trimmed;
    return this.codeModeToolDescriptorsCache.find(
      (descriptor) =>
        descriptor.canonicalName === trimmed ||
        descriptor.jsPath === stripped ||
        descriptor.toolName === stripped,
    );
  }

  async requestFromFunctionCall(name: string, argumentsJson: string): Promise<JsonValue> {
    const availableDefinitions = this.toolDefinitionsJson();
    if (name === EXECUTE_TOOL_NAME) {
      return parseExecuteToolRequest(argumentsJson) as unknown as JsonValue;
    }
    const availableNames = toolNamesFromDefinitions(availableDefinitions);
    const codeModeDescriptor = this.findCodeModeToolDescriptor(name);
    if (codeModeDescriptor) {
      const describeHint = codeModeDescriptor.lazy
        ? ` (call \`describe("${codeModeDescriptor.jsPath}")\` inside \`execute\` first to inspect its signature)`
        : "";
      throw new Error(
        `Tool "${name}" is not a top-level tool. Call it inside \`execute\` as \`await tools.${codeModeDescriptor.jsPath}({ ... })\`${describeHint}. Available top-level tools: ${availableNames.join(", ")}`,
      );
    }
    throwUnknownToolError(name, availableNames);
  }

  async requestFromCodeModeInnerCall(
    canonicalName: string,
    argumentsJson: string,
  ): Promise<JsonValue> {
    if (canonicalName === EXECUTE_TOOL_NAME) {
      throw new Error("Recursive execute calls are not allowed inside Code Mode.");
    }
    const lazyTarget = parseCodeModeLazyCanonicalName(canonicalName);
    if (lazyTarget) {
      if (lazyTarget.provider === "mcp") {
        let parsedArgs: JsonValue = {};
        try {
          parsedArgs = JSON.parse(argumentsJson) as JsonValue;
        } catch {
          parsedArgs = {};
        }
        const gatewayArgs = JSON.stringify({
          provider: "mcp",
          server: lazyTarget.server,
          tool: lazyTarget.tool,
          arguments: parsedArgs,
        });
        const localMcpRequest = await this.mcp.requestFromFunctionCall(
          TOOL_CALL_TOOL_NAME,
          gatewayArgs,
        );
        if (localMcpRequest) {
          return localMcpRequest;
        }
        throw new Error(`Unknown MCP tool: ${lazyTarget.server}/${lazyTarget.tool}`);
      }
      const entry = findBuiltInLazyToolIndexEntry(
        this.activeBuiltInLazyTools(),
        lazyTarget.server,
        lazyTarget.tool,
      );
      if (!entry) {
        throw new Error(`Unknown built-in tool: ${lazyTarget.server}/${lazyTarget.tool}`);
      }
      if (this.localHostService) {
        return this.unwrapHostToolRequest(
          await this.localHostService.requestFromFunctionCall(entry.toolName, argumentsJson),
        );
      }
      return this.unwrapHostToolRequest(
        await this.peer.call<JsonValue>("host.requestFromFunctionCall", {
          name: entry.toolName,
          argumentsJson,
        }),
      );
    }

    const innerDefinitions = this.codeModeToolDescriptors().map((descriptor) => ({
      type: "function",
      function: { name: descriptor.canonicalName },
    }));
    assertFinishTaskToolAllowed(canonicalName, this.loopToolExposureEnabled, innerDefinitions);
    assertAgentModeAllowsHostTool(canonicalName, this.agentMode, innerDefinitions);

    if (this.resolvedProviderToolsCache.executions.has(canonicalName)) {
      return createProviderToolExecutionRequest(canonicalName, argumentsJson);
    }

    const localMcpRequest = await this.mcp.requestFromFunctionCall(canonicalName, argumentsJson);
    if (localMcpRequest) {
      return localMcpRequest;
    }
    const lspRequest = requestFromGetDiagnosticsFunctionCall(canonicalName, argumentsJson);
    if (lspRequest) {
      return lspRequest;
    }
    if (this.localHostService) {
      return this.unwrapHostToolRequest(
        await this.localHostService.requestFromFunctionCall(canonicalName, argumentsJson),
      );
    }
    return this.unwrapHostToolRequest(
      await this.peer.call<JsonValue>("host.requestFromFunctionCall", {
        name: canonicalName,
        argumentsJson,
      }),
    );
  }

  async authorize(request: JsonValue): Promise<AuthorizationDecision> {
    if (isExecuteToolRequest(request)) {
      return { kind: "allowed" };
    }
    if (isProviderToolExecutionRequest(request)) {
      return { kind: "allowed" };
    }
    if (this.mcp.isFetchMcpResourceToolRequest(request)) {
      return { kind: "allowed" };
    }
    if (this.mcp.isLazyToolGatewayToolRequest(request)) {
      const accessDecision = await this.authorizeMcpAccess(request);
      if (accessDecision) {
        return accessDecision;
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
    if (this.mcp.isToolRequest(request)) {
      await this.mcp.authorizeToolRequest(request);
      return { kind: "allowed" };
    }

    if (isLspDiagnosticsToolRequest(request)) {
      return { kind: "allowed" };
    }

    if (this.localHostService) {
      return this.localHostService.authorize(request);
    }

    return this.peer.call<AuthorizationDecision>("host.authorize", {
      request: this.serializeRequest(request),
    });
  }

  /**
   * Only local built-in tools carry approval descriptors; MCP / lazy-gateway / LSP requests have
   * no rich approval form, and peer (remote bridge) mode has no describe RPC — those corners keep
   * the hook message-only form.
   */
  async describeApproval(request: JsonValue): Promise<ToolApprovalRequest | undefined> {
    if (isExecuteToolRequest(request)) {
      return undefined;
    }
    if (isProviderToolExecutionRequest(request)) {
      return undefined;
    }
    if (this.mcp.isFetchMcpResourceToolRequest(request)) {
      return undefined;
    }
    if (this.mcp.isLazyToolGatewayToolRequest(request)) {
      return undefined;
    }
    if (this.mcp.isToolRequest(request)) {
      return undefined;
    }
    if (isLspDiagnosticsToolRequest(request)) {
      return undefined;
    }
    if (!this.localHostService) {
      return undefined;
    }
    return this.localHostService.describeApproval?.(request);
  }

  async rememberApproval(
    target: PermissionMemoryTarget,
    scope: "session" | "config",
  ): Promise<void> {
    if (this.localHostService) {
      await this.localHostService.rememberApproval(target, scope);
      return;
    }

    await this.peer.call("host.rememberApproval", { target, scope });
  }

  async execute(request: JsonValue): Promise<ToolExecutionOutput> {
    if (isProviderToolExecutionRequest(request)) {
      return this.executeProviderTool(request);
    }
    if (this.mcp.isFetchMcpResourceToolRequest(request)) {
      return createToolExecutionTextOutput(
        await this.mcp.executeFetchMcpResourceToolRequest(request),
      );
    }
    if (this.mcp.isLazyToolGatewayToolRequest(request)) {
      const resolvedPaths = this.mcpAccessPaths.get(request);
      return this.mcp.executeLazyToolGatewayToolRequestWithUi(request, {
        ...this.mcpCallToolOptions(),
        access: { grants: this.mcpAccessGrants, ...(resolvedPaths ? { resolvedPaths } : {}) },
      });
    }
    if (this.mcp.isToolRequest(request)) {
      return this.executeLocalMcpTool(request);
    }

    if (isLspDiagnosticsToolRequest(request)) {
      return this.executeLspDiagnosticsTool(request);
    }

    if (this.localHostService) {
      const output = normalizeToolExecutionOutput(await this.localHostService.execute(request));
      return this.appendWriteDiagnostics(request, output);
    }

    const output = normalizeToolExecutionOutput(
      await this.peer.call<ToolExecutionOutput | string>("host.execute", {
        request: this.serializeRequest(request),
      }),
    );
    return this.appendWriteDiagnostics(request, output);
  }

  private appendWriteDiagnostics(
    request: JsonValue,
    output: ToolExecutionOutput,
  ): Promise<ToolExecutionOutput> {
    if (!this.lspBindings) {
      return Promise.resolve(output);
    }
    return this.lspBindings.appendLspDiagnosticsAfterWriteIfNeeded(this.lsp, request, output);
  }

  attachRequestMetadata(request: JsonValue, metadata: ToolRequestExecutionMetadata): JsonValue {
    if (!isJsonObject(request)) {
      return request;
    }

    let target: JsonValue = request;
    if (this.localHostService?.attachRequestMetadata) {
      target = this.unwrapHostToolRequest(
        this.localHostService.attachRequestMetadata(request, metadata),
      );
    }

    if (!isJsonObject(target)) {
      return target;
    }

    const existing = this.requestMetadata.get(target) ?? this.requestMetadata.get(request) ?? {};
    this.requestMetadata.set(target, {
      ...existing,
      ...(typeof metadata.toolCallId === "string" ? { toolCallId: metadata.toolCallId } : {}),
      ...(typeof metadata.toolName === "string" ? { toolName: metadata.toolName } : {}),
      ...(typeof metadata.subagentSessionId === "string"
        ? { subagentSessionId: metadata.subagentSessionId }
        : {}),
      ...(typeof metadata.subagentTitle === "string"
        ? { subagentTitle: metadata.subagentTitle }
        : {}),
      ...(typeof metadata.userInitiated === "boolean"
        ? { userInitiated: metadata.userInitiated }
        : {}),
    });
    return target;
  }

  shouldExecuteInBackground(request: JsonValue): boolean {
    if (this.mcp.isToolRequest(request)) {
      return true;
    }

    // Prefer local host policy (shell / web_fetch) over WeakMap
    // backgroundExecution, which is never set for in-process NodeHostToolService.
    if (this.localHostService?.shouldExecuteInBackground) {
      return this.localHostService.shouldExecuteInBackground(request);
    }

    if (isJsonObject(request) && (request.name === "shell" || request.name === "web_fetch")) {
      return true;
    }

    return this.resolveRequestMetadata(request)?.backgroundExecution ?? false;
  }

  backgroundStatusText(request: JsonValue): string | undefined {
    if (this.mcp.isToolRequest(request)) {
      return this.mcp.backgroundStatusText(request);
    }

    if (this.localHostService?.backgroundStatusText) {
      return this.localHostService.backgroundStatusText(request);
    }

    return this.resolveRequestMetadata(request)?.backgroundStatusText;
  }

  abortRunningShell(): void {
    this.localHostService?.abortRunningShell?.();
  }

  startMcpBackgroundRefresh(): void {
    this.mcp.startBackgroundRefreshInBackground(true);
    this.refreshMergedToolDefinitions();
  }

  mcpStatusSnapshot(): McpStatusSnapshot {
    return this.mcp.statusSnapshot();
  }

  mcpToolCatalogSnapshot() {
    const merged = mergeLazyToolCatalogSnapshots(
      this.mcp.catalogSnapshot(),
      this.activeBuiltInLazyTools(),
    );
    const reservedRootKeys = this.codeModeToolDescriptorsCache
      .filter((descriptor) => !descriptor.lazy && !descriptor.namespace)
      .map((descriptor) => descriptor.jsPath);
    if (reservedRootKeys.length === 0) {
      return merged;
    }
    return {
      ...merged,
      reservedRootKeys,
    };
  }

  async addMcpServer(name: string, config: JsonValue): Promise<string> {
    const result = await this.peer.call<string>("host.addMcpServer", { name, config });
    this.mcp.startBackgroundRefreshInBackground(true);
    this.refreshMergedToolDefinitions();
    return result;
  }

  async createMcpToolRequest(
    server: string,
    toolName: string,
    argsJson?: string,
  ): Promise<McpToolRequest> {
    return this.mcp.createToolRequest(server, toolName, argsJson);
  }

  async callMcpTool(server: string, toolName: string, argsJson?: string): Promise<JsonValue> {
    return this.mcp.callTool(server, toolName, argsJson, this.mcpCallToolOptions());
  }

  async callMcpAppTool(
    server: string,
    toolName: string,
    args?: Record<string, unknown>,
    options?: { approved?: boolean },
  ): Promise<JsonValue> {
    return this.mcp.callAppTool(server, toolName, args, {
      ...this.mcpCallToolOptions(),
      approvalLevel: this.approvalLevel,
      ...(options?.approved === true ? { approved: true } : {}),
    });
  }

  async readMcpAppResource(
    server: string,
    uri: string,
  ): Promise<import("../mcp/apps.js").McpAppResourcePayload> {
    return this.mcp.readAppResource(server, uri);
  }

  async listMcpServers(): Promise<JsonValue[]> {
    return this.mcp.listServers();
  }

  async inspectMcpServer(name: string): Promise<JsonValue> {
    return this.mcp.inspectServer(name);
  }

  async listMcpTools(name: string): Promise<JsonValue[]> {
    return this.mcp.listTools(name);
  }

  async listMcpResources(name: string): Promise<JsonValue[]> {
    return this.mcp.listResources(name);
  }

  async readMcpResource(name: string, uri: string): Promise<JsonValue> {
    return this.mcp.readResource(name, uri);
  }

  async listCachedMcpPrompts(name: string): Promise<JsonValue[]> {
    return this.mcp.listCachedPrompts(name);
  }

  async listMcpPrompts(name: string): Promise<JsonValue[]> {
    return this.mcp.listPrompts(name);
  }

  async getMcpPrompt(name: string, prompt: string, argsJson?: string): Promise<JsonValue> {
    return this.mcp.getPrompt(name, prompt, argsJson);
  }

  private unwrapHostToolRequest(value: JsonValue): JsonValue {
    if (!isJsonObject(value) || !("request" in value)) {
      return value;
    }

    const request = value.request;
    const metadata = hostToolRequestMetadata(value);
    if (isJsonObject(request) && metadata) {
      this.requestMetadata.set(request, metadata);
    }
    return request;
  }

  private serializeRequest(request: JsonValue): JsonValue {
    const metadata = this.resolveRequestMetadata(request);
    if (!metadata) {
      return request;
    }

    return {
      request,
      __hostMeta: {
        ...(typeof metadata.backgroundExecution === "boolean"
          ? { backgroundExecution: metadata.backgroundExecution }
          : {}),
        ...(typeof metadata.backgroundStatusText === "string"
          ? { backgroundStatusText: metadata.backgroundStatusText }
          : {}),
        ...(typeof metadata.toolCallId === "string" ? { toolCallId: metadata.toolCallId } : {}),
        ...(typeof metadata.toolName === "string" ? { toolName: metadata.toolName } : {}),
        ...(typeof metadata.subagentSessionId === "string"
          ? { subagentSessionId: metadata.subagentSessionId }
          : {}),
        ...(typeof metadata.subagentTitle === "string"
          ? { subagentTitle: metadata.subagentTitle }
          : {}),
        ...(typeof metadata.userInitiated === "boolean"
          ? { userInitiated: metadata.userInitiated }
          : {}),
      },
    };
  }

  private resolveRequestMetadata(request: JsonValue): HostToolRequestMetadata | undefined {
    if (!isJsonObject(request)) {
      return undefined;
    }

    return this.requestMetadata.get(request);
  }

  private async executeLocalMcpTool(request: McpToolRequest): Promise<ToolExecutionOutput> {
    const metadata = this.resolveRequestMetadata(request);

    try {
      const output = await this.mcp.executeToolRequestWithUi(request, this.mcpCallToolOptions());
      this.peer.notify("host.localToolExecuted", {
        request,
        output: output.summaryText,
        ...(metadata?.toolCallId === undefined ? {} : { toolCallId: metadata.toolCallId }),
        toolName: metadata?.toolName ?? "mcp_tool",
        ...(metadata?.subagentSessionId === undefined
          ? {}
          : { subagentSessionId: metadata.subagentSessionId }),
        ...(metadata?.subagentTitle === undefined ? {} : { subagentTitle: metadata.subagentTitle }),
      });
      return output;
    } catch (error) {
      const message = renderError(error);
      this.peer.notify("host.localToolFailed", {
        request,
        error: message,
        ...(metadata?.toolCallId === undefined ? {} : { toolCallId: metadata.toolCallId }),
        toolName: metadata?.toolName ?? "mcp_tool",
        ...(metadata?.subagentSessionId === undefined
          ? {}
          : { subagentSessionId: metadata.subagentSessionId }),
        ...(metadata?.subagentTitle === undefined ? {} : { subagentTitle: metadata.subagentTitle }),
      });
      throw error;
    }
  }

  /** Shares a root session's `spirit/access` grants; see McpAccessGrants. */
  setMcpAccessGrants(grants: McpAccessGrants): void {
    this.mcpAccessGrants = grants;
  }

  /**
   * `spirit/access` authorization for an MCP call, or undefined when the tool declares none.
   * Granted resources and workspace paths need no approval; a call that would need more than one
   * approval is refused so no approval is skipped.
   */
  private async authorizeMcpAccess(request: JsonValue): Promise<AuthorizationDecision | undefined> {
    if (!this.mcp.isLazyToolGatewayToolRequest(request)) {
      return undefined;
    }
    const target = lookupMcpToolCallTarget(request, (server, tool) => ({ server, tool }));
    const access = target ? this.mcp.lookupToolAccess(target.server, target.tool) : undefined;
    if (!target || !access) {
      return undefined;
    }
    const parsed = parseLazyToolGatewayArguments(request.name, request.argumentsJson);
    const args = isJsonObject(parsed.arguments ?? {})
      ? ((parsed.arguments ?? {}) as Record<string, JsonValue>)
      : undefined;
    if (!args) {
      return { kind: "denied", reason: "MCP tool arguments must be a JSON object" };
    }
    const approvals: AuthorizationDecision[] = [];

    if (access.scope) {
      const key = access.argument ? args[access.argument] : undefined;
      if (access.argument && (typeof key !== "string" || !key)) {
        return { kind: "denied", reason: `${access.argument} must be a non-empty string` };
      }
      const granted =
        typeof key === "string" && this.mcpAccessGrants.has(target.server, access.scope, key);
      if (!granted && this.approvalLevel !== "bypass-approval") {
        const subject = await this.mcp.resolveAccessSubject(target.server, target.tool, args);
        const titles = this.mcp.lookupToolDisplayTitles(target.server, target.tool);
        approvals.push({
          kind: "need-approval",
          approval: {
            kind: "mcp_access",
            server: target.server,
            subject,
            ...(titles?.serverTitle ? { serverTitle: titles.serverTitle } : {}),
          },
        });
      }
    }

    if (access.paths.length > 0) {
      if (!this.localHostService?.resolveReadFilePath) {
        return { kind: "denied", reason: "Local file paths are unavailable in this host." };
      }
      const resolvedPaths: Record<string, string | string[]> = {};
      for (const { argument } of access.paths) {
        const value = args[argument];
        if (value === undefined) continue;
        const values = Array.isArray(value) ? value : [value];
        if (!values.every((item): item is string => typeof item === "string" && item.length > 0)) {
          return { kind: "denied", reason: `${argument} must contain file paths` };
        }
        const canonical: string[] = [];
        for (const item of values) {
          canonical.push(await this.localHostService.resolveReadFilePath(item));
          const decision = await this.localHostService.authorize({ name: "read_file", path: item });
          if (decision.kind === "denied") return decision;
          if (decision.kind === "need-approval") approvals.push(decision);
        }
        resolvedPaths[argument] = Array.isArray(value) ? canonical : canonical[0]!;
      }
      this.mcpAccessPaths.set(request, resolvedPaths);
    }

    if (approvals.length > 1) {
      return {
        kind: "denied",
        reason:
          "This call needs several separate approvals (resource access and files outside the workspace). Use the resource in a call without outside files first, then pass one outside file per call.",
      };
    }
    return approvals[0] ?? { kind: "allowed" };
  }

  private mcpCallToolOptions(): McpCallToolOptions | undefined {
    return this.mcpUiOpener ? { uiOpener: this.mcpUiOpener } : undefined;
  }

  private activeBuiltInLazyTools(): BuiltInLazyToolIndexEntry[] {
    if (this.builtInLazyToolsCache.length === 0) {
      return [];
    }
    return this.builtInLazyToolsCache.filter((entry) => {
      if (this.agentMode === "ask" && entry.excludeFromAskMode) {
        return false;
      }
      if (
        entry.agentModeExposure === "agent" &&
        this.agentMode !== "agent" &&
        this.agentMode !== "debug"
      ) {
        return false;
      }
      return true;
    });
  }

  private refreshMergedToolDefinitions(): void {
    if (this.dreamOnlyToolSurface) {
      this.resolvedProviderToolsCache = EMPTY_RESOLVED_PROVIDER_TOOLS;
      const dreamDefinitions = applyHostToolDescriptionHints(
        [...this.dreamToolDefinitionsCache],
        this.hostToolDescriptionHints,
      );
      this.codeModeToolDescriptorsCache = buildCodeModeToolDescriptors({
        nonLazyFunctionDefinitions: Array.isArray(dreamDefinitions) ? dreamDefinitions : [],
      });
      this.toolDefinitionsCache = [
        buildExecuteHostToolDefinition({
          nonLazyTools: this.codeModeToolDescriptorsCache,
          hasLazyTools: false,
          backgroundTasksEnabled: false,
        }),
      ];
      return;
    }
    let hostDefinitions = this.hostToolDefinitionsCache;
    hostDefinitions = applySubagentLanguageModelSelectors(
      hostDefinitions,
      this.subagentLanguageModelSelectors,
    );
    if (!this.imageGenerationAvailable && Array.isArray(hostDefinitions)) {
      hostDefinitions = filterToolDefinitionByName(hostDefinitions, "generate_image");
    }
    if (!this.videoGenerationAvailable && Array.isArray(hostDefinitions)) {
      hostDefinitions = filterToolDefinitionByName(hostDefinitions, "generate_video");
    }
    const webFetchDisabled =
      this.webFetchEnabledOverride !== undefined
        ? !this.webFetchEnabledOverride
        : this.transportConfigForToolDefinitions?.webFetchEnabled === false;
    if (webFetchDisabled && Array.isArray(hostDefinitions)) {
      hostDefinitions = filterToolDefinitionByName(hostDefinitions, "web_fetch");
    }
    const useApplyPatch =
      this.modelProfileForToolDefinitions !== undefined
        ? this.modelProfileForToolDefinitions.applyPatch === true &&
          !isPlanAgentMode(this.agentMode)
        : this.transportConfigForToolDefinitions !== undefined &&
          shouldUseApplyPatchFileTools(this.transportConfigForToolDefinitions, {
            agentMode: this.agentMode,
          });
    if (useApplyPatch && Array.isArray(hostDefinitions)) {
      hostDefinitions = [
        ...filterLegacyHostFileToolDefinitions(hostDefinitions),
        buildApplyPatchFunctionToolDefinition(),
      ];
    }
    const planDefinitions = isPlanAgentMode(this.agentMode)
      ? buildPlanModeHostToolDefinitions(useApplyPatch ? "apply_patch" : "edit_file")
      : [];
    const mergedSandboxHostDefinitions = filterHostToolDefinitionsForAgentMode(
      Array.isArray(hostDefinitions)
        ? [
            ...hostDefinitions,
            ...this.loopToolDefinitionsCache,
            ...planDefinitions,
            ...this.todoToolDefinitionsCache,
          ]
        : [...this.loopToolDefinitionsCache, ...planDefinitions, ...this.todoToolDefinitionsCache],
      this.agentMode,
    );

    const lspDefinitions = this.lsp?.enabled
      ? buildLspHostToolDefinitions(this.lsp.readyProvidersForToolDefinitions())
      : [];
    const mcpDefinitions = this.mcp.toolDefinitionsJson();
    const activeBuiltInLazy = this.activeBuiltInLazyTools();
    this.mcpCatalogRevision = this.mcp.catalogRevision();

    const localSandboxDefinitions = mergeToolDefinitions(
      mergedSandboxHostDefinitions,
      mcpDefinitions,
      lspDefinitions,
    );
    const localSandboxNames = new Set(toolNamesFromDefinitions(localSandboxDefinitions));
    this.resolvedProviderToolsCache = resolveDeclaredProviderToolsSync(
      this.transportConfigForToolDefinitions,
      localSandboxNames,
    );

    const hostExecutedProviderToolDefinitions: JsonValue[] = [];
    const providerToolOutputSchemas = new Map<string, Record<string, unknown>>();
    for (const tool of this.resolvedProviderToolsCache.functionTools) {
      const execution = this.resolvedProviderToolsCache.executions.get(tool.function.name);
      if (!execution) {
        continue;
      }
      hostExecutedProviderToolDefinitions.push(tool);
      providerToolOutputSchemas.set(
        tool.function.name,
        buildProviderToolOutputSchema(execution.execute),
      );
    }

    const sandboxCandidateDefinitions = applyHostToolDescriptionHints(
      mergeToolDefinitions(localSandboxDefinitions, hostExecutedProviderToolDefinitions),
      this.hostToolDescriptionHints,
    );
    const sandboxNonLazyList = Array.isArray(sandboxCandidateDefinitions)
      ? sandboxCandidateDefinitions
      : [];
    this.codeModeToolDescriptorsCache = buildCodeModeToolDescriptors({
      nonLazyFunctionDefinitions: sandboxNonLazyList,
      ...(providerToolOutputSchemas.size > 0 ? { outputSchemas: providerToolOutputSchemas } : {}),
      mcpToolIndex: this.mcp.toolIndexEntries(),
      builtInLazyTools: activeBuiltInLazy,
    });

    const nonLazyDescriptors = this.codeModeToolDescriptorsCache.filter((d) => !d.lazy);
    const hasLazyTools = this.codeModeToolDescriptorsCache.some((d) => d.lazy);
    this.toolDefinitionsCache = [
      buildExecuteHostToolDefinition({
        nonLazyTools: nonLazyDescriptors,
        hasLazyTools,
        backgroundTasksEnabled: this.backgroundTasksEnabled,
      }),
    ];
  }

  private async executeProviderTool(
    request: ProviderToolExecutionRequest,
  ): Promise<ToolExecutionOutput> {
    const execution = this.resolvedProviderToolsCache.executions.get(request.name);
    if (!execution) {
      throw new Error(`Provider tool "${request.name}" is not available.`);
    }

    const display = this.resolvedProviderToolsCache.display.get(request.name);
    const label = display?.label?.trim() || execution.entry.label?.trim() || request.name;
    const suppressExpand = display?.suppressExpand === true || execution.entry.ui?.expand === false;
    const hostUi: ToolExecutionHostUi = {
      providerTool: {
        label,
        ...(suppressExpand ? { suppressExpand: true } : {}),
      },
    };

    const config = this.transportConfigForToolDefinitions;
    const result = await executeProviderToolCall(
      execution.execute,
      {
        toolName: request.name,
        argumentsJson: request.argumentsJson,
        ...(execution.parameters !== undefined ? { parameters: execution.parameters } : {}),
      },
      {
        apiBase: config && "baseUrl" in config ? (config.baseUrl ?? "") : "",
        apiKey: config && "apiKey" in config ? (config.apiKey ?? "") : "",
      },
    );

    if (result.kind === "failed") {
      return {
        content: createLlmMessageContentFromText(result.error),
        summaryText: result.error,
        execution: { failed: true },
        hostUi,
      };
    }

    return {
      content: createLlmMessageContentFromText(result.content),
      summaryText: result.content,
      hostUi,
    };
  }

  private refreshSubagentLanguageModelSelectors(): void {
    const resolved = this.subagentLanguageModelSelectorResolver?.() ?? [];
    const next = [...new Set(resolved.map((selector) => selector.trim()).filter(Boolean))].sort();
    if (
      next.length === this.subagentLanguageModelSelectors.length &&
      next.every((selector, index) => selector === this.subagentLanguageModelSelectors[index])
    ) {
      return;
    }
    this.subagentLanguageModelSelectors = next;
    this.refreshMergedToolDefinitions();
  }

  private async executeLspDiagnosticsTool(
    request: LspDiagnosticsToolRequest,
  ): Promise<ToolExecutionOutput> {
    if (!this.lsp?.enabled) {
      throw new Error(
        "get_diagnostics is not available because no language server is installed for this workspace",
      );
    }
    const result = await executeGetDiagnostics(this.lsp, request.paths);
    return createToolExecutionTextOutput(result);
  }
}

export interface ProviderToolExecutionRequest {
  [key: string]: JsonValue;
  kind: "providerTool";
  name: string;
  argumentsJson: string;
}

export function isProviderToolExecutionRequest(
  value: JsonValue,
): value is ProviderToolExecutionRequest {
  return (
    isJsonObject(value) &&
    value.kind === "providerTool" &&
    typeof value.name === "string" &&
    typeof value.argumentsJson === "string"
  );
}

function createProviderToolExecutionRequest(
  name: string,
  argumentsJson: string,
): ProviderToolExecutionRequest {
  let parsedArgs: Record<string, JsonValue> = {};
  try {
    const parsed = JSON.parse(argumentsJson) as JsonValue;
    if (isJsonObject(parsed)) {
      parsedArgs = parsed;
    }
  } catch {
    // Invalid JSON arguments are validated fail-fast inside executeProviderToolCall.
  }
  return {
    ...parsedArgs,
    kind: "providerTool",
    name,
    argumentsJson,
  };
}

function normalizeToolExecutionOutput(output: ToolExecutionOutput | string): ToolExecutionOutput {
  return typeof output === "string" ? createToolExecutionTextOutput(output) : output;
}

function hostToolRequestMetadata(request: JsonValue): HostToolRequestMetadata | undefined {
  if (typeof request !== "object" || request === null || Array.isArray(request)) {
    return undefined;
  }

  const candidate = request.__hostMeta;
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    return undefined;
  }

  return {
    ...(typeof candidate.backgroundExecution === "boolean"
      ? { backgroundExecution: candidate.backgroundExecution }
      : {}),
    ...(typeof candidate.backgroundStatusText === "string"
      ? { backgroundStatusText: candidate.backgroundStatusText }
      : {}),
    ...(typeof candidate.toolCallId === "string" ? { toolCallId: candidate.toolCallId } : {}),
    ...(typeof candidate.toolName === "string" ? { toolName: candidate.toolName } : {}),
    ...(typeof candidate.subagentSessionId === "string"
      ? { subagentSessionId: candidate.subagentSessionId }
      : {}),
    ...(typeof candidate.subagentTitle === "string"
      ? { subagentTitle: candidate.subagentTitle }
      : {}),
    ...(typeof candidate.userInitiated === "boolean"
      ? { userInitiated: candidate.userInitiated }
      : {}),
  };
}

function isJsonObject(value: JsonValue): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mergeToolDefinitions(
  hostDefinitions: JsonValue,
  ...additionalDefinitions: JsonValue[][]
): JsonValue {
  const merged = Array.isArray(hostDefinitions) ? [...hostDefinitions] : [];
  for (const definitions of additionalDefinitions) {
    merged.push(...definitions);
  }
  const seenNames = new Set<string>();

  return merged.filter((definition) => {
    const name = toolDefinitionName(definition);
    if (!name) {
      return true;
    }
    if (seenNames.has(name)) {
      return false;
    }
    seenNames.add(name);
    return true;
  });
}

function filterToolDefinitionByName(definitions: JsonValue, excludedName: string): JsonValue {
  if (!Array.isArray(definitions)) {
    return definitions;
  }
  return definitions.filter((definition) => toolDefinitionName(definition) !== excludedName);
}

function toolDefinitionName(value: JsonValue): string | undefined {
  if (!isJsonObject(value)) {
    return undefined;
  }

  const candidateFunction = value.function ?? null;
  if (!isJsonObject(candidateFunction)) {
    return undefined;
  }

  return typeof candidateFunction.name === "string" ? candidateFunction.name : undefined;
}

function renderError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function parseBuiltinHostToolDefinitionEnvironment(
  value: JsonValue,
): BuiltinHostToolDefinitionEnvironment {
  if (!isJsonObject(value)) {
    throw new Error("host.builtinToolDefinitionEnvironment must return a JSON object");
  }

  const shellDisplayName =
    typeof value.shellDisplayName === "string" && value.shellDisplayName.trim().length > 0
      ? value.shellDisplayName.trim()
      : "the current shell";
  const commandParameterDescription =
    typeof value.commandParameterDescription === "string" &&
    value.commandParameterDescription.trim().length > 0
      ? value.commandParameterDescription.trim()
      : "The command to execute in the current shell.";

  return {
    shellDisplayName,
    commandParameterDescription,
  };
}
