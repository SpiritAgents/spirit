import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { JsonValue } from "@spiritagent/agent-core";
import type { AgentMode } from "@spiritagent/agent-core";
import {
  addMarketplaceSource,
  ALL_MARKETPLACE_SOURCE_ID,
  checkExtensionUpdate,
  createHostExtensionManager,
  getMarketplaceExtensionDetail,
  installMarketplaceExtensionByName,
  listAllMarketplaceSources,
  listMarketplaceCatalog,
  MarketplaceReviewAcknowledgementRequiredError,
  readMarketplaceCatalog,
  readMarketplaceCatalogForSource,
  removeMarketplaceSource,
  updateExtensionById,
  collectEnabledExtensionInstructionContributions,
  installBuiltInExtension,
  type MarketplaceHostContext,
} from "@spiritagent/extensions";
import { createSessionTodoStore } from "@spiritagent/sessions/store/todo-store";
import {
  deleteHookEntry,
  listHookListItems,
  saveHookEntry,
  validateHooksConfig,
} from "@spiritagent/hooks";
import {
  discoverRuleEntries,
  discoverSkillEntries,
  planMetadataSnapshot,
  resolveInstructionPaths,
} from "@spiritagent/instructions";
import {
  evaluateReadFilePermission,
  evaluateShellPermission,
  loadPermissionConfig,
  type PermissionEvalResult,
} from "@spiritagent/permissions";
import {
  listCachedWorkspaceFileReferenceSuggestions,
  primeWorkspaceFileReferenceIndexCache,
} from "@spiritagent/workspace";
import { saveToggleState } from "@spiritagent/config/toggle-state";
import { buildActiveSkillPayload } from "@spiritagent/sessions/host/skills";
import {
  addMcpServer,
  deleteMcpServer,
  initializeMcpConfig,
  readMcpConfigFiles,
  setMcpServerEnabled,
} from "@spiritagent/mcp/config-files";
import {
  applyWorkspaceMcpTrustDecision,
  computeWorkspaceMcpContentHash,
  readWorkspaceMcpRawText,
  syncWorkspaceMcpTrustAfterHostEdit,
} from "@spiritagent/mcp/trust";
import { executeHostModelCommand } from "./model-commands.js";
import { executeStoredSessionCommand } from "./stored-session-service.js";

import {
  serializeListedHostExtension,
  serializeListedMarketplaceCatalogItem,
  serializeMarketplaceCatalogItem,
  serializeMarketplaceSource,
} from "./host-serializers.js";
import type { SessionManager } from "./session-manager.js";
import { RemoteControlManager } from "@spiritagent/remote-control";

/**
 * Workspace/config management RPC surface (`host.*`) — the daemon-side home
 * of what the legacy CLI bridge exposed as `hostInternal.*`. These operate
 * on the shared Spirit data dir + the caller's workspace; no session runtime
 * is involved (todos are read from the session store by session ID).
 */
export class HostService {
  private readonly remoteControl: RemoteControlManager;

  constructor(
    private readonly spiritDataDir: string,
    private readonly sessions: SessionManager,
    private readonly remoteEvent?: (method: string, params: unknown) => void,
  ) {
    this.remoteControl = new RemoteControlManager({
      dataDir: spiritDataDir,
      onStateChanged: (state) => this.remoteEvent?.("remote.updated", state),
      onConfirmationRequested: (pairing) =>
        this.remoteEvent?.("remote.confirmationRequested", pairing),
      onDeviceRevoked: (deviceId) => this.remoteEvent?.("remote.deviceRevoked", { deviceId }),
    });
  }

  async initializeRemoteControl(): Promise<void> {
    await this.remoteControl.initialize();
  }

  async cancelRemoteControlOwner(ownerClientId: string): Promise<void> {
    await this.remoteControl.cancelOwnerPairing(ownerClientId);
  }

  private extensionManager(hostKind: "cli" | "desktop") {
    return createHostExtensionManager({ spiritDataDir: this.spiritDataDir, hostKind });
  }

  private marketplaceHostContext(hostKind: "cli" | "desktop"): MarketplaceHostContext {
    return { spiritDataDir: this.spiritDataDir, hostKind };
  }

