import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { isAbsolute, join } from "node:path";

import {
  createToolExecutionTextOutput,
  type JsonValue,
  type ToolExecutionMcpAppUi,
  type ToolExecutionOutput,
} from "../ports.js";
import {
  buildFetchMcpResourceDefinition,
  createMcpLazyToolGatewayBackend,
  executeFetchMcpResourceCall,
  executeLazyToolGatewayCall,
  isFetchMcpResourceToolName,
  isFetchMcpResourceToolRequest as isFetchMcpResourceToolRequestValue,
  isLazyToolGatewayToolName,
  isLazyToolGatewayToolRequest as isLazyToolGatewayToolRequestValue,
  mcpToolCallSkipsApproval,
  parseFetchMcpResourceArguments,
  parseLazyToolGatewayArguments,
  TOOL_CALL_TOOL_NAME,
  type LazyToolGatewayApprovalLevel,
} from "../tool-gateway/index.js";
import {
  MCP_APP_MAX_CONCURRENCY_PER_SERVER,
  extractResourceUriFromToolResult,
  isMcpAppHtmlMimeType,
  isMcpAppUiResource,
  parseMcpAppResourceResult,
  parseMcpToolUiMeta,
  type McpAppResourcePayload,
  type McpToolUiMeta,
} from "./apps.js";
import {
  resolveEnvRecord,
  mergeMcpConfigFiles,
  mcpServerScopesFromFiles,
  type McpConfigScope,
  normalizeMcpServerConfig,
} from "./config.js";
import { SdkMcpConnection } from "./client.js";
import {
  aggregateListedResourcesForServer,
  buildMcpToolCatalogSnapshot,
  findResourceIndexEntry,
} from "./catalog-snapshot.js";
import { parseMcpToolApprovalAnnotations } from "./approval-annotations.js";
import { McpAppToolApprovalRequiredError, McpConfigError, McpConnectionError } from "./errors.js";
import {
  grantedAccessKeysFromResult,
  parseMcpToolAccessMeta,
  type McpAccessCallContext,
  type McpToolAccess,
} from "./access.js";
import {
  mcpExtensionServerKey,
  type McpExtensionServerTarget,
  type McpExtensionTransportProvider,
} from "./extension-transport.js";
import { McpRegistry } from "./registry.js";
import {
  buildSpiritProviderCallMeta,
  matchesMcpProviderScope,
  parseMcpServerProviderScope,
  parseMcpToolProviderScope,
  type ActiveMcpProviderContext,
  type McpProviderScope,
} from "./provider.js";
import {
  SPIRIT_UI_CALL_TOOL_TIMEOUT_MS,
  type ExtensionMcpServerOwnership,
  type McpUiOpener,
} from "./spirit-ui.js";
import type {
  McpCapabilityToggles,
  McpConfigFile,
  McpServerConfig,
  McpServerRuntimeState,
  McpResourceIndexEntry,
  McpToolApprovalAnnotations,
  McpToolIndexEntry,
  ResolvedMcpServerConfig,
  ResolvedMcpTransportConfig,
  ToolAgentMcpToolCatalogSnapshot,
} from "./types.js";
import {
  buildWindowsCommandCandidates,
  isWindowsPlatform,
  splitWindowsPathEntries,
  splitWindowsPathExtEntries,
} from "./windows.js";

const WINDOWS_USER_ENV_REGISTRY_PATH = "HKCU\\Environment";
const WINDOWS_MACHINE_ENV_REGISTRY_PATH =
  "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment";

interface McpPromptCatalogEntry {
  name: string;
  title?: string;
  description?: string;
  arguments: Array<{
    name: string;
    description?: string;
    required: boolean;
  }>;
}

export interface McpToolRequest {
  [key: string]: JsonValue;
  kind: "mcpTool";
  name: string;
  server: string;
  displayName: string;
  toolName: string;
  arguments: JsonValue;
}

interface LoadedMcpConfig {
  raw: McpConfigFile;
  resolved: Record<string, ResolvedMcpServerConfig>;
  serverScopes: Record<string, McpConfigScope>;
}

type EnvLookupStore = Map<string, string>;

interface UserMcpToolingCacheEntry {
  digest: string;
  indexEntries: McpToolIndexEntry[];
  resourceEntries: McpResourceIndexEntry[];
  prompts: Map<string, McpPromptCatalogEntry[]>;
  serverProviderScopes: Map<string, McpProviderScope>;
  serverStates: Map<
    string,
    { state: McpServerRuntimeState; cachedTools: number; lastError?: string }
  >;
}

/** User-scope MCP tooling is shared across workspace McpService instances (desktop session switches). */
let sharedUserMcpToolingCache: UserMcpToolingCacheEntry | undefined;

export function invalidateSharedUserMcpToolingCache(): void {
  sharedUserMcpToolingCache = undefined;
}

export interface McpExtraConfigFile extends McpConfigFile {
  /** Extension MCP ownership; never written to user/workspace mcp.json. */
  extensionServerOwnership?: Record<string, ExtensionMcpServerOwnership>;
}

export type McpExtraConfigProvider = () => McpExtraConfigFile | Promise<McpExtraConfigFile>;

export interface McpProviderFilter {
  activeProvider?: ActiveMcpProviderContext | undefined;
}

export interface McpCallToolOptions {
  uiOpener?: McpUiOpener;
  /** Grants and authorized paths for tools that declare `spirit/access`. */
  access?: McpAccessCallContext;
  /** Active session provider context for `spirit/provider` isolation and `instanceId` forwarding. */
  activeProvider?: ActiveMcpProviderContext;
  /** Rejects calls whose `spirit/provider` scope does not match `activeProvider`. */
  enforceProviderScope?: boolean;
}

const DEFAULT_MCP_POOL_IDLE_TIMEOUT_MS = 10 * 60_000;

interface PooledMcpConnection {
  digest: string;
  connection: SdkMcpConnection;
  connectPromise?: Promise<SdkMcpConnection> | undefined;
  activeCalls: number;
  idleTimer?: ReturnType<typeof setTimeout> | undefined;
  /** Extension-owned servers share one spirit/ui/open handler without a call correlation ID, so distinct openers serialize while identical openers stay concurrent. */
  activeUiOpener?: McpUiOpener | undefined;
  activeUiOpenerCount: number;
  uiOpenerWaiters: Array<() => void>;
}

export interface McpServiceOptions {
  extraConfigs?: McpExtraConfigProvider;
  /** Hosts supply configuration; an SDK service without a source has no file-backed servers. */
  configSource?: McpConfigSource;
  /** Advertise MCP Apps UI capability (io.modelcontextprotocol/ui) during MCP handshakes. */
  enableMcpApps?: boolean;
  /** Idle TTL before closing an unused pooled MCP connection. Defaults to 10 minutes. */
  idleTimeoutMs?: number;
  /** Connects servers whose transport is `extension`; without it they stay unavailable. */
  extensionTransports?: McpExtensionTransportProvider;
}

export interface McpConfigSource {
  /** Separates the tooling cache for different user configuration roots. */
  scopeKey: string;
  /** Synchronous to support immediate registry priming before background refresh. */
  read(includeWorkspace: boolean): { user: McpConfigFile; workspace: McpConfigFile };
}

export class McpService {
  private readonly registry = new McpRegistry();
  private loadedConfigStore: LoadedMcpConfig = {
    raw: { servers: {} },
    resolved: {},
    serverScopes: {},
  };
  private configDigestStore = mcpConfigDigest({ servers: {} });
  private diskConfigDigestStore: string | undefined;
  private resolvedConfigDigestStore: string | undefined;
  private toolIndexStore: McpToolIndexEntry[] = [];
  private resourceIndexStore: McpResourceIndexEntry[] = [];
  private serverProviderScopeStore = new Map<string, McpProviderScope>();
  private catalogRevisionStore = 0;
  private promptCatalogStore = new Map<string, McpPromptCatalogEntry[]>();
  private loadErrorStore: string | undefined;
  private windowsEnvLookupPromise: Promise<EnvLookupStore> | undefined;
  private toolingRefreshPromise: Promise<void> | undefined;
  private toolingCacheInitialized = false;
  private initialDiscoverySettled = false;
  private toolingInvalidationVersion = 0;
  private pendingInvalidationRefresh = false;
  private extensionServerOwnershipStore: Record<string, ExtensionMcpServerOwnership> = {};
  private readonly connectionPool = new Map<string, PooledMcpConnection>();
  private readonly appCallSemaphores = new Map<string, ServerConcurrencyLimiter>();
  private disposed = false;

  constructor(
    private readonly workspaceRootStore = process.cwd(),
    private readonly includeWorkspaceConfig = true,
    private readonly serviceOptions: McpServiceOptions = {},
  ) {
    this.registry.replaceConfig({ servers: {} });
    this.stopWatchingExtensionTransports = serviceOptions.extensionTransports?.onAvailabilityChange(
      (target) => this.handleExtensionServerAvailability(target),
    );
  }

  private readonly stopWatchingExtensionTransports: (() => void) | undefined;

  /** A host started or stopped serving an extension server: reconnect and rediscover its tools. */
  private handleExtensionServerAvailability(target: McpExtensionServerTarget): void {
    const key = mcpExtensionServerKey(target);
    for (const server of Object.values(this.loadedConfigStore.resolved)) {
      if (
        server.transport.type !== "extension" ||
        mcpExtensionServerKey(server.transport) !== key
      ) {
        continue;
      }
      const pooled = this.connectionPool.get(server.name);
      if (pooled) {
        void this.evictPooledConnection(server.name, pooled, `extensionHost:${server.name}`);
      }
      this.invalidateToolingCacheForServer(server.name);
    }
  }

  toolDefinitionsJson(filter?: McpProviderFilter): JsonValue[] {
    const hasVisibleResource =
      filter === undefined
        ? this.resourceIndexStore.length > 0
        : this.resourceIndexStore.some(
            (entry) =>
              entry.isMcpAppUi !== true &&
              matchesMcpProviderScope(entry.providerScope, filter.activeProvider),
          );
    if (hasVisibleResource) {
      return [buildFetchMcpResourceDefinition()];
    }
    return [];
  }

  catalogRevision(): number {
    return this.catalogRevisionStore;
  }

  catalogSnapshot(filter?: McpProviderFilter): ToolAgentMcpToolCatalogSnapshot {
    return buildMcpToolCatalogSnapshot(
      this.toolIndexStore,
      this.resourceIndexStore,
      this.registry,
      this.loadedConfigStore.resolved,
      filter
        ? {
            activeProvider: filter.activeProvider,
            serverProviderScopes: this.serverProviderScopeStore,
          }
        : undefined,
    );
  }

