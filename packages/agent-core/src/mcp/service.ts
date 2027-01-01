import { createHash, randomUUID } from "node:crypto";

import { describeError } from "../errors.js";
import { isJsonObject } from "../json-guards.js";
import {
  createToolExecutionTextOutput,
  type JsonValue,
  type ToolExecutionMcpAppUi,
  type ToolExecutionOutput,
  type LlmImageContentPart,
  type LlmVideoContentPart,
} from "../ports.js";
import type { ToolDefinition } from "../tool-definition.js";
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
  type LazyToolGatewayToolRequest,
} from "../tool-gateway/index.js";
import {
  SPIRIT_ACCESS_KEY,
  type McpAccessCallContext,
  type McpAccessResolveResult,
  type McpToolAccess,
} from "./access.js";
import {
  extractResourceUriFromToolResult,
  isMcpAppHtmlMimeType,
  isMcpAppUiResource,
  parseMcpAppResourceResult,
  type McpAppResourcePayload,
  type McpToolUiMeta,
} from "./apps.js";
import { buildMcpToolCatalogSnapshot, findResourceIndexEntry } from "./catalog-snapshot.js";
import type { McpGetPromptResult, McpReadResourceResult, SdkMcpConnection } from "./client.js";
import { mergeMcpConfigFiles, mcpServerScopesFromFiles, type McpConfigScope } from "./config.js";
import { McpConnectionPool } from "./connection-pool.js";
import { McpAppToolApprovalRequiredError, McpConfigError } from "./errors.js";
import {
  mcpExtensionServerKey,
  type McpExtensionServerTarget,
  type McpExtensionTransportProvider,
} from "./extension-transport.js";
import { resolveMcpLogger, type McpLogger, type ResolvedMcpLogger } from "./logger.js";
import {
  buildSpiritProviderCallMeta,
  matchesMcpProviderScope,
  parseMcpServerProviderScope,
  parseMcpToolProviderScope,
  type ActiveMcpProviderContext,
  type McpProviderScope,
} from "./provider.js";
import { serializeManagedServersForRust, type RustManagedMcpServerWire } from "./rust-wire.js";
import { McpEnvResolver, resolveRuntimeServerConfig } from "./runtime-env.js";
import {
  assertPromptCapability,
  assertResourceCapability,
  assertToolCapability,
  isMcpToolRequest,
  mcpConfigDigest,
  parseOptionalJsonValue,
  parsePromptArguments,
  prepareAccessCall,
  retainUnoverlaidExtensionOwnership,
  type McpToolRequest,
} from "./service-helpers.js";
import { buildSpiritSessionCallMeta, type ActiveMcpSessionContext } from "./session.js";
import {
  SPIRIT_UI_CALL_TOOL_TIMEOUT_MS,
  type ExtensionMcpServerOwnership,
  type McpUiOpener,
} from "./spirit-ui.js";
import { McpServerStatusStore } from "./status-store.js";
import {
  resolveMcpToolCard,
  resolveMcpToolCardResultDetail,
  type McpToolCardSummary,
} from "./tool-card.js";
import {
  discoverConnectedServerTooling,
  findToolIndexEntry,
  invalidateSharedUserMcpToolingCache,
  invalidateSharedUserMcpToolingCacheIfDigestMismatch,
  readSharedUserMcpToolingCache,
  writeSharedUserMcpToolingCache,
  type McpPromptCatalogEntry,
  type McpServerDiscoveryStatus,
} from "./tooling-cache.js";
import type {
  McpConfigFile,
  McpResourceIndexEntry,
  McpToolApprovalAnnotations,
  McpToolIndexEntry,
  ResolvedMcpServerConfig,
  ToolAgentMcpToolCatalogSnapshot,
} from "./types.js";

export { invalidateSharedUserMcpToolingCache, type McpToolRequest };

interface LoadedMcpConfig {
  raw: McpConfigFile;
  resolved: Record<string, ResolvedMcpServerConfig>;
  serverScopes: Record<string, McpConfigScope>;
  /** Server names contributed globally by extensions (not overridden by workspace mcp.json). */
  globalExtraServers: ReadonlySet<string>;
}

interface ServerTooling {
  serverName: string;
  status: McpServerDiscoveryStatus;
  localTools: McpToolIndexEntry[];
  localResources: McpResourceIndexEntry[];
  localPrompts: Map<string, McpPromptCatalogEntry[]>;
  localProviderScopes: Map<string, McpProviderScope>;
}

interface ToolingDiscoveryPlan {
  grant: McpConfigFile | undefined;
  startVersion: number;
  digest: string | undefined;
  userServers: ResolvedMcpServerConfig[];
  workspaceServers: ResolvedMcpServerConfig[];
}

interface ToolingRefresh {
  startedAt: number;
  registered: Promise<ToolingDiscoveryPlan | undefined>;
  complete: Promise<void>;
}

export interface McpExtraConfigFile extends McpConfigFile {
  /** Extension MCP ownership; never written to user/workspace mcp.json. */
  extensionServerOwnership?: Record<string, ExtensionMcpServerOwnership>;
}

export type McpExtraConfigProvider = () => McpExtraConfigFile | Promise<McpExtraConfigFile>;

export interface McpProviderFilter {
  activeProvider?: ActiveMcpProviderContext | undefined;
}

type AttachAssets = (assets: (LlmImageContentPart | LlmVideoContentPart)[]) => void;

interface SessionCall {
  extensionId: string;
  server: string;
  toolName: string;
  resolvedPaths?: Record<string, string | string[]>;
  attachAssets?: AttachAssets;
  sessionId: string;
  toolCallId: string;
  args: Record<string, unknown>;
  approved: boolean;
  approvalToken?: string;
  signal?: AbortSignal;
}

interface ModelReferenceBinding {
  extensionId: string;
  argument: string;
}

export interface McpCallToolOptions {
  /** Only the host can attach validated local artifacts, never the tool response body. */
  attachAssets?: AttachAssets;
  signal?: AbortSignal;
  uiOpener?: McpUiOpener;
  /** Grants and authorized paths for tools that declare `spirit/access`. */
  access?: McpAccessCallContext & { modelReference?: ModelReferenceBinding };
  /** Active session provider context for `spirit/provider` isolation and `instanceId` forwarding. */
  activeProvider?: ActiveMcpProviderContext;
  /** Rejects calls whose `spirit/provider` scope does not match `activeProvider`. */
  enforceProviderScope?: boolean;
  /** Caller session context forwarded via `_meta["spirit/session"]` to authorized extension MCP servers. */
  activeSession?: ActiveMcpSessionContext;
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
  /** Structured logger for config, discovery, and connection diagnostics. */
  logger?: McpLogger;
}

export interface McpConfigSource {
  /** Separates the tooling cache for different user configuration roots. */
  scopeKey: string;
  /** Synchronous to support immediate status-store priming before background refresh. */
  read(includeWorkspace: boolean): { user: McpConfigFile; workspace: McpConfigFile };
}

const EMPTY_EXTRA_CONFIG: McpExtraConfigFile = Object.freeze({ servers: Object.freeze({}) });