  private async cliSkillState(params: Record<string, unknown>) {
    const context = this.context(params);
    const hostKind = HostService.readHostKind(params);
    const [discovered, contributions] = await Promise.all([
      discoverSkillEntries(context),
      this.extensionManager(hostKind)
        .list()
        .then((extensions) => collectEnabledExtensionInstructionContributions(extensions)),
    ]);
    const enabledBaseEntries = discovered.filter((entry) => entry.enabled);
    const claimedNames = new Set(enabledBaseEntries.map((entry) => entry.source.name));
    const extensionSkills = contributions.skills.filter((skill) => {
      if (claimedNames.has(skill.name)) {
        return false;
      }
      claimedNames.add(skill.name);
      return true;
    });
    const extensionEntries = extensionSkills.map((skill) => ({
      source: {
        id: skill.id,
        scope: skill.scope,
        name: skill.name,
        description: skill.description,
        path: skill.path,
      },
      content: skill.content,
    }));
    return {
      discovered,
      extensionSkills,
      candidates: [...enabledBaseEntries, ...extensionEntries] as const,
    };
  }

  private static readWorkspaceRoot(params: Record<string, unknown>): string {
    const workspaceRoot = params["workspaceRoot"];
    if (typeof workspaceRoot !== "string" || !workspaceRoot.trim()) {
      throw new Error("missing workspaceRoot");
    }
    return workspaceRoot;
  }

  private static readHostKind(params: Record<string, unknown>): "cli" | "desktop" {
    return params["hostKind"] === "desktop" ? "desktop" : "cli";
  }

  private context(params: Record<string, unknown>) {
    return {
      workspaceRoot: HostService.readWorkspaceRoot(params),
      spiritDataDir: this.spiritDataDir,
    };
  }

