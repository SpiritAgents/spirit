import type { CodeModeToolDescriptor } from "@spiritagent/code-mode";
import { EXECUTE_TOOL_NAME } from "../code-mode-config.js";
import {
  buildCodeModeToolDescriptors,
  buildExecuteHostToolDefinition,
  isExecuteToolRequest,
  parseCodeModeLazyCanonicalName,
  parseExecuteToolRequest,
} from "../code-mode.js";
import { describeError } from "../errors.js";
import { isJsonObject } from "../json-guards.js";
import type {
  AuthorizationDecision,
  JsonValue,
  McpStatusSnapshot,
  PermissionMemoryTarget,
  ToolApprovalRequest,
  ToolDefinition,
  ToolExecutionOutput,
  ToolRequestExecutionMetadata,
  ToolExecutor,
} from "../ports.js";
import { createToolExecutionTextOutput } from "../ports.js";
import {
  buildApplyPatchToolDefinition,
  filterStandardHostFileToolDefinitions,
} from "../apply-patch-eligibility.js";
import {
  buildBuiltinHostToolDefinitions,
  type BuiltinHostToolDefinitionEnvironment,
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
import type { ActiveMcpProviderContext } from "../mcp/provider.js";
import type { ActiveMcpSessionContext } from "../mcp/session.js";
import type { McpToolIndexEntry, ToolAgentMcpResourceCatalogEntry } from "../mcp/types.js";
import type { McpPromptCatalogEntry } from "../mcp/tooling-cache.js";
import type { McpGetPromptResult, McpReadResourceResult } from "../mcp/client.js";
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
  signal?: AbortSignal;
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
  attachRequestMetadata?(request: JsonValue, metadata: ToolRequestExecutionMetadata): JsonValue;
  shouldExecuteInBackground?(request: JsonValue): boolean;
  backgroundStatusText?(request: JsonValue): string | undefined;
  abortRunningShell?(): void;
  setTodoScope?(scope: { sessionId: string } | undefined): void;
  /** Resolve and authorize together so MCP cannot receive a different target. */
  authorizeReadFilePath?(
    path: string,
    allowGeneratedMedia?: boolean,
  ): Promise<{ canonicalPath: string; decision: AuthorizationDecision }>;
}

export class HostToolExecutorProxy implements ToolExecutor<JsonValue> {
  private mcpAccessGrants = new McpAccessGrants();
  private readonly mcpAccess = new WeakMap<
    object,
    Omit<NonNullable<McpCallToolOptions["access"]>, "grants">
  >();
  private hostToolDefinitionsCache: ToolDefinition[] = [];
  private todoToolDefinitionsCache: ToolDefinition[] = [];
  private dreamToolDefinitionsCache: ToolDefinition[] = [];
  private dreamOnlyToolSurface = false;
  private hostToolDefinitionsLoaded = false;
  private backgroundTasksEnabled = false;
  private builtInLazyToolsCache: BuiltInLazyToolIndexEntry[] = [];
  private codeModeToolDescriptorsCache: CodeModeToolDescriptor[] = [];
  private toolDefinitionsCache: ToolDefinition[] = [];
  private readonly requestMetadata = new WeakMap<object, HostToolRequestMetadata>();
  private readonly mcp: McpService;
  private lspBindings: LspHostBindings | undefined;
  private lsp: LspHostServiceInstance | undefined;
  private localHostService: LocalHostToolService | undefined;
  private approvalLevel: LazyToolGatewayApprovalLevel = "default";
  private modelProfileForToolDefinitions:
    | import("@spiritagent/provider").ResolvedModelProfile
    | undefined;
  private webFetchEnabledOverride: boolean | undefined;
  private mcpCatalogRevision = -1;
  private toolDefinitionsDirty = true;
  private lastLspProviderKey = "";
  private mcpUiOpener: McpUiOpener | undefined;
  private activeProvider: ActiveMcpProviderContext | undefined;
  private activeSession: ActiveMcpSessionContext | undefined;
  private localeResolver: (() => string) | undefined;

  constructor(
    protected readonly peer: JsonRpcPeer,
    mcp?: McpService,
  ) {
    // Hosts inject file-backed MCP configuration. The SDK-only default is empty.
    this.mcp = mcp ?? new McpService();
  }

