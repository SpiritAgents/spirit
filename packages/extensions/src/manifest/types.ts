import {
  HOOKS_CONFIG_FILE_NAME,
  MCP_CONFIG_FILE_NAME,
  type JsonObject,
} from "@spiritagent/agent-core";
import type {
  SpiritExtensionApiConsumer,
  SpiritExtensionApis,
  SpiritSearchResult,
} from "@spiritagent/extension-sdk";
import { EXTENSION_RULE_FILE_NAME } from "@spiritagent/extension-toolkit";
import { SKILLS_DIR_NAME } from "@spiritagent/instructions/skill-paths";
import type {
  ConnectFormFieldKind,
  ConnectFormSelectOption,
  ConnectFormVisibleWhen,
  JsonPrimitive,
  ModelCapabilityDefinition,
  ProviderModelCapabilityBinding,
  ProviderBuiltinToolDeclaration,
  ProviderConfigSchema,
  ProviderCredentialSlotDeclaration,
  ProviderImplementation,
  ProviderManifestCapability,
} from "@spiritagent/provider";

import type { ExtensionHostKind, ExtensionPaths, ExtensionSettingValue } from "../storage.js";

export { EXTENSION_RULE_FILE_NAME };
export const EXTENSION_MCP_CONFIG_FILE_NAME = MCP_CONFIG_FILE_NAME;
export const EXTENSION_HOOKS_CONFIG_FILE_NAME = HOOKS_CONFIG_FILE_NAME;
export const EXTENSION_SKILLS_DIR_NAME = SKILLS_DIR_NAME;

export const SUPPORTED_HOST_EXTENSION_ACTIVATION_EVENTS = [
  "onStartup",
  "onExtensionInstalled",
  "onSessionOpened",
  "onSessionReset",
  "onUserMessage",
  "onToolCall",
  "onToolResult",
  "onApprovalResolved",
] as const;

export const SUPPORTED_HOST_EXTENSION_REQUESTED_CAPABILITIES = [
  "system-prompt",
  "settings",
  "secret-storage",
  "ui",
  "composer-attachments",
  "desktop-webview-display",
  "desktop-webview-control",
  "desktop-webview-script",
  "desktop-webview-debugger",
  "cli-ui",
  "provider",
  "mcp",
  "hooks",
  "skills",
  "rules",
  "models",
  "workspaces",
  "sessions",
  "background-sessions",
  "notifications",
  "storage",
] as const;

export const SUPPORTED_HOST_EXTENSION_SETTING_TYPES = [
  "string",
  "boolean",
  "number",
  "select",
] as const;

export type HostExtensionActivationEventName =
  (typeof SUPPORTED_HOST_EXTENSION_ACTIVATION_EVENTS)[number];

export type HostExtensionRequestedCapability =
  (typeof SUPPORTED_HOST_EXTENSION_REQUESTED_CAPABILITIES)[number];

export type HostExtensionSettingType = (typeof SUPPORTED_HOST_EXTENSION_SETTING_TYPES)[number];

export type HostExtensionJsonSchema = Record<string, unknown>;

export type HostExtensionSettingDefaultValue = string | boolean | number;
export type HostExtensionSettingsValues = Record<string, ExtensionSettingValue>;

export interface HostExtensionEvent {
  type: HostExtensionActivationEventName;
  detail?: Record<string, unknown>;
}

export const SUPPORTED_HOST_EXTENSION_AUTHORIZATION_SCOPES = [
  "extension",
  "provider-instance",
] as const;

export type HostExtensionAuthorizationScope =
  (typeof SUPPORTED_HOST_EXTENSION_AUTHORIZATION_SCOPES)[number];

export interface HostExtensionAuthorizationDefinition {
  id: string;
  displayName: string;
  /** Handles initial authorization and subsequent credential management for this contribution. */
  action: string;
  secretSlots: string[];
  /** Ownership scope: extension-wide (default) or per provider instance. */
  scope?: HostExtensionAuthorizationScope;
}

export interface HostExtensionConnectFormSelectOption {
  value: string;
  label: string;
  description?: string;
  modelControls?: ConnectFormSelectOption["modelControls"];
}