  async handle(method: string, rawParams: unknown): Promise<unknown> {
    const params = (rawParams ?? {}) as Record<string, unknown>;
    if (method.startsWith("session.")) {
      return executeStoredSessionCommand(method, params, {
        spiritDataDir: this.spiritDataDir,
        sessions: this.sessions,
      });
    }
    if (
      method === "host.getConfig" ||
      method === "host.validateConfig" ||
      method === "host.replaceConfig" ||
      method === "host.listProviderPresets" ||
      method === "host.buildModelDisplayTitles" ||
      method === "host.hasProviderCredential" ||
      method === "host.previewModels" ||
      method === "host.updateConfig" ||
      method === "host.addModel" ||
      method === "host.addProviderModels" ||
      method === "host.removeModel" ||
      method === "host.disconnectProvider"
    ) {
      return executeHostModelCommand(method, params, this.spiritDataDir);
    }
    switch (method) {
      case "remote.getState":
        return this.remoteControl.getState();
      case "remote.enable":
        return this.remoteControl.enable();
      case "remote.disable":
        return this.remoteControl.disable();
      case "remote.configure":
        return this.remoteControl.configure({
          ...(typeof params["host"] === "string" ? { host: params["host"] } : {}),
          ...(typeof params["port"] === "number" ? { port: params["port"] } : {}),
        });
      case "remote.pair":
        return this.remoteControl.pair({
          ownerClientId: requiredOwnerClientId(params),
          origin: requiredString(params, "origin"),
          ...(typeof params["name"] === "string" ? { name: params["name"] } : {}),
          ...(params["output"] === "svg" || params["output"] === "terminal"
            ? { output: params["output"] }
            : {}),
        });
      case "remote.approvePairing":
        return this.remoteControl.approvePairing(
          requiredString(params, "pairingId"),
          requiredOwnerClientId(params),
        );
      case "remote.rejectPairing":
        return this.remoteControl.rejectPairing(
          requiredString(params, "pairingId"),
          requiredOwnerClientId(params),
          params["output"] === "svg" || params["output"] === "terminal"
            ? params["output"]
            : undefined,
        );
      case "remote.cancelPairing":
        await this.remoteControl.cancelPairing(
          requiredString(params, "pairingId"),
          requiredOwnerClientId(params),
        );
        return { ok: true };
      case "remote.renameDevice":
        return this.remoteControl.renameDevice(
          requiredString(params, "deviceId"),
          requiredString(params, "name"),
        );
      case "remote.revokeDevice":
        return this.remoteControl.revokeDevice(requiredString(params, "deviceId"));
      case "remote.requestAccess":
        return this.remoteControl.requestAccess(requiredString(params, "token"), {
          ...(typeof params["userAgent"] === "string" ? { userAgent: params["userAgent"] } : {}),
          ...(typeof params["ip"] === "string" ? { ip: params["ip"] } : {}),
          recordConnection: params["recordConnection"] === true,
        });
      case "remote.registerHost":
        await this.remoteControl.registerHost(
          requiredString(params, "instanceId"),
          requiredNumber(params, "pid"),
          requiredString(params, "host"),
          requiredNumber(params, "port"),
        );
        return { ok: true };
      case "remote.unregisterHost":
        await this.remoteControl.unregisterHost(requiredString(params, "instanceId"));
        return { ok: true };
      case "remote.reportConnection":
        return this.remoteControl.reportDeviceConnection({
          instanceId: requiredString(params, "instanceId"),
          deviceId: requiredString(params, "deviceId"),
          connectionId: requiredString(params, "connectionId"),
          connected: params["connected"] === true,
        });
      case "remote.cancelOwnerPairing":
        await this.remoteControl.cancelOwnerPairing(requiredOwnerClientId(params));
        return { ok: true };
      // ------------------------------------------------ instructions (rules/skills/plan)
      case "host.loadCliMetadata": {
        const context = this.context(params);
        const agentMode = (
          typeof params["agentMode"] === "string" ? params["agentMode"] : "agent"
        ) as AgentMode;
        const activePlanPath =
          typeof params["activePlanPath"] === "string" ? params["activePlanPath"] : undefined;
        const skills = await this.cliSkillState(params);
        return {
          ruleEntries: await discoverRuleEntries(context),
          skillEntries: skills.discovered,
          extensionSkillEntries: skills.extensionSkills.map((skill) => ({
            id: skill.id,
            name: skill.name,
            description: skill.description,
            path: skill.path,
            content: skill.content,
          })),
          planMetadata: planMetadataSnapshot(
            context,
            agentMode,
            activePlanPath ? { activePlanPath } : undefined,
          ),
          hooksSummary: validateHooksConfig({
            spiritDataDir: context.spiritDataDir,
            workspaceRoot: context.workspaceRoot,
          }).summary,
        };
      }
      case "host.loadPlanMetadata": {
        const context = this.context(params);
        const agentMode = (
          typeof params["agentMode"] === "string" ? params["agentMode"] : "agent"
        ) as AgentMode;
        const activePlanPath =
          typeof params["activePlanPath"] === "string" ? params["activePlanPath"] : undefined;
        return planMetadataSnapshot(
          context,
          agentMode,
          activePlanPath ? { activePlanPath } : undefined,
        );
      }
      case "host.writeRuleState":
      case "host.writeSkillState": {
        const context = this.context(params);
        const paths = resolveInstructionPaths(context);
        const filePath =
          method === "host.writeRuleState" ? paths.rulesStateFile : paths.skillsStateFile;
        const enabledOverrides = (params["enabledOverrides"] ?? {}) as Record<string, boolean>;
        await saveToggleState(filePath, { enabledOverrides });
        return filePath;
      }

      case "host.resolveActiveSkill": {
        const selector = (params["skill"] ?? {}) as Record<string, unknown>;
        const { candidates } = await this.cliSkillState(params);
        const entry = candidates.find(
          (candidate) =>
            candidate.source.id === selector["id"] ||
            candidate.source.path === selector["path"] ||
            candidate.source.name === selector["name"],
        );
        if (!entry) {
          throw new Error("Skill not found.");
        }
        return buildActiveSkillPayload(entry);
      }

      // ------------------------------------------------ workspace file references
      case "host.listWorkspaceFileReferenceSuggestions": {
        const workspaceRoot = HostService.readWorkspaceRoot(params);
        const input = typeof params["input"] === "string" ? params["input"] : "";
        const cursorChars = typeof params["cursorChars"] === "number" ? params["cursorChars"] : 0;
        return (
          (await listCachedWorkspaceFileReferenceSuggestions(workspaceRoot, input, cursorChars)) ??
          null
        );
      }
      case "host.primeWorkspaceFileReferenceIndex": {
        await primeWorkspaceFileReferenceIndexCache(HostService.readWorkspaceRoot(params));
        return null;
      }

      // ------------------------------------------------------------- hooks
      case "host.validateHooks": {
        const context = this.context(params);
        return validateHooksConfig(context);
      }
      case "host.listHookEntries": {
        const context = this.context(params);
        const workspaceBinding = params["workspaceBinding"] === "none" ? "none" : "project";
        return listHookListItems({ ...context, workspaceBinding });
      }
      case "host.saveHookEntry": {
        const context = this.context(params);
        const workspaceBinding = params["workspaceBinding"] === "none" ? "none" : "project";
        const request = params["request"] as Parameters<typeof saveHookEntry>[1];
        if (!request) {
          throw new Error("missing request");
        }
        await saveHookEntry({ ...context, workspaceBinding }, request);
        return { ok: true };
      }
      case "host.deleteHookEntry": {
        const context = this.context(params);
        const workspaceBinding = params["workspaceBinding"] === "none" ? "none" : "project";
        const request = params["request"] as Parameters<typeof deleteHookEntry>[1];
        if (!request) {
          throw new Error("missing request");
        }
        await deleteHookEntry({ ...context, workspaceBinding }, request);
        return { ok: true };
      }

      // --------------------------------------------------------- permissions
      case "host.checkPermission": {
        const domain = params["domain"];
        if (domain !== "shell" && domain !== "read_file") {
          throw new Error('invalid domain (expected "shell" | "read_file")');
        }
        const value = typeof params["value"] === "string" ? params["value"].trim() : "";
        if (!value) {
          throw new Error("missing value");
        }
        const workspaceRoot =
          typeof params["workspaceRoot"] === "string" && params["workspaceRoot"].trim()
            ? params["workspaceRoot"]
            : undefined;
        const { config, warnings } = loadPermissionConfig(this.spiritDataDir);
        if (domain === "shell") {
          const result: HostCheckPermissionResult = {
            ...evaluateShellPermission(value, config.shell ?? {}),
            warnings,
          };
          return result;
        }
        const filePath = normalizeReadFileCheckPath(value, workspaceRoot);
        const result: HostCheckPermissionResult = {
          ...evaluateReadFilePermission(filePath, config.read_file ?? {}, {
            workspaceRoot: workspaceRoot ?? process.cwd(),
          }),
          warnings,
        };
        return result;
      }

      // --------------------------------------------------------- extensions
      case "host.listExtensions": {
        const items = await this.extensionManager(HostService.readHostKind(params)).list();
        return Promise.all(items.map((item) => serializeListedHostExtension(item)));
      }
      case "host.importExtension": {
        const archiveBase64 =
          typeof params["archiveBase64"] === "string" ? params["archiveBase64"].trim() : "";
        if (!archiveBase64) {
          throw new Error("extension archive is empty");
        }
        const manager = this.extensionManager(HostService.readHostKind(params));
        const item = await manager.importArchive({
          archiveBase64,
          ...(typeof params["fileName"] === "string" && params["fileName"].trim()
            ? { fileName: params["fileName"].trim() }
            : {}),
        });
        await this.sessions.refreshExtensions();
        return serializeListedHostExtension(item);
      }
      case "host.deleteExtension": {
        const id = typeof params["id"] === "string" ? params["id"].trim() : "";
        if (!id) {
          throw new Error("missing extension id");
        }
        await this.extensionManager(HostService.readHostKind(params)).remove(id);
        await this.sessions.refreshExtensions();
        return { id };
      }
      case "host.setExtensionEnabled": {
        const id = typeof params["id"] === "string" ? params["id"].trim() : "";
        if (!id) {
          throw new Error("missing extension id");
        }
        if (typeof params["enabled"] !== "boolean") {
          throw new Error("missing enabled");
        }
        const enabled = params["enabled"];
        await this.extensionManager(HostService.readHostKind(params)).setEnabled(id, enabled);
        await this.sessions.refreshExtensions();
        return { id, enabled };
      }
      case "host.listMarketplaceCatalog": {
        const hostKind = HostService.readHostKind(params);
        const sourceId = typeof params["sourceId"] === "string" ? params["sourceId"].trim() : "";
        if (sourceId === ALL_MARKETPLACE_SOURCE_ID) {
          // UI-level pseudo source: the merged catalog over every added source.
          const context = this.marketplaceHostContext(hostKind);
          const read = await readMarketplaceCatalog(context);
          return {
            items: read.items.map((item) => serializeMarketplaceCatalogItem(item)),
            ...(read.warnings.length > 0 ? { warning: read.warnings.join("\n") } : {}),
          };
        }
        if (sourceId) {
          // Multi-source per-source catalog (new shape).
          const context = this.marketplaceHostContext(hostKind);
          const sources = await listAllMarketplaceSources(context);
          const source = sources.find((candidate) => candidate.id === sourceId);
          if (!source) {
            throw new Error(`No marketplace with id "${sourceId}" is configured.`);
          }
          const read = await readMarketplaceCatalogForSource(context, source);
          return {
            items: read.items.map((item) => serializeMarketplaceCatalogItem(item)),
            ...(read.warning ? { warning: read.warning } : {}),
          };
        }
        // Legacy shape: built-in registry catalog merged with installed state.
        const items = await listMarketplaceCatalog({
          spiritDataDir: this.spiritDataDir,
          hostKind,
        });
        return Promise.all(items.map((item) => serializeListedMarketplaceCatalogItem(item)));
      }
      case "host.refreshExtensions": {
        await this.sessions.refreshExtensions();
        return {};
      }
      case "host.installBuiltInExtension": {
        const id = typeof params["id"] === "string" ? params["id"].trim() : "";
        if (!id) {
          throw new Error("missing extension id");
        }
        const item = await installBuiltInExtension({
          spiritDataDir: this.spiritDataDir,
          hostKind: HostService.readHostKind(params),
          extensionId: id,
        });
        await this.sessions.refreshExtensions();
        return serializeListedHostExtension(item);
      }

      // ------------------------------------------- marketplace sources (multi-source)
      case "host.listMarketplaceSources": {
        const context = this.marketplaceHostContext(HostService.readHostKind(params));
        const sources = await listAllMarketplaceSources(context);
        return sources.map((record) => serializeMarketplaceSource(record));
      }
      case "host.addMarketplaceSource": {
        const locator = typeof params["locator"] === "string" ? params["locator"].trim() : "";
        if (!locator) {
          throw new Error("missing locator");
        }
        const ref =
          typeof params["ref"] === "string" && params["ref"].trim()
            ? params["ref"].trim()
            : undefined;
        const record = await addMarketplaceSource(
          { spiritDataDir: this.spiritDataDir },
          locator,
          ref ? { ref } : undefined,
        );
        return serializeMarketplaceSource(record);
      }
      case "host.removeMarketplaceSource": {
        const name = typeof params["name"] === "string" ? params["name"].trim() : "";
        if (!name) {
          throw new Error("missing marketplace name");
        }
        const removed = await removeMarketplaceSource({ spiritDataDir: this.spiritDataDir }, name);
        return serializeMarketplaceSource(removed);
      }
      case "host.getMarketplaceExtensionDetail": {
        const sourceId = typeof params["sourceId"] === "string" ? params["sourceId"].trim() : "";
        const name = typeof params["name"] === "string" ? params["name"].trim() : "";
        if (!sourceId || !name) {
          throw new Error("missing sourceId or name");
        }
        const item = await getMarketplaceExtensionDetail(
          this.marketplaceHostContext(HostService.readHostKind(params)),
          sourceId,
          name,
        );
        return serializeMarketplaceCatalogItem(item);
      }
      case "host.installMarketplaceExtension": {
        const name = typeof params["name"] === "string" ? params["name"].trim() : "";
        if (!name) {
          throw new Error("missing extension name");
        }
        const marketplace =
          typeof params["marketplace"] === "string" && params["marketplace"].trim()
            ? params["marketplace"].trim()
            : undefined;
        const reviewAcknowledged = params["reviewAcknowledged"] === true;
        try {
          const item = await installMarketplaceExtensionByName(
            this.marketplaceHostContext(HostService.readHostKind(params)),
            name,
            { ...(marketplace ? { marketplace } : {}), reviewAcknowledged },
          );
          await this.sessions.refreshExtensions();
          return { status: "installed", extension: await serializeListedHostExtension(item) };
        } catch (error) {
          if (error instanceof MarketplaceReviewAcknowledgementRequiredError) {
            return {
              status: "review-required",
              extensionId: error.extensionId,
              reviewStatus: error.reviewStatus,
            };
          }
          throw error;
        }
      }
      case "host.updateExtension": {
        const id = typeof params["id"] === "string" ? params["id"].trim() : "";
        if (!id) {
          throw new Error("missing extension id");
        }
        const reviewAcknowledged = params["reviewAcknowledged"] === true;
        try {
          const updated = await updateExtensionById(
            this.marketplaceHostContext(HostService.readHostKind(params)),
            id,
            { reviewAcknowledged },
          );
          if (!updated) {
            return { status: "up-to-date", id };
          }
          await this.sessions.refreshExtensions();
          return { status: "updated", extension: await serializeListedHostExtension(updated) };
        } catch (error) {
          if (error instanceof MarketplaceReviewAcknowledgementRequiredError) {
            return {
              status: "review-required",
              extensionId: error.extensionId,
              reviewStatus: error.reviewStatus,
            };
          }
          throw error;
        }
      }
      case "host.checkExtensionUpdate": {
        const id = typeof params["id"] === "string" ? params["id"].trim() : "";
        if (!id) {
          throw new Error("missing extension id");
        }
        const update = await checkExtensionUpdate(
          this.marketplaceHostContext(HostService.readHostKind(params)),
          id,
        );
        if (!update) {
          return { id, updateAvailable: false };
        }
        return {
          id,
          updateAvailable: true,
          installedVersion: update.installedVersion,
          version: update.entry.version,
          reviewStatus: update.entry.reviewStatus,
          ...(update.warning ? { warning: update.warning } : {}),
        };
      }
      // -------------------------------------------------------------- todos
      case "host.listSessionTodos": {
        const store = createSessionTodoStore({
          spiritDataDir: this.spiritDataDir,
          sessionId: HostService.readSessionId(params),
        });
        return { todos: await store.list({ includeCompleted: true }) };
      }
      case "host.replaceSessionTodos": {
        const store = createSessionTodoStore({
          spiritDataDir: this.spiritDataDir,
          sessionId: HostService.readSessionId(params),
        });
        const records = Array.isArray(params["records"]) ? params["records"] : [];
        return { todos: await store.replaceAll(records) };
      }

      // ---------------------------------------------------------------- MCP
      case "host.mcp": {
        const workspaceRoot = HostService.readWorkspaceRoot(params);
        const service = this.sessions.mcpRegistry.forWorkspace(workspaceRoot);
        const action = String(params["action"] ?? "");
        const inner = (params["params"] ?? {}) as Record<string, unknown>;
        switch (action) {
          case "readMcpConfig":
            return readMcpConfigFiles({ spiritDataDir: this.spiritDataDir, workspaceRoot });
          case "listMcpServers":
            return service.listServers();
          case "inspectMcpServer":
            return service.inspectServer(String(inner["name"] ?? ""));
          case "listMcpTools":
            return service.listTools(String(inner["name"] ?? ""));
          case "listMcpResources":
            return service.listResources(String(inner["name"] ?? ""));
          case "listMcpPrompts":
            return service.listPrompts(String(inner["name"] ?? ""));
          case "listCachedMcpPrompts":
            return service.listCachedPrompts(String(inner["name"] ?? ""));
          case "getMcpPrompt":
            return service.getPrompt(
              String(inner["server"] ?? ""),
              String(inner["prompt"] ?? ""),
              typeof inner["argsJson"] === "string" ? inner["argsJson"] : undefined,
            );
          case "callMcpTool":
            return service.callTool(
              String(inner["server"] ?? ""),
              String(inner["tool"] ?? ""),
              typeof inner["argsJson"] === "string" ? inner["argsJson"] : undefined,
            );
          case "readMcpResource":
            return service.readResource(String(inner["server"] ?? ""), String(inner["uri"] ?? ""));
          case "mcpStatusSnapshot":
            return service.statusSnapshot();
          case "startMcpBackgroundRefresh":
            service.startBackgroundRefreshInBackground(true);
            return service.statusSnapshot();
          case "initializeMcpConfig": {
            const scope = inner["scope"] === "workspace" ? "workspace" : "user";
            const beforeRawText =
              scope === "workspace" ? readWorkspaceMcpRawText(workspaceRoot) : undefined;
            const result = await initializeMcpConfig({
              scope,
              spiritDataDir: this.spiritDataDir,
              workspaceRoot,
              force: inner["force"] === true,
              config: inner["config"] as never,
            });
            if (scope === "workspace") {
              await syncWorkspaceMcpTrustAfterHostEdit({
                spiritDataDir: this.spiritDataDir,
                workspaceRoot,
                beforeRawText,
                afterRawText: readWorkspaceMcpRawText(workspaceRoot),
                grantWhenUntrusted: beforeRawText === undefined,
              });
            }
            await this.sessions.mcpRegistry.refreshAllConfigs();
            return { path: result };
          }
          case "addMcpServer": {
            const scope = inner["scope"] === "workspace" ? "workspace" : "user";
            const beforeRawText =
              scope === "workspace" ? readWorkspaceMcpRawText(workspaceRoot) : undefined;
            const result = await addMcpServer({
              scope,
              spiritDataDir: this.spiritDataDir,
              workspaceRoot,
              name: String(inner["name"] ?? ""),
              config: inner["config"] as never,
            });
            if (scope === "workspace") {
              await syncWorkspaceMcpTrustAfterHostEdit({
                spiritDataDir: this.spiritDataDir,
                workspaceRoot,
                beforeRawText,
                afterRawText: readWorkspaceMcpRawText(workspaceRoot),
                grantWhenUntrusted: beforeRawText === undefined,
              });
            }
            await this.sessions.mcpRegistry.refreshAllConfigs();
            return { path: result };
          }
          case "deleteMcpServer": {
            const scope = inner["scope"] === "workspace" ? "workspace" : "user";
            const beforeRawText =
              scope === "workspace" ? readWorkspaceMcpRawText(workspaceRoot) : undefined;
            await deleteMcpServer({
              scope,
              spiritDataDir: this.spiritDataDir,
              workspaceRoot,
              name: String(inner["name"] ?? ""),
            });
            if (scope === "workspace") {
              await syncWorkspaceMcpTrustAfterHostEdit({
                spiritDataDir: this.spiritDataDir,
                workspaceRoot,
                beforeRawText,
                afterRawText: readWorkspaceMcpRawText(workspaceRoot),
              });
            }
            await this.sessions.mcpRegistry.refreshAllConfigs();
            return null;
          }
          case "setMcpServerEnabled": {
            const beforeRawText = readWorkspaceMcpRawText(workspaceRoot);
            const result = await setMcpServerEnabled({
              ...(inner["scope"] === "workspace" || inner["scope"] === "user"
                ? { scope: inner["scope"] }
                : {}),
              spiritDataDir: this.spiritDataDir,
              workspaceRoot,
              name: String(inner["name"] ?? ""),
              enabled: inner["enabled"] === true,
            });
            await syncWorkspaceMcpTrustAfterHostEdit({
              spiritDataDir: this.spiritDataDir,
              workspaceRoot,
              beforeRawText,
              afterRawText: readWorkspaceMcpRawText(workspaceRoot),
            });
            await this.sessions.mcpRegistry.refreshAllConfigs();
            return { path: result };
          }
          case "applyWorkspaceMcpTrust": {
            const contentHash = requiredString(inner, "contentHash");
            const decision = inner["decision"];
            if (decision !== "allowOnce" && decision !== "deny" && decision !== "alwaysTrust") {
              throw new Error("invalid workspace capability trust decision");
            }
            const rawText = readWorkspaceMcpRawText(workspaceRoot);
            if (rawText === undefined || computeWorkspaceMcpContentHash(rawText) !== contentHash) {
              return { applied: false };
            }
            await applyWorkspaceMcpTrustDecision({
              spiritDataDir: this.spiritDataDir,
              workspaceRoot,
              contentHash,
              decision,
            });
            if (decision !== "deny") {
              await this.sessions.mcpRegistry.refreshAllConfigs();
            }
            return { applied: true };
          }
          default:
            throw new Error(`unknown mcp action: ${action}`);
        }
      }

      default:
        throw new Error(`unknown host method: ${method}`);
    }
  }