export class McpService {
  private readonly approvalSources = new WeakMap<
    McpAccessResolveResult,
    { connection: SdkMcpConnection; toolName: string }
  >();
  private readonly statusStore = new McpServerStatusStore();
  private readonly envResolver = new McpEnvResolver();
  private readonly logger: ResolvedMcpLogger;
  private readonly pool: McpConnectionPool;
  private turnServers: (McpConfigFile & { signal: AbortSignal }) | undefined;
  private readonly turnSignals = new WeakMap<ResolvedMcpServerConfig, AbortSignal>();
  private loadedConfigStore: LoadedMcpConfig = {
    raw: { servers: {} },
    resolved: {},
    serverScopes: {},
    globalExtraServers: new Set(),
  };
  private configDigestStore = mcpConfigDigest({ servers: {} });
  private diskConfigDigestStore: string | undefined;
  private resolvedConfigDigestStore: string | undefined;
  private ownershipJsonStore = "{}";
  private serverScopesJsonStore = "{}";
  private resolvedEnvVersionStore: number | undefined;
  private lastDiskUserRef: McpConfigFile | undefined;
  private lastDiskWorkspaceRef: McpConfigFile | undefined;
  private lastDiskMergedStore:
    | {
        user: McpConfigFile;
        merged: McpConfigFile;
        serverScopes: Record<string, McpConfigScope>;
        serverScopesJson: string;
        digest: string;
      }
    | undefined;
  private indexedTools: McpToolIndexEntry[] = [];
  private indexedResources: McpResourceIndexEntry[] = [];
  private readonly pendingExtensionIndexes = new Map<string, ServerTooling>();
  private serverProviderScopeStore = new Map<string, McpProviderScope>();
  private catalogRevisionStore = 0;
  private promptCatalogStore = new Map<string, McpPromptCatalogEntry[]>();
  private loadErrorStore: string | undefined;
  private toolingRefresh: ToolingRefresh | undefined;
  private toolingCacheInitialized = false;
  private readonly initialExtensions = new Map<string, Promise<ServerTooling>>();
  private initialDiscoverySettled = false;
  private toolingInvalidationVersion = 0;
  private pendingInvalidationRefresh = false;
  private pendingInvalidationForce = false;
  private extensionServerOwnershipStore: Record<string, ExtensionMcpServerOwnership> = {};
  private disposed = false;
  private readonly stopWatchingExtensionTransports: (() => void) | undefined;