  toolIndexEntries(filter?: McpProviderFilter): readonly McpToolIndexEntry[] {
    if (filter === undefined) {
      return this.toolIndexStore;
    }
    return this.toolIndexStore.filter((entry) =>
      matchesMcpProviderScope(entry.providerScope, filter.activeProvider),
    );
  }

  isToolAllowedForProvider(
    serverName: string,
    toolName: string,
    activeProvider: ActiveMcpProviderContext | undefined,
  ): boolean {
    const indexed = findToolIndexEntry(this.toolIndexStore, serverName, toolName);
    const effectiveScope = indexed?.providerScope ?? this.serverProviderScopeStore.get(serverName);
    return matchesMcpProviderScope(effectiveScope, activeProvider);
  }

  isResourceAllowedForProvider(
    serverName: string,
    uri: string,
    activeProvider: ActiveMcpProviderContext | undefined,
  ): boolean {
    const indexed = findResourceIndexEntry(this.resourceIndexStore, serverName, uri);
    const effectiveScope = indexed?.providerScope ?? this.serverProviderScopeStore.get(serverName);
    return matchesMcpProviderScope(effectiveScope, activeProvider);
  }

  isServerVisibleForProvider(
    serverName: string,
    activeProvider: ActiveMcpProviderContext | undefined,
  ): boolean {
    const resolved = this.loadedConfigStore.resolved[serverName];
    if (!resolved?.enabled) {
      return false;
    }
    const serverTools = this.toolIndexStore.filter(
      (entry) => entry.server === serverName && entry.ui?.appOnly !== true,
    );
    const serverResources = this.resourceIndexStore.filter(
      (entry) => entry.server === serverName && entry.isMcpAppUi !== true,
    );
    if (serverTools.length > 0 || serverResources.length > 0) {
      const hasVisibleTool = serverTools.some((entry) =>
        matchesMcpProviderScope(entry.providerScope, activeProvider),
      );
      const hasVisibleResource = serverResources.some((entry) =>
        matchesMcpProviderScope(entry.providerScope, activeProvider),
      );
      return hasVisibleTool || hasVisibleResource;
    }
    const state = this.registry.get(serverName)?.state;
    if (state === undefined || state === "idle" || state === "loading") {
      return false;
    }
    return matchesMcpProviderScope(this.serverProviderScopeStore.get(serverName), activeProvider);
  }

  isMcpAppsEnabled(): boolean {
    return this.serviceOptions.enableMcpApps === true;
  }

  lookupToolUiMeta(serverName: string, toolName: string): McpToolUiMeta | undefined {
    return findToolIndexEntry(this.toolIndexStore, serverName, toolName)?.ui;
  }

  lookupToolAccess(serverName: string, toolName: string): McpToolAccess | undefined {
    return findToolIndexEntry(this.toolIndexStore, serverName, toolName)?.access;
  }

