import {
  importExtensionArchive,
  installPreparedExtensionDirectory,
  listInstalledExtensions,
  removeInstalledExtension,
  requireInstalledExtension,
  setExtensionEnabled,
} from "./install.js";
import type { HostExtensionManager } from "./manifest/types.js";
import {
  activateExtensionProvider,
  collectExtensionSystemPromptContributions,
  createExtensionMcpServer,
  deactivateAllExtensions,
  deactivateExtensionById,
  dispatchExtensionEvent,
  dispatchExtensionWebViewEvent,
  invokeExtensionAction,
  invokeExtensionAutomationTriggerMenu,
  invokeExtensionAutomationTriggerPoll,
  invokeExtensionPageRequest,
  openExtensionLink,
  runInstalledExtension,
  validateExtensionAutomationTrigger,
  type ActivatedExtensionCacheEntry,
} from "./runtime.js";
import {
  loadExtensionAuthorizationConfigurations,
  loadExtensionSettingsValues,
  saveExtensionSettingsValues,
} from "./settings-secrets.js";
import {
  createAtomicExtensionStateStore,
  createFileExtensionStateStore,
  resolveExtensionPaths,
  type ExtensionManagementContext,
} from "./storage.js";

export { buildHostExtensionManifestFromDump } from "./manifest/parse.js";
export { CorruptExtensionRegistryError } from "./registry.js";
export {
  importExtensionArchive,
  installPreparedExtensionDirectory,
  listInstalledExtensions,
  setExtensionEnabled,
} from "./install.js";
export {
  collectHostedMcpServerTargets,
  composeExtensionId,
  EXTENSION_HOOKS_CONFIG_FILE_NAME,
  EXTENSION_MCP_CONFIG_FILE_NAME,
  EXTENSION_RULE_FILE_NAME,
  EXTENSION_SKILLS_DIR_NAME,
  installSourceForSourceId,
  matchLinkHandlerOrigin,
  SUPPORTED_HOST_EXTENSION_ACTIVATION_EVENTS,
  SUPPORTED_HOST_EXTENSION_AUTHORIZATION_SCOPES,
  SUPPORTED_HOST_EXTENSION_CLI_UI_SLOTS,
  SUPPORTED_HOST_EXTENSION_CLI_UI_TOKEN_ROLES,
  SUPPORTED_HOST_EXTENSION_CLI_UI_VARIANTS,
  SUPPORTED_HOST_EXTENSION_DESKTOP_TAB_SCOPES,
  SUPPORTED_HOST_EXTENSION_DESKTOP_VIEW_CHROMES,
  SUPPORTED_HOST_EXTENSION_REQUESTED_CAPABILITIES,
  SUPPORTED_HOST_EXTENSION_SETTING_TYPES,
  type ActivatedExtensionProvider,
  type ActivateExtensionProviderRequest,
  type CollectExtensionSystemPromptContributionsRequest,
  type CollectHostedMcpServerTargetsOptions,
  type CreateExtensionMcpServerRequest,
  type DispatchExtensionEventRequest,
  type DispatchExtensionWebViewEventRequest,
  type HostActivatedExtension,
  type HostExtensionActionExecutionContext,
  type HostExtensionActionHandler,
  type HostExtensionActivationContext,
  type HostExtensionActivationEventName,
  type HostExtensionAuthor,
  type HostExtensionAuthorizationDefinition,
  type HostExtensionAuthorizationScope,
  type HostExtensionAutomationTriggerDefinition,
  type HostExtensionCliContributionSet,
  type HostExtensionCliUiHookDefinition,
  type HostExtensionCliUiHookTokens,
  type HostExtensionCliUiSlot,
  type HostExtensionCliUiTokenRole,
  type HostExtensionCliUiVariant,
  type HostExtensionConnectForm,
  type HostExtensionConnectFormField,
  type HostExtensionConnectFormSelectOption,
  type HostExtensionContributionSet,
  type HostExtensionDesktopContributionSet,
  type HostExtensionDesktopCssDefinition,
  type HostExtensionDesktopLinkHandlerDefinition,
  type HostExtensionDesktopSettingsPageDefinition,
  type HostExtensionDesktopTabDefinition,
  type HostExtensionDesktopTabIcon,
  type HostExtensionDesktopTabRuntimeIcon,
  type HostExtensionDesktopTabScope,
  type HostExtensionDesktopViewChrome,
  type HostExtensionDesktopViewDefinition,
  type HostExtensionEvent,
  type HostExtensionInstallSource,
  type HostExtensionJsonSchema,
  type HostExtensionManager,
  type HostExtensionManifest,
  type HostExtensionMcpServer,
  type HostExtensionMcpServerFactory,
  type HostExtensionMcpServerTarget,
  type HostExtensionOpenLinkContext,
  type HostExtensionPageContext,
  type HostExtensionProductInfo,
  type HostExtensionProviderContribution,
  type HostExtensionProviderInstancesAccessor,
  type HostExtensionProviderInstanceSummary,
  type HostExtensionRegistryEntry,
  type HostExtensionRequestedCapability,
  type HostExtensionRuntimeInfo,
  type HostExtensionSecretsAccessor,
  type HostExtensionSettingDefaultValue,
  type HostExtensionSettingDefinition,
  type HostExtensionSettingOption,
  type HostExtensionSettingsAccessor,
  type HostExtensionSettingsValues,
  type HostExtensionSettingType,
  type HostExtensionSystemPromptContribution,
  type HostExtensionTabRequestContext,
  type HostExtensionUiContributionSet,
  type HostExtensionWebViewEvent,
  type HostInstalledExtension,
  type HostMarketplaceCatalogItem,
  type ImportExtensionArchiveRequest,
  type InstallPreparedExtensionDirectoryRequest,
  type InvokeExtensionActionRequest,
  type InvokeExtensionAutomationTriggerMenuRequest,
  type InvokeExtensionAutomationTriggerPollRequest,
  type InvokeExtensionAutomationTriggerRequest,
  type InvokeExtensionTabRequest,
  type LinkHandlerOriginMatch,
  type RunExtensionRequest,
  type UpdateExtensionSettingsRequest,
  type ValidateExtensionAutomationTriggerRequest,
} from "./manifest/types.js";