export interface HostExtensionConnectFormField {
  key: string;
  kind: ConnectFormFieldKind;
  target: "config" | "credential";
  label: string;
  description?: string;
  placeholder?: string;
  required?: boolean;
  default?: JsonPrimitive;
  options?: HostExtensionConnectFormSelectOption[];
  helpUrl?: string;
  visibleWhen?: ConnectFormVisibleWhen;
  envHint?: string;
}

export interface HostExtensionConnectForm {
  modelProtocolField?: string;
  fields: HostExtensionConnectFormField[];
}

export interface HostExtensionProviderContribution {
  id: string;
  displayName: string;
  icon: { type: "file"; path: string; monochrome?: boolean };
  featured?: boolean;
  capabilities: ProviderManifestCapability[];
  /** Maps each operation to its exact extension owner. */
  modelCapabilities?: Record<string, ProviderModelCapabilityBinding>;
  models: { catalog: boolean; manual: boolean };
  credentialSlots: ProviderCredentialSlotDeclaration[];
  configSchema?: ProviderConfigSchema;
  connectForm: HostExtensionConnectForm;
  builtinTools?: Record<string, ProviderBuiltinToolDeclaration>;
  authorization?: string;
  setupView?: string;
  catalogTtl?: string | number;
}

export type HostExtensionContributionPointMode = "list" | "declarative";

export interface HostExtensionContributionPointDefinition {
  id: string;
  mode: HostExtensionContributionPointMode;
  displayName: string;
  description?: string;
  icon?: HostExtensionDesktopTabIcon;
}

export type HostExtensionCustomContributionValue =
  | true
  | Record<string, unknown>
  | Array<Record<string, unknown>>;

export interface HostExtensionContributionPointRegistryDefinition {
  readonly id: string;
  readonly mode: HostExtensionContributionPointMode;
  readonly displayName: string;
  readonly description?: string;
  readonly icon?: HostExtensionDesktopTabIcon;
  readonly ownerExtensionId: string;
  readonly ownerExtensionName: string;
}

export interface HostExtensionContributionPointEntry<T = unknown> {
  readonly extensionId: string;
  readonly extensionName: string;
  readonly value: T;
}

export interface HostExtensionContributionPointsRegistry {
  list<T = unknown>(pointId: string): readonly HostExtensionContributionPointEntry<T>[];
  onDidChange<T = unknown>(
    pointId: string,
    listener: (entries: readonly HostExtensionContributionPointEntry<T>[]) => void,
  ): () => void;
  getDefinition(pointId: string): HostExtensionContributionPointRegistryDefinition | undefined;
  listDefinitions(): readonly HostExtensionContributionPointRegistryDefinition[];
  /** Reads only a top-level file icon declared by this contributor on the named point. */
  resolveIcon(
    pointId: string,
    extensionId: string,
    path: string,
  ): Promise<{ type: "image"; dataUrl: string; monochrome?: boolean } | undefined>;
}

export interface HostExtensionContributionSet {
  authorizations?: HostExtensionAuthorizationDefinition[];
  ui?: HostExtensionUiContributionSet;
  cli?: HostExtensionCliContributionSet;
  providers?: HostExtensionProviderContribution[];
  modelCapabilities?: ModelCapabilityDefinition[];
  /** Declared agent MCP contribution; files live at the package-root mcp.json. */
  mcp?: Array<{
    name: string;
    displayName: string;
    transport: "stdio" | "http" | "extension";
    requiresProviderInstance?: string;
  }>;
  /** Declared agent hooks contribution; files live at the package-root hooks.json. */
  hooks?: Array<{ event: string; displayName: string }>;
  /** Declared skills contribution; files live under package-root skills/<name>/SKILL.md. */
  skills?: Array<{ name: string; displayName: string; summary: string }>;
  /** Declared rules contribution; files live at the package-root AGENTS.md. */
  rules?: { displayName: string; summary: string };
  /** Custom dot-namespaced contributions keyed by contribution point ID (`<ns>.<point>`). */
  custom?: Record<string, HostExtensionCustomContributionValue>;
}