  /** Asks the server for the approval subject of an access-scoped call. */
  async resolveAccessSubject(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<string> {
    const server = await this.requireConnectableServer(serverName);
    return this.withConnection(server, (connection) =>
      connection.resolveAccessSubject(toolName, args),
    );
  }

  lookupToolApprovalAnnotations(
    serverName: string,
    toolName: string,
  ): McpToolApprovalAnnotations | undefined {
    return findToolIndexEntry(this.toolIndexStore, serverName, toolName)?.annotations;
  }

  /** Display names the server advertises for one of its tools; absent fields were not advertised. */
  lookupToolDisplayTitles(
    serverName: string,
    toolName: string,
  ): { serverTitle?: string; toolTitle?: string } | undefined {
    const entry = findToolIndexEntry(this.toolIndexStore, serverName, toolName);
    if (!entry) {
      return undefined;
    }
    return {
      ...(entry.serverTitle ? { serverTitle: entry.serverTitle } : {}),
      ...(entry.title ? { toolTitle: entry.title } : {}),
    };
  }

  isLazyToolGatewayToolRequest(
    value: JsonValue,
  ): value is import("../tool-gateway/types.js").LazyToolGatewayToolRequest {
    return isLazyToolGatewayToolRequestValue(value);
  }

  async executeLazyToolGatewayToolRequest(
    request: import("../tool-gateway/types.js").LazyToolGatewayToolRequest,
    options?: McpCallToolOptions,
  ): Promise<string> {
    const backend = createMcpLazyToolGatewayBackend(this, options);
    return executeLazyToolGatewayCall(request.name, request.argumentsJson, backend);
  }

  async executeLazyToolGatewayToolRequestWithUi(
    request: import("../tool-gateway/types.js").LazyToolGatewayToolRequest,
    options?: McpCallToolOptions,
  ): Promise<ToolExecutionOutput> {
    if (request.name !== TOOL_CALL_TOOL_NAME) {
      throw new McpConfigError(`Unknown lazy tool gateway name: ${request.name}`);
    }

    const parsed = parseLazyToolGatewayArguments(request.name, request.argumentsJson);
    await this.ensureToolingCache();
    const indexed = findToolIndexEntry(this.toolIndexStore, parsed.server, parsed.tool);
    if (indexed?.ui?.appOnly) {
      throw new McpConfigError(
        `MCP tool ${parsed.server}/${parsed.tool} is app-only and cannot be called by the model`,
      );
    }

    const argsJson = parsed.arguments === undefined ? undefined : JSON.stringify(parsed.arguments);
    const mcpRequest = await this.createToolRequest(parsed.server, parsed.tool, argsJson);
    return this.executeToolRequestWithUi(mcpRequest, options, argsJson);
  }

  isToolRequest(value: JsonValue): value is McpToolRequest {
    return isMcpToolRequest(value);
  }

  backgroundStatusText(value: JsonValue): string | undefined {
    // Status is shown on the tool card; do not write it into thinking aux.
    void value;
    return undefined;
  }

  statusSnapshot(): {
    revision: number;
    state: "idle" | "loading" | "ready" | "error";
    configuredServers: number;
    loadedServers: number;
    cachedTools: number;
    lastError?: string;
  } {
    const snapshot = this.registry.snapshot();
    if (this.loadErrorStore === undefined) {
      return snapshot;
    }

    return {
      ...snapshot,
      state: "error",
      lastError: this.loadErrorStore,
    };
  }

  async ensureToolingCache(): Promise<void> {
    if (this.toolingCacheInitialized && !this.hasDiskConfigChanged()) {
      return;
    }

    this.ensureToolingCacheInBackground();
    if (this.toolingRefreshPromise) {
      await this.toolingRefreshPromise;
    }
  }

  /**
   * Wait for the initial MCP tooling discovery to settle (bounded by `timeoutMs`),
   * returning immediately once initial discovery has completed at least once.
   * Subsequent disk or secret-driven re-refreshes run asynchronously in the background
   * so live session refreshes and turns never block behind them.
   */
  async waitForInitialToolingCache(timeoutMs = 15_000): Promise<void> {
    const diskChanged = this.hasDiskConfigChanged();
    if (this.initialDiscoverySettled) {
      if (diskChanged) {
        this.ensureToolingCacheInBackground();
      }
      return;
    }

    this.ensureToolingCacheInBackground();
    const pending = this.toolingRefreshPromise;
    if (!pending) {
      return;
    }

    if (timeoutMs <= 0) {
      await pending.catch(() => {});
      return;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        pending.catch(() => {}),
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

  ensureToolingCacheInBackground(): void {
    this.launchBackgroundRefresh(false);
  }

  async refreshConfig(): Promise<boolean> {
    try {
      const extra = await this.loadExtraConfig();
      const { merged, serverScopes, user } = this.loadMergedConfig();
      const nextDiskDigest = mcpConfigDigest(merged);
      const raw = mergeMcpConfigFiles(extra, merged);
      const previousOwnership = this.extensionServerOwnershipStore;
      const previousResolved = this.loadedConfigStore.resolved;
      this.extensionServerOwnershipStore = retainUnoverlaidExtensionOwnership(
        extra.extensionServerOwnership,
        extra.servers,
        merged.servers,
      );
      const nextDigest = mcpConfigDigest(raw);
      const nextUserDigest = this.userConfigDigest(user);
      if (sharedUserMcpToolingCache && sharedUserMcpToolingCache.digest !== nextUserDigest) {
        sharedUserMcpToolingCache = undefined;
      }
      const configChanged = nextDigest !== this.configDigestStore;
      if (configChanged) {
        this.registry.replaceConfig(raw);
      }
      const lookup = await this.buildEnvLookupStore();
      const resolvedEntries = await Promise.all(
        Object.entries(raw.servers).map(async ([name, server]) => {
          const resolved = await resolveRuntimeServerConfig(
            name,
            server,
            this.workspaceRootStore,
            lookup,
          );
          return [name, resolved] as const;
        }),
      );
      const nextResolvedDigest = createHash("sha256")
        .update(JSON.stringify(resolvedEntries))
        .digest("hex");
      const effectiveChanged =
        configChanged || nextResolvedDigest !== this.resolvedConfigDigestStore;

      this.loadedConfigStore = {
        raw,
        resolved: Object.fromEntries(resolvedEntries),
        serverScopes,
      };
      this.pruneStaleServerProviderScopes(previousResolved, previousOwnership);
      this.diskConfigDigestStore = nextDiskDigest;
      this.resolvedConfigDigestStore = nextResolvedDigest;
      await this.evictStalePooledConnections(this.loadedConfigStore.resolved);
      if (effectiveChanged) {
        this.configDigestStore = nextDigest;
        this.toolingCacheInitialized = false;
      }
      this.loadErrorStore = undefined;
      return effectiveChanged;
    } catch (error) {
      this.loadErrorStore = describeError(error);
      this.toolIndexStore = [];
      this.serverProviderScopeStore = new Map();
      this.catalogRevisionStore += 1;
      this.promptCatalogStore = new Map<string, McpPromptCatalogEntry[]>();
      throw error;
    }
  }

  private async loadExtraConfig(): Promise<McpExtraConfigFile> {
    const provider = this.serviceOptions.extraConfigs;
    if (!provider) {
      return { servers: {} };
    }
    try {
      return await provider();
    } catch (error) {
      console.warn("[mcp-service] extraConfigs.failed", { error: describeError(error) });
      return { servers: {} };
    }
  }

  async startBackgroundRefresh(): Promise<void> {
    this.launchBackgroundRefresh(true);
    if (this.toolingRefreshPromise) {
      await this.toolingRefreshPromise;
    }
  }

  startBackgroundRefreshInBackground(force = true): void {
    this.launchBackgroundRefresh(force);
  }

  async requestFromFunctionCall(
    name: string,
    argumentsJson: string,
  ): Promise<
    | {
        kind: "lazyToolGateway";
        name: string;
        argumentsJson: string;
      }
    | {
        kind: "fetchMcpResource";
        server: string;
        uri: string;
      }
    | undefined
  > {
    if (isFetchMcpResourceToolName(name)) {
      const parsed = parseFetchMcpResourceArguments(argumentsJson);
      return {
        kind: "fetchMcpResource",
        server: parsed.server,
        uri: parsed.uri,
      };
    }

    if (!isLazyToolGatewayToolName(name)) {
      return undefined;
    }

    return {
      kind: "lazyToolGateway",
      name,
      argumentsJson,
    };
  }

  isFetchMcpResourceToolRequest(
    value: JsonValue,
  ): value is import("../tool-gateway/fetch-mcp-resource.js").FetchMcpResourceToolRequest {
    return isFetchMcpResourceToolRequestValue(value);
  }

  async executeFetchMcpResourceToolRequest(
    request: import("../tool-gateway/fetch-mcp-resource.js").FetchMcpResourceToolRequest,
    filter?: McpProviderFilter,
  ): Promise<string> {
    const backend =
      filter === undefined
        ? this
        : {
            assertResourceReadable: (server: string, uri: string) =>
              this.assertResourceReadable(server, uri, filter),
            readResource: (server: string, uri: string) =>
              this.readResource(server, uri, {
                activeProvider: filter.activeProvider,
                enforceProviderScope: true,
              }),
          };
    return executeFetchMcpResourceCall({ server: request.server, uri: request.uri }, backend);
  }

  async assertResourceReadable(
    server: string,
    uri: string,
    filter?: McpProviderFilter,
  ): Promise<void> {
    await this.ensureToolingCache();
    const indexed = findResourceIndexEntry(this.resourceIndexStore, server, uri);
    if (indexed?.isMcpAppUi || isMcpAppUiResource({ uri })) {
      throw new McpConfigError(
        `MCP resource ${server}/${uri} is an MCP App UI resource and is not readable by the model`,
      );
    }
    if (
      filter !== undefined &&
      !this.isResourceAllowedForProvider(server, uri, filter.activeProvider)
    ) {
      throw new McpConfigError(
        `MCP resource ${server}/${uri} is not available for the active provider`,
      );
    }

    const snapshot = this.catalogSnapshot(filter);
    if (snapshot.resourcesTruncated) {
      return;
    }

    if (!indexed) {
      throw new McpConfigError(`Unknown MCP resource: ${server}/${uri}`);
    }
  }

  async createToolRequest(
    serverName: string,
    toolName: string,
    argsJson?: string,
  ): Promise<McpToolRequest> {
    await this.refreshConfig();

    const server = this.loadedConfigStore.resolved[serverName];
    if (!server) {
      throw new McpConfigError(`Unknown MCP server: ${serverName}`);
    }

    return {
      kind: "mcpTool",
      name: `${server.name}/${toolName}`,
      server: server.name,
      displayName: server.displayName,
      toolName,
      arguments: parseOptionalJsonValue(argsJson),
    };
  }

  async authorizeToolRequest(request: McpToolRequest): Promise<void> {
    const server = await this.requireConnectableServer(request.server);
    if (!server.capabilities.tools) {
      throw new McpConfigError(`MCP server ${server.name} does not have tools capability enabled`);
    }
  }

  async callTool(
    serverName: string,
    toolName: string,
    argsJson?: string,
    options?: McpCallToolOptions,
  ): Promise<JsonValue> {
    const request = await this.createToolRequest(serverName, toolName, argsJson);
    return this.callToolRequest(request, options);
  }

  async executeToolRequest(request: McpToolRequest, options?: McpCallToolOptions): Promise<string> {
    const result = await this.callToolRequest(request, options);
    return JSON.stringify(result, null, 2);
  }

  async executeToolRequestWithUi(
    request: McpToolRequest,
    options?: McpCallToolOptions,
    rawArgumentsJson?: string,
  ): Promise<ToolExecutionOutput> {
    await this.ensureToolingCache();
    const indexed = findToolIndexEntry(this.toolIndexStore, request.server, request.toolName);
    if (indexed?.ui?.appOnly) {
      throw new McpConfigError(
        `MCP tool ${request.server}/${request.toolName} is app-only and cannot be called by the model`,
      );
    }

    const result = await this.callToolRequest(request, options);
    const text = JSON.stringify(result, null, 2);
    const baseOutput = createToolExecutionTextOutput(text);
    const mcpApp = this.buildMcpAppHostUi(request, result, rawArgumentsJson);
    if (!mcpApp) {
      return baseOutput;
    }

    return {
      ...baseOutput,
      hostUi: {
        mcpApp,
      },
    };
  }

  async callAppTool(
    serverName: string,
    toolName: string,
    args?: Record<string, unknown>,
    options?: McpCallToolOptions & {
      approvalLevel?: LazyToolGatewayApprovalLevel;
      approved?: boolean;
    },
  ): Promise<JsonValue> {
    await this.ensureToolingCache();
    if (
      options?.enforceProviderScope &&
      !this.isToolAllowedForProvider(serverName, toolName, options.activeProvider)
    ) {
      throw new McpConfigError(
        `MCP tool ${serverName}/${toolName} is not available for the active provider`,
      );
    }
    const indexed = findToolIndexEntry(this.toolIndexStore, serverName, toolName);
    if (indexed?.ui?.modelOnly) {
      throw new McpConfigError(
        `MCP tool ${serverName}/${toolName} is model-only and cannot be called by an MCP App`,
      );
    }

    if (
      options?.approved !== true &&
      options?.approvalLevel !== "bypass-approval" &&
      !mcpToolCallSkipsApproval(indexed?.annotations)
    ) {
      throw new McpAppToolApprovalRequiredError(serverName, toolName, {
        ...(indexed?.serverTitle ? { serverTitle: indexed.serverTitle } : {}),
        ...(indexed?.title ? { toolTitle: indexed.title } : {}),
      });
    }

    const limiter = this.appLimiterForServer(serverName);
    return limiter.run(async () => {
      const request = await this.createToolRequest(
        serverName,
        toolName,
        args === undefined ? undefined : JSON.stringify(args),
      );
      return this.callToolRequest(request, options);
    });
  }

  async readAppResource(
    serverName: string,
    uri: string,
    options?: {
      activeProvider?: ActiveMcpProviderContext | undefined;
      enforceProviderScope?: boolean;
    },
  ): Promise<McpAppResourcePayload> {
    const trimmedUri = uri.trim();
    if (!trimmedUri.startsWith("ui://")) {
      throw new McpConfigError(`MCP App resource URI must use the ui:// scheme: ${trimmedUri}`);
    }

    const limiter = this.appLimiterForServer(serverName);
    return limiter.run(async () => {
      const raw = await this.readResource(serverName, trimmedUri, {
        allowMcpAppUi: true,
        ...(options?.activeProvider !== undefined
          ? { activeProvider: options.activeProvider }
          : {}),
        ...(options?.enforceProviderScope !== undefined
          ? { enforceProviderScope: options.enforceProviderScope }
          : {}),
      });
      return parseMcpAppResourceResult(trimmedUri, raw);
    });
  }

  private buildMcpAppHostUi(
    request: McpToolRequest,
    result: JsonValue,
    rawArgumentsJson?: string,
  ): ToolExecutionMcpAppUi | undefined {
    if (!this.isMcpAppsEnabled()) {
      return undefined;
    }

    const indexed = findToolIndexEntry(this.toolIndexStore, request.server, request.toolName);
    const resourceUri = extractResourceUriFromToolResult(result) ?? indexed?.ui?.resourceUri;
    if (!resourceUri) {
      return undefined;
    }

    const ownership = this.extensionServerOwnershipStore[request.server];
    const argumentsJson =
      rawArgumentsJson !== undefined
        ? rawArgumentsJson
        : request.arguments === null
          ? undefined
          : JSON.stringify(request.arguments);

    return {
      server: request.server,
      displayName: request.displayName,
      ...(indexed?.serverTitle ? { serverTitle: indexed.serverTitle } : {}),
      toolName: request.toolName,
      ...(indexed?.title ? { toolTitle: indexed.title } : {}),
      resourceUri,
      ...(argumentsJson !== undefined ? { argumentsJson } : {}),
      toolResult: result,
      ...(ownership?.extensionId ? { extensionId: ownership.extensionId } : {}),
    };
  }

  private appLimiterForServer(serverName: string): ServerConcurrencyLimiter {
    let limiter = this.appCallSemaphores.get(serverName);
    if (!limiter) {
      limiter = new ServerConcurrencyLimiter(MCP_APP_MAX_CONCURRENCY_PER_SERVER);
      this.appCallSemaphores.set(serverName, limiter);
    }
    return limiter;
  }

  lookupExtensionServerOwnership(serverName: string): ExtensionMcpServerOwnership | undefined {
    return this.extensionServerOwnershipStore[serverName];
  }

  async callToolRequest(request: McpToolRequest, options?: McpCallToolOptions): Promise<JsonValue> {
    const server = await this.requireConnectableServer(request.server);

    if (options?.enforceProviderScope) {
      const cachedIndexed = findToolIndexEntry(this.toolIndexStore, server.name, request.toolName);
      const hasAuthoritativeCachedScope =
        cachedIndexed !== undefined ||
        (this.toolingCacheInitialized && this.registry.get(server.name)?.state === "ready");
      if (hasAuthoritativeCachedScope) {
        const cachedScope =
          cachedIndexed?.providerScope ?? this.serverProviderScopeStore.get(server.name);
        if (!matchesMcpProviderScope(cachedScope, options.activeProvider)) {
          throw new McpConfigError(
            `MCP tool ${server.name}/${request.toolName} is not available for the active provider`,
          );
        }
      }
    }

    return this.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        assertToolCapability(server, capabilities);
        const argumentsValue = request.arguments;
        let args: Record<string, unknown> | undefined;
        if (isJsonRecord(argumentsValue)) {
          args = argumentsValue;
        } else if (argumentsValue !== null) {
          throw new McpConfigError("MCP tool arguments must be a JSON object");
        }

        const indexed = findToolIndexEntry(this.toolIndexStore, server.name, request.toolName);
        const ownerExtensionId = this.extensionServerOwnershipStore[server.name]?.extensionId;
        const liveServerScope = parseMcpServerProviderScope(capabilities, ownerExtensionId);
        let effectiveScope =
          indexed?.providerScope ??
          this.serverProviderScopeStore.get(server.name) ??
          liveServerScope;
        if (
          !indexed &&
          (options?.enforceProviderScope || options?.activeProvider) &&
          server.capabilities.tools &&
          capabilities?.tools !== undefined
        ) {
          const listed = await connection.listTools();
          const listedTool = listed.tools.find((tool) => tool.name === request.toolName);
          const liveToolScope = listedTool
            ? parseMcpToolProviderScope(
                (listedTool as Record<string, unknown>)["_meta"],
                ownerExtensionId,
              )
            : undefined;
          effectiveScope = liveToolScope ?? liveServerScope;
        }
        if (
          options?.enforceProviderScope &&
          !matchesMcpProviderScope(effectiveScope, options.activeProvider)
        ) {
          throw new McpConfigError(
            `MCP tool ${server.name}/${request.toolName} is not available for the active provider`,
          );
        }
        const access = indexed?.access;
        if (access && options?.access) {
          args = applyAccessBeforeCall(server.name, access, args ?? {}, options.access);
        }
        const providerMeta = buildSpiritProviderCallMeta(
          effectiveScope,
          options?.activeProvider,
          ownerExtensionId,
        );
        const result = await connection.callTool(
          request.toolName,
          args,
          options?.uiOpener || providerMeta
            ? {
                ...(options?.uiOpener ? { timeoutMs: SPIRIT_UI_CALL_TOOL_TIMEOUT_MS } : {}),
                ...(providerMeta ? { meta: providerMeta } : {}),
              }
            : undefined,
        );
        if (access?.creates && access.scope && options?.access) {
          for (const key of grantedAccessKeysFromResult(result)) {
            options.access.grants.add(server.name, access.scope, key);
          }
        }
        this.registry.clearServerError(server.name);
        this.registry.setServerState(server.name, "ready", {
          cachedTools: this.registry.get(server.name)?.cachedTools ?? 0,
        });
        return result as JsonValue;
      },
      options,
    );
  }

  async listServers(): Promise<JsonValue[]> {
    try {
      await this.refreshConfig();
    } catch (error) {
      if (Object.keys(this.loadedConfigStore.raw.servers).length === 0) {
        throw error;
      }
    }

    return Object.entries(this.loadedConfigStore.raw.servers)
      .filter(([name]) => {
        const scope = this.loadedConfigStore.serverScopes[name];
        return scope === "user" || scope === "workspace";
      })
      .map(([name, server]) =>
        buildManagedServerForRust(
          name,
          server,
          this.loadedConfigStore.resolved[name],
          this.loadedConfigStore.serverScopes[name],
        ),
      );
  }

  /** When startup refreshToolingCaches already populated registry / promptCatalog, the settings page does not need to reconnect MCP. */
  private inspectFromCache(name: string): JsonValue | null {
    const server = this.loadedConfigStore.resolved[name];
    if (!server?.enabled) {
      return null;
    }

    const status = this.registry.get(name);
    if (status?.state !== "ready" || !this.toolingCacheInitialized) {
      return null;
    }

    // serverInfo.title rides the tool index entries, so a server without tools reports none here.
    const serverTitle = this.toolIndexStore.find(
      (entry) => entry.server === name && entry.serverTitle,
    )?.serverTitle;
    return {
      name: server.name,
      displayName: server.displayName,
      ...(serverTitle ? { serverTitle } : {}),
      supportsTools: server.capabilities.tools,
      supportsResources: server.capabilities.resources,
      supportsPrompts: server.capabilities.prompts,
      toolsCount: status.cachedTools,
      resourcesCount: this.resourceIndexStore.filter((entry) => entry.server === name).length,
      promptsCount: (this.promptCatalogStore.get(name) ?? []).length,
    };
  }

  async inspectServer(name: string): Promise<JsonValue> {
    await this.ensureToolingCache();
    const cached = this.inspectFromCache(name);
    if (cached) {
      return cached;
    }

    const server = await this.requireConnectableServer(name);

    return this.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        const serverVersion = connection.serverVersion;
        const supportsTools = server.capabilities.tools && capabilities?.tools !== undefined;
        const supportsResources =
          server.capabilities.resources && capabilities?.resources !== undefined;
        const supportsPrompts = server.capabilities.prompts && capabilities?.prompts !== undefined;
        const [toolsResult, resourcesResult, resourceTemplatesResult, promptsResult] =
          await Promise.all([
            supportsTools ? connection.listTools() : Promise.resolve({ tools: [] }),
            supportsResources ? connection.listResources() : Promise.resolve({ resources: [] }),
            supportsResources
              ? connection.listResourceTemplates()
              : Promise.resolve({ resourceTemplates: [] }),
            supportsPrompts ? connection.listPrompts() : Promise.resolve({ prompts: [] }),
          ]);

        this.registry.setServerState(server.name, "ready", {
          cachedTools: toolsResult.tools.length,
        });

        return {
          name: server.name,
          displayName: server.displayName,
          protocolVersion: connection.protocolVersion,
          serverName: serverVersion?.name ?? server.name,
          ...(serverVersion?.title === undefined ? {} : { serverTitle: serverVersion.title }),
          serverVersion: serverVersion?.version ?? "unknown",
          ...(serverVersion?.description === undefined
            ? {}
            : { serverDescription: serverVersion.description }),
          ...(connection.instructions === undefined
            ? {}
            : { instructions: connection.instructions }),
          supportsTools,
          supportsResources,
          supportsPrompts,
          supportsLogging: capabilities?.logging !== undefined,
          supportsCompletions: capabilities?.completions !== undefined,
          toolsListChanged: capabilities?.tools?.listChanged ?? false,
          resourcesListChanged: capabilities?.resources?.listChanged ?? false,
          promptsListChanged: capabilities?.prompts?.listChanged ?? false,
          toolsCount: toolsResult.tools.length,
          resourcesCount: resourcesResult.resources.length,
          resourceTemplatesCount: resourceTemplatesResult.resourceTemplates.length,
          promptsCount: promptsResult.prompts.length,
        };
      },
      { retryOnTransportFailure: true },
    );
  }

  async listTools(name: string): Promise<JsonValue[]> {
    const server = await this.requireConnectableServer(name);

    return this.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        if (!(server.capabilities.tools && capabilities?.tools !== undefined)) {
          this.registry.setServerState(server.name, "ready", { cachedTools: 0 });
          return [];
        }

        const result = await connection.listTools();
        const tools = result.tools.map((tool) => ({
          name: tool.name,
          ...(tool.title === undefined ? {} : { title: tool.title }),
          ...(tool.description === undefined ? {} : { description: tool.description }),
          inputSchema: tool.inputSchema as unknown as JsonValue,
        }));
        this.registry.setServerState(server.name, "ready", { cachedTools: tools.length });
        return tools;
      },
      { retryOnTransportFailure: true },
    );
  }

  async listResources(name: string): Promise<JsonValue[]> {
    const server = await this.requireConnectableServer(name);

    return this.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        if (!(server.capabilities.resources && capabilities?.resources !== undefined)) {
          this.registry.setServerState(server.name, "ready");
          return [];
        }

        const result = await connection.listResources();
        this.registry.setServerState(server.name, "ready");
        return result.resources.map((resource) => ({
          uri: resource.uri,
          name: resource.name,
          ...(resource.title === undefined ? {} : { title: resource.title }),
          ...(resource.description === undefined ? {} : { description: resource.description }),
          ...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
          ...(resource.size === undefined ? {} : { size: resource.size }),
        }));
      },
      { retryOnTransportFailure: true },
    );
  }

  async readResource(
    name: string,
    uri: string,
    options?: {
      allowMcpAppUi?: boolean;
      activeProvider?: ActiveMcpProviderContext | undefined;
      enforceProviderScope?: boolean;
    },
  ): Promise<JsonValue> {
    const server = await this.requireConnectableServer(name);

    if (options?.enforceProviderScope) {
      const cachedIndexed = findResourceIndexEntry(this.resourceIndexStore, server.name, uri);
      const hasAuthoritativeCachedScope =
        cachedIndexed !== undefined ||
        (this.toolingCacheInitialized && this.registry.get(server.name)?.state === "ready");
      if (hasAuthoritativeCachedScope) {
        const cachedScope =
          cachedIndexed?.providerScope ?? this.serverProviderScopeStore.get(server.name);
        if (!matchesMcpProviderScope(cachedScope, options.activeProvider)) {
          throw new McpConfigError(
            `MCP resource ${server.name}/${uri} is not available for the active provider`,
          );
        }
      }
    }

    return this.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        if (options?.enforceProviderScope) {
          const ownerExtensionId = this.extensionServerOwnershipStore[server.name]?.extensionId;
          const liveServerScope = parseMcpServerProviderScope(capabilities, ownerExtensionId);
          const indexed = findResourceIndexEntry(this.resourceIndexStore, server.name, uri);
          const effectiveScope = indexed?.providerScope ?? liveServerScope;
          if (!matchesMcpProviderScope(effectiveScope, options.activeProvider)) {
            throw new McpConfigError(
              `MCP resource ${server.name}/${uri} is not available for the active provider`,
            );
          }
        }
        assertResourceCapability(server, capabilities);
        const result = await connection.readResource(uri);
        if (
          options?.allowMcpAppUi !== true &&
          Array.isArray(result.contents) &&
          result.contents.some(
            (item) =>
              typeof item === "object" &&
              item !== null &&
              "mimeType" in item &&
              typeof item.mimeType === "string" &&
              isMcpAppHtmlMimeType(item.mimeType),
          )
        ) {
          throw new McpConfigError(
            `MCP resource ${server.name}/${uri} is an MCP App UI resource and is not readable by the model`,
          );
        }
        this.registry.clearServerError(server.name);
        this.registry.setServerState(server.name, "ready");
        return result as JsonValue;
      },
      { retryOnTransportFailure: true },
    );
  }

  async listPrompts(name: string): Promise<JsonValue[]> {
    const server = await this.requireConnectableServer(name);

    return this.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        if (!(server.capabilities.prompts && capabilities?.prompts !== undefined)) {
          this.registry.setServerState(server.name, "ready");
          return [];
        }

        const result = await connection.listPrompts();
        this.registry.setServerState(server.name, "ready");
        return result.prompts.map((prompt) => ({
          name: prompt.name,
          ...(prompt.title === undefined ? {} : { title: prompt.title }),
          ...(prompt.description === undefined ? {} : { description: prompt.description }),
          arguments: (prompt.arguments ?? []).map((argument) => ({
            name: argument.name,
            ...(argument.description === undefined ? {} : { description: argument.description }),
            required: argument.required ?? false,
          })),
        }));
      },
      { retryOnTransportFailure: true },
    );
  }

  async listCachedPrompts(name: string): Promise<JsonValue[]> {
    this.ensureToolingCacheInBackground();

    if (Object.keys(this.loadedConfigStore.raw.servers).length === 0) {
      this.primeRegistryFromDisk();
    }

    const server = this.loadedConfigStore.raw.servers[name];
    if (!server || server.enabled === false || server.capabilities?.prompts === false) {
      return [];
    }

    return (this.promptCatalogStore.get(name) ?? []).map((prompt) => ({
      name: prompt.name,
      ...(prompt.title === undefined ? {} : { title: prompt.title }),
      ...(prompt.description === undefined ? {} : { description: prompt.description }),
      arguments: prompt.arguments.map((argument) => ({
        name: argument.name,
        ...(argument.description === undefined ? {} : { description: argument.description }),
        required: argument.required,
      })),
    }));
  }

  async getPrompt(name: string, prompt: string, argsJson?: string): Promise<JsonValue> {
    const server = await this.requireConnectableServer(name);
    const args = parsePromptArguments(argsJson);

    return this.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        assertPromptCapability(server, capabilities);
        const result = await connection.getPrompt(prompt, args);
        this.registry.setServerState(server.name, "ready");
        return result as JsonValue;
      },
      { retryOnTransportFailure: true },
    );
  }

  private async requireConnectableServer(name: string): Promise<ResolvedMcpServerConfig> {
    await this.refreshConfig();
    const server = this.loadedConfigStore.resolved[name];
    if (!server) {
      throw new McpConfigError(`Unknown MCP server: ${name}`);
    }
    if (!server.enabled) {
      throw new McpConfigError(`MCP server ${name} is disabled; enable it first.`);
    }
    return server;
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.stopWatchingExtensionTransports?.();
    this.pendingInvalidationRefresh = false;
    const entries = [...this.connectionPool.entries()];
    this.connectionPool.clear();
    await Promise.all(
      entries.map(async ([serverName, entry]) => {
        if (entry.idleTimer) {
          clearTimeout(entry.idleTimer);
          entry.idleTimer = undefined;
        }
        if (entry.connectPromise) {
          try {
            await entry.connectPromise;
          } catch {
            // Connection attempt failed; still attempt cleanup below.
          }
        }
        await closeConnectionQuietly(entry.connection, `dispose:${serverName}`);
      }),
    );
  }

  pooledConnectionCount(): number {
    return this.connectionPool.size;
  }

  private async withConnection<T>(
    server: ResolvedMcpServerConfig,
    operation: (connection: SdkMcpConnection) => Promise<T>,
    options?: McpCallToolOptions & { retryOnTransportFailure?: boolean },
  ): Promise<T> {
    const allowRetry = options?.retryOnTransportFailure === true;
    let attempt = 0;

    while (true) {
      attempt += 1;
      const entry = await this.acquirePooledConnection(server);
      entry.activeCalls += 1;
      if (entry.idleTimer) {
        clearTimeout(entry.idleTimer);
        entry.idleTimer = undefined;
      }

      const ownership = this.extensionServerOwnershipStore[server.name];
      const targetOpener = options?.uiOpener;
      let acquiredOpener = false;

      if (ownership) {
        while (
          entry.activeUiOpenerCount > 0 &&
          entry.activeUiOpener !== targetOpener &&
          this.connectionPool.get(server.name) === entry &&
          entry.connection.isConnected
        ) {
          await new Promise<void>((resolve) => {
            entry.uiOpenerWaiters.push(resolve);
          });
        }
        if (this.connectionPool.get(server.name) !== entry || !entry.connection.isConnected) {
          entry.activeCalls = Math.max(0, entry.activeCalls - 1);
          if (this.disposed) {
            throw new McpConnectionError(`MCP service has been disposed: ${server.name}`);
          }
          continue;
        }
        entry.activeUiOpener = targetOpener;
        entry.activeUiOpenerCount += 1;
        acquiredOpener = true;
        entry.connection.setSpiritUi({
          ownership,
          ...(targetOpener ? { opener: targetOpener } : {}),
        });
      } else {
        entry.connection.setSpiritUi({});
      }

      try {
        return await operation(entry.connection);
      } catch (error) {
        if (error instanceof McpConfigError) {
          if (entry.connection.isConnected && this.registry.get(server.name)?.state === "loading") {
            this.registry.clearServerError(server.name);
            this.registry.setServerState(server.name, "ready", {
              cachedTools: this.registry.get(server.name)?.cachedTools ?? 0,
            });
          }
          throw error;
        }
        const transportFailed = !entry.connection.isConnected || isTransportFailureError(error);
        if (transportFailed) {
          await this.evictPooledConnection(server.name, entry, `error:${server.name}`);
          if (allowRetry && attempt < 2 && !this.disposed) {
            continue;
          }
        }
        this.registry.setServerState(server.name, "error", {
          lastError: describeError(error),
        });
        throw error;
      } finally {
        if (acquiredOpener) {
          entry.activeUiOpenerCount = Math.max(0, entry.activeUiOpenerCount - 1);
          if (entry.activeUiOpenerCount === 0) {
            entry.activeUiOpener = undefined;
            entry.connection.setSpiritUi(ownership ? { ownership } : {});
            const waiters = entry.uiOpenerWaiters.splice(0);
            for (const wake of waiters) {
              wake();
            }
          }
        }
        entry.activeCalls = Math.max(0, entry.activeCalls - 1);
        if (this.connectionPool.get(server.name) === entry && entry.activeCalls === 0) {
          this.scheduleIdleEviction(server.name, entry);
        }
      }
    }
  }

  private async acquirePooledConnection(
    server: ResolvedMcpServerConfig,
  ): Promise<PooledMcpConnection> {
    const digest = this.resolvedServerPoolDigest(server);

    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (this.disposed) {
        throw new McpConnectionError(`MCP service has been disposed: ${server.name}`);
      }

      const existing = this.connectionPool.get(server.name);
      if (existing) {
        if (existing.digest === digest) {
          if (existing.connectPromise) {
            try {
              await existing.connectPromise;
            } catch (error) {
              if (
                !this.disposed &&
                this.connectionPool.get(server.name) !== undefined &&
                this.connectionPool.get(server.name) !== existing
              ) {
                continue;
              }
              throw error;
            }
            if (
              this.connectionPool.get(server.name) === existing &&
              existing.connection.isConnected
            ) {
              return existing;
            }
            continue;
          }
          if (existing.connection.isConnected) {
            return existing;
          }
        }
        await this.evictPooledConnection(server.name, existing, `replace:${server.name}`);
        continue;
      }

      this.registry.setServerState(server.name, "loading");
      const entry: PooledMcpConnection = {
        digest,
        connection: new SdkMcpConnection(undefined, {
          mcpAppsUi: this.serviceOptions.enableMcpApps === true,
          ...(this.serviceOptions.extensionTransports
            ? { extensionTransports: this.serviceOptions.extensionTransports }
            : {}),
          ...(this.extensionServerOwnershipStore[server.name]
            ? { ownership: this.extensionServerOwnershipStore[server.name] }
            : {}),
          onUnexpectedClose: () => {
            if (this.connectionPool.get(server.name) === entry) {
              this.connectionPool.delete(server.name);
            }
            if (entry.idleTimer) {
              clearTimeout(entry.idleTimer);
              entry.idleTimer = undefined;
            }
            const waiters = entry.uiOpenerWaiters.splice(0);
            for (const wake of waiters) {
              wake();
            }
          },
          onToolsListChanged: () => {
            this.invalidateToolingCacheForServer(server.name);
          },
          onResourcesListChanged: () => {
            this.invalidateToolingCacheForServer(server.name);
          },
        }),
        activeCalls: 0,
        activeUiOpenerCount: 0,
        uiOpenerWaiters: [],
      };

      const connectPromise = (async () => {
        try {
          await entry.connection.connect(server);
          if (this.disposed || this.connectionPool.get(server.name) !== entry) {
            await closeConnectionQuietly(entry.connection, `abortedConnect:${server.name}`);
            throw new McpConnectionError(
              `MCP connection invalidated during startup: ${server.name}`,
            );
          }
          return entry.connection;
        } catch (error) {
          if (this.connectionPool.get(server.name) === entry) {
            this.connectionPool.delete(server.name);
          }
          this.registry.setServerState(server.name, "error", {
            lastError: describeError(error),
          });
          throw error;
        } finally {
          entry.connectPromise = undefined;
        }
      })();

      entry.connectPromise = connectPromise;
      this.connectionPool.set(server.name, entry);
      await connectPromise;
      return entry;
    }

    throw new McpConnectionError(`Failed to acquire pooled MCP connection: ${server.name}`);
  }

  private async evictPooledConnection(
    serverName: string,
    expected: PooledMcpConnection,
    reason: string,
  ): Promise<void> {
    if (this.connectionPool.get(serverName) === expected) {
      this.connectionPool.delete(serverName);
    }
    if (expected.idleTimer) {
      clearTimeout(expected.idleTimer);
      expected.idleTimer = undefined;
    }
    const waiters = expected.uiOpenerWaiters.splice(0);
    for (const wake of waiters) {
      wake();
    }
    if (expected.connectPromise) {
      try {
        await expected.connectPromise;
      } catch {
        // Ignore startup error during eviction.
      }
    }
    await closeConnectionQuietly(expected.connection, reason);
  }

  private pruneStaleServerProviderScopes(
    previousResolved: Record<string, ResolvedMcpServerConfig>,
    previousOwnership: Record<string, ExtensionMcpServerOwnership>,
  ): void {
    for (const serverName of this.serverProviderScopeStore.keys()) {
      const next = this.loadedConfigStore.resolved[serverName];
      const prev = previousResolved[serverName];
      const nextOwner = this.extensionServerOwnershipStore[serverName]?.extensionId;
      const prevOwner = previousOwnership[serverName]?.extensionId;
      if (
        !next ||
        !next.enabled ||
        nextOwner !== prevOwner ||
        (prev !== undefined &&
          this.resolvedServerPoolDigest(prev) !== this.resolvedServerPoolDigest(next))
      ) {
        this.serverProviderScopeStore.delete(serverName);
      }
    }
  }

  private async evictStalePooledConnections(
    resolvedServers: Record<string, ResolvedMcpServerConfig>,
  ): Promise<void> {
    const evictions: Promise<void>[] = [];
    for (const [serverName, entry] of this.connectionPool.entries()) {
      const next = resolvedServers[serverName];
      if (!next || !next.enabled || this.resolvedServerPoolDigest(next) !== entry.digest) {
        evictions.push(this.evictPooledConnection(serverName, entry, `configChange:${serverName}`));
      }
    }
    if (evictions.length > 0) {
      await Promise.all(evictions);
    }
  }

  private scheduleIdleEviction(serverName: string, entry: PooledMcpConnection): void {
    const idleMs = this.serviceOptions.idleTimeoutMs ?? DEFAULT_MCP_POOL_IDLE_TIMEOUT_MS;
    if (idleMs <= 0) {
      return;
    }
    if (entry.idleTimer) {
      clearTimeout(entry.idleTimer);
    }
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = undefined;
      if (this.connectionPool.get(serverName) === entry && entry.activeCalls === 0) {
        void this.evictPooledConnection(serverName, entry, `idle:${serverName}`);
      }
    }, idleMs);
    entry.idleTimer.unref?.();
  }

  private resolvedServerPoolDigest(server: ResolvedMcpServerConfig): string {
    return createHash("sha1")
      .update(
        JSON.stringify({
          server,
          enableMcpApps: this.serviceOptions.enableMcpApps === true,
        }),
      )
      .digest("hex");
  }

  private async buildEnvLookupStore(): Promise<EnvLookupStore> {
    const lookup = new Map<string, string>();
    const processKeys = new Set<string>();

    for (const [key, value] of Object.entries(process.env)) {
      if (typeof value !== "string") {
        continue;
      }

      const normalized = normalizeEnvKey(key);
      processKeys.add(normalized);
      lookup.set(normalized, value);
    }

    if (!isWindowsPlatform()) {
      return lookup;
    }

    const persisted = await this.loadWindowsEnvLookupStore();
    for (const [key, value] of persisted) {
      if (processKeys.has(key)) {
        continue;
      }

      lookup.set(key, value);
    }

    return lookup;
  }

  private async loadWindowsEnvLookupStore(): Promise<EnvLookupStore> {
    if (this.windowsEnvLookupPromise) {
      return this.windowsEnvLookupPromise;
    }

    this.windowsEnvLookupPromise = (async () => {
      const lookup = new Map<string, string>();
      const machine = await queryWindowsRegistryEnvironment(WINDOWS_MACHINE_ENV_REGISTRY_PATH);
      const user = await queryWindowsRegistryEnvironment(WINDOWS_USER_ENV_REGISTRY_PATH);

      for (const [key, value] of Object.entries(machine)) {
        lookup.set(normalizeEnvKey(key), value);
      }
      for (const [key, value] of Object.entries(user)) {
        lookup.set(normalizeEnvKey(key), value);
      }

      return lookup;
    })();

    return this.windowsEnvLookupPromise;
  }

  private invalidateToolingCacheForServer(serverName: string): void {
    this.toolingInvalidationVersion += 1;
    this.toolingCacheInitialized = false;
    if (this.loadedConfigStore.serverScopes[serverName] === "user") {
      sharedUserMcpToolingCache = undefined;
    }
    if (this.disposed) {
      return;
    }
    if (this.toolingRefreshPromise) {
      this.pendingInvalidationRefresh = true;
      return;
    }
    this.launchBackgroundRefresh(true);
  }

  private async refreshToolingCaches(): Promise<void> {
    const startVersion = this.toolingInvalidationVersion;
    await this.refreshConfig();
    const userServers: ResolvedMcpServerConfig[] = [];
    const workspaceServers: ResolvedMcpServerConfig[] = [];
    for (const server of Object.values(this.loadedConfigStore.resolved)) {
      if (!server.enabled) {
        continue;
      }
      const scope = this.loadedConfigStore.serverScopes[server.name] ?? "workspace";
      if (scope === "user") {
        userServers.push(server);
      } else {
        workspaceServers.push(server);
      }
    }

    const indexEntries: McpToolIndexEntry[] = [];
    const resourceEntries: McpResourceIndexEntry[] = [];
    const prompts = new Map<string, McpPromptCatalogEntry[]>();
    const serverProviderScopes = new Map<string, McpProviderScope>();

    const { user: userConfigFile } = this.loadMergedConfig();
    const currentUserDigest = this.userConfigDigest(userConfigFile);

    let userCacheHit = false;
    if (
      userServers.length > 0 &&
      sharedUserMcpToolingCache &&
      sharedUserMcpToolingCache.digest === currentUserDigest
    ) {
      const cached = sharedUserMcpToolingCache;
      if (!Array.isArray(cached.resourceEntries) || !(cached.serverProviderScopes instanceof Map)) {
        // After an in-process hot update the old cache lacks fields; discard it and rediscover below
        sharedUserMcpToolingCache = undefined;
      } else {
        userCacheHit = true;
        indexEntries.push(...cached.indexEntries);
        resourceEntries.push(...cached.resourceEntries);
        for (const [serverName, entries] of cached.prompts) {
          prompts.set(serverName, entries);
        }
        for (const [serverName, scope] of cached.serverProviderScopes) {
          serverProviderScopes.set(serverName, scope);
        }
        for (const [serverName, status] of cached.serverStates) {
          this.registry.setServerState(serverName, status.state, {
            cachedTools: status.cachedTools,
            ...(status.lastError === undefined ? {} : { lastError: status.lastError }),
          });
        }
      }
    }
    console.error("[mcp-service] refreshToolingCaches.start", {
      servers: userServers.length + workspaceServers.length,
      userCacheHit,
      userServers: userServers.length,
      workspaceServers: workspaceServers.length,
    });

    const userDiscoveryTask =
      !userCacheHit && userServers.length > 0
        ? Promise.all(
            userServers.map(async (server) => {
              const localTools: McpToolIndexEntry[] = [];
              const localResources: McpResourceIndexEntry[] = [];
              const localPrompts = new Map<string, McpPromptCatalogEntry[]>();
              const localProviderScopes = new Map<string, McpProviderScope>();
              const status = await this.discoverServerTooling(
                server,
                localTools,
                localResources,
                localPrompts,
                localProviderScopes,
              );
              return {
                serverName: server.name,
                status,
                localTools,
                localResources,
                localPrompts,
                localProviderScopes,
              };
            }),
          )
        : Promise.resolve(null);

    const workspaceDiscoveryTask =
      workspaceServers.length > 0
        ? Promise.all(
            workspaceServers.map(async (server) => {
              const localTools: McpToolIndexEntry[] = [];
              const localResources: McpResourceIndexEntry[] = [];
              const localPrompts = new Map<string, McpPromptCatalogEntry[]>();
              const localProviderScopes = new Map<string, McpProviderScope>();
              await this.discoverServerTooling(
                server,
                localTools,
                localResources,
                localPrompts,
                localProviderScopes,
              );
              return { localTools, localResources, localPrompts, localProviderScopes };
            }),
          )
        : Promise.resolve([]);

    const [userResults, workspaceResults] = await Promise.all([
      userDiscoveryTask,
      workspaceDiscoveryTask,
    ]);

    if (userResults) {
      const userIndexEntries: McpToolIndexEntry[] = [];
      const userResourceEntries: McpResourceIndexEntry[] = [];
      const userPrompts = new Map<string, McpPromptCatalogEntry[]>();
      const userProviderScopes = new Map<string, McpProviderScope>();
      const userServerStates = new Map<
        string,
        { state: McpServerRuntimeState; cachedTools: number; lastError?: string }
      >();
      for (const item of userResults) {
        userIndexEntries.push(...item.localTools);
        userResourceEntries.push(...item.localResources);
        for (const [serverName, entries] of item.localPrompts) {
          userPrompts.set(serverName, entries);
        }
        for (const [serverName, scope] of item.localProviderScopes) {
          userProviderScopes.set(serverName, scope);
        }
        userServerStates.set(item.serverName, item.status);
      }
      sharedUserMcpToolingCache = {
        digest: currentUserDigest,
        indexEntries: [...userIndexEntries],
        resourceEntries: [...userResourceEntries],
        prompts: new Map(userPrompts),
        serverProviderScopes: new Map(userProviderScopes),
        serverStates: new Map(userServerStates),
      };
      indexEntries.push(...userIndexEntries);
      resourceEntries.push(...userResourceEntries);
      for (const [serverName, entries] of userPrompts) {
        prompts.set(serverName, entries);
      }
      for (const [serverName, scope] of userProviderScopes) {
        serverProviderScopes.set(serverName, scope);
      }
    }

    for (const item of workspaceResults) {
      indexEntries.push(...item.localTools);
      resourceEntries.push(...item.localResources);
      for (const [serverName, entries] of item.localPrompts) {
        prompts.set(serverName, entries);
      }
      for (const [serverName, scope] of item.localProviderScopes) {
        serverProviderScopes.set(serverName, scope);
      }
    }

    this.toolIndexStore = indexEntries;
    this.resourceIndexStore = resourceEntries;
    this.serverProviderScopeStore = serverProviderScopes;
    this.catalogRevisionStore += 1;
    this.promptCatalogStore = prompts;
    this.toolingCacheInitialized = this.toolingInvalidationVersion === startVersion;
    this.initialDiscoverySettled = true;
    console.error("[mcp-service] refreshToolingCaches.done", {
      indexedTools: indexEntries.length,
      indexedResources: resourceEntries.length,
      promptServers: prompts.size,
      userCacheHit,
    });
  }

  private async discoverServerTooling(
    server: ResolvedMcpServerConfig,
    indexEntries: McpToolIndexEntry[],
    resourceEntries: McpResourceIndexEntry[],
    prompts: Map<string, McpPromptCatalogEntry[]>,
    serverProviderScopes: Map<string, McpProviderScope>,
  ): Promise<{ state: McpServerRuntimeState; cachedTools: number; lastError?: string }> {
    const previousProviderScope = this.serverProviderScopeStore.get(server.name);
    if (
      server.transport.type === "extension" &&
      !this.serviceOptions.extensionTransports?.isAvailable(server.transport)
    ) {
      // Not an error: the hosting app (for example Desktop) is simply not attached right now.
      if (previousProviderScope) {
        serverProviderScopes.set(server.name, previousProviderScope);
      }
      this.registry.setServerState(server.name, "idle", { cachedTools: 0 });
      return { state: "idle", cachedTools: 0 };
    }
    this.registry.setServerState(server.name, "loading", { cachedTools: 0 });
    let handshakeSucceeded = false;
    try {
      return await this.withConnection(
        server,
        async (connection) => {
          handshakeSucceeded = true;
          const capabilities = connection.serverCapabilities;
          const serverTitle = connection.serverVersion?.title?.trim() || undefined;
          const ownerExtensionId = this.extensionServerOwnershipStore[server.name]?.extensionId;
          const serverProviderScope = parseMcpServerProviderScope(capabilities, ownerExtensionId);
          if (serverProviderScope) {
            serverProviderScopes.set(server.name, serverProviderScope);
          } else {
            serverProviderScopes.delete(server.name);
          }
          const [toolsResult, resourcesResult, promptsResult] = await Promise.all([
            server.capabilities.tools && capabilities?.tools !== undefined
              ? connection.listTools()
              : Promise.resolve({ tools: [] }),
            server.capabilities.resources && capabilities?.resources !== undefined
              ? connection.listResources()
              : Promise.resolve({ resources: [] }),
            server.capabilities.prompts && capabilities?.prompts !== undefined
              ? connection.listPrompts()
              : Promise.resolve({ prompts: [] }),
          ]);
          const discoveredTools = toolsResult.tools;
          const discoveredResources = resourcesResult.resources;
          const discoveredPrompts = promptsResult.prompts;

          const referencedUiUris = new Set<string>();
          for (const tool of discoveredTools) {
            const description =
              tool.description ?? `MCP tool ${tool.name} from server ${server.displayName}.`;
            const inputSchema = isJsonRecord(tool.inputSchema)
              ? (tool.inputSchema as JsonValue)
              : {
                  type: "object",
                  additionalProperties: true,
                };
            const annotations = parseMcpToolApprovalAnnotations(tool.annotations);
            const ui = parseMcpToolUiMeta(tool as { _meta?: Record<string, unknown> });
            const access = parseMcpToolAccessMeta((tool as Record<string, unknown>)["_meta"]);
            const providerScope =
              parseMcpToolProviderScope(
                (tool as Record<string, unknown>)["_meta"],
                ownerExtensionId,
              ) ?? serverProviderScope;
            if (ui?.resourceUri) {
              referencedUiUris.add(ui.resourceUri);
            }

            const title = tool.title?.trim() || tool.annotations?.title?.trim() || undefined;
            indexEntries.push({
              server: server.name,
              displayName: server.displayName,
              ...(serverTitle ? { serverTitle } : {}),
              toolName: tool.name,
              ...(title ? { title } : {}),
              description,
              inputSchema,
              ...(annotations ? { annotations } : {}),
              ...(ui ? { ui } : {}),
              ...(access ? { access } : {}),
              ...(providerScope ? { providerScope } : {}),
            });
          }

          resourceEntries.push(
            ...aggregateListedResourcesForServer(
              server.name,
              discoveredResources.map((resource) => ({
                uri: resource.uri,
                name: resource.name,
                ...(resource.description === undefined
                  ? {}
                  : { description: resource.description }),
                ...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
                ...(isMcpAppUiResource(
                  {
                    uri: resource.uri,
                    ...(resource.mimeType === undefined ? {} : { mimeType: resource.mimeType }),
                  },
                  referencedUiUris,
                )
                  ? { isMcpAppUi: true }
                  : {}),
                ...(serverProviderScope ? { providerScope: serverProviderScope } : {}),
              })),
            ),
          );

          prompts.set(
            server.name,
            discoveredPrompts.map((prompt) => ({
              name: prompt.name,
              ...(prompt.title === undefined ? {} : { title: prompt.title }),
              ...(prompt.description === undefined ? {} : { description: prompt.description }),
              arguments: (prompt.arguments ?? []).map((argument) => ({
                name: argument.name,
                ...(argument.description === undefined
                  ? {}
                  : { description: argument.description }),
                required: argument.required ?? false,
              })),
            })),
          );

          this.registry.clearServerError(server.name);
          this.registry.setServerState(server.name, "ready", {
            cachedTools: discoveredTools.length,
          });
          return { state: "ready", cachedTools: discoveredTools.length };
        },
        { retryOnTransportFailure: true },
      );
    } catch (error) {
      if (!handshakeSucceeded && previousProviderScope) {
        serverProviderScopes.set(server.name, previousProviderScope);
      }
      const lastError = describeError(error);
      this.registry.setServerState(server.name, "error", {
        cachedTools: 0,
        lastError,
      });
      return { state: "error", cachedTools: 0, lastError };
    }
  }

  private launchBackgroundRefresh(force: boolean): void {
    if (this.toolingRefreshPromise) {
      return;
    }

    const diskChanged = this.hasDiskConfigChanged();
    if (!force && this.toolingCacheInitialized && !diskChanged) {
      return;
    }

    this.toolingCacheInitialized = false;
    this.pendingInvalidationRefresh = false;
    // Only prime from disk on cold start before any resolved config exists; on subsequent
    // refreshes keep the previous resolved snapshot (including extension MCP servers) intact
    // until `refreshToolingCaches()` atomically swaps in the new discovery results.
    if (Object.keys(this.loadedConfigStore.resolved).length === 0) {
      this.primeRegistryFromDisk();
    }
    const refreshPromise = this.refreshToolingCaches();
    const settledPromise = refreshPromise.finally(() => {
      if (this.toolingRefreshPromise === refreshPromise) {
        this.toolingRefreshPromise = undefined;
      }
      if (!this.disposed && this.pendingInvalidationRefresh) {
        this.pendingInvalidationRefresh = false;
        this.launchBackgroundRefresh(true);
      }
    });
    void settledPromise.catch((error) => {
      console.error("[mcp-service] refreshToolingCaches.failed", {
        error: describeError(error),
      });
    });
    this.toolingRefreshPromise = refreshPromise;
  }

  private hasDiskConfigChanged(): boolean {
    if (!this.serviceOptions.configSource || this.diskConfigDigestStore === undefined) {
      return false;
    }
    try {
      const { merged } = this.loadMergedConfig();
      return mcpConfigDigest(merged) !== this.diskConfigDigestStore;
    } catch {
      return true;
    }
  }

  private primeRegistryFromDisk(): void {
    try {
      const { merged, serverScopes } = this.loadMergedConfig();
      const raw = merged;
      const nextDigest = mcpConfigDigest(raw);
      this.loadedConfigStore = {
        raw,
        resolved: {},
        serverScopes,
      };
      if (nextDigest !== this.configDigestStore) {
        this.registry.replaceConfig(raw);
        this.configDigestStore = nextDigest;
      }
      this.loadErrorStore = undefined;
    } catch (error) {
      this.loadedConfigStore = {
        raw: { servers: {} },
        resolved: {},
        serverScopes: {},
      };
      this.registry.replaceConfig({ servers: {} });
      this.configDigestStore = mcpConfigDigest({ servers: {} });
      this.loadErrorStore = describeError(error);
    }
  }

  private loadMergedConfig() {
    const files = this.serviceOptions.configSource?.read(this.includeWorkspaceConfig) ?? {
      user: { servers: {} },
      workspace: { servers: {} },
    };
    const workspace = this.includeWorkspaceConfig ? files.workspace : { servers: {} };
    return {
      user: files.user,
      merged: mergeMcpConfigFiles(files.user, workspace),
      serverScopes: mcpServerScopesFromFiles(files.user, workspace),
    };
  }

  private userConfigDigest(config: McpConfigFile): string {
    const mode = this.serviceOptions.enableMcpApps === true ? "mcp-apps" : "headless";
    return `${this.serviceOptions.configSource?.scopeKey ?? ""}\0${mode}\0${mcpConfigDigest(config)}`;
  }
}