  /** Sets the resolved model profile used to drive declaration-based tool selection (`apply_patch`). */
  setModelProfile(profile: import("@spiritagent/provider").ResolvedModelProfile | undefined): void {
    this.modelProfileForToolDefinitions = profile;
    this.toolDefinitionsDirty = true;
  }

  /** Sets the active session provider context used for `spirit/provider` MCP isolation and routing. */
  setActiveProvider(provider: ActiveMcpProviderContext | undefined): void {
    this.activeProvider = provider;
    this.toolDefinitionsDirty = true;
  }

  /** Sets the active caller session context forwarded via `_meta["spirit/session"]` to authorized extension MCP servers. */
  setActiveSession(session: ActiveMcpSessionContext | undefined): void {
    this.activeSession = session;
  }

  /** Supplies the current locale for extension approvals and progress cards. */
  setLocaleResolver(resolver: (() => string) | undefined): void {
    this.localeResolver = resolver;
  }

  /** Explicitly toggles `web_fetch` tool exposure. */
  setWebFetchEnabled(enabled: boolean): void {
    this.webFetchEnabledOverride = enabled;
    this.toolDefinitionsDirty = true;
  }

  setBuiltInLazyTools(entries: readonly BuiltInLazyToolIndexEntry[] | undefined): void {
    this.builtInLazyToolsCache = Array.isArray(entries) ? [...entries] : [];
    this.toolDefinitionsDirty = true;
  }

  codeModeToolDescriptors(): readonly CodeModeToolDescriptor[] {
    this.ensureMergedToolDefinitionsFresh();
    return this.codeModeToolDescriptorsCache;
  }

  setLocalHostService(service: LocalHostToolService | undefined): void {
    this.localHostService = service;
    this.hostToolDefinitionsLoaded = false;
    this.hostToolDefinitionsCache = [];
    this.toolDefinitionsDirty = true;
  }

  setTodoToolDefinitions(definitions: readonly ToolDefinition[] | undefined): void {
    this.todoToolDefinitionsCache = definitions ? [...definitions] : [];
    this.toolDefinitionsDirty = true;
  }

  setDreamToolDefinitions(definitions: readonly ToolDefinition[] | undefined): void {
    this.dreamToolDefinitionsCache = definitions ? [...definitions] : [];
    this.toolDefinitionsDirty = true;
  }

  /** When enabled, `execute` exposes only `dreamToolDefinitionsCache` (no MCP/lazy/provider tools). */
  setDreamOnlyToolSurface(enabled: boolean): void {
    this.dreamOnlyToolSurface = enabled;
    this.toolDefinitionsDirty = true;
  }