export interface HostExtensionDesktopCssDefinition {
  path: string;
  media?: string;
}

export interface HostExtensionDesktopSettingsPageDefinition {
  title?: string;
}

export const SUPPORTED_HOST_EXTENSION_DESKTOP_VIEW_CHROMES = [
  "default",
  "close-only",
  "none",
] as const;

export type HostExtensionDesktopViewChrome =
  (typeof SUPPORTED_HOST_EXTENSION_DESKTOP_VIEW_CHROMES)[number];

export interface HostExtensionDesktopViewDefinition {
  id: string;
  path: string;
  title?: string;
  width?: number;
  height?: number;
  chrome?: HostExtensionDesktopViewChrome;
}

export const SUPPORTED_HOST_EXTENSION_DESKTOP_TAB_SCOPES = [
  "window-shared",
  "workspace",
  "session",
] as const;

export type HostExtensionDesktopTabScope =
  (typeof SUPPORTED_HOST_EXTENSION_DESKTOP_TAB_SCOPES)[number];

export type HostExtensionDesktopTabIcon =
  | { type: "spirit"; name: string }
  | { type: "file"; path: string; monochrome?: boolean };

export type HostExtensionDesktopTabRuntimeIcon =
  | HostExtensionDesktopTabIcon
  | { type: "image"; dataUrl: string; monochrome?: boolean };

export type LinkHandlerOriginMatch = "exact" | "wildcard";

/** Match a URL against declared link-handler origins; exact origins take precedence over scheme wildcards. */
export function matchLinkHandlerOrigin(
  origins: readonly string[],
  url: URL,
): LinkHandlerOriginMatch | null {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }
  if (origins.includes(url.origin)) {
    return "exact";
  }
  if (origins.includes(`${url.protocol}//*`)) {
    return "wildcard";
  }
  return null;
}

export interface HostExtensionDesktopLinkHandlerDefinition {
  id: string;
  origins: string[];
  tab: string;
}

export interface HostExtensionDesktopPageDefinition {
  id: string;
  name: string;
  path: string;
  icon: HostExtensionDesktopTabIcon;
}

export interface HostExtensionDesktopTabDefinition extends HostExtensionDesktopPageDefinition {
  defaultScope?: HostExtensionDesktopTabScope;
  authorization?: string;
}

export const SUPPORTED_HOST_EXTENSION_SEARCH_TABS = ["actions", "files", "threads"] as const;

/** Built-in quick picker tabs that extensions can add results to. */
export type HostExtensionSearchTab = (typeof SUPPORTED_HOST_EXTENSION_SEARCH_TABS)[number];

export interface HostExtensionSearchItemDefinition {
  id: string;
  title: string;
  description?: string;
  icon?: HostExtensionDesktopTabIcon;
  submenu?: { placeholder?: string };
  /** Also shown in All before the user types. */
  suggested?: boolean;
  /** Text to match, in the UI language and in English. */
  searchText: string;
}

export interface HostExtensionSearchDefinition {
  id: string;
  name: string;
  description?: string;
  placeholder?: string;
  emptyMessage?: string;
  icon?: HostExtensionDesktopTabIcon;
  /** Adds results to a built-in tab. Without it, the contribution gets its own tab. */
  tab?: HostExtensionSearchTab;
  authorization?: string;
  /** Spirit matches these itself. Without them, the extension answers every query. */
  items?: HostExtensionSearchItemDefinition[];
}

export interface HostExtensionUiContributionSet {
  css?: HostExtensionDesktopCssDefinition[];
  settingsPage?: HostExtensionDesktopSettingsPageDefinition;
  pages?: HostExtensionDesktopPageDefinition[];
  views?: HostExtensionDesktopViewDefinition[];
  tabs?: HostExtensionDesktopTabDefinition[];
  linkHandlers?: HostExtensionDesktopLinkHandlerDefinition[];
  search?: HostExtensionSearchDefinition[];
}

export type HostExtensionDesktopContributionSet = HostExtensionUiContributionSet;