function retainUnoverlaidExtensionOwnership(
  ownership: Record<string, ExtensionMcpServerOwnership> | undefined,
  extraServers: Record<string, McpServerConfig>,
  overlaidServers: Record<string, McpServerConfig>,
): Record<string, ExtensionMcpServerOwnership> {
  const retained: Record<string, ExtensionMcpServerOwnership> = {};
  for (const [name, entry] of Object.entries(ownership ?? {})) {
    if (name in extraServers && !(name in overlaidServers)) {
      retained[name] = entry;
    }
  }
  return retained;
}

function mcpConfigDigest(config: McpConfigFile): string {
  return createHash("sha1").update(JSON.stringify(config)).digest("hex");
}

/**
 * Reaching execution means the call was authorized (granted, approved, or bypassed), so an
 * argument-keyed resource becomes granted; path arguments take their authorized canonical form.
 */
function applyAccessBeforeCall(
  serverName: string,
  access: McpToolAccess,
  args: Record<string, unknown>,
  context: McpAccessCallContext,
): Record<string, unknown> {
  if (access.scope && access.argument) {
    const key = args[access.argument];
    if (typeof key === "string" && key) {
      context.grants.add(serverName, access.scope, key);
    }
  }
  if (!context.resolvedPaths) {
    return args;
  }
  const next = { ...args };
  for (const { argument } of access.paths) {
    const resolved = context.resolvedPaths[argument];
    if (resolved !== undefined) {
      next[argument] = resolved;
    }
  }
  return next;
}

