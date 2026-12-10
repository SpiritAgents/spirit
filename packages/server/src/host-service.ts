import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import {
  mergeEnabledExtensionSystemPrompts,
  type AgentMode,
  type JsonObject,
} from "@spiritagent/agent-core";
import {
  buildAutomationTriggerMessage,
  createHostAutomationStore,
  defaultAutomationRunTriggerContext,
  type HostAutomationDefinition,
  type HostAutomationRun,
} from "@spiritagent/automations";
import {
  addMarketplaceSource,
  ALL_MARKETPLACE_SOURCE_ID,
  collectAutomationTriggerContributions,
  collectEnabledExtensionInstructionContributions,
  extensionExposesModelContext,
  installBuiltInExtension,
  installMarketplaceExtensionByName,
  listAllMarketplaceSources,
  listMarketplaceCatalog,
  matchLinkHandlerOrigin,
  readMarketplaceCatalog,
  readMarketplaceCatalogForSource,
  removeMarketplaceSource,
  updateExtensionById,
  type HostExtensionEvent,
  type HostExtensionPageContext,
  type HostExtensionSettingsValues,
  type HostExtensionWebViewEvent,
  type MarketplaceHostContext,
} from "@spiritagent/extensions";
import { createSessionTodoStore } from "@spiritagent/sessions/store/todo-store";
import { listHookListItems, saveHookEntry, validateHooksConfig } from "@spiritagent/hooks";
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
  listGitWorktrees,
  primeWorkspaceFileReferenceIndexCache,
  readGitWorkingTreeChanges,
  readGitWorkspaceSnapshot,
  readWorktreeContext,
  resolvePrimaryRepoRoot,
} from "@spiritagent/workspace";
import { saveToggleState } from "@spiritagent/config/toggle-state";
import {
  listWorkspaceTasksSnapshot,
  runWorkspaceTaskOnce,
} from "@spiritagent/sessions/host/host-tasks-commands";
import { createSessionId } from "@spiritagent/sessions/session-id";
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

import { ExtensionHostBridge } from "./extension-host-bridge.js";
import { DaemonExtensionRuntime } from "./extension-runtime.js";
import {
  serializeListedHostExtension,
  serializeListedMarketplaceCatalogItem,
  serializeMarketplaceCatalogItem,
  serializeMarketplaceSource,
} from "./host-serializers.js";
import type { SessionLifecycleEvent, SessionManager } from "./session-manager.js";
import { RemoteControlManager } from "@spiritagent/remote-control";

export interface HostServiceOptions {
  extensionRuntime?: DaemonExtensionRuntime;
  extensionHostBridge?: ExtensionHostBridge;
}

export interface HostRpcCallerContext {
  clientId?: string;
}

const AUTOMATION_RUN_MAX_GUARD_ROUNDS = 200;

/**
 * Workspace/config management RPC surface (`host.*`) — the daemon-side home
 * of what the legacy CLI bridge exposed as `hostInternal.*`. These operate
 * on the shared Spirit data dir + the caller's workspace; no session runtime
 * is involved (todos are read from the session store by session ID).
 */
export class HostService {
  private readonly remoteControl: RemoteControlManager;
  private readonly providedExtensionRuntime: DaemonExtensionRuntime | undefined;
  private readonly providedExtensionHostBridge: ExtensionHostBridge | undefined;
  private fallbackExtensionRuntime: DaemonExtensionRuntime | undefined;
  private fallbackExtensionHostBridge: ExtensionHostBridge | undefined;