  private static readSessionId(params: Record<string, unknown>): string {
    const sessionId = params["sessionId"];
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      throw new Error("missing sessionId");
    }
    return sessionId;
  }
}

function requiredString(params: Record<string, unknown>, key: string): string {
  const value = params[key];
  if (typeof value !== "string" || !value.trim()) throw new Error(`missing ${key}`);
  return value.trim();
}

function requiredNumber(params: Record<string, unknown>, key: string): number {
  const value = params[key];
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`missing ${key}`);
  return value;
}

function requiredOwnerClientId(params: Record<string, unknown>): string {
  return requiredString(params, "ownerClientId");
}

export type HostCheckPermissionResult = PermissionEvalResult & { warnings: string[] };

/**
 * Best-effort path normalization for the offline read_file checker (NOT the
 * enforcement path): expands a leading `~`, resolves relative input against
 * the workspace root (or cwd), and canonicalizes via realpath when the path
 * exists. Non-existent paths keep the resolved form.
 */
function normalizeReadFileCheckPath(value: string, workspaceRoot: string | undefined): string {
  let normalized = value;
  if (normalized === "~" || normalized.startsWith("~/") || normalized.startsWith("~\\")) {
    normalized = homedir() + normalized.slice(1);
  }
  if (!path.isAbsolute(normalized)) {
    normalized = path.resolve(workspaceRoot ?? process.cwd(), normalized);
  }
  try {
    return realpathSync.native(normalized);
  } catch {
    return normalized;
  }
}