async function resolveRuntimeServerConfig(
  name: string,
  server: McpServerConfig,
  workspaceRoot: string,
  lookup: EnvLookupStore,
): Promise<ResolvedMcpServerConfig> {
  const normalized = normalizeMcpServerConfig(name, server);

  return {
    ...normalized,
    transport: await resolveRuntimeTransportConfig(normalized.transport, workspaceRoot, lookup),
  };
}

async function resolveRuntimeTransportConfig(
  transport: ResolvedMcpTransportConfig,
  workspaceRoot: string,
  lookup: EnvLookupStore,
): Promise<ResolvedMcpTransportConfig> {
  switch (transport.type) {
    case "stdio": {
      const inheritedEnv = inheritedProcessEnvironment(lookup);
      const resolvedOverrides = resolveEnvRecord(transport.env, (name) =>
        lookupEnvValue(lookup, name),
      );
      const env = {
        ...inheritedEnv,
        ...resolvedOverrides,
      };

      const requestedCwd =
        transport.cwd === undefined ? undefined : resolveStdioCwd(workspaceRoot, transport.cwd);
      const cwd = await firstExistingDirectory([requestedCwd, workspaceRoot]);
      const args = await resolveStdioArgsAgainstCwd(transport.args, requestedCwd ?? cwd);
      if (requestedCwd && requestedCwd !== cwd) {
        console.error("[mcp-service] stdio.cwd.missing", {
          requested: requestedCwd,
          used: cwd,
        });
      }

      return {
        ...transport,
        command: await resolveStdioCommand(transport.command, env),
        env,
        args,
        ...(cwd === undefined ? {} : { cwd }),
      };
    }
    case "http":
      return {
        ...transport,
        headers: resolveEnvRecord(transport.headers, (name) => lookupEnvValue(lookup, name)),
      };
    case "extension":
      return transport;
  }
}