export const SUPPORTED_HOST_EXTENSION_CLI_UI_SLOTS = [
  "message.user",
  "message.assistant",
  "message.tool",
  "assistant.thinking",
  "input.frame",
  "bottom_form",
  "bottom_form.section",
  "slash_suggestions",
  "approval.panel",
  "questions.panel",
] as const;

export const SUPPORTED_HOST_EXTENSION_CLI_UI_VARIANTS = [
  "default",
  "accented",
  "muted",
  "warning",
  "success",
  "danger",
] as const;

export const SUPPORTED_HOST_EXTENSION_CLI_UI_TOKEN_ROLES = [
  "default",
  "primary",
  "secondary",
  "muted",
  "accent",
  "success",
  "warning",
  "danger",
] as const;

export type HostExtensionCliUiSlot = (typeof SUPPORTED_HOST_EXTENSION_CLI_UI_SLOTS)[number];

export type HostExtensionCliUiVariant = (typeof SUPPORTED_HOST_EXTENSION_CLI_UI_VARIANTS)[number];

export type HostExtensionCliUiTokenRole =
  (typeof SUPPORTED_HOST_EXTENSION_CLI_UI_TOKEN_ROLES)[number];

export interface HostExtensionCliUiHookTokens {
  foreground?: HostExtensionCliUiTokenRole;
  border?: HostExtensionCliUiTokenRole;
  accent?: HostExtensionCliUiTokenRole;
}

export interface HostExtensionCliUiHookDefinition {
  slot: HostExtensionCliUiSlot;
  variant?: HostExtensionCliUiVariant;
  tokens?: HostExtensionCliUiHookTokens;
  prefix?: string;
  suffix?: string;
}

export interface HostExtensionCliContributionSet {
  hooks?: HostExtensionCliUiHookDefinition[];
}

export interface HostExtensionSettingOption {
  value: string;
  label: string;
  description?: string;
}

export interface HostExtensionSettingDefinition {
  key: string;
  type: HostExtensionSettingType;
  title: string;
  description?: string;
  placeholder?: string;
  required?: boolean;
  defaultValue?: HostExtensionSettingDefaultValue;
  options?: HostExtensionSettingOption[];
}

export interface HostExtensionExportDeclaration {
  version: string;
}

export interface HostExtensionConsumeDeclaration {
  range: string;
  optional: boolean;
}

export interface HostExtensionAuthor {
  name: string;
  email?: string;
  url?: string;
}

/**
 * Runtime extension manifest, parsed from the installed `.spirit/extension.json`
 * dump (identity + display + declaration + owning source id). The package.json
 * inside an installed extension is pure npm; only its `main` is read here.
 */
export interface HostExtensionManifest {
  schemaVersion: number;
  /** Composite identity: `<sourceId>/<name>`. */
  id: string;
  /** Owning marketplace source id (`built-in`, `personal`, or a user source id). */
  sourceId: string;
  /** Spirit-owned extension name (kebab-case), unique within its source. */
  name: string;
  displayName: string;
  /** Icon path relative to the install directory. */
  icon?: string;
  version: string;
  description?: string;
  author?: HostExtensionAuthor;
  category?: string;
  keywords?: string[];
  homepage?: string;
  main?: string;
  supportedHosts: ExtensionHostKind[];
  activationEvents?: HostExtensionActivationEventName[];
  requestedCapabilities?: HostExtensionRequestedCapability[];
  contributionPoints?: HostExtensionContributionPointDefinition[];
  contributes?: HostExtensionContributionSet;
  settingsSchema?: HostExtensionSettingDefinition[];
  secretSlots?: string[];
  exports?: Record<string, HostExtensionExportDeclaration>;
  consumes?: Record<string, HostExtensionConsumeDeclaration>;
}

export interface HostMarketplaceCatalogItem extends HostInstalledExtension {
  /** False when the bundled template is listed but not copied into the host extensions directory. */
  installed: boolean;
}

export type HostExtensionInstallSource = "built-in" | "archive" | "marketplace";

export function installSourceForSourceId(sourceId: string): HostExtensionInstallSource {
  if (sourceId === "built-in") {
    return "built-in";
  }
  if (sourceId === "personal") {
    return "archive";
  }
  return "marketplace";
}