  constructor(
    private readonly spiritDataDir: string,
    private readonly sessions: SessionManager,
    private readonly remoteEvent?: (method: string, params: unknown) => void,
    options?: HostServiceOptions,
  ) {
    this.providedExtensionRuntime = options?.extensionRuntime;
    this.providedExtensionHostBridge = options?.extensionHostBridge;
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

  private get extensionRuntime(): DaemonExtensionRuntime {
    if (this.providedExtensionRuntime) {
      return this.providedExtensionRuntime;
    }
    if (this.sessions?.extensionRuntime) {
      return this.sessions.extensionRuntime;
    }
    this.fallbackExtensionRuntime ??= new DaemonExtensionRuntime({
      spiritDataDir: this.spiritDataDir,
    });
    return this.fallbackExtensionRuntime;
  }

  private get extensionHostBridge(): ExtensionHostBridge {
    if (this.providedExtensionHostBridge) {
      return this.providedExtensionHostBridge;
    }
    if (this.sessions?.extensionHostBridge) {
      return this.sessions.extensionHostBridge;
    }
    this.fallbackExtensionHostBridge ??= new ExtensionHostBridge();
    return this.fallbackExtensionHostBridge;
  }

  private marketplaceHostContext(locale?: string): MarketplaceHostContext {
    return {
      spiritDataDir: this.spiritDataDir,
      ...(locale ? { locale } : {}),
    };
  }

  private async cliSkillState(params: Record<string, unknown>) {
    const context = this.context(params);
    const [discovered, contributions] = await Promise.all([
      discoverSkillEntries(context),
      this.extensionRuntime.manager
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

  private static readLocale(params: Record<string, unknown>): string | undefined {
    const locale = params["locale"];
    return typeof locale === "string" && locale.trim() ? locale.trim() : undefined;
  }

  private context(params: Record<string, unknown>) {
    return {
      workspaceRoot: HostService.readWorkspaceRoot(params),
      spiritDataDir: this.spiritDataDir,
    };
  }

  async handle(
    method: string,
    rawParams: unknown,
    caller?: HostRpcCallerContext,
  ): Promise<unknown> {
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
      method === "host.updateConfig"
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
        const locale = HostService.readLocale(params);
        const items = await this.extensionRuntime.manager.list(locale ? { locale } : undefined);
        return Promise.all(items.map((item) => serializeListedHostExtension(item)));
      }
      case "host.importExtension": {
        const archiveBase64 =
          typeof params["archiveBase64"] === "string" ? params["archiveBase64"].trim() : "";
        if (!archiveBase64) {
          throw new Error("extension archive is empty");
        }
        const item = await this.extensionRuntime.manager.importArchive({
          archiveBase64,
          ...(typeof params["fileName"] === "string" && params["fileName"].trim()
            ? { fileName: params["fileName"].trim() }
            : {}),
        });
        await this.sessions?.refreshExtensions?.();
        return serializeListedHostExtension(item);
      }
      case "host.deleteExtension": {
        const id = typeof params["id"] === "string" ? params["id"].trim() : "";
        if (!id) {
          throw new Error("missing extension id");
        }
        await this.extensionRuntime.manager.remove(id);
        await this.sessions?.refreshExtensions?.();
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
        await this.extensionRuntime.manager.setEnabled(id, enabled);
        await this.sessions?.refreshExtensions?.();
        return { id, enabled };
      }
      case "host.listMarketplaceCatalog": {
        const locale = HostService.readLocale(params);
        const sourceId = typeof params["sourceId"] === "string" ? params["sourceId"].trim() : "";
        if (sourceId === ALL_MARKETPLACE_SOURCE_ID) {
          // UI-level pseudo source: the merged catalog over every added source.
          const context = this.marketplaceHostContext(locale);
          const read = await readMarketplaceCatalog(context);
          return {
            items: read.items.map((item) => serializeMarketplaceCatalogItem(item, locale)),
            ...(read.warnings.length > 0 ? { warning: read.warnings.join("\n") } : {}),
          };
        }
        if (sourceId) {
          // Multi-source per-source catalog (new shape).
          const context = this.marketplaceHostContext(locale);
          const sources = await listAllMarketplaceSources(context);
          const source = sources.find((candidate) => candidate.id === sourceId);
          if (!source) {
            throw new Error(`No marketplace with id "${sourceId}" is configured.`);
          }
          const read = await readMarketplaceCatalogForSource(context, source);
          return {
            items: read.items.map((item) => serializeMarketplaceCatalogItem(item, locale)),
            ...(read.warning ? { warning: read.warning } : {}),
          };
        }
        // Legacy shape: built-in registry catalog merged with installed state.
        const items = await listMarketplaceCatalog({
          spiritDataDir: this.spiritDataDir,
          ...(locale ? { locale } : {}),
        });
        return Promise.all(items.map((item) => serializeListedMarketplaceCatalogItem(item)));
      }
      case "host.refreshExtensions": {
        await this.sessions?.refreshExtensions?.();
        return {};
      }
      case "host.ensureBuiltInExtensions": {
        await this.extensionRuntime.ensureSeeded();
        await this.sessions?.refreshHostedMcpServers?.();
        return { ok: true };
      }
      case "host.installBuiltInExtension": {
        const id = typeof params["id"] === "string" ? params["id"].trim() : "";
        if (!id) {
          throw new Error("missing extension id");
        }
        const item = await installBuiltInExtension({
          spiritDataDir: this.spiritDataDir,
          extensionId: id,
        });
        await this.sessions?.refreshExtensions?.();
        return serializeListedHostExtension(item);
      }

      // ------------------------------------------- marketplace sources (multi-source)
      case "host.listMarketplaceSources": {
        const context = this.marketplaceHostContext(HostService.readLocale(params));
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
      case "host.installMarketplaceExtension": {
        const name = typeof params["name"] === "string" ? params["name"].trim() : "";
        if (!name) {
          throw new Error("missing extension name");
        }
        const marketplace =
          typeof params["marketplace"] === "string" && params["marketplace"].trim()
            ? params["marketplace"].trim()
            : undefined;
        const item = await installMarketplaceExtensionByName(
          this.marketplaceHostContext(HostService.readLocale(params)),
          name,
          marketplace ? { marketplace } : undefined,
        );
        await this.sessions?.refreshExtensions?.();
        return { status: "installed", extension: await serializeListedHostExtension(item) };
      }
      case "host.updateExtension": {
        const id = typeof params["id"] === "string" ? params["id"].trim() : "";
        if (!id) {
          throw new Error("missing extension id");
        }
        const updated = await updateExtensionById(
          this.marketplaceHostContext(HostService.readLocale(params)),
          id,
        );
        if (!updated) {
          return { status: "up-to-date", id };
        }
        await this.sessions?.refreshExtensions?.();
        return { status: "updated", extension: await serializeListedHostExtension(updated) };
      }
      case "host.invokeExtensionAction": {
        const extensionId = optionalString(params, "extensionId") ?? requiredString(params, "id");
        const actionId = requiredString(params, "actionId");
        const windowId = optionalString(params, "windowId");
        const result = await this.extensionRuntime.manager.invokeAction({
          extensionId,
          actionId,
          ...(params["params"] !== undefined ? { params: params["params"] } : {}),
          host: this.extensionHostBridge.createHostProxy(extensionId, caller?.clientId, windowId),
          logger: console,
        });
        await this.sessions?.refreshExtensions?.();
        return result;
      }
      case "host.invokeExtensionViewRequest": {
        const extensionId = requiredString(params, "extensionId");
        const contributionId =
          optionalString(params, "contributionId") ?? requiredString(params, "viewId");
        const instanceId =
          optionalString(params, "instanceId") ?? requiredString(params, "requestId");
        const requestMethod = requiredString(params, "method");
        const windowId = optionalString(params, "windowId");
        return this.extensionRuntime.manager.invokeViewRequest({
          extensionId,
          contributionId,
          instanceId,
          method: requestMethod,
          ...(params["params"] !== undefined ? { params: params["params"] } : {}),
          context: readExtensionPageContext(params["context"]),
          host: this.extensionHostBridge.createHostProxy(extensionId, caller?.clientId, windowId),
          logger: console,
        });
      }
      case "host.invokeExtensionTabRequest": {
        const extensionId = requiredString(params, "extensionId");
        const contributionId = requiredString(params, "contributionId");
        const instanceId = requiredString(params, "instanceId");
        const requestMethod = requiredString(params, "method");
        const windowId = optionalString(params, "windowId");
        return this.extensionRuntime.manager.invokeTabRequest({
          extensionId,
          contributionId,
          instanceId,
          method: requestMethod,
          ...(params["params"] !== undefined ? { params: params["params"] } : {}),
          context: readExtensionPageContext(params["context"]),
          host: this.extensionHostBridge.createHostProxy(extensionId, caller?.clientId, windowId),
          logger: console,
        });
      }
      case "host.openExtensionLink": {
        const urlString = requiredString(params, "url");
        if (!URL.canParse(urlString)) {
          return false;
        }
        const url = new URL(urlString);
        const sourceTabId = optionalString(params, "sourceTabId");
        const windowId = optionalString(params, "windowId");
        const extensions = (await this.extensionRuntime.manager.list()).filter(
          (item) => item.enabled,
        );
        const candidates: Array<{
          extension: (typeof extensions)[number];
          handler: NonNullable<
            NonNullable<(typeof extensions)[number]["manifest"]["contributes"]>["ui"]
          >["linkHandlers"] extends Array<infer T> | undefined
            ? T
            : never;
          specificity: "exact" | "wildcard";
        }> = [];
        for (const extension of extensions) {
          for (const handler of extension.manifest.contributes?.ui?.linkHandlers ?? []) {
            const specificity = matchLinkHandlerOrigin(handler.origins, url);
            if (specificity) {
              candidates.push({ extension, handler, specificity });
            }
          }
        }
        candidates.sort((left, right) => {
          if (left.specificity !== right.specificity) {
            return left.specificity === "exact" ? -1 : 1;
          }
          return left.extension.id.localeCompare(right.extension.id);
        });
        for (const { extension, handler } of candidates) {
          const tab = extension.manifest.contributes?.ui?.tabs?.find(
            (item) => item.id === handler.tab,
          );
          if (tab?.authorization) {
            const configured = await this.extensionRuntime.manager.getAuthorizationConfigurations(
              extension.id,
            );
            if (!configured[tab.authorization]) {
              continue;
            }
          }
          const handled = await this.extensionRuntime.manager.openLink({
            extensionId: extension.id,
            actionId: handler.id,
            url: url.href,
            ...(sourceTabId ? { sourceTabId } : {}),
            host: this.extensionHostBridge.createHostProxy(
              extension.id,
              caller?.clientId,
              windowId,
            ),
            logger: console,
          });
          if (handled) {
            return true;
          }
        }
        return false;
      }
      case "host.updateExtensionSettings": {
        const id = optionalString(params, "id") ?? requiredString(params, "extensionId");
        const rawValues = params["values"];
        if (typeof rawValues !== "object" || rawValues === null || Array.isArray(rawValues)) {
          throw new Error("missing values");
        }
        const updated = await this.extensionRuntime.manager.setSettingsValues({
          id,
          values: rawValues as HostExtensionSettingsValues,
        });
        await this.sessions?.refreshExtensions?.();
        return updated;
      }
      case "host.dispatchExtensionWebViewEvent": {
        const rawEvent = params["event"];
        if (typeof rawEvent !== "object" || rawEvent === null || Array.isArray(rawEvent)) {
          throw new Error("missing event");
        }
        const event = rawEvent as HostExtensionWebViewEvent;
        if (typeof event.extensionId !== "string" || !event.extensionId.trim()) {
          throw new Error("missing event.extensionId");
        }
        const windowId = optionalString(params, "windowId");
        await this.extensionRuntime.manager.dispatchWebViewEvent({
          event,
          host: this.extensionHostBridge.createHostProxy(
            event.extensionId,
            caller?.clientId,
            windowId,
          ),
          logger: console,
        });
        return { ok: true };
      }
      case "host.resolveExtensionUiAsset": {
        const kind = params["kind"];
        if (kind !== "view" && kind !== "tab" && kind !== "icon") {
          throw new Error('invalid kind (expected "view" | "tab" | "icon")');
        }
        const extensionId = requiredString(params, "extensionId");
        const listed = await this.extensionRuntime.manager.list();
        const item = listed.find((entry) => entry.id === extensionId && entry.enabled);
        if (!item) {
          return null;
        }
        let relativePath: string | undefined;
        if (kind === "view") {
          const viewId = requiredString(params, "id");
          relativePath = item.manifest.contributes?.ui?.views?.find(
            (entry) => entry.id === viewId,
          )?.path;
        } else if (kind === "tab") {
          const tabId = requiredString(params, "id");
          relativePath = item.manifest.contributes?.ui?.tabs?.find(
            (entry) => entry.id === tabId,
          )?.path;
        } else {
          const iconPath = requiredString(params, "path");
          const icons = [
            ...(item.manifest.contributes?.ui?.tabs ?? []).map((tab) => tab.icon),
            ...(item.manifest.contributes?.automationTriggers ?? []).map((trigger) => trigger.icon),
            ...(item.manifest.contributes?.providers ?? []).map((provider) => provider.icon),
          ];
          if (icons.some((icon) => icon.type === "file" && icon.path === iconPath)) {
            relativePath = iconPath;
          }
        }
        if (!relativePath) {
          return null;
        }
        const filePath = path.resolve(item.directoryPath, ...relativePath.split("/"));
        const extensionRoot = path.resolve(item.directoryPath);
        if (filePath !== extensionRoot && !filePath.startsWith(`${extensionRoot}${path.sep}`)) {
          return null;
        }
        return { filePath, extensionRoot };
      }
      case "host.dispatchExtensionEvent": {
        const rawEvent = params["event"];
        if (typeof rawEvent !== "object" || rawEvent === null || Array.isArray(rawEvent)) {
          throw new Error("missing event");
        }
        const targetExtensionIds = Array.isArray(params["targetExtensionIds"])
          ? params["targetExtensionIds"].filter((v): v is string => typeof v === "string")
          : undefined;
        const windowId = optionalString(params, "windowId");
        await this.extensionRuntime.manager.dispatchEvent({
          event: rawEvent as HostExtensionEvent,
          host: this.extensionHostBridge.createUnboundHostProxy(caller?.clientId, windowId),
          logger: console,
          ...(targetExtensionIds ? { targetExtensionIds } : {}),
        });
        return { ok: true };
      }
      case "host.collectExtensionSystemPrompts": {
        const [installed, collected] = await Promise.all([
          this.extensionRuntime.manager.list(),
          this.extensionRuntime.manager.collectSystemPromptContributions({
            host: this.extensionHostBridge.createUnboundHostProxy(caller?.clientId),
            logger: console,
          }),
        ]);
        return mergeEnabledExtensionSystemPrompts(
          installed
            .filter((item) => extensionExposesModelContext(item))
            .map((item) => ({
              extensionId: item.id,
              extensionName: item.manifest.displayName,
              enabled: item.enabled,
            })),
          collected.map((entry) => ({
            extensionId: entry.extensionId,
            extensionName: entry.extensionName,
            content: entry.content,
          })),
        );
      }
      case "host.getExtensionSettings": {
        const id = optionalString(params, "id") ?? requiredString(params, "extensionId");
        return this.extensionRuntime.manager.getSettingsValues(id);
      }
      case "host.getExtensionAuthorizations": {
        const id = optionalString(params, "id") ?? requiredString(params, "extensionId");
        return this.extensionRuntime.manager.getAuthorizationConfigurations(id);
      }
      case "host.validateExtensionAutomationTrigger": {
        const locale = HostService.readLocale(params);
        const target = await this.resolveAutomationTriggerTarget(params);
        const config = params["config"];
        if (typeof config !== "object" || config === null || Array.isArray(config)) {
          throw new Error("missing config");
        }
        return this.extensionRuntime.manager.validateAutomationTrigger({
          ...(locale ? { locale } : {}),
          extensionId: target.extensionId,
          contributionId: target.contributionId,
          config: config as JsonObject,
          host: this.extensionHostBridge.createHostProxy(target.extensionId, caller?.clientId),
          logger: console,
        });
      }
      case "host.invokeExtensionAutomationTriggerMenu": {
        const locale = HostService.readLocale(params);
        const target = await this.resolveAutomationTriggerTarget(params);
        const menuPath = Array.isArray(params["path"])
          ? params["path"].filter((entry): entry is string => typeof entry === "string")
          : [];
        const query = typeof params["query"] === "string" ? params["query"] : undefined;
        const page = typeof params["page"] === "number" ? params["page"] : 0;
        const controller = new AbortController();
        return this.extensionRuntime.manager.invokeAutomationTriggerMenu({
          ...(locale ? { locale } : {}),
          extensionId: target.extensionId,
          contributionId: target.contributionId,
          path: menuPath,
          ...(query !== undefined ? { query } : {}),
          page,
          signal: controller.signal,
          host: this.extensionHostBridge.createHostProxy(target.extensionId, caller?.clientId),
          logger: console,
        });
      }
      case "host.invokeExtensionAutomationTriggerPoll": {
        const locale = HostService.readLocale(params);
        const extensionId = requiredString(params, "extensionId");
        const contributionId = requiredString(params, "contributionId");
        const triggers = Array.isArray(params["triggers"]) ? params["triggers"] : [];
        const controller = new AbortController();
        return this.extensionRuntime.manager.invokeAutomationTriggerPoll({
          ...(locale ? { locale } : {}),
          extensionId,
          contributionId,
          triggers: triggers as never,
          signal: controller.signal,
          host: this.extensionHostBridge.createHostProxy(extensionId, caller?.clientId),
          logger: console,
        });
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

      // ----------------------------------------------------------- Automations
      case "host.listAutomations": {
        const store = createHostAutomationStore(this.spiritDataDir);
        return { items: await store.listSummaries() };
      }
      case "host.toggleAutomation": {
        const selector = requiredString(params, "id");
        const store = createHostAutomationStore(this.spiritDataDir);
        const target = await this.resolveAutomationBySelector(store, selector);
        const nextEnabled =
          typeof params["enabled"] === "boolean" ? params["enabled"] : !target.enabled;
        const updated = await store.update(target.id, { enabled: nextEnabled });
        return {
          id: updated.id,
          title: updated.title,
          enabled: updated.enabled,
        };
      }
      case "host.runAutomation": {
        const selector = requiredString(params, "id");
        const store = createHostAutomationStore(this.spiritDataDir);
        const target = await this.resolveAutomationBySelector(store, selector);
        const activeRun = await store.getActiveRun(target.id);
        if (activeRun) {
          throw new Error(
            `Automation "${target.title}" already has an active run (${activeRun.id}).`,
          );
        }
        const runId = randomUUID();
        const startedAtUnixMs = Date.now();
        const sessionId = createSessionId();
        await store.addRun(target.id, {
          id: runId,
          automationId: target.id,
          sessionId,
          status: "running",
          startedAtUnixMs,
        });
        let sessionCreated = false;
        let stopWatching: (() => void) | undefined;
        let settled = false;
        let guardRounds = 0;

        const settleRun = (
          patch: Partial<Pick<HostAutomationRun, "status" | "completedAtUnixMs" | "error">>,
        ): void => {
          if (settled) {
            return;
          }
          settled = true;
          stopWatching?.();
          stopWatching = undefined;
          void (async () => {
            try {
              await this.sessions.closeSession?.(sessionId);
            } catch {
              // Best-effort disposal of the temporary automation session.
            }
            try {
              await store.updateRun(target.id, runId, patch);
            } catch {
              // Best-effort run state persistence.
            }
          })();
        };

        const handleLifecycleEvent = (event: SessionLifecycleEvent): void => {
          if (settled) {
            return;
          }
          if (event.kind === "approval-requested") {
            if (target.approvalLevel === "bypass-approval") {
              guardRounds += 1;
              if (guardRounds > AUTOMATION_RUN_MAX_GUARD_ROUNDS) {
                settleRun({
                  status: "failed",
                  completedAtUnixMs: Date.now(),
                  error: "Automation run exceeded maximum auto-approval rounds.",
                });
                return;
              }
              void this.sessions
                .replyPendingApproval(sessionId, { kind: "allow" }, event.requestId)
                .catch((error: unknown) => {
                  settleRun({
                    status: "failed",
                    completedAtUnixMs: Date.now(),
                    error: error instanceof Error ? error.message : String(error),
                  });
                });
              return;
            }
            settleRun({ status: "blocked" });
            return;
          }
          if (event.kind === "questions-requested") {
            if (target.approvalLevel === "bypass-approval") {
              guardRounds += 1;
              if (guardRounds > AUTOMATION_RUN_MAX_GUARD_ROUNDS) {
                settleRun({
                  status: "failed",
                  completedAtUnixMs: Date.now(),
                  error: "Automation run exceeded maximum auto-continue rounds.",
                });
                return;
              }
              void this.sessions
                .replyPendingQuestions(sessionId, { status: "skipped" }, event.requestId)
                .catch((error: unknown) => {
                  settleRun({
                    status: "failed",
                    completedAtUnixMs: Date.now(),
                    error: error instanceof Error ? error.message : String(error),
                  });
                });
              return;
            }
            settleRun({ status: "blocked" });
            return;
          }
          if (event.kind === "turn-finished") {
            if (event.stopReason === "completed") {
              settleRun({
                status: "completed",
                completedAtUnixMs: Date.now(),
              });
            } else if (event.stopReason === "failed") {
              settleRun({
                status: "failed",
                completedAtUnixMs: Date.now(),
                error:
                  event.result?.kind === "failed" ? event.result.error : "Automation run failed.",
              });
            } else {
              settleRun({
                status: "failed",
                completedAtUnixMs: Date.now(),
                error: "Automation run was cancelled.",
              });
            }
            return;
          }
          if (event.kind === "closed") {
            settleRun({
              status: "failed",
              completedAtUnixMs: Date.now(),
              error: "Automation session was closed before completion.",
            });
          }
        };

        try {
          await this.sessions.createSession({
            workspaceRoot: target.workspaceRoot,
            hostKind: "cli",
            sessionId,
            title: `${target.title} · ${new Date(startedAtUnixMs).toISOString().slice(0, 16).replace("T", " ")}`,
            sessionKind: "automation",
            origin: { automationId: target.id, automationRunId: runId },
            modelRef: target.modelRef,
            ...(target.effort ? { effort: target.effort } : {}),
            approvalLevel: target.approvalLevel,
          });
          sessionCreated = true;
          stopWatching = this.sessions.watchSessionLifecycle?.(sessionId, handleLifecycleEvent);
          const triggerContext = defaultAutomationRunTriggerContext(target);
          const prompt = buildAutomationTriggerMessage({
            overview: target.overview,
            trigger: target.trigger,
            context: triggerContext,
          });
          await this.sessions.submitUserTurn(sessionId, { text: prompt });
          return {
            automationId: target.id,
            title: target.title,
            runId,
            sessionId,
            status: "running",
          };
        } catch (err) {
          settled = true;
          stopWatching?.();
          stopWatching = undefined;
          if (sessionCreated) {
            await this.sessions.closeSession?.(sessionId)?.catch(() => {});
          }
          const message = err instanceof Error ? err.message : String(err);
          await store.updateRun(target.id, runId, {
            status: "failed",
            completedAtUnixMs: Date.now(),
            error: message,
          });
          throw err;
        }
      }

      // ------------------------------------------------------- Workspace Tasks
      case "host.listWorkspaceTasks": {
        const workspaceRoot = HostService.readWorkspaceRoot(params);
        return listWorkspaceTasksSnapshot({
          workspaceRoot,
          spiritDataDir: this.spiritDataDir,
        });
      }
      case "host.runWorkspaceTask": {
        const workspaceRoot = HostService.readWorkspaceRoot(params);
        const task = requiredString(params, "task");
        const timeoutMs =
          typeof params["timeoutMs"] === "number" && Number.isFinite(params["timeoutMs"])
            ? Math.max(1000, Math.min(params["timeoutMs"], 300_000))
            : undefined;
        return runWorkspaceTaskOnce({
          workspaceRoot,
          spiritDataDir: this.spiritDataDir,
          task,
          ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        });
      }

      // ------------------------------------------------------- Git & Worktrees
      case "host.gitStatus": {
        const workspaceRoot = HostService.readWorkspaceRoot(params);
        const snapshot = await readGitWorkspaceSnapshot(workspaceRoot);
        if (!snapshot.isRepository) {
          return {
            isRepository: false,
            hasChanges: false,
            aheadCount: 0,
            behindCount: 0,
            needsPush: false,
            isWorktree: false,
            changes: [],
          };
        }
        const [workingTree, worktreeContext] = await Promise.all([
          readGitWorkingTreeChanges(workspaceRoot),
          readWorktreeContext(workspaceRoot),
        ]);
        return {
          isRepository: true,
          ...(snapshot.branch !== undefined ? { branch: snapshot.branch } : {}),
          ...(snapshot.upstreamRemote !== undefined
            ? { upstreamRemote: snapshot.upstreamRemote }
            : {}),
          ...(snapshot.upstreamBranch !== undefined
            ? { upstreamBranch: snapshot.upstreamBranch }
            : {}),
          aheadCount: snapshot.aheadCount,
          behindCount: snapshot.behindCount,
          hasChanges: snapshot.hasChanges,
          needsPush: snapshot.needsPush,
          ...(snapshot.workingTreeLineDelta !== undefined
            ? { workingTreeLineDelta: snapshot.workingTreeLineDelta }
            : {}),
          isWorktree: worktreeContext.isWorktree,
          ...(worktreeContext.worktreeName !== undefined
            ? { worktreeName: worktreeContext.worktreeName }
            : {}),
          ...(worktreeContext.repoRoot !== undefined
            ? { primaryRepoRoot: worktreeContext.repoRoot }
            : {}),
          changes: workingTree.changes,
        };
      }
      case "host.gitWorktrees": {
        const workspaceRoot = HostService.readWorkspaceRoot(params);
        const snapshot = await readGitWorkspaceSnapshot(workspaceRoot);
        if (!snapshot.isRepository) {
          return {
            isRepository: false,
            currentWorkspaceRoot: workspaceRoot,
            worktrees: [],
          };
        }
        const primaryRepoRoot = await resolvePrimaryRepoRoot(workspaceRoot);
        const resolvedPrimaryRoot = path.resolve(primaryRepoRoot);
        const worktrees = (await listGitWorktrees(primaryRepoRoot)).map((entry) => ({
          ...entry,
          isMain: path.resolve(entry.path) === resolvedPrimaryRoot,
          isBare: Boolean(entry.isBare),
        }));
        return {
          isRepository: true,
          primaryRepoRoot,
          currentWorkspaceRoot: workspaceRoot,
          worktrees,
        };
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

  private async resolveAutomationTriggerTarget(
    params: Record<string, unknown>,
  ): Promise<{ extensionId: string; contributionId: string }> {
    const extensionId = optionalString(params, "extensionId");
    const contributionId = optionalString(params, "contributionId");
    if (extensionId && contributionId) {
      return { extensionId, contributionId };
    }
    const kind = requiredString(params, "kind");
    const contribution = collectAutomationTriggerContributions(
      await this.extensionRuntime.manager.list(),
    ).find((entry) => entry.kind === kind);
    if (!contribution) {
      throw new Error(`Unknown Automation trigger contribution: ${kind}`);
    }
    return {
      extensionId: contribution.extensionId,
      contributionId: contribution.contributionId,
    };
  }

  private async resolveAutomationBySelector(
    store: ReturnType<typeof createHostAutomationStore>,
    selector: string,
  ): Promise<HostAutomationDefinition> {
    const trimmed = selector.trim();
    const summaries = await store.listSummaries();
    const exactIdMatch = summaries.find((item) => item.id === trimmed);
    if (exactIdMatch) {
      const resolved = await store.get(exactIdMatch.id);
      if (resolved) {
        return resolved.definition;
      }
    }
    const lower = trimmed.toLowerCase();
    const matches = summaries.filter(
      (item) => item.id.startsWith(trimmed) || item.title.toLowerCase() === lower,
    );
    if (matches.length === 1) {
      const resolved = await store.get(matches[0]!.id);
      if (resolved) {
        return resolved.definition;
      }
    }
    if (matches.length > 1) {
      throw new Error(`Multiple automations match "${trimmed}". Specify the full automation ID.`);
    }
    throw new Error(`Automation not found: ${trimmed}`);
  }

  private static readSessionId(params: Record<string, unknown>): string {
    const sessionId = params["sessionId"];
    if (typeof sessionId !== "string" || !sessionId.trim()) {
      throw new Error("missing sessionId");
    }
    return sessionId;
  }
}

function optionalString(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function readExtensionPageContext(raw: unknown): HostExtensionPageContext {
  const record =
    typeof raw === "object" && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  return {
    workspaceRoot: typeof record["workspaceRoot"] === "string" ? record["workspaceRoot"] : "",
    sessionKey: typeof record["sessionKey"] === "string" ? record["sessionKey"] : "",
    branch: typeof record["branch"] === "string" ? record["branch"] : "",
  };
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
  "host.loadCliMetadata",
  "host.loadPlanMetadata",
  "host.resolveActiveSkill",
  "host.getConfig",
  "host.validateConfig",
  "host.replaceConfig",
  "host.updateConfig",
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
  "host.checkPermission",
  "host.listExtensions",
  "host.refreshExtensions",
  "host.ensureBuiltInExtensions",
  "host.importExtension",
  "host.deleteExtension",
  "host.setExtensionEnabled",
  "host.listMarketplaceCatalog",
  "host.installBuiltInExtension",
  "host.listMarketplaceSources",
  "host.addMarketplaceSource",
  "host.removeMarketplaceSource",
  "host.installMarketplaceExtension",
  "host.updateExtension",
  "host.invokeExtensionAction",
  "host.invokeExtensionViewRequest",
  "host.invokeExtensionTabRequest",
  "host.openExtensionLink",
  "host.updateExtensionSettings",
  "host.dispatchExtensionWebViewEvent",
  "host.resolveExtensionUiAsset",
  "host.dispatchExtensionEvent",
  "host.collectExtensionSystemPrompts",
  "host.getExtensionSettings",
  "host.getExtensionAuthorizations",
  "host.validateExtensionAutomationTrigger",
  "host.invokeExtensionAutomationTriggerMenu",
  "host.invokeExtensionAutomationTriggerPoll",
  "host.listSessionTodos",
  "host.replaceSessionTodos",
  "host.listAutomations",
  "host.toggleAutomation",
  "host.runAutomation",
  "host.listWorkspaceTasks",
  "host.runWorkspaceTask",
  "host.gitStatus",
  "host.gitWorktrees",
  "host.mcp",
]);