export function createHostExtensionManager(
  context: ExtensionManagementContext,
): HostExtensionManager {
  const activatedExtensions = new Map<string, ActivatedExtensionCacheEntry>();
  const stateStore = createAtomicExtensionStateStore(
    context,
    context.stateStore ?? createFileExtensionStateStore(context),
  );
  const managerContext: ExtensionManagementContext = { ...context, stateStore };

  return {
    getPaths() {
      return resolveExtensionPaths(managerContext);
    },
    async list(options) {
      return listInstalledExtensions(
        options?.locale ? { ...managerContext, locale: options.locale } : managerContext,
      );
    },
    async get(id, options) {
      const normalizedId = id.trim();
      if (!normalizedId) {
        return undefined;
      }
      const installed = await listInstalledExtensions(
        options?.locale ? { ...managerContext, locale: options.locale } : managerContext,
      );
      return installed.find((item) => item.id === normalizedId);
    },
    async importArchive(request) {
      return importExtensionArchive(managerContext, request);
    },
    async installPreparedDirectory(request) {
      return installPreparedExtensionDirectory(managerContext, request);
    },
    async remove(id) {
      await deactivateExtensionById(activatedExtensions, id);
      await removeInstalledExtension(managerContext, id);
    },
    async setEnabled(id, enabled) {
      // Persist before disposing the live instance: a dispose failure must not leave a disabled extension running.
      await setExtensionEnabled(managerContext, id, enabled);
      if (!enabled) {
        await deactivateExtensionById(activatedExtensions, id);
      }
    },
    async run(request) {
      await runInstalledExtension(managerContext, activatedExtensions, stateStore, request);
    },
    async invokeTabRequest(request) {
      return invokeExtensionPageRequest(
        managerContext,
        activatedExtensions,
        stateStore,
        request,
        "tab",
      );
    },
    async invokeViewRequest(request) {
      return invokeExtensionPageRequest(
        managerContext,
        activatedExtensions,
        stateStore,
        request,
        "view",
      );
    },
    async createMcpServer(request) {
      return createExtensionMcpServer(managerContext, activatedExtensions, stateStore, request);
    },
    async activateProvider(request) {
      return activateExtensionProvider(managerContext, activatedExtensions, stateStore, request);
    },
    async openLink(request) {
      return openExtensionLink(managerContext, activatedExtensions, stateStore, request);
    },
    async invokeAction(request) {
      return invokeExtensionAction(managerContext, activatedExtensions, stateStore, request);
    },
    async getAuthorizationConfigurations(id) {
      const extension = await requireInstalledExtension(managerContext, id);
      return loadExtensionAuthorizationConfigurations(extension, stateStore);
    },
    async validateAutomationTrigger(request) {
      return validateExtensionAutomationTrigger(
        managerContext,
        activatedExtensions,
        stateStore,
        request,
      );
    },
    async invokeAutomationTriggerMenu(request) {
      return invokeExtensionAutomationTriggerMenu(
        managerContext,
        activatedExtensions,
        stateStore,
        request,
      );
    },
    async invokeAutomationTriggerPoll(request) {
      return invokeExtensionAutomationTriggerPoll(
        managerContext,
        activatedExtensions,
        stateStore,
        request,
      );
    },
    async getSettingsValues(id) {
      const extension = await requireInstalledExtension(managerContext, id);
      return loadExtensionSettingsValues(extension, stateStore);
    },
    async setSettingsValues(request) {
      const extension = await requireInstalledExtension(managerContext, request.id);
      return saveExtensionSettingsValues(extension, stateStore, request);
    },
    async collectSystemPromptContributions(request) {
      return collectExtensionSystemPromptContributions(
        managerContext,
        activatedExtensions,
        stateStore,
        request,
      );
    },
    async dispatchEvent(request) {
      await dispatchExtensionEvent(managerContext, activatedExtensions, stateStore, request);
    },
    async dispatchWebViewEvent(request) {
      await dispatchExtensionWebViewEvent(managerContext, activatedExtensions, stateStore, request);
    },
    async deactivateAll() {
      await deactivateAllExtensions(activatedExtensions);
    },
  };
}