/** Composite extension identity: `<sourceId>/<name>`. */
export function composeExtensionId(sourceId: string, name: string): string {
  return `${sourceId}/${name}`;
}

export interface HostExtensionRegistryEntry {
  /** Composite identity: `<sourceId>/<name>`. */
  id: string;
  /** Install path relative to the extensions directory: `<sourceId>/<name>`. */
  relativePath: string;
  installedAtUnixMs: number;
  archiveFileName?: string;
  /** Deterministic SHA-256 content hash persisted for built-in unchanged skip gating. */
  contentHash?: string;
  /** Declared secret slot key names recorded at install time so corrupt uninstalls still purge secrets. */
  secretSlots?: string[];
}

export interface HostInstalledExtension {
  /** Composite identity: `<sourceId>/<name>`. */
  id: string;
  sourceId: string;
  /** Install path relative to the extensions directory: `<sourceId>/<name>`. */
  relativePath: string;
  manifest: HostExtensionManifest;
  directoryPath: string;
  /** Path of the installed `.spirit/extension.json` dump. */
  manifestPath: string;
  installedAtUnixMs: number;
  /** Enabled unless the toggle state file disables this id; disabled extensions contribute nothing. */
  enabled: boolean;
  /** Present when an installed extension's manifest/dump failed to load; such entries stay disabled. */
  loadError?: string;
  archiveFileName?: string;
  /** Deterministic SHA-256 content hash recorded when installed (e.g. built-in extensions). */
  contentHash?: string;
  installSource: HostExtensionInstallSource;
}

export interface ImportExtensionArchiveRequest {
  archiveBase64: string;
  fileName?: string;
}

export interface InstallPreparedExtensionDirectoryRequest {
  preparedDirectoryPath: string;
  fileName?: string;
  replaceExisting?: boolean;
  contentHash?: string;
}

export interface RunExtensionRequest<THostApi> {
  id: string;
  /** Cancels work started by this activation request, including pending dependencies. */
  signal?: AbortSignal;
  host: THostApi;
  logger?: Pick<Console, "error" | "log">;
}

export interface HostExtensionProductInfo {
  readonly name: string;
}

export interface HostExtensionRuntimeInfo {
  id: string;
  name: string;
  version: string;
  directoryPath: string;
  manifestPath: string;
  main: string;
}

export interface HostExtensionSettingsAccessor {
  get(key: string): Promise<ExtensionSettingValue | undefined>;
  getAll(): Promise<HostExtensionSettingsValues>;
  set(key: string, value: ExtensionSettingValue): Promise<void>;
  setAll(values: HostExtensionSettingsValues): Promise<HostExtensionSettingsValues>;
}

export interface HostExtensionSecretsAccessor {
  get(key: string): Promise<string | undefined>;
  has(key: string): Promise<boolean>;
  set(key: string, value: string): Promise<void>;
  update(
    key: string,
    updater: (current: string | undefined) => string | undefined | Promise<string | undefined>,
  ): Promise<string | undefined>;
  delete(key: string): Promise<void>;
}

export type HostExtensionApiConsumer = SpiritExtensionApiConsumer;
export type HostExtensionApisAccessor = SpiritExtensionApis;

export interface HostExtensionActivationContext<THostApi> {
  signal: AbortSignal;
  extension: HostExtensionRuntimeInfo;
  product: HostExtensionProductInfo;
  readonly locale: string;
  host: THostApi;
  contributionPoints: HostExtensionContributionPointsRegistry;
  apis: HostExtensionApisAccessor;
  log(message: string): void;
  settings: HostExtensionSettingsAccessor;
  secrets: HostExtensionSecretsAccessor;
  activationEvent?: HostExtensionEvent;
}

export interface HostExtensionSystemPromptContribution {
  extensionId: string;
  extensionName: string;
  content: string;
}

export interface CollectExtensionSystemPromptContributionsRequest<THostApi> {
  host: THostApi;
  logger?: Pick<Console, "error" | "log">;
}

export interface HostExtensionPageContext {
  workspaceRoot: string;
  sessionKey: string;
  branch: string;
}

