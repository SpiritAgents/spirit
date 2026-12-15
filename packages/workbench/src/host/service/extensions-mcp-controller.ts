import { statSync } from "node:fs";
import path from "node:path";

import {
  McpAppToolApprovalRequiredError,
  type ToolAgentExtensionSystemPrompt,
  type McpService,
  type ToolAgentMcpAppContext,
} from "@spiritagent/agent-core";
import { mcpUserConfigPath, mcpWorkspaceConfigPath } from "@spiritagent/config/data-paths";
import type {
  AddMarketplaceSourceRequest,
  AddMcpServerRequest,
  CreateRuleRequest,
  CreateSkillRequest,
  DeleteExtensionRequest,
  DeleteHookEntryRequest,
  DeleteMcpServerRequest,
  DeleteRuleRequest,
  DeleteSkillRequest,
  DesktopExtensionListItem,
  DesktopMarketplaceCatalogEntry,
  DesktopMcpServerInspection,
  DesktopSnapshot,
  ImportExtensionRequest,
  InstallBuiltInExtensionRequest,
  InstallMarketplaceExtensionRequest,
  InvokeExtensionActionRequest,
  LinkPreviewDocument,
  LinkPreviewRequest,
  MarketplaceInstallCommandResult,
  MarketplaceSourceCommandResult,
  MarketplaceUpdateCommandResult,
  McpAppCallToolRequest,
  McpAppCallToolResponse,
  McpAppReadResourceRequest,
  McpAppReadResourceResponse,
  McpAppUpdateModelContextRequest,
  OpenExternalUrlRequest,
  RemoveMarketplaceSourceRequest,
  ResolveExtensionUiAssetRequest,
  ResolvedExtensionUiAsset,
  SaveHookEntryRequest,
  SetExtensionEnabledRequest,
  UpdateExtensionRequest,
  UpdateExtensionSettingsRequest,
} from "@spiritagent/api/types";
import {
  collectEnabledExtensionInstructionContributions,
  compareMarketplaceDisplayOrder,
  listAllMarketplaceSources,
  listInstalledExtensions,
  readMarketplaceCatalogForSource,
  type HostExtensionEvent,
  type HostExtensionSettingsValues,
  type MarketplaceCatalogItem,
} from "@spiritagent/extensions";
import { fetchLinkPreviewDocument } from "@spiritagent/http/link-preview";
import i18n from "@spiritagent/i18n/host";
import { getDesktopExtensionHostAdapter } from "@spiritagent/sessions/host/extension-host-adapter";
import {
  ALL_EXTENSION_HOST_CAPABILITIES,
  ExtensionHostBridgeClient,
  WEB_EXTENSION_HOST_CAPABILITIES,
  type ExtensionHostCapability,
} from "@spiritagent/sessions/host/extension-host-bridge-client";
import {
  ExtensionWarmupCoordinator,
  type ExtensionWarmupTrigger,
} from "@spiritagent/sessions/host/extension-warmup";
import {
  buildDesktopExtensionListItems,
  buildDesktopMarketplaceCatalogEntries,
  collectDesktopExtensionCssLayers,
} from "@spiritagent/sessions/host/extensions";
import { listDesktopHookListItems } from "@spiritagent/sessions/host/hooks";
import {
  addMarketplaceSourceCommand,
  addMcpServerCommand,
  createRuleCommand,
  createSkillCommand,
  deleteExtensionCommand,
  deleteHookEntryCommand,
  deleteMcpServerCommand,
  deleteRuleCommand,
  deleteSkillCommand,
  importExtensionCommand,
  inspectMcpServerCommand,
  installBuiltInExtensionCommand,
  installMarketplaceExtensionCommand,
  invokeExtensionActionCommand,
  removeMarketplaceSourceCommand,
  saveHookEntryCommand,
  setExtensionEnabledCommand,
  updateExtensionCommand,
  updateExtensionSettingsCommand,
  type HostExtensionCommandContext,
} from "@spiritagent/sessions/host/host-extension-commands";
import {
  notifyDesktopServerRefreshExtensions,
  onSharedDesktopServerClientConnected,
  sharedDesktopServerClient,
  type RemoteDesktopRuntime,
} from "@spiritagent/sessions/host/remote-runtime";
import type { ServerRpcClient } from "@spiritagent/sessions/host/server-connector";
import {
  disposeAllMcpServices,
  listDesktopMcpServersFromDisk,
  readWorkspaceMcpRawText,
  refreshMcpServices,
  sharedMcpServiceForWorkspace as sharedMcpServiceForWorkspaceFromSessions,
  syncWorkspaceMcpTrustAfterHostEdit,
} from "@spiritagent/sessions/host/service-mcp";
import { deferRuntimeRefreshWhileBusy } from "@spiritagent/sessions/host/session-bundle";
import type { SessionBundle } from "@spiritagent/sessions/host/session-bundle";
import {
  createDesktopExtensionStateStore,
  spiritDataDir,
  type DesktopWorkspaceBinding,
} from "@spiritagent/sessions/host/storage";

import type { WorkbenchServiceContext } from "./service-context.js";