  constructor(
    private readonly workspaceRootStore = process.cwd(),
    private readonly includeWorkspaceConfig = true,
    private readonly serviceOptions: McpServiceOptions = {},
  ) {
    this.logger = resolveMcpLogger(serviceOptions.logger);
    this.statusStore.replaceConfig({ servers: {} });
    this.pool = new McpConnectionPool({
      statusStore: this.statusStore,
      logger: this.logger,
      enableMcpApps: serviceOptions.enableMcpApps === true,
      idleTimeoutMs: serviceOptions.idleTimeoutMs,
      extensionTransports: serviceOptions.extensionTransports,
      // Revocation must interrupt an unfinished handshake and reject late transport retries.
      connectionSignal: (server) => this.turnSignals.get(server),
      getExtensionOwnership: (serverName) => this.extensionServerOwnershipStore[serverName],
      onServerCatalogInvalidated: (serverName) => this.invalidateToolingCacheForServer(serverName),
    });
    this.stopWatchingExtensionTransports = serviceOptions.extensionTransports?.onAvailabilityChange(
      (target) => this.handleExtensionServerAvailability(target),
    );
  }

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
      void this.pool.evictServer(server.name, `extensionHost:${server.name}`);
      this.invalidateToolingCacheForServer(server.name);
    }
  }

  private replaceIndexes(tools: McpToolIndexEntry[], resources: McpResourceIndexEntry[]): void {
    this.indexedTools = tools;
    this.indexedResources = resources;
    this.pendingExtensionIndexes.clear();
  }

  // Most readers wait for the full discovery result. A reader that arrives earlier
  // needs all completed extensions, without changing a previous reader's snapshot.
  private applyPendingExtensionIndexes(): void {
    const pending = this.pendingExtensionIndexes;
    if (!pending.size) return;
    // A caller following each completion only needs a single name comparison.
    const single = pending.size === 1 ? pending.keys().next().value : undefined;
    const replaces = (server: string) =>
      single === undefined ? pending.has(server) : server === single;
    const tools = this.indexedTools.filter((entry) => !replaces(entry.server));
    const resources = this.indexedResources.filter((entry) => !replaces(entry.server));
    for (const result of pending.values()) {
      for (const tool of result.localTools) tools.push(tool);
      for (const resource of result.localResources) resources.push(resource);
    }
    this.replaceIndexes(tools, resources);
  }

  private get toolIndexStore(): McpToolIndexEntry[] {
    this.applyPendingExtensionIndexes();
    return this.indexedTools;
  }

  private get resourceIndexStore(): McpResourceIndexEntry[] {
    this.applyPendingExtensionIndexes();
    return this.indexedResources;
  }

  toolDefinitionsJson(filter?: McpProviderFilter): ToolDefinition[] {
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
      this.statusStore,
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

  /** A tool can override its server's scope. Prompts always inherit the server scope. */
  modelPromptCatalog(
    filter: McpProviderFilter,
  ): ReadonlyMap<string, readonly McpPromptCatalogEntry[]> {
    const visible = new Map<string, readonly McpPromptCatalogEntry[]>();
    for (const [name, prompts] of this.promptCatalogStore) {
      const server = this.loadedConfigStore.resolved[name];
      if (
        prompts.length &&
        server?.enabled &&
        server.capabilities.prompts &&
        matchesMcpProviderScope(this.serverProviderScopeStore.get(name), filter.activeProvider)
      )
        visible.set(name, prompts);
    }
    return visible;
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
    const state = this.statusStore.get(serverName)?.state;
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

  /** Tool metadata alone cannot opt a path into the host's generated media exemption. */
  lookupModelReference(serverName: string, toolName: string): ModelReferenceBinding | undefined {
    const owner = this.extensionServerOwnershipStore[serverName];
    const transport = this.loadedConfigStore.resolved[serverName]?.transport;
    const operation = owner?.modelTools?.[toolName];
    const argument = operation?.referenceImagesArgument;
    if (
      !argument ||
      !owner?.sessionContext ||
      transport?.type !== "extension" ||
      owner.extensionId !== transport.extensionId
    ) {
      return undefined;
    }
    const access = this.lookupToolAccess(serverName, toolName);
    if (
      access?.grant?.kind !== "per-call" ||
      !access.paths.some((path) => path.argument === argument)
    ) {
      return undefined;
    }
    return { extensionId: owner.extensionId, argument };
  }

  /** Asks the server whether an access-scoped call should skip approval or prompt with localized copy. */
  async resolveAccess(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    options?: {
      locale?: string;
      activeSession?: ActiveMcpSessionContext;
    },
  ): Promise<McpAccessResolveResult> {
    const server = await this.requireConnectableServer(serverName);
    const ownership = this.extensionServerOwnershipStore[server.name];
    if (
      server.transport.type !== "extension" ||
      ownership?.extensionId !== server.transport.extensionId
    ) {
      throw new McpConfigError(
        `MCP server ${server.name} is not an owned extension server and cannot resolve spirit/access`,
      );
    }
    const sessionMeta = buildSpiritSessionCallMeta(server, ownership, options?.activeSession);
    return this.pool.withConnection(server, async (connection) => {
      const result = await connection.resolveAccess(toolName, args, {
        ...(options?.locale ? { locale: options.locale } : {}),
        ...(sessionMeta ? { meta: sessionMeta } : {}),
      });
      if (!result.skip && result.approvalToken) {
        this.approvalSources.set(result, { connection, toolName });
      }
      return result;
    });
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
    await this.ensureToolingCache(parsed.server);
    const indexed = findToolIndexEntry(this.toolIndexStore, parsed.server, parsed.tool);
    if (indexed?.ui?.appOnly) {
      throw new McpConfigError(
        `MCP tool ${parsed.server}/${parsed.tool} is app-only and cannot be called by the model`,
      );
    }

    const argsJson = parsed.arguments === undefined ? undefined : JSON.stringify(parsed.arguments);
    const {
      request: mcpRequest,
      server,
      configChanged,
    } = await this.createToolRequestWithServer(parsed.server, parsed.tool, argsJson);
    const canReuseServer = !configChanged && this.toolingCacheInitialized;
    return this.executeToolRequestWithUiInternal(
      mcpRequest,
      options,
      argsJson,
      canReuseServer ? server : undefined,
      canReuseServer,
    );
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
    const snapshot = this.statusStore.snapshot();
    if (this.loadErrorStore === undefined) {
      return snapshot;
    }

    return {
      ...snapshot,
      state: "error",
      lastError: this.loadErrorStore,
    };
  }

  async ensureToolingCache(serverName?: string): Promise<void> {
    if (this.toolingCacheInitialized && !this.hasDiskConfigChanged()) {
      return;
    }

    this.ensureToolingCacheInBackground();
    while (this.toolingRefresh) {
      const refresh = this.toolingRefresh;
      if (serverName && !this.initialDiscoverySettled) {
        // A cold call can start discovery itself, before any extension is registered.
        await refresh.registered;
        if (this.toolingRefresh !== refresh) continue;
        const local = this.initialExtensions.get(serverName);
        if (local && !this.hasDiskConfigChanged()) {
          await local;
          if (this.initialExtensions.get(serverName) === local) return;
          continue;
        }
      }
      await refresh.complete;
      if (this.toolingRefresh === refresh) return;
    }
  }

  /**
   * Wait for the initial MCP tooling discovery to settle (bounded by `timeoutMs`),
   * returning immediately once initial discovery has completed at least once.
   * Subsequent disk or secret-driven re-refreshes run asynchronously in the background
   * so live session refreshes and turns never block behind them.
   */
  async waitForInitialToolingCache(timeoutMs = 15_000, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    this.ensureToolingCacheInBackground();
    const refresh = this.toolingRefresh;
    if (this.initialDiscoverySettled || !refresh) return;

    // Turn preparation and dispatch may await the same discovery. Budget it once,
    // and let each waiter cancel without aborting another session's discovery.
    const remaining = timeoutMs - (performance.now() - refresh.startedAt);
    if (timeoutMs > 0 && remaining <= 0) return;

    let timer: ReturnType<typeof setTimeout> | undefined;
    let cancel!: () => void;
    const interrupted = new Promise<void>((resolve) => {
      cancel = resolve;
      signal?.addEventListener("abort", cancel, { once: true });
    });
    try {
      if (timeoutMs > 0) {
        timer = setTimeout(cancel, Math.ceil(remaining));
        timer.unref?.();
      }
      await Promise.race([refresh.complete.catch(() => {}), interrupted]);
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }

  ensureToolingCacheInBackground(): void {
    this.launchBackgroundRefresh(false);
  }

  /** Only call on a session-private service. Temporary servers have no management or shared-cache scope. */
  bindTurnServers(config: McpConfigFile): () => void {
    if (this.turnServers || this.disposed)
      throw new McpConfigError("Cannot bind turn MCP servers.");
    const controller = new AbortController();
    const grant = { servers: { ...config.servers }, signal: controller.signal };
    this.turnServers = grant;
    this.invalidateTurnTooling();
    return () => {
      if (this.turnServers !== grant) return;
      this.turnServers = undefined;
      controller.abort();
      this.invalidateTurnTooling();
      const { resolved, raw } = this.loadedConfigStore;
      for (const name of Object.keys(grant.servers)) {
        const server = resolved[name];
        if (!server || this.turnSignals.get(server) !== grant.signal) continue;
        delete resolved[name];
        delete raw.servers[name];
        this.promptCatalogStore.delete(name);
        this.serverProviderScopeStore.delete(name);
        void this.pool.evictServer(name, "turn ended");
      }
      this.statusStore.replaceConfig(raw);
      this.configDigestStore = mcpConfigDigest(raw);
      this.replaceIndexes(
        this.toolIndexStore.filter((entry) => !Object.hasOwn(grant.servers, entry.server)),
        this.resourceIndexStore.filter((entry) => !Object.hasOwn(grant.servers, entry.server)),
      );
      this.catalogRevisionStore += 1;
    };
  }

  private invalidateTurnTooling(): void {
    this.toolingInvalidationVersion += 1;
    this.initialExtensions.clear();
    this.initialDiscoverySettled = false;
    this.toolingCacheInitialized = false;
    this.toolingRefresh = undefined;
    this.resolvedConfigDigestStore = undefined;
  }

  async refreshConfig(): Promise<boolean> {
    const grant = this.turnServers;
    try {
      const extra = await this.loadExtraConfig();
      const {
        merged,
        serverScopes,
        serverScopesJson: nextServerScopesJson,
        digest: nextDiskDigest,
      } = this.loadMergedConfig();
      const hasExtra = extra !== EMPTY_EXTRA_CONFIG;
      const base = hasExtra ? mergeMcpConfigFiles(extra, merged) : merged;
      if (grant && Object.keys(grant.servers).some((name) => Object.hasOwn(base.servers, name))) {
        throw new McpConfigError("A turn MCP server conflicts with a configured server.");
      }
      const raw = grant ? mergeMcpConfigFiles(base, grant) : base;
      const nextOwnership = hasExtra
        ? retainUnoverlaidExtensionOwnership(
            extra.extensionServerOwnership,
            extra.servers,
            merged.servers,
          )
        : {};
      const nextDigest = hasExtra || grant ? mcpConfigDigest(raw) : nextDiskDigest;
      const nextOwnershipJson = hasExtra ? JSON.stringify(nextOwnership) : "{}";
      const { lookup, version: envVersion } = await this.envResolver.getEnvSnapshot();

      if (
        this.resolvedConfigDigestStore !== undefined &&
        this.loadErrorStore === undefined &&
        nextDigest === this.configDigestStore &&
        nextDiskDigest === this.diskConfigDigestStore &&
        nextOwnershipJson === this.ownershipJsonStore &&
        nextServerScopesJson === this.serverScopesJsonStore &&
        envVersion === this.resolvedEnvVersionStore
      ) {
        return false;
      }

      const globalExtraServers = new Set<string>();
      for (const serverName of Object.keys(extra.servers)) {
        if (!(serverName in serverScopes)) {
          globalExtraServers.add(serverName);
        }
      }
      const previousOwnership = this.extensionServerOwnershipStore;
      const previousResolved = this.loadedConfigStore.resolved;
      const configChanged = nextDigest !== this.configDigestStore;
      const resolvedEntries = await Promise.all(
        Object.entries(raw.servers).map(async ([name, server]) => {
          const resolved = await resolveRuntimeServerConfig(
            name,
            server,
            this.workspaceRootStore,
            lookup,
            this.logger,
          ).catch((error: unknown) => {
            if (grant && Object.hasOwn(grant.servers, name))
              throw new McpConfigError("Failed to configure a temporary MCP server.");
            throw error;
          });
          if (grant && Object.hasOwn(grant.servers, name))
            this.turnSignals.set(resolved, grant.signal);
          return [name, resolved] as const;
        }),
      );
      if (this.turnServers !== grant) return false;
      if (configChanged) this.statusStore.replaceConfig(raw);
      const nextResolvedDigest = createHash("sha256")
        .update(JSON.stringify([resolvedEntries, nextOwnership]))
        .digest("hex");
      const effectiveChanged =
        configChanged || nextResolvedDigest !== this.resolvedConfigDigestStore;
      const resolvedRecord = Object.fromEntries(resolvedEntries);
      const nextUserDigest = this.computeSharedUserToolingDigest(
        raw,
        resolvedRecord,
        serverScopes,
        globalExtraServers,
        nextOwnership,
      );
      invalidateSharedUserMcpToolingCacheIfDigestMismatch(nextUserDigest);

      this.extensionServerOwnershipStore = nextOwnership;
      this.loadedConfigStore = {
        raw,
        resolved: resolvedRecord,
        serverScopes,
        globalExtraServers,
      };
      if (effectiveChanged && this.initialExtensions.size) {
        this.initialExtensions.clear();
        this.toolingInvalidationVersion += 1;
      }
      this.pruneStaleServerProviderScopes(previousResolved, previousOwnership);
      this.diskConfigDigestStore = nextDiskDigest;
      this.resolvedConfigDigestStore = nextResolvedDigest;
      this.ownershipJsonStore = nextOwnershipJson;
      this.serverScopesJsonStore = nextServerScopesJson;
      this.resolvedEnvVersionStore = envVersion;
      await this.pool.evictStale(this.loadedConfigStore.resolved);
      if (this.turnServers !== grant) return false;
      if (effectiveChanged) {
        this.configDigestStore = nextDigest;
        this.toolingCacheInitialized = false;
      }
      this.loadErrorStore = undefined;
      return effectiveChanged;
    } catch (error) {
      if (this.turnServers !== grant) return false;
      this.loadErrorStore = describeError(error);
      this.diskConfigDigestStore = undefined;
      this.resolvedConfigDigestStore = undefined;
      this.resolvedEnvVersionStore = undefined;
      this.toolingCacheInitialized = false;
      this.toolingInvalidationVersion += 1;
      this.initialExtensions.clear();
      this.replaceIndexes([], []);
      this.serverProviderScopeStore = new Map();
      this.catalogRevisionStore += 1;
      this.promptCatalogStore = new Map<string, McpPromptCatalogEntry[]>();
      throw error;
    }
  }

  private async loadExtraConfig(): Promise<McpExtraConfigFile> {
    const provider = this.serviceOptions.extraConfigs;
    if (!provider) {
      return EMPTY_EXTRA_CONFIG;
    }
    try {
      return await provider();
    } catch (error) {
      this.logger.warn("[mcp-service] extraConfigs.failed", { error: describeError(error) });
      return EMPTY_EXTRA_CONFIG;
    }
  }

  async startBackgroundRefresh(): Promise<void> {
    this.launchBackgroundRefresh(true);
    await this.toolingRefresh?.complete;
  }

  startBackgroundRefreshInBackground(force = true): void {
    this.launchBackgroundRefresh(force);
  }

  private toolCardForRequest(name: string, argumentsJson: string): McpToolCardSummary | undefined {
    let target;
    try {
      target = parseLazyToolGatewayArguments(name, argumentsJson);
    } catch {
      // A malformed call still goes through the gateway's normal validation path.
      return undefined;
    }
    if (target.provider !== "mcp") return undefined;
    const entry = findToolIndexEntry(this.toolIndexStore, target.server, target.tool);
    const presentation =
      this.extensionServerOwnershipStore[target.server]?.modelTools?.[target.tool];
    if (entry && presentation && Object.hasOwn(presentation, "artifact")) {
      return { artifact: presentation.artifact, headlines: presentation.headlines };
    }
    return entry?.card ? resolveMcpToolCard(entry.card, target.arguments) : undefined;
  }

  async requestFromFunctionCall(
    name: string,
    argumentsJson: string,
  ): Promise<
    | LazyToolGatewayToolRequest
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

    const mcpToolCard = this.toolCardForRequest(name, argumentsJson);
    return {
      kind: "lazyToolGateway",
      name,
      argumentsJson,
      ...(mcpToolCard ? { mcpToolCard } : {}),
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
    await this.ensureToolingCache(server);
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

    if (!indexed) {
      throw new McpConfigError(`Unknown MCP resource: ${server}/${uri}`);
    }
  }

  private async createToolRequestWithServer(
    serverName: string,
    toolName: string,
    argsJson?: string,
  ): Promise<{ request: McpToolRequest; server: ResolvedMcpServerConfig; configChanged: boolean }> {
    const configChanged = await this.refreshConfig();

    const server = this.loadedConfigStore.resolved[serverName];
    if (!server) {
      throw new McpConfigError(`Unknown MCP server: ${serverName}`);
    }

    return {
      server,
      configChanged,
      request: {
        kind: "mcpTool",
        name: `${server.name}/${toolName}`,
        server: server.name,
        displayName: server.displayName,
        toolName,
        arguments: parseOptionalJsonValue(argsJson),
      },
    };
  }

  async createToolRequest(
    serverName: string,
    toolName: string,
    argsJson?: string,
  ): Promise<McpToolRequest> {
    return (await this.createToolRequestWithServer(serverName, toolName, argsJson)).request;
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
    const { request, server } = await this.createToolRequestWithServer(
      serverName,
      toolName,
      argsJson,
    );
    return this.callToolRequestWithServer(request, this.assertServerEnabled(server), options);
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
    return this.executeToolRequestWithUiInternal(request, options, rawArgumentsJson);
  }

  private async executeToolRequestWithUiInternal(
    request: McpToolRequest,
    options?: McpCallToolOptions,
    rawArgumentsJson?: string,
    preResolvedServer?: ResolvedMcpServerConfig,
    skipToolingEnsure = false,
  ): Promise<ToolExecutionOutput> {
    if (!skipToolingEnsure) {
      await this.ensureToolingCache(request.server);
    }
    const indexed = findToolIndexEntry(this.toolIndexStore, request.server, request.toolName);
    if (indexed?.ui?.appOnly) {
      throw new McpConfigError(
        `MCP tool ${request.server}/${request.toolName} is app-only and cannot be called by the model`,
      );
    }

    const artifacts: (LlmImageContentPart | LlmVideoContentPart)[] = [];
    const invocation = {
      ...options,
      attachAssets: (items: typeof artifacts) => {
        artifacts.push(...items);
      },
    };
    const result =
      preResolvedServer && skipToolingEnsure
        ? await this.callToolRequestWithServer(
            request,
            this.assertServerEnabled(preResolvedServer),
            invocation,
          )
        : await this.callToolRequest(request, invocation);
    const text = JSON.stringify(result, null, 2);
    const baseOutput = createToolExecutionTextOutput(text);
    if (isJsonObject(result) && result.isError === true) {
      baseOutput.execution = { failed: true };
    } else if (artifacts.length > 0) {
      baseOutput.artifacts = artifacts;
    }
    const mcpApp = this.buildMcpAppHostUi(request, result, rawArgumentsJson);
    const mcpToolResultDetail =
      indexed?.card && resolveMcpToolCardResultDetail(indexed.card, result);
    if (!mcpApp && !mcpToolResultDetail) {
      return baseOutput;
    }

    return {
      ...baseOutput,
      hostUi: {
        ...(mcpApp ? { mcpApp } : {}),
        ...(mcpToolResultDetail ? { mcpToolResultDetail } : {}),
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
    await this.ensureToolingCache(serverName);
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

    const limiter = this.pool.appLimiterForServer(serverName);
    return limiter.run(async () => {
      const { request, server } = await this.createToolRequestWithServer(
        serverName,
        toolName,
        args === undefined ? undefined : JSON.stringify(args),
      );
      return this.callToolRequestWithServer(request, this.assertServerEnabled(server), options);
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

    const limiter = this.pool.appLimiterForServer(serverName);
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

  lookupExtensionServerOwnership(serverName: string): ExtensionMcpServerOwnership | undefined {
    return this.extensionServerOwnershipStore[serverName];
  }

  private readonly sessionCalls = new Map<string, SessionCall>();

  /** A single-use capability scoped to one in-flight, per-call authorized extension request. */
  takeSessionCall(token: string, sessionId: string) {
    const call = this.sessionCalls.get(token);
    if (!call || call.sessionId !== sessionId) throw new McpConfigError("Invalid session call.");
    this.sessionCalls.delete(token);
    call.signal?.throwIfAborted();
    return call;
  }

  async callToolRequest(request: McpToolRequest, options?: McpCallToolOptions): Promise<JsonValue> {
    const server = await this.requireConnectableServer(request.server);
    return this.callToolRequestWithServer(request, server, options);
  }

  private async callToolRequestWithServer(
    request: McpToolRequest,
    server: ResolvedMcpServerConfig,
    options?: McpCallToolOptions,
  ): Promise<JsonValue> {
    if (options?.enforceProviderScope) {
      const cachedIndexed = findToolIndexEntry(this.toolIndexStore, server.name, request.toolName);
      const hasAuthoritativeCachedScope =
        cachedIndexed !== undefined ||
        (this.toolingCacheInitialized && this.statusStore.get(server.name)?.state === "ready");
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

    return this.pool.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        assertToolCapability(server, capabilities);
        const argumentsValue = request.arguments;
        let args: Record<string, unknown> | undefined;
        if (isJsonObject(argumentsValue)) {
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
        const ownership = this.extensionServerOwnershipStore[server.name];
        const resolution = options?.access?.resolution;
        let accessMeta: Record<string, unknown> | undefined;
        if (resolution && !resolution.skip && resolution.approvalToken) {
          const source = this.approvalSources.get(resolution);
          if (
            source?.connection !== connection ||
            source.toolName !== request.toolName ||
            server.transport.type !== "extension" ||
            ownership?.extensionId !== server.transport.extensionId ||
            !access?.grant
          ) {
            throw new McpConfigError("The MCP tool changed. Request approval again.");
          }
          accessMeta = { [SPIRIT_ACCESS_KEY]: { approvalToken: resolution.approvalToken } };
        }
        const prepared =
          access && options?.access
            ? prepareAccessCall(server.name, access, args ?? {}, options.access)
            : undefined;
        const providerMeta = buildSpiritProviderCallMeta(
          effectiveScope,
          options?.activeProvider,
          ownerExtensionId,
        );
        const session = options?.activeSession;
        const callToken =
          session?.toolCallId &&
          ownership?.sessionContext &&
          server.transport.type === "extension" &&
          ownership.extensionId === server.transport.extensionId &&
          access?.grant?.kind === "per-call" &&
          options?.access
            ? randomUUID()
            : undefined;
        const sessionMeta = buildSpiritSessionCallMeta(server, ownership, session, callToken);
        const callMeta =
          providerMeta || sessionMeta || accessMeta
            ? { ...providerMeta, ...sessionMeta, ...accessMeta }
            : undefined;
        // Configuration and tool discovery can change while approval is pending.
        const reference = options?.access?.modelReference;
        if (reference) {
          const current = this.lookupModelReference(server.name, request.toolName);
          if (
            !callToken ||
            !sessionMeta ||
            current?.extensionId !== reference.extensionId ||
            current.argument !== reference.argument
          ) {
            throw new McpConfigError("The MCP tool changed. Request approval again.");
          }
        }
        const needsExtendedTimeout = Boolean(options?.uiOpener || sessionMeta);
        if (callToken && session?.toolCallId && ownership) {
          this.sessionCalls.set(callToken, {
            extensionId: ownership.extensionId,
            server: server.name,
            toolName: request.toolName,
            ...(options?.access?.resolvedPaths
              ? { resolvedPaths: structuredClone(options.access.resolvedPaths) }
              : {}),
            ...(options?.attachAssets ? { attachAssets: options.attachAssets } : {}),
            sessionId: session.sessionId,
            toolCallId: session.toolCallId,
            args: structuredClone(args ?? {}),
            approved: resolution?.skip === false,
            ...(resolution && !resolution.skip && resolution.approvalToken
              ? { approvalToken: resolution.approvalToken }
              : {}),
            ...(options?.signal ? { signal: options.signal } : {}),
          });
        }
        const result = await connection
          .callTool(
            request.toolName,
            prepared?.args ?? args,
            needsExtendedTimeout || callMeta
              ? {
                  ...(needsExtendedTimeout ? { timeoutMs: SPIRIT_UI_CALL_TOOL_TIMEOUT_MS } : {}),
                  ...(callMeta ? { meta: callMeta } : {}),
                }
              : undefined,
          )
          .finally(() => {
            if (callToken) this.sessionCalls.delete(callToken);
          });
        if (result.isError !== true) prepared?.onSuccess?.(result);
        this.statusStore.clearServerError(server.name);
        this.statusStore.setServerState(server.name, "ready", {
          cachedTools: this.statusStore.get(server.name)?.cachedTools ?? 0,
        });
        return result as JsonValue;
      },
      options,
    );
  }

  async listServers(): Promise<RustManagedMcpServerWire[]> {
    try {
      await this.refreshConfig();
    } catch (error) {
      this.logger.warn("[mcp-service] listServers.refreshConfigFailed", {
        error: describeError(error),
        cachedServerCount: Object.keys(this.loadedConfigStore.raw.servers).length,
      });
      throw error;
    }

    return serializeManagedServersForRust(
      this.loadedConfigStore.raw.servers,
      this.loadedConfigStore.resolved,
      this.loadedConfigStore.serverScopes,
    );
  }

  /** When startup refreshToolingCaches already populated statusStore / promptCatalog, the settings page does not need to reconnect MCP. */
  private inspectFromCache(name: string): JsonValue | null {
    const server = this.loadedConfigStore.resolved[name];
    if (!server?.enabled) {
      return null;
    }

    const status = this.statusStore.get(name);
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

    return this.pool.withConnection(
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

        this.statusStore.setServerState(server.name, "ready", {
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

    return this.pool.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        if (!(server.capabilities.tools && capabilities?.tools !== undefined)) {
          this.statusStore.setServerState(server.name, "ready", { cachedTools: 0 });
          return [];
        }

        const result = await connection.listTools();
        const tools = result.tools.map((tool) => ({
          name: tool.name,
          ...(tool.title === undefined ? {} : { title: tool.title }),
          ...(tool.description === undefined ? {} : { description: tool.description }),
          // @modelcontextprotocol/client declares Tool.inputSchema without an index signature compatible with JsonValue.
          inputSchema: tool.inputSchema as unknown as JsonValue,
          ...(isJsonObject(tool.outputSchema) ? { outputSchema: tool.outputSchema } : {}),
        }));
        this.statusStore.setServerState(server.name, "ready", { cachedTools: tools.length });
        return tools;
      },
      { retryOnTransportFailure: true },
    );
  }

  async listResources(name: string): Promise<JsonValue[]> {
    const server = await this.requireConnectableServer(name);

    return this.pool.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        if (!(server.capabilities.resources && capabilities?.resources !== undefined)) {
          this.statusStore.setServerState(server.name, "ready");
          return [];
        }

        const result = await connection.listResources();
        this.statusStore.setServerState(server.name, "ready");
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
      signal?: AbortSignal;
    },
  ): Promise<JsonValue & McpReadResourceResult> {
    const server = await this.requireConnectableServer(name);

    if (options?.enforceProviderScope) {
      const cachedIndexed = findResourceIndexEntry(this.resourceIndexStore, server.name, uri);
      const hasAuthoritativeCachedScope =
        cachedIndexed !== undefined ||
        (this.toolingCacheInitialized && this.statusStore.get(server.name)?.state === "ready");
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

    return this.pool.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        if (options?.enforceProviderScope) {
          const ownerExtensionId = this.extensionServerOwnershipStore[server.name]?.extensionId;
          const liveServerScope = parseMcpServerProviderScope(capabilities, ownerExtensionId);
          if (!matchesMcpProviderScope(liveServerScope, options.activeProvider)) {
            throw new McpConfigError(
              `MCP resource ${server.name}/${uri} is not available for the active provider`,
            );
          }
        }
        assertResourceCapability(server, capabilities);
        options?.signal?.throwIfAborted();
        const result = await connection.readResource(uri, options?.signal);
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
        this.statusStore.clearServerError(server.name);
        this.statusStore.setServerState(server.name, "ready");
        return result as JsonValue & McpReadResourceResult;
      },
      { retryOnTransportFailure: true },
    );
  }

  async listPrompts(name: string): Promise<JsonValue[]> {
    const server = await this.requireConnectableServer(name);

    return this.pool.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        if (!(server.capabilities.prompts && capabilities?.prompts !== undefined)) {
          this.statusStore.setServerState(server.name, "ready");
          return [];
        }

        const result = await connection.listPrompts();
        this.statusStore.setServerState(server.name, "ready");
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
      this.primeStatusStoreFromDisk();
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

  async getPrompt(
    name: string,
    prompt: string,
    argsJson?: string,
    filter?: McpProviderFilter & { signal?: AbortSignal },
  ): Promise<JsonValue & McpGetPromptResult> {
    const server = await this.requireConnectableServer(name);
    const args = parsePromptArguments(argsJson);
    if (
      filter &&
      !this.modelPromptCatalog(filter)
        .get(name)
        ?.some((entry) => entry.name === prompt)
    ) {
      throw new McpConfigError("Unknown or unavailable MCP prompt.");
    }

    return this.pool.withConnection(
      server,
      async (connection) => {
        const capabilities = connection.serverCapabilities;
        assertPromptCapability(server, capabilities);
        if (filter) {
          const owner = this.extensionServerOwnershipStore[name]?.extensionId;
          const scope = parseMcpServerProviderScope(capabilities, owner);
          if (!matchesMcpProviderScope(scope, filter.activeProvider)) {
            throw new McpConfigError("MCP prompt is not available for the active provider.");
          }
          filter.signal?.throwIfAborted();
        }
        const result = await connection.getPrompt(prompt, args, filter?.signal);
        this.statusStore.setServerState(server.name, "ready");
        return result as JsonValue & McpGetPromptResult;
      },
      { retryOnTransportFailure: true },
    );
  }

  private assertServerEnabled(server: ResolvedMcpServerConfig): ResolvedMcpServerConfig {
    if (!server.enabled) {
      throw new McpConfigError(`MCP server ${server.name} is disabled; enable it first.`);
    }
    return server;
  }

  private async requireConnectableServer(name: string): Promise<ResolvedMcpServerConfig> {
    await this.refreshConfig();
    const server = this.loadedConfigStore.resolved[name];
    if (!server) {
      throw new McpConfigError(`Unknown MCP server: ${name}`);
    }
    return this.assertServerEnabled(server);
  }

  async dispose(): Promise<void> {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.initialExtensions.clear();
    this.stopWatchingExtensionTransports?.();
    this.pendingInvalidationRefresh = false;
    this.pendingInvalidationForce = false;
    await this.pool.dispose();
  }

  pooledConnectionCount(): number {
    return this.pool.count();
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
          this.pool.resolvedServerPoolDigest(prev) !== this.pool.resolvedServerPoolDigest(next))
      ) {
        this.serverProviderScopeStore.delete(serverName);
        this.promptCatalogStore.delete(serverName);
      }
    }
  }

  private isSharedGlobalServer(
    serverName: string,
    serverScopes: Record<string, McpConfigScope>,
    globalExtraServers: ReadonlySet<string>,
  ): boolean {
    const scope = serverScopes[serverName];
    return scope === "user" || (scope === undefined && globalExtraServers.has(serverName));
  }

  private isSharedGlobalCacheableServer(
    server: ResolvedMcpServerConfig,
    serverScopes: Record<string, McpConfigScope>,
    globalExtraServers: ReadonlySet<string>,
  ): boolean {
    if (server.transport.type === "extension") {
      // In-process extension servers have <1ms discovery and may publish dynamic tool schemas via
      // notifications/tools/list_changed; keeping them outside the shared cache ensures every
      // McpService owns its live connection and receives list_changed updates.
      return false;
    }
    return this.isSharedGlobalServer(server.name, serverScopes, globalExtraServers);
  }

  private invalidateToolingCacheForServer(serverName: string): void {
    const resolved = this.loadedConfigStore.resolved[serverName];
    if (resolved && this.initialExtensions.has(serverName)) {
      this.discoverInitialExtension(resolved);
      return;
    }
    this.toolingInvalidationVersion += 1;
    this.toolingCacheInitialized = false;
    const isSharedCacheable =
      resolved !== undefined
        ? this.isSharedGlobalCacheableServer(
            resolved,
            this.loadedConfigStore.serverScopes,
            this.loadedConfigStore.globalExtraServers,
          )
        : this.isSharedGlobalServer(
            serverName,
            this.loadedConfigStore.serverScopes,
            this.loadedConfigStore.globalExtraServers,
          );
    if (isSharedCacheable) {
      invalidateSharedUserMcpToolingCache();
    }
    if (this.disposed) {
      return;
    }
    if (this.toolingRefresh) {
      this.pendingInvalidationRefresh = true;
      this.pendingInvalidationForce = this.pendingInvalidationForce || isSharedCacheable;
      return;
    }
    this.launchBackgroundRefresh(isSharedCacheable);
  }

  // A slow user server can outlast the first turn's discovery budget. Keep a
  // separate in-flight result per extension so live list changes and calls
  // only wait for that server. The promise identity is its catalog version.
  private discoverInitialExtension(server: ResolvedMcpServerConfig): void {
    const name = server.name;
    const previous = this.initialExtensions.get(name);
    const pending = Promise.resolve(previous).then(async (last) => {
      if (last && this.initialExtensions.get(name) !== pending) return last;
      const result = await this.discoverServerTooling(server);
      if (this.initialExtensions.get(name) !== pending) return result;
      // Replacing a server moves it to the end in completion order.
      this.pendingExtensionIndexes.delete(name);
      this.pendingExtensionIndexes.set(name, result);
      this.promptCatalogStore.set(name, result.localPrompts.get(name) ?? []);
      const scope = result.localProviderScopes.get(name);
      if (scope) this.serverProviderScopeStore.set(name, scope);
      else this.serverProviderScopeStore.delete(name);
      this.catalogRevisionStore += 1;
      return result;
    });
    this.initialExtensions.set(name, pending);
  }

  private async registerToolingServers(force: boolean): Promise<ToolingDiscoveryPlan | undefined> {
    const grant = this.turnServers;
    const startVersion = this.toolingInvalidationVersion;
    if (force) {
      invalidateSharedUserMcpToolingCache();
    }
    await this.refreshConfig();
    if (this.disposed || grant !== this.turnServers) return;
    const digest = this.resolvedConfigDigestStore;
    const userServers: ResolvedMcpServerConfig[] = [];
    const workspaceServers: ResolvedMcpServerConfig[] = [];
    for (const server of Object.values(this.loadedConfigStore.resolved)) {
      if (!server.enabled) {
        continue;
      }
      if (!this.initialDiscoverySettled && server.transport.type === "extension") {
        this.discoverInitialExtension(server);
      } else if (
        this.isSharedGlobalCacheableServer(
          server,
          this.loadedConfigStore.serverScopes,
          this.loadedConfigStore.globalExtraServers,
        )
      ) {
        userServers.push(server);
      } else {
        workspaceServers.push(server);
      }
    }

    return { grant, startVersion, digest, userServers, workspaceServers };
  }

  private async refreshToolingCaches(plan: ToolingDiscoveryPlan, force: boolean): Promise<void> {
    const { startVersion, digest, userServers, workspaceServers } = plan;
    const indexEntries: McpToolIndexEntry[] = [];
    const resourceEntries: McpResourceIndexEntry[] = [];
    const prompts = new Map<string, McpPromptCatalogEntry[]>();
    const serverProviderScopes = new Map<string, McpProviderScope>();

    const currentUserDigest = this.computeSharedUserToolingDigest(
      this.loadedConfigStore.raw,
      this.loadedConfigStore.resolved,
      this.loadedConfigStore.serverScopes,
      this.loadedConfigStore.globalExtraServers,
      this.extensionServerOwnershipStore,
    );

    let userCacheHit = false;
    const cachedUser =
      !force && userServers.length > 0
        ? readSharedUserMcpToolingCache(currentUserDigest)
        : undefined;
    if (cachedUser) {
      userCacheHit = true;
      indexEntries.push(...cachedUser.indexEntries);
      resourceEntries.push(...cachedUser.resourceEntries);
      for (const [serverName, entries] of cachedUser.prompts) {
        prompts.set(serverName, entries);
      }
      for (const [serverName, scope] of cachedUser.serverProviderScopes) {
        serverProviderScopes.set(serverName, scope);
      }
      for (const [serverName, status] of cachedUser.serverStates) {
        this.statusStore.setServerState(serverName, status.state, {
          cachedTools: status.cachedTools,
          ...(status.lastError === undefined ? {} : { lastError: status.lastError }),
        });
      }
    }

    this.logger.debug("[mcp-service] refreshToolingCaches.start", {
      servers: userServers.length + workspaceServers.length + this.initialExtensions.size,
      userCacheHit,
      userServers: userServers.length,
      workspaceServers: workspaceServers.length,
      initialExtensions: this.initialExtensions.size,
    });

    const [userResults, workspaceResults] = await Promise.all([
      !userCacheHit && userServers.length > 0
        ? Promise.all(userServers.map((server) => this.discoverServerTooling(server)))
        : null,
      Promise.all(workspaceServers.map((server) => this.discoverServerTooling(server))),
    ]);

    // An extension may refresh its schema while the other servers load. Only
    // merge the latest generation, never overwrite it with the initial list.
    if (plan.grant !== this.turnServers) return;
    while (this.initialExtensions.size) {
      const pending = [...this.initialExtensions.values()];
      const results = await Promise.all(pending);
      if (plan.grant !== this.turnServers) return;
      if (
        results.every(
          (item, index) => this.initialExtensions.get(item.serverName) === pending[index],
        )
      ) {
        workspaceResults.push(...results);
        break;
      }
    }
    this.initialExtensions.clear();
    if (this.disposed) return;
    if (
      this.toolingInvalidationVersion !== startVersion ||
      this.resolvedConfigDigestStore !== digest
    ) {
      this.pendingInvalidationRefresh = true;
      return;
    }
    if (userResults) {
      const userIndexEntries: McpToolIndexEntry[] = [];
      const userResourceEntries: McpResourceIndexEntry[] = [];
      const userPrompts = new Map<string, McpPromptCatalogEntry[]>();
      const userProviderScopes = new Map<string, McpProviderScope>();
      const userServerStates = new Map<string, McpServerDiscoveryStatus>();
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
      if (userResults.every((item) => item.status.state === "ready")) {
        writeSharedUserMcpToolingCache({
          digest: currentUserDigest,
          indexEntries: [...userIndexEntries],
          resourceEntries: [...userResourceEntries],
          prompts: new Map(userPrompts),
          serverProviderScopes: new Map(userProviderScopes),
          serverStates: new Map(userServerStates),
        });
      }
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

    this.replaceIndexes(indexEntries, resourceEntries);
    this.serverProviderScopeStore = serverProviderScopes;
    this.catalogRevisionStore += 1;
    this.promptCatalogStore = prompts;
    this.toolingCacheInitialized = true;
    this.initialDiscoverySettled = true;
    this.logger.debug("[mcp-service] refreshToolingCaches.done", {
      indexedTools: indexEntries.length,
      indexedResources: resourceEntries.length,
      promptServers: prompts.size,
      userCacheHit,
    });
  }

  private async discoverServerTooling(server: ResolvedMcpServerConfig): Promise<ServerTooling> {
    const result: ServerTooling = {
      serverName: server.name,
      status: { state: "idle", cachedTools: 0 },
      localTools: [],
      localResources: [],
      localPrompts: new Map(),
      localProviderScopes: new Map(),
    };
    const previousProviderScope = this.serverProviderScopeStore.get(server.name);
    let handshakeSucceeded = false;
    try {
      if (
        server.transport.type === "extension" &&
        !this.serviceOptions.extensionTransports?.isAvailable(server.transport)
      ) {
        if (previousProviderScope)
          result.localProviderScopes.set(server.name, previousProviderScope);
        this.statusStore.setServerState(server.name, "idle", { cachedTools: 0 });
        return result;
      }
      this.statusStore.setServerState(server.name, "loading", { cachedTools: 0 });
      result.status = await this.pool.withConnection(
        server,
        async (connection) => {
          handshakeSucceeded = true;
          const ownerExtensionId = this.extensionServerOwnershipStore[server.name]?.extensionId;
          const discoveredToolCount = await discoverConnectedServerTooling(
            server,
            connection,
            ownerExtensionId,
            result.localTools,
            result.localResources,
            result.localPrompts,
            result.localProviderScopes,
          );
          this.statusStore.clearServerError(server.name);
          this.statusStore.setServerState(server.name, "ready", {
            cachedTools: discoveredToolCount,
          });
          return { state: "ready" as const, cachedTools: discoveredToolCount };
        },
        { retryOnTransportFailure: true },
      );
    } catch (error) {
      if (!handshakeSucceeded && previousProviderScope) {
        result.localProviderScopes.set(server.name, previousProviderScope);
      }
      const lastError = this.turnSignals.has(server)
        ? "Temporary MCP server discovery failed."
        : describeError(error);
      this.statusStore.setServerState(server.name, "error", {
        cachedTools: 0,
        lastError,
      });
      result.status = { state: "error", cachedTools: 0, lastError };
    }
    return result;
  }

  private launchBackgroundRefresh(force: boolean): void {
    if (this.toolingRefresh) {
      return;
    }

    const diskChanged = this.hasDiskConfigChanged();
    if (!force && this.toolingCacheInitialized && !diskChanged) {
      return;
    }

    this.toolingCacheInitialized = false;
    this.pendingInvalidationRefresh = false;
    this.pendingInvalidationForce = false;
    // Only prime from disk on cold start before any resolved config exists; on subsequent
    // refreshes keep the previous resolved snapshot (including extension MCP servers) intact
    // until `refreshToolingCaches()` atomically swaps in the new discovery results.
    if (Object.keys(this.loadedConfigStore.resolved).length === 0) {
      this.primeStatusStoreFromDisk();
    }
    const registered = this.registerToolingServers(force);
    const complete = registered.then((plan) => {
      if (plan) return this.refreshToolingCaches(plan, force);
    });
    const refresh = { registered, complete, startedAt: performance.now() };
    this.toolingRefresh = refresh;
    const settledPromise = complete.finally(() => {
      if (this.toolingRefresh !== refresh) return;
      this.toolingRefresh = undefined;
      if (!this.disposed && this.pendingInvalidationRefresh) {
        const nextForce = this.pendingInvalidationForce;
        this.pendingInvalidationRefresh = false;
        this.pendingInvalidationForce = false;
        this.launchBackgroundRefresh(nextForce);
      }
    });
    void settledPromise.catch((error) => {
      this.logger.error("[mcp-service] refreshToolingCaches.failed", {
        error: describeError(error),
      });
    });
  }

  private hasDiskConfigChanged(): boolean {
    if (!this.serviceOptions.configSource || this.diskConfigDigestStore === undefined) {
      return false;
    }
    try {
      const { digest } = this.loadMergedConfig();
      return digest !== this.diskConfigDigestStore;
    } catch {
      return true;
    }
  }

  private primeStatusStoreFromDisk(): void {
    try {
      const { merged, serverScopes } = this.loadMergedConfig();
      const raw = merged;
      const nextDigest = mcpConfigDigest(raw);
      this.loadedConfigStore = {
        raw,
        resolved: {},
        serverScopes,
        globalExtraServers: new Set(),
      };
      if (nextDigest !== this.configDigestStore) {
        this.statusStore.replaceConfig(raw);
        this.configDigestStore = nextDigest;
      }
      this.loadErrorStore = undefined;
    } catch (error) {
      this.loadedConfigStore = {
        raw: { servers: {} },
        resolved: {},
        serverScopes: {},
        globalExtraServers: new Set(),
      };
      this.statusStore.replaceConfig({ servers: {} });
      this.configDigestStore = mcpConfigDigest({ servers: {} });
      this.loadErrorStore = describeError(error);
    }
  }

  private loadMergedConfig() {
    const files = this.serviceOptions.configSource?.read(this.includeWorkspaceConfig) ?? {
      user: EMPTY_EXTRA_CONFIG,
      workspace: EMPTY_EXTRA_CONFIG,
    };
    const workspace = this.includeWorkspaceConfig ? files.workspace : EMPTY_EXTRA_CONFIG;
    if (
      this.lastDiskMergedStore !== undefined &&
      files.user === this.lastDiskUserRef &&
      workspace === this.lastDiskWorkspaceRef &&
      Object.isFrozen(files.user) &&
      Object.isFrozen(workspace)
    ) {
      return this.lastDiskMergedStore;
    }

    const merged = mergeMcpConfigFiles(files.user, workspace);
    const serverScopes = mcpServerScopesFromFiles(files.user, workspace);
    const serverScopesJson = JSON.stringify(serverScopes);
    const digest = mcpConfigDigest(merged);
    const result = {
      user: files.user,
      merged,
      serverScopes,
      serverScopesJson,
      digest,
    };
    if (Object.isFrozen(files.user) && Object.isFrozen(workspace)) {
      this.lastDiskUserRef = files.user;
      this.lastDiskWorkspaceRef = workspace;
      this.lastDiskMergedStore = result;
    } else {
      this.lastDiskUserRef = undefined;
      this.lastDiskWorkspaceRef = undefined;
      this.lastDiskMergedStore = undefined;
    }
    return result;
  }

  private computeSharedUserToolingDigest(
    raw: McpConfigFile,
    resolved: Record<string, ResolvedMcpServerConfig>,
    serverScopes: Record<string, McpConfigScope>,
    globalExtraServers: ReadonlySet<string>,
    ownership: Record<string, ExtensionMcpServerOwnership>,
  ): string {
    const mode = this.serviceOptions.enableMcpApps === true ? "mcp-apps" : "headless";
    const entries = Object.entries(resolved)
      .filter(
        ([, server]) =>
          server.enabled &&
          this.isSharedGlobalCacheableServer(server, serverScopes, globalExtraServers),
      )
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, server]) => {
        const rawTransport = raw.servers[name]?.transport;
        const transportKey =
          server.transport.type === "stdio"
            ? {
                type: "stdio",
                command: server.transport.command,
                args: server.transport.args,
                env: server.transport.env,
                // Exclude defaulted workspace cwd so user/extension stdio servers share tooling across workspaces.
                ...(rawTransport?.type === "stdio" && rawTransport.cwd !== undefined
                  ? { cwd: server.transport.cwd }
                  : {}),
              }
            : server.transport;
        return {
          name,
          displayName: server.displayName,
          capabilities: server.capabilities,
          transport: transportKey,
          owner: ownership[name]?.extensionId ?? null,
        };
      });
    const payload = createHash("sha256").update(JSON.stringify(entries)).digest("hex");
    return `${this.serviceOptions.configSource?.scopeKey ?? ""}\0${mode}\0${payload}`;
  }
}