export interface HostExtensionPageRequestContext<THostApi> {
  signal: AbortSignal;
  extension: HostExtensionRuntimeInfo;
  product: HostExtensionProductInfo;
  readonly locale: string;
  host: THostApi;
  contributionPoints: HostExtensionContributionPointsRegistry;
  apis: HostExtensionApisAccessor;
  contributionId: string;
  instanceId: string;
  method: string;
  params?: unknown;
  context: HostExtensionPageContext;
  settings: HostExtensionSettingsAccessor;
  secrets: HostExtensionSecretsAccessor;
  log(message: string): void;
}

export interface InvokeExtensionPageRequest<THostApi> {
  kind: "page" | "tab" | "view";
  signal?: AbortSignal;
  context: HostExtensionPageContext;
  extensionId: string;
  contributionId: string;
  instanceId: string;
  method: string;
  params?: unknown;
  host: THostApi;
  logger?: Pick<Console, "error" | "log">;
}

export interface HostExtensionSearchContext<
  THostApi,
> extends HostExtensionActivationContext<THostApi> {
  path: readonly string[];
  workspaceRoot: string;
}

export interface HostExtensionSearchQueryContext<
  THostApi,
> extends HostExtensionSearchContext<THostApi> {
  query: string;
  scope: "all" | "tab";
  cursor?: string;
}

export interface HostExtensionSearchRunContext<
  THostApi,
> extends HostExtensionSearchContext<THostApi> {
  id: string;
}

export interface HostExtensionSearchProvider<THostApi> {
  query?(context: HostExtensionSearchQueryContext<THostApi>): Promise<unknown> | unknown;
  run(context: HostExtensionSearchRunContext<THostApi>): Promise<void> | void;
}

interface ExtensionSearchRequest<THostApi> {
  extensionId: string;
  contributionId: string;
  path: readonly string[];
  workspaceRoot: string;
  host: THostApi;
  logger?: Pick<Console, "error" | "log">;
}

export interface QueryExtensionSearchRequest<THostApi> extends ExtensionSearchRequest<THostApi> {
  signal: AbortSignal;
  query: string;
  scope: "all" | "tab";
  cursor?: string;
}

export interface RunExtensionSearchItemRequest<THostApi> extends ExtensionSearchRequest<THostApi> {
  id: string;
}

export interface HostExtensionWebViewEvent {
  extensionId: string;
  contributionId: string;
  instanceId: string;
  state: {
    viewId: string;
    url: string;
    title: string;
    isLoading: boolean;
    canGoBack: boolean;
    canGoForward: boolean;
    error?: string;
  };
}

export interface DispatchExtensionWebViewEventRequest<THostApi> {
  event: HostExtensionWebViewEvent;
  host: THostApi;
  logger?: Pick<Console, "error" | "log">;
}

export interface HostExtensionActionExecutionContext<THostApi> {
  signal: AbortSignal;
  extension: HostExtensionRuntimeInfo;
  product: HostExtensionProductInfo;
  readonly locale: string;
  host: THostApi;
  contributionPoints: HostExtensionContributionPointsRegistry;
  apis: HostExtensionApisAccessor;
  actionId: string;
  params?: unknown;
  log(message: string): void;
  settings: HostExtensionSettingsAccessor;
  secrets: HostExtensionSecretsAccessor;
}

export type HostExtensionActionHandler<THostApi> = (
  context: HostExtensionActionExecutionContext<THostApi>,
) => Promise<unknown> | unknown;

export interface InvokeExtensionActionRequest<THostApi> {
  extensionId: string;
  actionId: string;
  params?: unknown;
  host: THostApi;
  logger?: Pick<Console, "error" | "log">;
}

export interface HostExtensionOpenLinkContext<
  THostApi,
> extends HostExtensionActionExecutionContext<THostApi> {
  url: string;
  sourceTabId?: string;
}

export interface HostExtensionProviderInstanceSummary {
  instanceId: string;
  provider: string;
  label?: string;
  config: JsonObject;
}

/**
 * Scoped provider instance accessor passed to an extension's hosted MCP server factories.
 * Structurally compatible with both provider-host's `ExtensionProviderInstancesAccessor` and
 * read-only `ProviderInstancesAccessor` contracts in provider extensions.
 */