export class ExtensionsMcpController {
  private readonly pendingSecretRefreshExtensionIds = new Set<string>();
  private secretRefreshTimer: ReturnType<typeof setTimeout> | undefined;
  /** Raw per-source marketplace catalog items from the last full refresh, reused for zero-I/O locale switches. */
  private lastMarketplaceCatalogItemsBySource:
    | Record<string, readonly MarketplaceCatalogItem[]>
    | undefined;
  /** Host locale of the last completed extension/marketplace projection. */
  private lastRelocalizedExtensionsLocaleState: string | undefined;
  private readonly extensionStateStore;
  private readonly extensionWarmup = new ExtensionWarmupCoordinator();
  private extensionHostCapabilities: readonly ExtensionHostCapability[] =
    ALL_EXTENSION_HOST_CAPABILITIES;
  private readonly extensionHostBridgeClient: ExtensionHostBridgeClient;
  private extensionHostAttachedClient: ServerRpcClient | undefined;
  private extensionHostAttachPromise: Promise<void> | undefined;
  private readonly stopExtensionHostBridge: () => void;
  private mcpAppSandboxUrlProvider: (() => string | undefined) | undefined;
  private readonly pendingMcpAppContextsBySessionId = new Map<
    string,
    Map<string, ToolAgentMcpAppContext>
  >();
  /** One MCP catalog per workspace — survives per-session DesktopToolExecutor rebuilds. */
  private readonly mcpServiceByWorkspaceRoot = new Map<string, McpService>();
  private mcpServersListCache:
    | {
        key: string;
        stamp: string;
        items: ReturnType<typeof listDesktopMcpServersFromDisk>;
        errorMessage?: string;
      }
    | undefined;
  private lastLoggedMcpConfigError: { key: string; errorMessage: string } | undefined;
  private hooksListCache:
    | { key: string; items: ReturnType<typeof listDesktopHookListItems> }
    | undefined;

  constructor(private readonly ctx: WorkbenchServiceContext) {
    this.extensionStateStore = createDesktopExtensionStateStore(
      {
        spiritDataDir: spiritDataDir(),
      },
      (extensionId) => {
        if (!this.ctx.state()) return;
        this.scheduleCoalescedExtensionSecretRefresh(extensionId);
      },
    );
    this.extensionHostBridgeClient = new ExtensionHostBridgeClient({
      capabilities: () => this.extensionHostCapabilities,
      resolveAdapter: () => getDesktopExtensionHostAdapter(),
      log: (message) => console.error(message),
    });
    this.stopExtensionHostBridge = onSharedDesktopServerClientConnected((client) => {
      if (!getDesktopExtensionHostAdapter()) return;
      void this.ensureExtensionHostAttached(client).catch((error: unknown) => {
        console.error("[extensions] failed to attach reverse extension host", error);
      });
    });
  }

  lastRelocalizedExtensionsLocale(): string | undefined {
    return this.lastRelocalizedExtensionsLocaleState;
  }

  extensionsLoading(): boolean {
    return this.extensionWarmup.extensionsLoading;
  }

  mcpServiceMap(): Map<string, McpService> {
    return this.mcpServiceByWorkspaceRoot;
  }

  mcpAppSandboxUrl(): string | undefined {
    return this.mcpAppSandboxUrlProvider?.();
  }

  setMcpAppSandboxUrlProvider(provider: (() => string | undefined) | undefined): void {
    this.mcpAppSandboxUrlProvider = provider;
  }

  enableWebExtensionHostCapabilities(): void {
    this.extensionHostCapabilities = WEB_EXTENSION_HOST_CAPABILITIES;
    void sharedDesktopServerClient(spiritDataDir())
      .then((client) => this.ensureExtensionHostAttached(client))
      .catch((error: unknown) => {
        console.error("[extensions] failed to attach Web Host to extension host bridge", error);
      });
  }

  private scheduleCoalescedExtensionSecretRefresh(extensionId: string): void {
    this.pendingSecretRefreshExtensionIds.add(extensionId);
    if (this.secretRefreshTimer !== undefined) {
      return;
    }
    this.secretRefreshTimer = setTimeout(() => {
      this.secretRefreshTimer = undefined;
      if (!this.ctx.state() || this.pendingSecretRefreshExtensionIds.size === 0) {
        this.pendingSecretRefreshExtensionIds.clear();
        return;
      }
      const extensionIds = [...this.pendingSecretRefreshExtensionIds];
      this.pendingSecretRefreshExtensionIds.clear();
      void this.ctx
        .runSerialized(async () => {
          for (const id of extensionIds) {
            await this.refreshExtensionAuthorizationState(id);
          }
          await this.refreshSharedMcpConfigAfterExtensionMutation();
          if (this.ctx.isActiveRuntimeBusy()) {
            deferRuntimeRefreshWhileBusy(this.ctx.activeBundle());
          } else {
            await this.ctx.runtime.refreshRuntime();
          }
        }, "extension-secret-refresh")
        .then(() => this.ctx.runtime.emitLiveSnapshotUpdate())
        .catch((error) =>
          console.error("[extensions] failed to refresh authorization and MCP state", error),
        );
    }, 50);
    this.secretRefreshTimer.unref?.();
  }

  async ensureExtensionHostAttached(client: ServerRpcClient): Promise<void> {
    if (!getDesktopExtensionHostAdapter()) {
      return;
    }
    if (this.extensionHostBridgeClient.attachedClient === client) {
      return;
    }
    if (this.extensionHostAttachedClient === client && this.extensionHostAttachPromise) {
      await this.extensionHostAttachPromise;
      return;
    }
    this.extensionHostAttachedClient = client;
    const attachTask = this.extensionHostBridgeClient.attach(client).catch((error: unknown) => {
      if (this.extensionHostAttachedClient === client) {
        this.extensionHostAttachedClient = undefined;
        this.extensionHostAttachPromise = undefined;
      }
      throw error;
    });
    this.extensionHostAttachPromise = attachTask;
    await attachTask;
  }

  async callDaemonExtensionRpc<Result = unknown>(
    method: string,
    params?: unknown,
  ): Promise<Result> {
    const client = await sharedDesktopServerClient(spiritDataDir());
    await this.ensureExtensionHostAttached(client);
    return client.call<Result>(method, params ?? {});
  }