async function resolveStdioCommand(command: string, env: Record<string, string>): Promise<string> {
  const trimmed = command.trim();
  const hasDirectorySeparator = trimmed.includes("\\") || trimmed.includes("/");
  if (isAbsolute(trimmed) || hasDirectorySeparator) {
    const resolved = await resolveCommandCandidate(trimmed);
    if (!resolved) {
      throw new McpConfigError(`MCP executable not found: ${trimmed}`);
    }

    return resolved;
  }

  if (!isWindowsPlatform()) {
    return trimmed;
  }

  const pathEntries = splitWindowsPathEntries(env.PATH ?? process.env.PATH);
  const pathExtEntries = splitWindowsPathExtEntries(env.PATHEXT ?? process.env.PATHEXT);
  for (const candidate of buildWindowsCommandCandidates(trimmed, pathEntries, pathExtEntries)) {
    if (await pathExists(candidate)) {
      return candidate;
    }
  }

  return trimmed;
}

async function resolveCommandCandidate(path: string): Promise<string | undefined> {
  if (isWindowsPlatform() && !/\.[^\\/.]+$/u.test(path)) {
    const extensions = splitWindowsPathExtEntries(process.env.PATHEXT);
    for (const extension of extensions) {
      const candidate = `${path}${extension}`;
      if (await pathExists(candidate)) {
        return candidate;
      }
    }
  }

  return (await pathExists(path)) ? path : undefined;
}