export interface HostExtensionProviderInstancesAccessor {
  listInstances(providerId?: string): Promise<HostExtensionProviderInstanceSummary[]>;
  getInstanceConfig(instanceId: string): Promise<JsonObject | undefined>;
  getCredential(instanceId: string, slot: string): Promise<string | undefined>;
  updateCredential?(
    instanceId: string,
    slot: string,
    updater: (current: string | undefined) => string | undefined | Promise<string | undefined>,
  ): Promise<string | undefined>;
}

export interface HostActivatedExtension {
  onPageRequest?<THostApi>(
    request: HostExtensionPageRequestContext<THostApi>,
  ): Promise<unknown> | unknown;
  onViewRequest?<THostApi>(
    request: HostExtensionPageRequestContext<THostApi>,
  ): Promise<unknown> | unknown;
  onOpenLink?<THostApi>(
    request: HostExtensionOpenLinkContext<THostApi>,
  ): Promise<boolean> | boolean;
  actions?: Record<string, HostExtensionActionHandler<unknown>>;
  /** Keyed by `contributes.ui.search[].id`. */
  search?: Record<string, HostExtensionSearchProvider<unknown>>;
  onWebViewEvent?(event: HostExtensionWebViewEvent): Promise<void> | void;
  onTabRequest?<THostApi>(
    request: HostExtensionPageRequestContext<THostApi>,
  ): Promise<unknown> | unknown;
  systemPrompt?: string;
  getSystemPrompt?(): Promise<string | undefined> | string | undefined;
  onEvent?(event: HostExtensionEvent): Promise<void> | void;
  /** Factories for `contributes.mcp` entries with `transport: "extension"`. */
  mcpServers?: Record<string, HostExtensionMcpServerFactory>;
  /** Provider implementations keyed by `contributes.providers[].id`. */
  providers?: Record<string, ProviderImplementation>;
  /** Versioned runtime APIs exposed to dependent extensions keyed by `manifest.exports` API ID. */
  exports?: Record<string, unknown>;
  dispose?(): Promise<void> | void;
}

/** An extension-hosted MCP server; shaped like an MCP SDK `McpServer`. */
export interface HostExtensionMcpServer {
  connect(transport: unknown): Promise<void>;
  close(): Promise<void>;
}

/** Called once per MCP client connection with an unbound host API, product info, live locale, lifecycle signal, and optional provider instances accessor. */
export type HostExtensionMcpServerFactory = (context: {
  host: unknown;
  product: HostExtensionProductInfo;
  readonly locale: string;
  signal: AbortSignal;
  providerInstances?: HostExtensionProviderInstancesAccessor;
}) => HostExtensionMcpServer;

export interface CreateExtensionMcpServerRequest<THostApi> {
  extensionId: string;
  server: string;
  host: THostApi;
  providerInstances?: HostExtensionProviderInstancesAccessor;
  logger?: Pick<Console, "error" | "log">;
}

export interface ActivateExtensionProviderRequest<THostApi = unknown> {
  extensionId: string;
  providerId: string;
  host?: THostApi;
  logger?: Pick<Console, "error" | "log">;
}

export interface ActivatedExtensionProvider {
  extension: HostInstalledExtension;
  implementation: ProviderImplementation;
  lifecycleSignal: AbortSignal;
}

/** An `extension`-transport MCP server declared by an enabled extension. */
export interface HostExtensionMcpServerTarget {
  extensionId: string;
  server: string;
}

export interface CollectHostedMcpServerTargetsOptions {
  /**
   * Optional predicate checked for `contributes.mcp[]` entries that declare
   * `requiresProviderInstance`; when omitted or returning false, those MCP
   * servers are not exposed.
   */
  isProviderInstanceConfigured?: (extensionId: string, providerId: string) => boolean;
}