  async listInstalledExtensionsMetadata(locale = i18n.language) {
    return listInstalledExtensions({
      spiritDataDir: spiritDataDir(),
      locale,
    });
  }

  private daemonExtensionCommandClient(): ReturnType<
    HostExtensionCommandContext["extensionManager"]
  > {
    const toInstalledSummary = (serialized: Record<string, unknown>) => {
      const id = String(serialized["id"] ?? "");
      const nameFromId = id.includes("/") ? id.slice(id.indexOf("/") + 1) : id;
      return {
        id,
        manifest: {
          name:
            typeof serialized["name"] === "string" && serialized["name"]
              ? serialized["name"]
              : nameFromId,
          version: typeof serialized["version"] === "string" ? serialized["version"] : "0.0.0",
        },
      };
    };
    return {
      importArchive: async ({ archiveBase64, fileName }) => {
        const result = await this.callDaemonExtensionRpc<Record<string, unknown>>(
          "host.importExtension",
          {
            archiveBase64,
            ...(fileName ? { fileName } : {}),
          },
        );
        return toInstalledSummary(result);
      },
      installBuiltIn: async (id) => {
        const result = await this.callDaemonExtensionRpc<Record<string, unknown>>(
          "host.installBuiltInExtension",
          { id },
        );
        return toInstalledSummary(result);
      },
      addMarketplaceSource: async ({ locator, ref }) => {
        const result = await this.callDaemonExtensionRpc<{ id: string }>(
          "host.addMarketplaceSource",
          {
            locator,
            ...(ref ? { ref } : {}),
          },
        );
        return { id: result.id };
      },
      removeMarketplaceSource: async (name) => {
        await this.callDaemonExtensionRpc("host.removeMarketplaceSource", { name });
      },
      installMarketplaceExtension: async ({ name, marketplace }) => {
        const result = await this.callDaemonExtensionRpc<{
          status: "installed";
          extension: Record<string, unknown>;
        }>("host.installMarketplaceExtension", {
          name,
          ...(marketplace ? { marketplace } : {}),
        });
        return { status: "installed", extension: toInstalledSummary(result.extension) };
      },
      updateExtension: async ({ id }) => {
        const result = await this.callDaemonExtensionRpc<
          { status: "up-to-date" } | { status: "updated" }
        >("host.updateExtension", { id });
        if (result.status === "up-to-date") {
          return result;
        }
        return { status: "updated" };
      },
      remove: async (id) => {
        await this.callDaemonExtensionRpc("host.deleteExtension", { id });
      },
      setEnabled: async (id, enabled) => {
        await this.callDaemonExtensionRpc("host.setExtensionEnabled", { id, enabled });
      },
      invokeAction: async ({ extensionId, actionId, params }) =>
        this.callDaemonExtensionRpc("host.invokeExtensionAction", {
          extensionId,
          actionId,
          ...(params !== undefined ? { params } : {}),
        }),
      setSettingsValues: async ({ id, values }) =>
        this.callDaemonExtensionRpc("host.updateExtensionSettings", { id, values }),
    };
  }

  extensionCommandContext(): HostExtensionCommandContext {
    return {
      runSerialized: <T>(work: () => Promise<T>, label?: string) =>
        this.ctx.runSerialized(work, label),
      ensureInitialized: (workspaceRootOverride, options) =>
        this.ctx.ensureInitialized(workspaceRootOverride, options),
      isInitialized: () => this.ctx.initialized(),
      requireState: () => this.ctx.requireState(),
      isRuntimeBusy: () => this.ctx.isActiveRuntimeBusy(),
      requireRuntime: () => this.ctx.requireRuntime(),
      requireToolExecutor: () => this.ctx.requireToolExecutor(),
      toolExecutor: () => this.ctx.toolExecutor(),
      sharedMcpServiceForWorkspace: (workspaceRoot, workspaceBinding) =>
        this.sharedMcpServiceForWorkspace(workspaceRoot, workspaceBinding),
      extensionManager: () => this.daemonExtensionCommandClient(),
      refreshExtensionsList: () => this.refreshExtensionsList(),
      refreshRuntime: () => this.ctx.runtime.refreshRuntime(),
      refreshRuntimeAfterExtensionMutation: () => this.refreshRuntimeAfterExtensionMutation(),
      persistCurrentSessionIfNeeded: () => this.ctx.runtime.persistCurrentSessionIfNeeded(),
      dispatchExtensionEvent: (event, options) => this.dispatchExtensionEvent(event, options),
      submitUserTurnAfterInitialized: (text, options) =>
        this.ctx.conversation.submitUserTurnAfterInitialized(text, options),
      setLastRuntimeError: (error) => {
        this.ctx.setLastRuntimeError(error);
      },
      invalidateConfigListCaches: () => this.invalidateConfigListCaches(),
      buildSnapshot: () => this.ctx.runtime.buildSnapshot(),
    };
  }