function resolveStdioCwd(workspaceRoot: string, cwd: string): string {
  return isAbsolute(cwd) ? cwd : join(workspaceRoot, cwd);
}

async function firstExistingDirectory(
  candidates: Array<string | undefined>,
): Promise<string | undefined> {
  for (const candidate of candidates) {
    if (!candidate) {
      continue;
    }
    if (await pathExists(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

async function resolveStdioArgsAgainstCwd(
  args: string[],
  cwd: string | undefined,
): Promise<string[]> {
  if (!cwd) {
    return args;
  }

  const resolved: string[] = [];
  for (const arg of args) {
    if (!arg || arg.startsWith("-") || isAbsolute(arg)) {
      resolved.push(arg);
      continue;
    }
    const candidate = join(cwd, arg);
    resolved.push((await pathExists(candidate)) ? candidate : arg);
  }
  return resolved;
}

function inheritedProcessEnvironment(lookup: EnvLookupStore): Record<string, string> {
  const env: Record<string, string> = {};
  const processKeys = new Set<string>();

  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== "string") {
      continue;
    }

    env[key] = value;
    processKeys.add(normalizeEnvKey(key));
  }

  for (const [key, value] of lookup) {
    if (processKeys.has(key)) {
      continue;
    }

    env[key] = value;
  }

  return env;
}

function buildManagedServerForRust(
  name: string,
  server: McpServerConfig,
  resolved: ResolvedMcpServerConfig | undefined,
  scope: McpConfigScope | undefined,
): JsonValue {
  const enabled = server.enabled ?? true;
  const normalizedName = resolved?.name ?? (name.trim() || name);

  return {
    name: normalizedName,
    displayName: server.displayName?.trim() || resolved?.displayName || normalizedName,
    enabled,
    capabilities: capabilityTogglesFromConfig(server.capabilities),
    transport: transportConfigForRust(server.transport),
    state: enabled ? "ready" : "disabled",
    ...(scope ? { scope } : {}),
  };
}

function capabilityTogglesFromConfig(
  capabilities: Partial<McpCapabilityToggles> | undefined,
): JsonValue {
  return {
    tools: capabilities?.tools ?? true,
    resources: capabilities?.resources ?? true,
    prompts: capabilities?.prompts ?? true,
  };
}

function transportConfigForRust(transport: McpServerConfig["transport"]): JsonValue {
  switch (transport.type) {
    case "stdio":
      return {
        type: "stdio",
        command: transport.command,
        ...(transport.args === undefined ? {} : { args: transport.args }),
        ...(transport.env === undefined ? {} : { env: transport.env }),
        ...(transport.cwd === undefined ? {} : { cwd: transport.cwd }),
        ...(transport.timeoutMs === undefined ? {} : { timeout_ms: transport.timeoutMs }),
      };
    case "http":
      return {
        type: "http",
        url: transport.url,
        ...(transport.headers === undefined ? {} : { headers: transport.headers }),
        ...(transport.timeoutMs === undefined ? {} : { timeout_ms: transport.timeoutMs }),
      };
    case "extension":
      return {
        type: "extension",
        ...(transport.extensionId === undefined ? {} : { extension_id: transport.extensionId }),
        ...(transport.timeoutMs === undefined ? {} : { timeout_ms: transport.timeoutMs }),
      };
  }
}

function assertToolCapability(
  server: ResolvedMcpServerConfig,
  capabilities: SdkMcpConnection["serverCapabilities"],
): void {
  if (!server.capabilities.tools) {
    throw new McpConfigError(`MCP server ${server.name} does not have tools capability enabled`);
  }
  if (capabilities?.tools === undefined) {
    throw new McpConfigError(`MCP server ${server.name} does not support tools capability`);
  }
}

function assertResourceCapability(
  server: ResolvedMcpServerConfig,
  capabilities: SdkMcpConnection["serverCapabilities"],
): void {
  if (!server.capabilities.resources) {
    throw new McpConfigError(
      `MCP server ${server.name} does not have resources capability enabled`,
    );
  }
  if (capabilities?.resources === undefined) {
    throw new McpConfigError(`MCP server ${server.name} does not support resources capability`);
  }
}

function assertPromptCapability(
  server: ResolvedMcpServerConfig,
  capabilities: SdkMcpConnection["serverCapabilities"],
): void {
  if (!server.capabilities.prompts) {
    throw new McpConfigError(`MCP server ${server.name} does not have prompts capability enabled`);
  }
  if (capabilities?.prompts === undefined) {
    throw new McpConfigError(`MCP server ${server.name} does not support prompts capability`);
  }
}

function parsePromptArguments(argsJson: string | undefined): Record<string, string> | undefined {
  if (!argsJson?.trim()) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(argsJson);
  } catch (error) {
    throw new McpConfigError("MCP prompt arguments must be valid JSON", {
      cause: error instanceof Error ? error : undefined,
    });
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new McpConfigError("MCP prompt arguments must be a JSON object");
  }

  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    result[key] = stringifyPromptArgumentValue(value);
  }

  return result;
}