/** Extension-hosted MCP servers of enabled extensions, gated on provider-instance requirements. */
export function collectHostedMcpServerTargets(
  extensions: readonly Pick<HostInstalledExtension, "id" | "enabled" | "manifest">[],
  options?: CollectHostedMcpServerTargetsOptions,
): HostExtensionMcpServerTarget[] {
  return extensions
    .filter((extension) => extension.enabled)
    .flatMap((extension) =>
      (extension.manifest.contributes?.mcp ?? [])
        .filter((entry) => {
          if (entry.transport !== "extension") {
            return false;
          }
          if (entry.requiresProviderInstance) {
            return (
              options?.isProviderInstanceConfigured?.(
                extension.id,
                entry.requiresProviderInstance,
              ) === true
            );
          }
          return true;
        })
        .map((entry) => ({ extensionId: extension.id, server: entry.name })),
    );
}

export interface UpdateExtensionSettingsRequest {
  id: string;
  values: HostExtensionSettingsValues;
}

export interface DispatchExtensionEventRequest<THostApi> {
  event: HostExtensionEvent;
  host: THostApi;
  logger?: Pick<Console, "error" | "log">;
  targetExtensionIds?: readonly string[];
}

export interface HostExtensionManager {
  readonly contributionPoints: HostExtensionContributionPointsRegistry;
  /** Cancels provider activation started while reconnecting watched APIs. */
  refreshContributionPoints(signal?: AbortSignal): Promise<void>;
  /** Resolve a compatible plain export for a host command. Scoped APIs require an extension consumer. */
  resolveApi<T>(apiId: string, range: string, host: unknown): Promise<T | undefined>;
  getPaths(): ExtensionPaths;
  list(options?: { locale?: string }): Promise<readonly HostInstalledExtension[]>;
  get(id: string, options?: { locale?: string }): Promise<HostInstalledExtension | undefined>;
  importArchive(request: ImportExtensionArchiveRequest): Promise<HostInstalledExtension>;
  installPreparedDirectory(
    request: InstallPreparedExtensionDirectoryRequest,
  ): Promise<HostInstalledExtension>;
  remove(id: string): Promise<void>;
  setEnabled(id: string, enabled: boolean): Promise<void>;
  run<THostApi>(request: RunExtensionRequest<THostApi>): Promise<void>;
  invokePageRequest<THostApi>(request: InvokeExtensionPageRequest<THostApi>): Promise<unknown>;
  querySearch<THostApi>(
    request: QueryExtensionSearchRequest<THostApi>,
  ): Promise<SpiritSearchResult>;
  runSearchItem<THostApi>(request: RunExtensionSearchItemRequest<THostApi>): Promise<void>;
  /** Activates the extension and creates one instance of an extension-hosted MCP server. */
  createMcpServer<THostApi>(
    request: CreateExtensionMcpServerRequest<THostApi>,
  ): Promise<HostExtensionMcpServer>;
  /** Activates the extension and returns one declared provider implementation. */
  activateProvider<THostApi = unknown>(
    request: ActivateExtensionProviderRequest<THostApi>,
  ): Promise<ActivatedExtensionProvider>;
  openLink<THostApi>(
    request: InvokeExtensionActionRequest<THostApi> & { url: string; sourceTabId?: string },
  ): Promise<boolean>;
  invokeAction<THostApi>(request: InvokeExtensionActionRequest<THostApi>): Promise<unknown>;
  getAuthorizationConfigurations(id: string): Promise<Record<string, boolean>>;
  getSettingsValues(id: string): Promise<HostExtensionSettingsValues>;
  setSettingsValues(request: UpdateExtensionSettingsRequest): Promise<HostExtensionSettingsValues>;
  collectSystemPromptContributions<THostApi>(
    request: CollectExtensionSystemPromptContributionsRequest<THostApi>,
  ): Promise<HostExtensionSystemPromptContribution[]>;
  dispatchEvent<THostApi>(request: DispatchExtensionEventRequest<THostApi>): Promise<void>;
  dispatchWebViewEvent<THostApi>(
    request: DispatchExtensionWebViewEventRequest<THostApi>,
  ): Promise<void>;
  deactivate(id: string): Promise<void>;
  deactivateAll(): Promise<void>;
  /** Deactivates all active extensions and disposes the underlying state store (closing secret watchers). */
  dispose(): Promise<void>;
}