export const HOST_METHODS = new Set([
  "remote.getState",
  "remote.enable",
  "remote.disable",
  "remote.configure",
  "remote.pair",
  "remote.approvePairing",
  "remote.rejectPairing",
  "remote.cancelPairing",
  "remote.renameDevice",
  "remote.revokeDevice",
  "remote.requestAccess",
  "remote.registerHost",
  "remote.unregisterHost",
  "remote.reportConnection",
  "remote.cancelOwnerPairing",
  "host.loadCliMetadata",
  "host.loadPlanMetadata",
  "host.resolveActiveSkill",
  "host.getConfig",
  "host.validateConfig",
  "host.replaceConfig",
  "host.listProviderPresets",
  "host.buildModelDisplayTitles",
  "host.hasProviderCredential",
  "host.previewModels",
  "host.updateConfig",
  "host.addModel",
  "host.addProviderModels",
  "host.removeModel",
  "host.disconnectProvider",
  "session.listStored",
  "session.loadStored",
  "session.exportStored",
  "session.updateStored",
  "session.deleteStored",
  "session.discardDraft",
  "session.importStored",
  "session.rewind",
  "session.fork",
  "host.writeRuleState",
  "host.writeSkillState",
  "host.listWorkspaceFileReferenceSuggestions",
  "host.primeWorkspaceFileReferenceIndex",
  "host.validateHooks",
  "host.listHookEntries",
  "host.saveHookEntry",
  "host.deleteHookEntry",
  "host.checkPermission",
  "host.listExtensions",
  "host.refreshExtensions",
  "host.importExtension",
  "host.deleteExtension",
  "host.setExtensionEnabled",
  "host.listMarketplaceCatalog",
  "host.installBuiltInExtension",
  "host.listMarketplaceSources",
  "host.addMarketplaceSource",
  "host.removeMarketplaceSource",
  "host.getMarketplaceExtensionDetail",
  "host.installMarketplaceExtension",
  "host.updateExtension",
  "host.checkExtensionUpdate",
  "host.listSessionTodos",
  "host.replaceSessionTodos",
  "host.mcp",
]);

export type { JsonValue };