function stringifyPromptArgumentValue(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number" || typeof value === "boolean" || value === null) {
    return String(value);
  }

  return JSON.stringify(value);
}

function lookupEnvValue(lookup: EnvLookupStore, name: string): string | undefined {
  return lookup.get(normalizeEnvKey(name));
}

function normalizeEnvKey(name: string): string {
  return isWindowsPlatform() ? name.toUpperCase() : name;
}

async function queryWindowsRegistryEnvironment(path: string): Promise<Record<string, string>> {
  if (!isWindowsPlatform()) {
    return {};
  }

  const output = await execRegistryQuery(path);
  return parseWindowsRegistryEnvironment(output);
}

function execRegistryQuery(path: string): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      "reg",
      ["query", path],
      {
        encoding: "utf8",
        windowsHide: true,
        maxBuffer: 1024 * 1024,
      },
      (error, stdout) => {
        if (error) {
          resolve("");
          return;
        }

        resolve(String(stdout));
      },
    );
  });
}

function parseWindowsRegistryEnvironment(output: string): Record<string, string> {
  const values: Record<string, string> = {};

  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("HKEY_")) {
      continue;
    }

    const parts = trimmed.split(/\s{2,}/u);
    if (parts.length < 3) {
      continue;
    }

    const [name, type, ...valueParts] = parts;
    if (name === undefined || type === undefined || !type.startsWith("REG_")) {
      continue;
    }

    values[name] = valueParts.join("  ").trim();
  }

  return values;
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

class ServerConcurrencyLimiter {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly maxConcurrent: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      await new Promise<void>((resolve) => {
        this.queue.push(resolve);
      });
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.queue.shift();
      if (next) {
        next();
      }
    }
  }
}

const TRANSPORT_FAILURE_CODES = new Set<string | number>([
  -32001,
  404,
  410,
  "EPIPE",
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "UND_ERR_SOCKET",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CLOSED",
  "UND_ERR_DESTROYED",
]);

function isTransportFailureError(error: unknown): boolean {
  const visited = new Set<unknown>();
  let current: unknown = error;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (visited.has(current)) {
      break;
    }
    visited.add(current);
    if (current instanceof McpConnectionError) {
      return true;
    }
    if (typeof current === "object") {
      const record = current as { code?: unknown; cause?: unknown; message?: unknown };
      if (
        (typeof record.code === "string" || typeof record.code === "number") &&
        TRANSPORT_FAILURE_CODES.has(record.code)
      ) {
        return true;
      }
      const message =
        typeof record.message === "string"
          ? record.message
          : current instanceof Error
            ? current.message
            : "";
      if (
        /connection closed|transport closed|not connected|EPIPE|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|terminated|fetch failed|request timed out|UND_ERR_|session not found|HTTP 404|HTTP 410/iu.test(
          message,
        )
      ) {
        return true;
      }
      current = record.cause;
      continue;
    }
    if (
      /connection closed|transport closed|not connected|EPIPE|ECONNRESET|ECONNREFUSED|ETIMEDOUT|socket hang up|terminated|fetch failed|request timed out|UND_ERR_|session not found|HTTP 404|HTTP 410/iu.test(
        String(current),
      )
    ) {
      return true;
    }
    break;
  }
  return false;
}

async function closeConnectionQuietly(
  connection: SdkMcpConnection,
  context: string,
): Promise<void> {
  try {
    await connection.close();
  } catch (error) {
    console.error("[mcp-service] connection.close failed", {
      context,
      error: describeError(error),
    });
  }
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }

  return String(error);
}

function parseOptionalJsonValue(argsJson: string | undefined): JsonValue {
  if (!argsJson?.trim()) {
    return null;
  }

  try {
    return JSON.parse(argsJson) as JsonValue;
  } catch (error) {
    throw new McpConfigError("MCP tool arguments must be valid JSON", {
      cause: error instanceof Error ? error : undefined,
    });
  }
}

function isJsonRecord(value: unknown): value is Record<string, JsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMcpToolRequest(value: JsonValue): value is McpToolRequest {
  return (
    isJsonRecord(value) &&
    value.kind === "mcpTool" &&
    typeof value.name === "string" &&
    typeof value.server === "string" &&
    typeof value.displayName === "string" &&
    typeof value.toolName === "string" &&
    "arguments" in value
  );
}

function findToolIndexEntry(
  entries: McpToolIndexEntry[],
  serverName: string,
  toolName: string,
): McpToolIndexEntry | undefined {
  return entries.find((entry) => entry.server === serverName && entry.toolName === toolName);
}