  async openExternalUrl(request: OpenExternalUrlRequest): Promise<void> {
    const raw = request.url?.trim();
    if (!raw) {
      throw new Error("A URL is required.");
    }
    const parsed = new URL(raw);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error(`Unsupported external URL protocol: ${parsed.protocol}`);
    }
    const adapter = getDesktopExtensionHostAdapter();
    if (adapter) {
      await adapter.openExternal(parsed.href);
    }
  }

  async fetchLinkPreview(request: LinkPreviewRequest): Promise<LinkPreviewDocument> {
    return fetchLinkPreviewDocument(request.url);
  }

  async createSkill(request: CreateSkillRequest): Promise<DesktopSnapshot> {
    return createSkillCommand(this.extensionCommandContext(), request);
  }

  async deleteSkill(request: DeleteSkillRequest): Promise<DesktopSnapshot> {
    return deleteSkillCommand(this.extensionCommandContext(), request);
  }

  async createRule(request: CreateRuleRequest): Promise<DesktopSnapshot> {
    return createRuleCommand(this.extensionCommandContext(), request);
  }

  async deleteRule(request: DeleteRuleRequest): Promise<DesktopSnapshot> {
    return deleteRuleCommand(this.extensionCommandContext(), request);
  }

  async addMcpServer(request: AddMcpServerRequest): Promise<DesktopSnapshot> {
    return addMcpServerCommand(this.extensionCommandContext(), request);
  }

  async deleteMcpServer(request: DeleteMcpServerRequest): Promise<DesktopSnapshot> {
    const workspaceRoot = this.ctx.state()?.workspaceRoot;
    const beforeRawText =
      request.scope === "workspace" && workspaceRoot
        ? readWorkspaceMcpRawText(workspaceRoot)
        : undefined;
    const snapshot = await deleteMcpServerCommand(this.extensionCommandContext(), request);
    if (request.scope === "workspace" && workspaceRoot) {
      const preserved = await syncWorkspaceMcpTrustAfterHostEdit({
        spiritDataDir: spiritDataDir(),
        workspaceRoot,
        beforeRawText,
        afterRawText: readWorkspaceMcpRawText(workspaceRoot),
      });
      if (preserved) {
        await refreshMcpServices(this.mcpServiceByWorkspaceRoot.values());
      }
      return this.ctx.runtime.buildSnapshot();
    }
    return snapshot;
  }

  async saveHookEntry(request: SaveHookEntryRequest): Promise<DesktopSnapshot> {
    return saveHookEntryCommand(this.extensionCommandContext(), request);
  }

  async deleteHookEntry(request: DeleteHookEntryRequest): Promise<DesktopSnapshot> {
    return deleteHookEntryCommand(this.extensionCommandContext(), request);
  }

  async inspectMcpServer(name: string): Promise<DesktopMcpServerInspection> {
    return inspectMcpServerCommand(this.extensionCommandContext(), name);
  }

  private resolveMcpAppTargetBundle(sessionId?: string): SessionBundle {
    const trimmed = sessionId?.trim();
    if (trimmed) {
      const bundle = this.ctx.sessionRegistry.get(trimmed);
      if (!bundle) {
        throw new Error(`Session not found: ${trimmed}`);
      }
      return bundle;
    }
    return this.ctx.activeBundle();
  }

  async mcpAppReadResource(
    request: McpAppReadResourceRequest,
  ): Promise<McpAppReadResourceResponse> {
    await this.ctx.ensureInitialized();
    const state = this.ctx.requireState();
    const bundle = this.resolveMcpAppTargetBundle(request.sessionId);
    if (bundle.runtime) {
      return bundle.runtime.mcpAppReadResource(request.server, request.uri);
    }
    const workspaceRoot = bundle.workspaceRoot || state.workspaceRoot;
    const mcp = this.sharedMcpServiceForWorkspace(workspaceRoot, state.workspaceBinding);
    return mcp.readAppResource(request.server, request.uri);
  }

  async mcpAppCallTool(request: McpAppCallToolRequest): Promise<McpAppCallToolResponse> {
    await this.ctx.ensureInitialized();
    const state = this.ctx.requireState();
    const bundle = this.resolveMcpAppTargetBundle(request.sessionId);
    if (bundle.runtime) {
      return bundle.runtime.mcpAppCallTool(
        request.server,
        request.tool,
        request.arguments,
        request.approved,
      );
    }
    const workspaceRoot = bundle.workspaceRoot || state.workspaceRoot;
    const mcp = this.sharedMcpServiceForWorkspace(workspaceRoot, state.workspaceBinding);
    try {
      const result = await mcp.callAppTool(request.server, request.tool, request.arguments ?? {}, {
        approvalLevel: bundle.approvalLevel,
        ...(request.approved === true ? { approved: true } : {}),
      });
      return { status: "ok", result };
    } catch (error) {
      if (error instanceof McpAppToolApprovalRequiredError) {
        return {
          status: "approval-required",
          server: error.server,
          tool: error.toolName,
          ...(error.serverTitle ? { serverTitle: error.serverTitle } : {}),
          ...(error.toolTitle ? { toolTitle: error.toolTitle } : {}),
        };
      }
      throw error;
    }
  }

  async mcpAppUpdateModelContext(request: McpAppUpdateModelContextRequest): Promise<{ ok: true }> {
    await this.ctx.ensureInitialized();
    const bundle = this.resolveMcpAppTargetBundle(request.sessionId);
    const entry: ToolAgentMcpAppContext = {
      appId: request.appId,
      server: request.server,
      ...(request.toolName ? { toolName: request.toolName } : {}),
      ...(request.text !== undefined ? { text: request.text } : {}),
      ...(request.structuredContent !== undefined
        ? { structuredContent: request.structuredContent }
        : {}),
    };
    if (bundle.runtime) {
      await bundle.runtime.mcpAppUpdateModelContext(entry);
      return { ok: true };
    }
    let entries = this.pendingMcpAppContextsBySessionId.get(bundle.id);
    if (!entries) {
      entries = new Map();
      this.pendingMcpAppContextsBySessionId.set(bundle.id, entries);
    }
    if (!entry.text?.trim() && !entry.structuredContent) {
      entries.delete(entry.appId);
    } else {
      entries.set(entry.appId, entry);
    }
    return { ok: true };
  }

  flushPendingMcpAppContexts(bundle: SessionBundle, runtime: RemoteDesktopRuntime): void {
    const queuedContexts = this.pendingMcpAppContextsBySessionId.get(bundle.id);
    if (!queuedContexts) {
      return;
    }
    this.pendingMcpAppContextsBySessionId.delete(bundle.id);
    for (const entry of queuedContexts.values()) {
      void runtime.mcpAppUpdateModelContext(entry).catch((error) => {
        console.warn("[mcp-apps] failed to flush queued model context to runtime", error);
      });
    }
  }

  async importExtension(request: ImportExtensionRequest): Promise<DesktopSnapshot> {
    return importExtensionCommand(this.extensionCommandContext(), request);
  }

  async installBuiltInExtension(request: InstallBuiltInExtensionRequest): Promise<DesktopSnapshot> {
    return installBuiltInExtensionCommand(this.extensionCommandContext(), request);
  }

  async addMarketplaceSource(
    request: AddMarketplaceSourceRequest,
  ): Promise<MarketplaceSourceCommandResult> {
    return addMarketplaceSourceCommand(this.extensionCommandContext(), request);
  }

  async removeMarketplaceSource(request: RemoveMarketplaceSourceRequest): Promise<DesktopSnapshot> {
    return removeMarketplaceSourceCommand(this.extensionCommandContext(), request);
  }

  async installMarketplaceExtension(
    request: InstallMarketplaceExtensionRequest,
  ): Promise<MarketplaceInstallCommandResult> {
    return installMarketplaceExtensionCommand(this.extensionCommandContext(), request);
  }

  async updateExtension(request: UpdateExtensionRequest): Promise<MarketplaceUpdateCommandResult> {
    return updateExtensionCommand(this.extensionCommandContext(), request);
  }

  async deleteExtension(request: DeleteExtensionRequest): Promise<DesktopSnapshot> {
    this.ctx.automationsTasks.abortAutomationTriggerPolls(request.id);
    return deleteExtensionCommand(this.extensionCommandContext(), request);
  }

  async setExtensionEnabled(request: SetExtensionEnabledRequest): Promise<DesktopSnapshot> {
    if (!request.enabled) {
      this.ctx.automationsTasks.abortAutomationTriggerPolls(request.id);
    }
    return setExtensionEnabledCommand(this.extensionCommandContext(), request);
  }

  async invokeExtensionAction(request: InvokeExtensionActionRequest): Promise<unknown> {
    return invokeExtensionActionCommand(this.extensionCommandContext(), request);
  }

  async updateExtensionSettings(request: UpdateExtensionSettingsRequest): Promise<DesktopSnapshot> {
    return updateExtensionSettingsCommand(this.extensionCommandContext(), request);
  }

  sharedMcpServiceForWorkspace(
    workspaceRoot: string,
    workspaceBinding: DesktopWorkspaceBinding = "project",
  ): McpService {
    return sharedMcpServiceForWorkspaceFromSessions(
      this.mcpServiceByWorkspaceRoot,
      workspaceRoot,
      workspaceBinding,
      async () => {
        const contributions = await collectEnabledExtensionInstructionContributions(
          await this.listInstalledExtensionsMetadata(),
          undefined,
          {
            loadSecret: (extensionId, key) =>
              this.extensionStateStore.loadSecret?.(extensionId, key) ?? Promise.resolve(undefined),
          },
        );
        return {
          servers: contributions.mcp.servers,
          extensionServerOwnership: contributions.mcpOwnership,
        };
      },
      { autoBackgroundRefresh: false },
    );
  }

  private mcpConfigFilesStamp(
    workspaceRoot: string,
    workspaceBinding: DesktopWorkspaceBinding,
  ): string {
    const statStamp = (filePath: string): string => {
      try {
        const stats = statSync(filePath);
        return `${stats.mtimeMs}:${stats.size}`;
      } catch (error) {
        if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
          return "missing";
        }
        return "err";
      }
    };
    const userStamp = statStamp(mcpUserConfigPath(spiritDataDir()));
    if (workspaceBinding === "none") {
      return userStamp;
    }
    return `${userStamp}|${statStamp(mcpWorkspaceConfigPath(workspaceRoot))}`;
  }

  listMcpServersCached(
    workspaceRoot: string,
    workspaceBinding: DesktopWorkspaceBinding,
  ): { items: ReturnType<typeof listDesktopMcpServersFromDisk>; errorMessage?: string } {
    const key = `${path.resolve(workspaceRoot)}|${workspaceBinding}`;
    const stamp = this.mcpConfigFilesStamp(workspaceRoot, workspaceBinding);
    if (this.mcpServersListCache?.key !== key || this.mcpServersListCache.stamp !== stamp) {
      try {
        this.mcpServersListCache = {
          key,
          stamp,
          items: listDesktopMcpServersFromDisk(workspaceRoot, workspaceBinding),
        };
        if (this.lastLoggedMcpConfigError?.key === key) {
          this.lastLoggedMcpConfigError = undefined;
        }
      } catch (error) {
        const errorMessage = error instanceof Error ? error.message : String(error);
        if (
          this.lastLoggedMcpConfigError?.key !== key ||
          this.lastLoggedMcpConfigError.errorMessage !== errorMessage
        ) {
          console.warn("[desktop-host] failed to read MCP config", {
            workspaceRoot,
            workspaceBinding,
            error,
          });
          this.lastLoggedMcpConfigError = { key, errorMessage };
        }
        this.mcpServersListCache = {
          key,
          stamp,
          items: [],
          errorMessage,
        };
      }
    }
    return {
      items: this.mcpServersListCache.items,
      ...(this.mcpServersListCache.errorMessage
        ? { errorMessage: this.mcpServersListCache.errorMessage }
        : {}),
    };
  }

  listHooksCached(
    workspaceRoot: string,
    workspaceBinding: DesktopWorkspaceBinding,
  ): ReturnType<typeof listDesktopHookListItems> {
    const key = `${path.resolve(workspaceRoot)}|${workspaceBinding}`;
    if (this.hooksListCache?.key !== key) {
      this.hooksListCache = {
        key,
        items: listDesktopHookListItems(workspaceRoot, workspaceBinding),
      };
    }
    return this.hooksListCache.items;
  }

  invalidateConfigListCaches(): void {
    this.mcpServersListCache = undefined;
    this.hooksListCache = undefined;
  }

  private daemonExtensionStateReader() {
    return {
      getAuthorizationConfigurations: (id: string) =>
        this.callDaemonExtensionRpc<Record<string, boolean>>("host.getExtensionAuthorizations", {
          id,
        }),
      getSettingsValues: (id: string) =>
        this.callDaemonExtensionRpc<HostExtensionSettingsValues>("host.getExtensionSettings", {
          id,
        }),
    };
  }

  async resolveExtensionViewFile(
    extensionId: string,
    viewId: string,
  ): Promise<{ filePath: string; extensionRoot: string } | null> {
    return this.callDaemonExtensionRpc<{ filePath: string; extensionRoot: string } | null>(
      "host.resolveExtensionUiAsset",
      { kind: "view", extensionId, id: viewId },
    );
  }

  async resolveExtensionTabFile(
    extensionId: string,
    contributionId: string,
  ): Promise<{ filePath: string; extensionRoot: string } | null> {
    return this.callDaemonExtensionRpc<{ filePath: string; extensionRoot: string } | null>(
      "host.resolveExtensionUiAsset",
      { kind: "tab", extensionId, id: contributionId },
    );
  }

  async resolveExtensionIconFile(
    extensionId: string,
    iconPath: string,
  ): Promise<{ filePath: string; extensionRoot: string } | null> {
    return this.callDaemonExtensionRpc<{ filePath: string; extensionRoot: string } | null>(
      "host.resolveExtensionUiAsset",
      { kind: "icon", extensionId, path: iconPath },
    );
  }

  async resolveExtensionUiAsset(
    request: ResolveExtensionUiAssetRequest,
  ): Promise<ResolvedExtensionUiAsset | null> {
    if (request.kind === "view") {
      return this.resolveExtensionViewFile(request.extensionId, request.id);
    }
    if (request.kind === "tab") {
      return this.resolveExtensionTabFile(request.extensionId, request.id);
    }
    return this.resolveExtensionIconFile(request.extensionId, request.path);
  }

  private async refreshExtensionAuthorizationState(extensionId: string): Promise<void> {
    const state = this.ctx.requireState();
    const allInstalled = await this.listInstalledExtensionsMetadata();
    const installed = allInstalled.find((item) => item.id === extensionId);
    if (!installed) return;
    const [updated] = await buildDesktopExtensionListItems(
      this.daemonExtensionStateReader(),
      [installed],
      { ownerLookupExtensions: allInstalled },
    );
    if (!updated) return;
    state.extensionsList = state.extensionsList.map((item) =>
      item.id === extensionId ? updated : item,
    );
    this.ctx.automationsTasks.applyAutomationTriggerOverrides();
    const patch = (item: DesktopMarketplaceCatalogEntry) =>
      item.id === extensionId
        ? {
            ...item,
            ...(updated.authorizations ? { authorizations: updated.authorizations } : {}),
            ...(updated.automationTriggers
              ? { automationTriggers: updated.automationTriggers }
              : {}),
          }
        : item;
    state.marketplaceCatalogs = Object.fromEntries(
      Object.entries(state.marketplaceCatalogs).map(([key, items]) => [key, items.map(patch)]),
    );
    state.marketplaceCatalogAll = state.marketplaceCatalogAll.map(patch);
  }

  private collectCachedMarketplaceIconUrls(): Map<string, string> {
    const cached = new Map<string, string>();
    const state = this.ctx.state();
    if (!state) return cached;
    for (const entries of Object.values(state.marketplaceCatalogs)) {
      for (const entry of entries) {
        if (entry.iconUrl) {
          cached.set(`${entry.sourceId}/${entry.name}@${entry.version}`, entry.iconUrl);
        }
      }
    }
    return cached;
  }

  async projectExtensionsForLocale(locale: string): Promise<{
    extensionsList: DesktopExtensionListItem[];
    marketplaceCatalogs: Record<string, DesktopMarketplaceCatalogEntry[]>;
    marketplaceCatalogAll: DesktopMarketplaceCatalogEntry[];
  }> {
    const state = this.ctx.requireState();
    const cachedIconUrls = this.collectCachedMarketplaceIconUrls();
    const extensions = await this.listInstalledExtensionsMetadata(locale);
    const nextExtensionsList = this.ctx.automationsTasks.withAutomationTriggerOverrides(
      await buildDesktopExtensionListItems(this.daemonExtensionStateReader(), extensions, {
        previousItems: state.extensionsList,
      }),
    );
    let rawBySource = this.lastMarketplaceCatalogItemsBySource;
    if (!rawBySource) {
      const marketplaceContext = {
        spiritDataDir: spiritDataDir(),
        locale: () => locale,
      };
      const sources = await listAllMarketplaceSources(marketplaceContext);
      const readEntries = await Promise.all(
        sources.map(async (source) => {
          try {
            const read = await readMarketplaceCatalogForSource(marketplaceContext, source);
            return [source.id, read.items as readonly MarketplaceCatalogItem[]] as const;
          } catch {
            return [source.id, [] as readonly MarketplaceCatalogItem[]] as const;
          }
        }),
      );
      rawBySource = Object.fromEntries(readEntries);
    }
    const allRawItems = Object.values(rawBySource).flat();
    const projectedAll = await buildDesktopMarketplaceCatalogEntries(
      allRawItems,
      nextExtensionsList,
      {
        locale,
        cachedIconUrls,
      },
    );
    const marketplaceCatalogs: Record<string, DesktopMarketplaceCatalogEntry[]> =
      Object.fromEntries(
        Object.keys(rawBySource).map((sourceId) => [
          sourceId,
          [] as DesktopMarketplaceCatalogEntry[],
        ]),
      );
    for (const entry of projectedAll) {
      const bucket = marketplaceCatalogs[entry.sourceId];
      if (bucket) {
        bucket.push(entry);
      } else {
        marketplaceCatalogs[entry.sourceId] = [entry];
      }
    }
    for (const entries of Object.values(marketplaceCatalogs)) {
      entries.sort((left, right) => compareMarketplaceDisplayOrder(left, right, locale));
    }
    const marketplaceCatalogAll = projectedAll
      .slice()
      .sort((left, right) => compareMarketplaceDisplayOrder(left, right, locale));
    return {
      extensionsList: nextExtensionsList,
      marketplaceCatalogs,
      marketplaceCatalogAll,
    };
  }

  async relocalizeExtensionsForLocale(): Promise<void> {
    if (!this.lastMarketplaceCatalogItemsBySource) {
      await this.refreshExtensionsList();
      return;
    }
    const state = this.ctx.requireState();
    const locale = i18n.language;
    const projected = await this.projectExtensionsForLocale(locale);
    const displayNameById = new Map(
      projected.extensionsList.map((entry) => [entry.id, entry.displayName] as const),
    );
    state.extensionsList = projected.extensionsList;
    state.marketplaceCatalogs = projected.marketplaceCatalogs;
    state.marketplaceCatalogAll = projected.marketplaceCatalogAll;
    state.extensionInstructionContributions = {
      ...state.extensionInstructionContributions,
      skills: state.extensionInstructionContributions.skills.map((skill) => {
        const nextName = displayNameById.get(skill.extensionId);
        return nextName ? { ...skill, extensionName: nextName } : skill;
      }),
      rules: state.extensionInstructionContributions.rules.map((rule) => {
        const nextName = displayNameById.get(rule.extensionId);
        return nextName
          ? { ...rule, extensionName: nextName, title: `Extension ${nextName} rules` }
          : rule;
      }),
    };
    this.lastRelocalizedExtensionsLocaleState = locale;
  }

  private async loadExtensionsListData(options?: { metadataOnly?: boolean }) {
    const locale = i18n.language;
    const extensions = await this.listInstalledExtensionsMetadata(locale);
    const nextExtensionsList = this.ctx.automationsTasks.withAutomationTriggerOverrides(
      await buildDesktopExtensionListItems(this.daemonExtensionStateReader(), extensions, options),
    );

    const marketplaceContext = {
      spiritDataDir: spiritDataDir(),
      locale: () => locale,
      ...(options?.metadataOnly === true ? { offlineOnly: true } : {}),
    };
    const sources = await listAllMarketplaceSources(marketplaceContext);
    const nextMarketplaceSources = sources.map((source) => ({
      id: source.id,
      name: source.name,
      displayName: source.displayName,
      kind: source.kind,
      locator: source.locator,
      ...(source.ref ? { ref: source.ref } : {}),
      internal: source.id === "built-in" || source.id === "personal",
    }));
    const [rawReads, extensionCss, extensionInstructionContributions] = await Promise.all([
      Promise.all(
        sources.map(async (source) => {
          try {
            const read = await readMarketplaceCatalogForSource(marketplaceContext, source);
            return {
              ok: true,
              sourceId: source.id,
              rawItems: read.items as readonly MarketplaceCatalogItem[],
              warning: read.warning,
            };
          } catch (error) {
            return {
              ok: false,
              sourceId: source.id,
              rawItems: [] as readonly MarketplaceCatalogItem[],
              warning:
                options?.metadataOnly === true
                  ? undefined
                  : `Failed to read marketplace "${source.displayName}": ${error instanceof Error ? error.message : String(error)}`,
            };
          }
        }),
      ),
      collectDesktopExtensionCssLayers(extensions),
      collectEnabledExtensionInstructionContributions(extensions, undefined, {
        loadSecret: (extensionId, key) =>
          this.extensionStateStore.loadSecret?.(extensionId, key) ?? Promise.resolve(undefined),
      }),
    ]);
    const projectedAll = await buildDesktopMarketplaceCatalogEntries(
      rawReads.flatMap((result) => result.rawItems),
      nextExtensionsList,
      { locale },
    );
    const rawItemsBySource: Record<string, readonly MarketplaceCatalogItem[]> = {};
    const catalogs: Record<string, DesktopMarketplaceCatalogEntry[]> = {};
    const warnings: string[] = [];
    for (const result of rawReads) {
      rawItemsBySource[result.sourceId] = result.rawItems;
      catalogs[result.sourceId] = [];
      if (result.warning) {
        warnings.push(result.warning);
      }
    }
    for (const entry of projectedAll) {
      const bucket = catalogs[entry.sourceId];
      if (bucket) {
        bucket.push(entry);
      } else {
        catalogs[entry.sourceId] = [entry];
      }
    }
    return {
      locale,
      extensionsList: nextExtensionsList,
      marketplaceSources: nextMarketplaceSources,
      rawItemsBySource: rawReads.every((result) => result.ok) ? rawItemsBySource : undefined,
      marketplaceCatalogs: catalogs,
      marketplaceCatalogAll: projectedAll
        .slice()
        .sort((left, right) => compareMarketplaceDisplayOrder(left, right, locale)),
      marketplaceWarnings: warnings,
      extensionCss,
      extensionInstructionContributions,
    };
  }

  private async applyExtensionsListData(
    loaded: Awaited<ReturnType<ExtensionsMcpController["loadExtensionsListData"]>>,
  ): Promise<void> {
    const state = this.ctx.state();
    if (!state) {
      return;
    }
    state.extensionsList = loaded.extensionsList;
    state.marketplaceSources = loaded.marketplaceSources;
    this.lastMarketplaceCatalogItemsBySource = loaded.rawItemsBySource;
    state.marketplaceCatalogs = loaded.marketplaceCatalogs;
    state.marketplaceCatalogAll = loaded.marketplaceCatalogAll;
    state.marketplaceWarnings = loaded.marketplaceWarnings;
    state.extensionCss = loaded.extensionCss;
    state.extensionInstructionContributions = loaded.extensionInstructionContributions;
    this.lastRelocalizedExtensionsLocaleState = loaded.locale;
    await this.ctx.extensions.reconcileWorkspaceToolTabs(state.extensionsList);
  }

  async refreshExtensionsList(options?: { metadataOnly?: boolean }): Promise<void> {
    this.ctx.requireState();
    const loaded = await this.loadExtensionsListData(options);
    await this.applyExtensionsListData(loaded);
  }

  async collectExtensionSystemPrompts(): Promise<ToolAgentExtensionSystemPrompt[]> {
    return this.callDaemonExtensionRpc<ToolAgentExtensionSystemPrompt[]>(
      "host.collectExtensionSystemPrompts",
      {},
    );
  }

  async refreshRuntimeAfterExtensionMutation(): Promise<void> {
    await this.refreshExtensionSystemPromptsCache();
    await this.refreshExtensionsList();
    await this.refreshSharedMcpConfigAfterExtensionMutation();

    if (this.ctx.isActiveRuntimeBusy()) {
      deferRuntimeRefreshWhileBusy(this.ctx.activeBundle());
      return;
    }

    await this.ctx.runtime.refreshRuntime();
    this.ctx.setLastRuntimeError("");
  }

  async refreshSharedMcpConfigAfterExtensionMutation(): Promise<void> {
    if (this.mcpServiceByWorkspaceRoot.size > 0) {
      await refreshMcpServices(this.mcpServiceByWorkspaceRoot.values());
    }
    await notifyDesktopServerRefreshExtensions(spiritDataDir());
  }

  invalidateExtensionWarmup(): void {
    this.extensionWarmup.invalidate();
  }

  scheduleExtensionWarmup(trigger: ExtensionWarmupTrigger): void {
    this.extensionWarmup.schedule(trigger, {
      collectSystemPrompts: () => this.collectExtensionSystemPrompts(),
      refreshExtensionsListFull: async () => {
        // Perform disk/network marketplace and extension reads outside `runSerialized` so
        // background warmup never blocks user-initiated workspace switches or commands.
        const loaded = await this.loadExtensionsListData();
        await this.ctx.runSerialized(
          () => this.applyExtensionsListData(loaded),
          "extension-warmup-refresh",
        );
      },
      dispatchEvent: (event) => this.dispatchExtensionEvent(event),
      // Daemon sessions resolve extension prompts and MCP directly during session creation,
      // so background warmup does not need to rebuild the attached remote runtime wrapper.
      applyWarmupToRuntime: async () => {},
      emitSnapshotUpdate: () => this.ctx.runtime.emitLiveSnapshotUpdate(),
    });
  }

  notifyWorkspaceStartup(workspaceRoot: string): void {
    if (this.extensionWarmup.warmupReady || this.extensionWarmup.extensionsLoading) {
      void this.dispatchExtensionEvent({
        type: "onStartup",
        detail: { workspaceRoot },
      });
      return;
    }
    this.scheduleExtensionWarmup({ type: "startup", workspaceRoot });
  }

  private async refreshExtensionSystemPromptsCache(): Promise<void> {
    await this.extensionWarmup.refreshSystemPromptsCache({
      collectSystemPrompts: () => this.collectExtensionSystemPrompts(),
    });
  }

  async dispatchExtensionEvent(
    event: HostExtensionEvent,
    options: {
      targetExtensionIds?: readonly string[];
    } = {},
  ): Promise<void> {
    try {
      await this.callDaemonExtensionRpc("host.dispatchExtensionEvent", {
        event,
        ...(options.targetExtensionIds ? { targetExtensionIds: options.targetExtensionIds } : {}),
      });
    } catch (error) {
      this.ctx.setLastRuntimeError(error instanceof Error ? error.message : String(error));
    }
  }

  cancelPendingTimers(): void {
    if (this.secretRefreshTimer !== undefined) {
      clearTimeout(this.secretRefreshTimer);
      this.secretRefreshTimer = undefined;
    }
    this.pendingSecretRefreshExtensionIds.clear();
  }

  async shutdown(): Promise<void> {
    this.cancelPendingTimers();
    await disposeAllMcpServices(this.mcpServiceByWorkspaceRoot);
    this.stopExtensionHostBridge();
    await this.extensionHostBridgeClient.detach();
    this.extensionHostAttachedClient = undefined;
    this.extensionHostAttachPromise = undefined;
  }
}