  setBackgroundTaskExposure(enabled: boolean): void {
    if (this.backgroundTasksEnabled === enabled) {
      return;
    }
    this.backgroundTasksEnabled = enabled;
    this.hostToolDefinitionsLoaded = false;
    this.toolDefinitionsDirty = true;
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
      this.toolDefinitionsDirty = true;
      return;
    }
    const lsp = new this.lspBindings.LspService(workspaceRoot);
    await lsp.probe();
    this.lsp = lsp.enabled ? lsp : undefined;
    this.toolDefinitionsDirty = true;
  }

  lspServiceSnapshot(): LspHostServiceInstance | undefined {
    return this.lsp;
  }

  async disposeLsp(): Promise<void> {
    await this.lsp?.dispose();
    this.lsp = undefined;
    this.toolDefinitionsDirty = true;
  }

  async refreshCaches(): Promise<void> {
    if (this.dreamOnlyToolSurface) {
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
      });
      this.hostToolDefinitionsLoaded = true;
      this.toolDefinitionsDirty = true;
    }

    this.mcp.ensureToolingCacheInBackground();
  }

  toolDefinitionsJson(): readonly ToolDefinition[] {
    this.ensureMergedToolDefinitionsFresh();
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
      const parsed = parseExecuteToolRequest(argumentsJson);
      return {
        name: parsed.name,
        code: parsed.code,
        ...(parsed.background
          ? {
              background: {
                ...(parsed.background.type !== undefined ? { type: parsed.background.type } : {}),
                ...(parsed.background.delay !== undefined
                  ? { delay: parsed.background.delay }
                  : {}),
              },
            }
          : {}),
      };
    }
    const availableNames = toolNamesFromDefinitions(availableDefinitions);
    const codeModeDescriptor = this.findCodeModeToolDescriptor(name);
    if (codeModeDescriptor) {
      const describeHint = codeModeDescriptor.lazy
        ? ` (call \`describe("${codeModeDescriptor.jsPath}")\` inside \`execute\` first to inspect its signature)`
        : "";
      throw new Error(
        `Tool "${name}" is not a direct tool. Call it inside \`execute\` as \`await tools.${codeModeDescriptor.jsPath}({ ... })\`${describeHint}. Available direct tools: ${availableNames.join(", ")}`,
      );
    }
    throwUnknownToolError(name, availableNames, { availableLabel: "direct tools" });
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
        let parsedArgs: JsonValue;
        try {
          parsedArgs = JSON.parse(argumentsJson) as JsonValue;
        } catch (error) {
          throw new Error(
            `Invalid JSON arguments for MCP tool ${lazyTarget.server}/${lazyTarget.tool}: ${describeError(error)}`,
          );
        }
        if (!isJsonObject(parsedArgs)) {
          throw new Error(
            `Arguments for MCP tool ${lazyTarget.server}/${lazyTarget.tool} must be a JSON object`,
          );
        }
        return this.requestFromMcpCall(lazyTarget.server, lazyTarget.tool, parsedArgs);
      }
      const entry = findBuiltInLazyToolIndexEntry(
        this.builtInLazyToolsCache,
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

  /** The same scoped gateway serves both Code Mode and externally hosted turns. */
  async requestFromMcpCall(
    server: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<JsonValue> {
    const request = await this.mcp.requestFromFunctionCall(
      TOOL_CALL_TOOL_NAME,
      JSON.stringify({ provider: "mcp", server, tool, arguments: args }),
    );
    if (!request) throw new Error(`Unknown MCP tool: ${server}/${tool}`);
    return request;
  }

  async discoverModelMcpTools(signal: AbortSignal): Promise<readonly McpToolIndexEntry[]> {
    if (this.dreamOnlyToolSurface) return [];
    await this.mcp.waitForInitialToolingCache(undefined, signal);
    signal.throwIfAborted();
    return this.modelMcpTools();
  }

  modelMcpTools(): readonly McpToolIndexEntry[] {
    if (this.dreamOnlyToolSurface) return [];
    const visible = new Map<string, boolean>();
    return this.mcp.toolIndexEntries({ activeProvider: this.activeProvider }).filter((entry) => {
      if (entry.ui?.appOnly) return false;
      if (!visible.has(entry.server)) {
        visible.set(
          entry.server,
          this.mcp.isServerVisibleForProvider(entry.server, this.activeProvider),
        );
      }
      return visible.get(entry.server);
    });
  }

  modelMcpCatalog(): {
    resources: ReadonlyMap<string, readonly ToolAgentMcpResourceCatalogEntry[]>;
    prompts: ReadonlyMap<string, readonly McpPromptCatalogEntry[]>;
  } {
    if (this.dreamOnlyToolSurface) return { resources: new Map(), prompts: new Map() };
    const filter = { activeProvider: this.activeProvider };
    const resources = new Map<string, readonly ToolAgentMcpResourceCatalogEntry[]>();
    for (const server of this.mcp.catalogSnapshot(filter).servers) {
      if (server.resources.length) resources.set(server.name, server.resources);
    }
    return { resources, prompts: this.mcp.modelPromptCatalog(filter) };
  }

  /** MCP peers need the original contents, including blobs omitted from Code Mode summaries. */
  async readModelMcpResource(
    server: string,
    uri: string,
    signal: AbortSignal,
  ): Promise<McpReadResourceResult> {
    if (this.dreamOnlyToolSurface) throw new Error("MCP resources are unavailable.");
    await this.mcp.assertResourceReadable(server, uri, { activeProvider: this.activeProvider });
    signal.throwIfAborted();
    return this.mcp.readResource(server, uri, {
      activeProvider: this.activeProvider,
      enforceProviderScope: true,
      signal,
    });
  }

  async getModelMcpPrompt(
    server: string,
    name: string,
    args: Record<string, string> | undefined,
    signal: AbortSignal,
  ): Promise<McpGetPromptResult> {
    if (this.dreamOnlyToolSurface) throw new Error("MCP prompts are unavailable.");
    await this.mcp.ensureToolingCache(server);
    signal.throwIfAborted();
    return this.mcp.getPrompt(server, name, JSON.stringify(args), {
      activeProvider: this.activeProvider,
      signal,
    });
  }

  async authorize(request: JsonValue): Promise<AuthorizationDecision> {
    if (isExecuteToolRequest(request)) {
      return { kind: "allowed" };
    }
    if (
      isJsonObject(request) &&
      request.kind === "getMcpPrompt" &&
      typeof request.server === "string"
    ) {
      await this.mcp.ensureToolingCache(request.server);
      const prompts = this.modelMcpCatalog().prompts.get(request.server);
      return prompts?.some((entry) => entry.name === request.name)
        ? { kind: "allowed" }
        : { kind: "denied", reason: "Unknown or unavailable MCP prompt." };
    }
    if (this.mcp.isFetchMcpResourceToolRequest(request)) {
      await this.mcp.ensureToolingCache(request.server);
      if (
        !this.mcp.isResourceAllowedForProvider(request.server, request.uri, this.activeProvider)
      ) {
        return {
          kind: "denied",
          reason: `MCP resource ${request.server}/${request.uri} is not available for the active provider`,
        };
      }
      return { kind: "allowed" };
    }
    if (this.mcp.isLazyToolGatewayToolRequest(request)) {
      const target = lookupMcpToolCallTarget(request, (server, tool) => ({ server, tool }));
      await this.mcp.ensureToolingCache(target?.server);
      if (
        target &&
        !this.mcp.isToolAllowedForProvider(target.server, target.tool, this.activeProvider)
      ) {
        return {
          kind: "denied",
          reason: `MCP tool ${target.server}/${target.tool} is not available for the active provider`,
        };
      }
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
      await this.mcp.ensureToolingCache(request.server);
      if (
        !this.mcp.isToolAllowedForProvider(request.server, request.toolName, this.activeProvider)
      ) {
        return {
          kind: "denied",
          reason: `MCP tool ${request.server}/${request.toolName} is not available for the active provider`,
        };
      }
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

  /** A hook can require a preview even when normal authorization was bypassed. */
  async describeApproval(request: JsonValue): Promise<ToolApprovalRequest | undefined> {
    if (isExecuteToolRequest(request)) {
      return undefined;
    }
    if (isJsonObject(request) && request.kind === "getMcpPrompt") return undefined;
    if (this.mcp.isFetchMcpResourceToolRequest(request)) {
      return undefined;
    }
    if (this.mcp.isLazyToolGatewayToolRequest(request)) {
      const decision = await this.authorizeMcpAccess(request, true);
      if (decision?.kind === "denied") throw new Error(decision.reason);
      return decision?.kind === "need-approval" ? decision.approval : undefined;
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
    if (this.mcp.isFetchMcpResourceToolRequest(request)) {
      return createToolExecutionTextOutput(
        await this.mcp.executeFetchMcpResourceToolRequest(request, {
          activeProvider: this.activeProvider,
        }),
      );
    }
    if (this.mcp.isLazyToolGatewayToolRequest(request)) {
      const access = this.mcpAccess.get(request);
      this.mcpAccess.delete(request);
      const metadata = this.resolveRequestMetadata(request);
      return this.mcp.executeLazyToolGatewayToolRequestWithUi(request, {
        ...this.mcpCallToolOptions(metadata?.toolCallId),
        ...(metadata?.signal ? { signal: metadata.signal } : {}),
        access: { grants: this.mcpAccessGrants, ...access },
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

    const access = this.mcpAccess.get(request);
    if (access && target !== request) {
      this.mcpAccess.set(target, access);
      this.mcpAccess.delete(request);
    }

    const existing = this.requestMetadata.get(target) ?? this.requestMetadata.get(request) ?? {};
    this.requestMetadata.set(target, {
      ...existing,
      ...(metadata.signal ? { signal: metadata.signal } : {}),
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
    this.toolDefinitionsDirty = true;
  }

  mcpStatusSnapshot(): McpStatusSnapshot {
    return this.mcp.statusSnapshot();
  }

  mcpToolCatalogSnapshot() {
    this.ensureMergedToolDefinitionsFresh();
    const merged = mergeLazyToolCatalogSnapshots(
      this.mcp.catalogSnapshot({ activeProvider: this.activeProvider }),
      this.builtInLazyToolsCache,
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
    this.toolDefinitionsDirty = true;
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
    return this.mcp.readAppResource(server, uri, {
      activeProvider: this.activeProvider,
      enforceProviderScope: true,
    });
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
    return this.mcp.readResource(name, uri, {
      activeProvider: this.activeProvider,
      enforceProviderScope: true,
    });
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
      const output = await this.mcp.executeToolRequestWithUi(
        request,
        this.mcpCallToolOptions(metadata?.toolCallId),
      );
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
      const message = describeError(error);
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
  private async authorizeMcpAccess(
    request: JsonValue,
    previewOnly = false,
  ): Promise<AuthorizationDecision | undefined> {
    if (!this.mcp.isLazyToolGatewayToolRequest(request)) {
      return undefined;
    }
    if (!previewOnly) this.mcpAccess.delete(request);
    const pending = this.mcpAccess.get(request) ?? {};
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

    if (access.grant) {
      let alreadyGranted = false;
      if (access.grant.kind === "resource") {
        const key = args[access.grant.argument];
        if (typeof key !== "string" || !key) {
          return {
            kind: "denied",
            reason: `${access.grant.argument} must be a non-empty string`,
          };
        }
        alreadyGranted = this.mcpAccessGrants.has(target.server, access.grant.scope, key);
      }
      const bypass = this.approvalLevel === "bypass-approval";
      const resolveInBypass = access.grant.kind === "per-call" && access.grant.resolveInBypass;
      if (previewOnly || (!alreadyGranted && (!bypass || resolveInBypass))) {
        const resolved =
          pending.resolution ??
          (await this.mcp.resolveAccess(target.server, target.tool, args, {
            locale: this.resolveLocale(),
            ...(this.activeSession ? { activeSession: this.activeSession } : {}),
          }));
        // Only an actual approval may carry a preview token into an extension call.
        if (resolved.skip || previewOnly || !bypass || resolved.requireConfirmation)
          pending.resolution = resolved;
        if (!resolved.skip && pending.resolution) {
          const titles = this.mcp.lookupToolDisplayTitles(target.server, target.tool);
          approvals.push({
            kind: "need-approval",
            approval: {
              kind: "mcp_access",
              server: target.server,
              ...(resolved.requireConfirmation ? { requireConfirmation: true } : {}),
              title: resolved.title,
              ...(resolved.primaryText ? { primaryText: resolved.primaryText } : {}),
              ...(resolved.body ? { body: resolved.body } : {}),
              ...(resolved.requestedApprovalLevel
                ? { requestedApprovalLevel: resolved.requestedApprovalLevel }
                : {}),
              ...(resolved.notificationBody ? { notificationBody: resolved.notificationBody } : {}),
              ...(titles?.serverTitle ? { serverTitle: titles.serverTitle } : {}),
            },
          });
        }
      }
    }

    if (!previewOnly && access.paths.length > 0) {
      if (!this.localHostService?.authorizeReadFilePath) {
        return { kind: "denied", reason: "Local file paths are unavailable in this host." };
      }
      const reference = this.mcp.lookupModelReference(target.server, target.tool);
      const resolvedPaths: Record<string, string | string[]> = {};
      for (const { argument } of access.paths) {
        const value = args[argument];
        if (value === undefined) continue;
        const values = Array.isArray(value) ? value : [value];
        if (!values.every((item): item is string => typeof item === "string" && item.length > 0)) {
          return { kind: "denied", reason: `${argument} must contain file paths` };
        }
        // Only model reference arrays are reopened and validated by the provider runtime.
        const isReference = reference?.argument === argument && Array.isArray(value);
        if (isReference) pending.modelReference = reference;
        const canonical: string[] = [];
        for (const item of values) {
          const { canonicalPath, decision } = await this.localHostService.authorizeReadFilePath(
            item,
            isReference,
          );
          canonical.push(canonicalPath);
          if (decision.kind === "denied") return decision;
          if (decision.kind === "need-approval") approvals.push(decision);
        }
        resolvedPaths[argument] = Array.isArray(value) ? canonical : canonical[0]!;
      }
      pending.resolvedPaths = resolvedPaths;
    }

    if (approvals.length > 1) {
      return {
        kind: "denied",
        reason:
          "This call needs several separate approvals (resource access and files outside the workspace). Use the resource in a call without outside files first, then pass one outside file per call.",
      };
    }
    this.mcpAccess.set(request, pending);
    return approvals[0] ?? { kind: "allowed" };
  }

  private resolveLocale(): string {
    const resolved = this.localeResolver?.()?.trim();
    return resolved || "en-US";
  }

  private mcpCallToolOptions(toolCallId?: string): McpCallToolOptions {
    return {
      ...(this.mcpUiOpener ? { uiOpener: this.mcpUiOpener } : {}),
      ...(this.activeProvider ? { activeProvider: this.activeProvider } : {}),
      ...(this.activeSession
        ? { activeSession: { ...this.activeSession, ...(toolCallId ? { toolCallId } : {}) } }
        : {}),
      enforceProviderScope: true,
    };
  }

  private currentLspToolDefinitionsKey(): string {
    if (!this.lsp?.enabled) {
      return "";
    }
    const providers = this.lsp.readyProvidersForToolDefinitions();
    if (providers.length === 0) {
      return "enabled:";
    }
    let key = "enabled:";
    for (const provider of providers) {
      key += `${provider.displayName}|${provider.languageLabels.join(",")}|${provider.extensions.join(",")};`;
    }
    return key;
  }

  private ensureMergedToolDefinitionsFresh(): void {
    if (this.dreamOnlyToolSurface) {
      if (this.toolDefinitionsDirty) {
        this.refreshMergedToolDefinitions();
      }
      return;
    }
    const lspKey = this.currentLspToolDefinitionsKey();
    if (
      this.toolDefinitionsDirty ||
      this.mcp.catalogRevision() !== this.mcpCatalogRevision ||
      lspKey !== this.lastLspProviderKey
    ) {
      this.refreshMergedToolDefinitions(lspKey);
    }
  }

  private refreshMergedToolDefinitions(lspKey?: string): void {
    this.toolDefinitionsDirty = false;
    if (this.dreamOnlyToolSurface) {
      this.codeModeToolDescriptorsCache = buildCodeModeToolDescriptors({
        nonLazyFunctionDefinitions: this.dreamToolDefinitionsCache,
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
    const webFetchDisabled = this.webFetchEnabledOverride === false;
    if (webFetchDisabled) {
      hostDefinitions = filterToolDefinitionByName(hostDefinitions, "web_fetch");
    }
    if (this.modelProfileForToolDefinitions?.applyPatch === true) {
      hostDefinitions = [
        ...filterStandardHostFileToolDefinitions(hostDefinitions),
        buildApplyPatchToolDefinition(),
      ];
    }
    const lspDefinitions = this.lsp?.enabled
      ? buildLspHostToolDefinitions(this.lsp.readyProvidersForToolDefinitions())
      : [];
    this.lastLspProviderKey = lspKey ?? this.currentLspToolDefinitionsKey();
    const mcpDefinitions = this.mcp.toolDefinitionsJson({
      activeProvider: this.activeProvider,
    });
    this.mcpCatalogRevision = this.mcp.catalogRevision();

    const localSandboxDefinitions = mergeToolDefinitions(
      [...hostDefinitions, ...this.todoToolDefinitionsCache],
      mcpDefinitions,
      lspDefinitions,
    );

    this.codeModeToolDescriptorsCache = buildCodeModeToolDescriptors({
      nonLazyFunctionDefinitions: localSandboxDefinitions,
      mcpToolIndex: this.mcp.toolIndexEntries({ activeProvider: this.activeProvider }),
      builtInLazyTools: this.builtInLazyToolsCache,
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

function mergeToolDefinitions(
  hostDefinitions: readonly ToolDefinition[],
  ...additionalDefinitions: readonly (readonly ToolDefinition[])[]
): ToolDefinition[] {
  const merged = [...hostDefinitions];
  for (const definitions of additionalDefinitions) {
    merged.push(...definitions);
  }
  const seenNames = new Set<string>();

  return merged.filter((definition) => {
    if (!definition.name) {
      return true;
    }
    if (seenNames.has(definition.name)) {
      return false;
    }
    seenNames.add(definition.name);
    return true;
  });
}

function filterToolDefinitionByName(
  definitions: readonly ToolDefinition[],
  excludedName: string,
): ToolDefinition[] {
  return definitions.filter((definition) => definition.name !== excludedName);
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
