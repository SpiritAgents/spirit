import { existsSync, readFileSync } from "node:fs";
import { AsyncLocalStorage } from "node:async_hooks";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_TRANSLUCENCY,
  parseTranslucencyPreference,
  type TranslucencyPreference,
} from "../lib/translucency.js";
import { deleteKeyringPassword, getKeyringPassword, setKeyringPassword } from "./keyring-secret.js";
import { configureLlmClientVersion } from "@spiritagent/agent-core";
import {
  DEFAULT_CODE_MODE,
  normalizeCodeModeSetting,
  type CodeModeSetting,
} from "@spiritagent/agent-core/code-mode-config";
import { hasStoredChatGptOAuthCredentials } from "@spiritagent/config/chatgpt-oauth";
import { createConfigStore } from "@spiritagent/config";
import {
  normalizeRemoteControlConfig,
  type RemoteControlConfig,
  type RemoteControlDeviceRecord,
} from "@spiritagent/remote-control";
import { normalizeModelReasoningEffort } from "@spiritagent/agent-core/reasoning-effort";
import {
  assertSpiritConfigSchemaVersion,
  emptyModelRef,
  findModelByRef,
  findProviderEntry,
  GOOGLE_VERTEX_SDK_PACKAGE_NAME,
  listAllModelRefs,
  parseModelRef,
  SPIRIT_CONFIG_SCHEMA_VERSION,
  validateSpiritConfig,
  type ModelRef,
  type PermissionConfig,
  type ProviderEntry,
  resolveModelByRef,
} from "@spiritagent/config";
import {
  createKeyringExtensionStateStore,
  type ExtensionManagementContext,
  type ExtensionStateStore,
} from "@spiritagent/extensions/storage";
import {
  providerInternalSlotAccount,
  resolveProviderApiKey,
} from "@spiritagent/config/credentials";
import {
  loadHostInstructionMetadata,
  type HostInstructionMetadataSummary,
  type HostRuleDiscoveryResult,
  type HostSkillDiscoveryResult,
} from "@spiritagent/instructions";
import { resolveDefaultSpiritDataDir, resolveSpiritDataDir } from "@spiritagent/config/data-paths";

import { resolveDesktopAgentMode, type DesktopAgentMode } from "@spiritagent/ui/composer";

import type {
  DesktopModelCapability,
  DesktopModelReasoningEffort,
  ModelProfileSnapshot,
} from "../types.js";
import {
  buildModelSecretKeyPresence,
  hasBedrockRuntimeCredentials,
  hasGoogleVertexRuntimeCredentials,
  type BedrockProviderCredentials,
  type GoogleVertexProviderCredentials,
  type ModelKeyPresenceProfile,
} from "./provider-api-key.js";

export { SpiritConfigSchemaError as ConfigSchemaError } from "@spiritagent/config";
export {
  buildModelSecretKeyPresence,
  hasBedrockRuntimeCredentials,
  hasGoogleVertexRuntimeCredentials,
} from "./provider-api-key.js";

export const DEFAULT_API_BASE = "https://api.openai.com/v1";
export const DEFAULT_DESKTOP_WEB_HOST = "127.0.0.1";
export const DEFAULT_DESKTOP_WEB_PORT = 7788;
const CONFIG_FILE_NAME = "config.json";
const MAX_RECENT_WORKSPACES = 20;
const MODEL_CAPABILITIES = [
  "languageModel",
  "image",
  "audio",
  "video",
  "imageGeneration",
  "videoGeneration",
] as const;
const DEFAULT_CUSTOM_MODEL_CAPABILITIES: DesktopModelCapability[] = ["languageModel", "image"];

export type DesktopWorkspaceBinding = "project" | "none";

export interface DesktopDreamConfigFile {
  enabled: boolean;
  collectorModel?: ModelRef;
  debugMode: boolean;
}

export interface DesktopLspConfigFile {
  enabled: boolean;
}

export interface DesktopCodeCompletionConfigFile {
  enabled: boolean;
}

export interface DesktopAttributionToggleConfigFile {
  enabled: boolean;
}

export interface DesktopAttributionConfigFile {
  commit: DesktopAttributionToggleConfigFile;
  pr: DesktopAttributionToggleConfigFile;
}

export interface DesktopWebToolToggleConfigFile {
  enabled: boolean;
}

export interface DesktopAgentsConfigFile {
  lsp: DesktopLspConfigFile;
  codeCompletion: DesktopCodeCompletionConfigFile;
  attribution: DesktopAttributionConfigFile;
  /** Opt-out switch for provider-declared tools (`agents.providerTools.enabled` in config.json). */
  providerTools: DesktopWebToolToggleConfigFile;
  webFetch: DesktopWebToolToggleConfigFile;
  codeMode: CodeModeSetting;
}

export interface DesktopConfigFile {
  schemaVersion: typeof SPIRIT_CONFIG_SCHEMA_VERSION;
  providers: ProviderEntry[];
  activeModel: ModelRef;
  imageGenerationModel?: ModelRef;
  videoGenerationModel?: ModelRef;
  secondaryLanguageModel?: ModelRef;
  recentWorkspaces?: string[];
  /** When `none`, cwd is the user home directory and workspace-scoped instructions/MCP are skipped. */
  workspaceBinding?: DesktopWorkspaceBinding;
  /** Last project workspace root before switching to `none`; used when re-selecting a workspace. */
  lastProjectWorkspaceRoot?: string;
  uiLocale?: string;
  translucency?: TranslucencyPreference;
  systemNotifications?: boolean;
  /** Whether to show the menu bar / tray status icon; defaults to true. */
  trayIcon?: boolean;
  /** Whether first-run onboarding (OOBE) has completed; treated as incomplete by default. */
  onboardingCompleted?: boolean;
  agentMode?: DesktopAgentMode;
  /** @deprecated use agentMode. */
  planMode?: boolean;
  webHost: DesktopWebHostConfigFile;
  dreams: DesktopDreamConfigFile;
  agents: DesktopAgentsConfigFile;
  /** Three-state permission allowlist; written by permissions `savePermissionRule`. Desktop round-trips this so saves do not drop it. */
  permission?: PermissionConfig;
  /** CLI TUI layout; omitted means inline. Desktop round-trips this so saves do not drop it. */
  tui?: "inline" | "fullscreen";
}

export function normalizeWorkspaceBinding(value: unknown): DesktopWorkspaceBinding {
  return value === "none" ? "none" : "project";
}

export function resolveDesktopHomeDirectory(): string {
  return path.resolve(homedir());
}

export type DesktopWebHostConfigFile = RemoteControlConfig;
export type DesktopWebHostDeviceRecord = RemoteControlDeviceRecord;

/** Matches the keyring naming in `apps/cli/src/model_registry.rs` and config. */
const KEYRING_SERVICE = "Spirit";

export type RuleDiscoveryResult = HostRuleDiscoveryResult;
export type SkillDiscoveryResult = HostSkillDiscoveryResult;
export type HostMetadataSummary = HostInstructionMetadataSummary;

let spiritDataDirOverride: string | undefined;
const spiritDataDirScope = new AsyncLocalStorage<string>();

export function setSpiritDataDirOverride(dir: string | undefined): void {
  spiritDataDirOverride = dir;
}

/** Runs related host operations against one daemon's data root without process-global mutation. */
export function runWithSpiritDataDir<T>(dataDir: string, work: () => T): T {
  return spiritDataDirScope.run(path.resolve(dataDir), work);
}

export { resolveDefaultSpiritDataDir };
export const resolveConfiguredSpiritDataDir = resolveSpiritDataDir;

export function spiritDataDir(): string {
  const scoped = spiritDataDirScope.getStore();
  if (scoped) {
    return scoped;
  }
  if (spiritDataDirOverride) {
    return spiritDataDirOverride;
  }

  return resolveConfiguredSpiritDataDir();
}

export function configFilePath(): string {
  return path.join(spiritDataDir(), CONFIG_FILE_NAME);
}

/** Internal keyring slot read: `provider::{id}` for `apiKey`, `provider::{id}::{slot}` otherwise. */
function readProviderSlotFromKeyring(providerId: string, slot: string): string | undefined {
  const value = getKeyringPassword(KEYRING_SERVICE, providerInternalSlotAccount(providerId, slot));
  const trimmed = value?.trim();
  return trimmed || undefined;
}

export function readProviderAccessKeyIdFromKeyring(providerId: string): string | undefined {
  return readProviderSlotFromKeyring(providerId, "accessKeyId");
}

export function readProviderSecretAccessKeyFromKeyring(providerId: string): string | undefined {
  return readProviderSlotFromKeyring(providerId, "secretAccessKey");
}

export function readProviderVertexClientEmailFromKeyring(providerId: string): string | undefined {
  return readProviderSlotFromKeyring(providerId, "clientEmail");
}

export function readProviderVertexPrivateKeyFromKeyring(providerId: string): string | undefined {
  return readProviderSlotFromKeyring(providerId, "privateKey");
}

export function readBedrockProviderCredentialsFromKeyring(
  providerId: string,
): BedrockProviderCredentials {
  return {
    apiKey: readProviderKeyFromKeyring(providerId),
    accessKeyId: readProviderAccessKeyIdFromKeyring(providerId),
    secretAccessKey: readProviderSecretAccessKeyFromKeyring(providerId),
  };
}

function writeProviderSlotToKeyring(providerId: string, slot: string, secret?: string): void {
  const account = providerInternalSlotAccount(providerId, slot);
  const trimmed = secret?.trim();
  if (trimmed) {
    setKeyringPassword(KEYRING_SERVICE, account, trimmed);
  } else {
    deleteKeyringPassword(KEYRING_SERVICE, account);
  }
}

export async function saveBedrockProviderCredentialsForProvider(
  providerId: string,
  credentials: BedrockProviderCredentials,
): Promise<void> {
  writeProviderSlotToKeyring(providerId, "apiKey", credentials.apiKey);
  writeProviderSlotToKeyring(providerId, "accessKeyId", credentials.accessKeyId);
  writeProviderSlotToKeyring(providerId, "secretAccessKey", credentials.secretAccessKey);
}

export async function removeBedrockProviderCredentials(providerId: string): Promise<void> {
  writeProviderSlotToKeyring(providerId, "apiKey", undefined);
  writeProviderSlotToKeyring(providerId, "accessKeyId", undefined);
  writeProviderSlotToKeyring(providerId, "secretAccessKey", undefined);
}

export function readGoogleVertexProviderCredentialsFromKeyring(
  providerId: string,
): GoogleVertexProviderCredentials {
  return {
    apiKey: readProviderKeyFromKeyring(providerId),
    clientEmail: readProviderVertexClientEmailFromKeyring(providerId),
    privateKey: readProviderVertexPrivateKeyFromKeyring(providerId),
  };
}

export async function saveGoogleVertexProviderCredentialsForProvider(
  providerId: string,
  credentials: GoogleVertexProviderCredentials,
): Promise<void> {
  writeProviderSlotToKeyring(providerId, "apiKey", credentials.apiKey);
  writeProviderSlotToKeyring(providerId, "clientEmail", credentials.clientEmail);
  writeProviderSlotToKeyring(providerId, "privateKey", credentials.privateKey);
}

export async function removeGoogleVertexProviderCredentials(providerId: string): Promise<void> {
  writeProviderSlotToKeyring(providerId, "apiKey", undefined);
  writeProviderSlotToKeyring(providerId, "clientEmail", undefined);
  writeProviderSlotToKeyring(providerId, "privateKey", undefined);
}

export function readProviderKeyFromKeyring(providerId: string): string | undefined {
  return readProviderSlotFromKeyring(providerId, "apiKey");
}

export function discoverWorkspaceRoot(start = process.cwd()): string {
  if (process.env.SPIRIT_WORKSPACE_ROOT?.trim()) {
    return path.resolve(process.env.SPIRIT_WORKSPACE_ROOT.trim());
  }

  let current = path.resolve(start);
  for (let depth = 0; depth < 8; depth += 1) {
    if (
      existsSync(path.join(current, "apps", "cli")) &&
      existsSync(path.join(current, "packages", "agent-core"))
    ) {
      return current;
    }

    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }

  return path.resolve(start);
}

export async function loadConfig(): Promise<DesktopConfigFile> {
  const filePath = configFilePath();
  if (!existsSync(filePath)) {
    const initial = defaultConfig();
    await saveConfig(initial);
    return initial;
  }

  const raw = JSON.parse(await readFile(filePath, "utf8")) as Record<string, unknown>;
  assertSpiritConfigSchemaVersion(raw);
  // Fail fast on invalid provider/model fields: a soft load would read the file as "no config"
  // and a later save (e.g. a permission write) would silently overwrite it with a fresh one.
  validateSpiritConfig(raw);
  return normalizeConfig(raw as Partial<DesktopConfigFile>);
}

export async function saveConfig(config: DesktopConfigFile): Promise<void> {
  await createConfigStore({ dataDir: spiritDataDir() }).write(
    { ...config },
    {
      preserveSections: ["webHost"],
    },
  );
}

/**
 * API key resolution for a config model: the `SPIRIT_API_KEY` process override first (CLI
 * parity), then the provider entry's declared channels and the internal keyring
 * (`provider::{id}`), resolved by config.
 */
export async function resolveApiKeyForModel(providerId: string): Promise<string | undefined> {
  const envKey = process.env.SPIRIT_API_KEY?.trim();
  if (envKey) {
    return envKey;
  }
  return readProviderKeyFromKeyring(providerId);
}

export async function hasApiKeyForModel(providerId: string): Promise<boolean> {
  return Boolean(await resolveApiKeyForModel(providerId));
}

export async function resolveApiKeyForConfigModel(
  config: Pick<DesktopConfigFile, "providers">,
  ref: ModelRef,
): Promise<string | undefined> {
  const envKey = process.env.SPIRIT_API_KEY?.trim();
  if (envKey) {
    return envKey;
  }
  const provider = findProviderEntry(config.providers, ref.providerId);
  if (!provider) {
    return undefined;
  }
  return resolveProviderApiKey({
    id: provider.id,
    ...(provider.apiKey !== undefined ? { apiKey: provider.apiKey } : {}),
    ...(provider.apiKeyEnv !== undefined ? { apiKeyEnv: provider.apiKeyEnv } : {}),
    ...(provider.apiKeyKeyring !== undefined ? { apiKeyKeyring: provider.apiKeyKeyring } : {}),
    ...(provider.credentials !== undefined ? { credentials: provider.credentials } : {}),
  });
}

/** Keychain-internal credential slot read for presence display (excludes declared env/keyring channels). */
function hasProviderSecretInKeyring(provider: ProviderEntry): boolean {
  if (provider.options?.auth === "chatgpt-oauth") {
    return hasStoredChatGptOAuthCredentials(provider.id);
  }
  if (readProviderKeyFromKeyring(provider.id)) {
    return true;
  }
  if (provider.transportKind === "bedrock") {
    return hasBedrockRuntimeCredentials(readBedrockProviderCredentialsFromKeyring(provider.id));
  }
  if (provider.sdk === GOOGLE_VERTEX_SDK_PACKAGE_NAME) {
    const credentials = readGoogleVertexProviderCredentialsFromKeyring(provider.id);
    return hasGoogleVertexRuntimeCredentials({
      apiKey: credentials.apiKey,
      clientEmail: credentials.clientEmail,
      privateKey: credentials.privateKey,
      vertexProject: provider.options?.project,
      vertexLocation: provider.options?.location,
    });
  }
  return false;
}

function toModelKeyPresenceProfile(model: ModelProfileSnapshot): ModelKeyPresenceProfile {
  const providerId = model.providerId.trim() || model.ref.providerId.trim();
  if (!providerId) {
    throw new Error(`model profile "${model.name}" is missing providerId`);
  }
  return { providerId, name: model.name };
}

/** Whether each model's provider entry has credentials in the keychain (excluding env vars and declared external channels). */
export async function modelSecretKeyPresence(
  input: Pick<DesktopConfigFile, "providers"> | ModelKeyPresenceProfile[] | ModelProfileSnapshot[],
): Promise<Record<string, boolean>> {
  const profiles = Array.isArray(input)
    ? input.map((profile) => ("apiBase" in profile ? toModelKeyPresenceProfile(profile) : profile))
    : input.providers.flatMap((provider) =>
        provider.models.map((model) => ({ providerId: provider.id, name: model.name })),
      );
  const providerById = new Map(
    Array.isArray(input) ? [] : input.providers.map((provider) => [provider.id, provider] as const),
  );
  return buildModelSecretKeyPresence(profiles, (providerId) => {
    const provider = providerById.get(providerId);
    if (provider) {
      return hasProviderSecretInKeyring(provider);
    }
    return readProviderKeyFromKeyring(providerId) !== undefined;
  });
}

export async function saveApiKeyForProvider(providerId: string, apiKey: string): Promise<void> {
  setKeyringPassword(
    KEYRING_SERVICE,
    providerInternalSlotAccount(providerId, "apiKey"),
    apiKey.trim(),
  );
}

/** Deletes the provider entry's internal API key (`provider::{id}`) from the keychain. */
export async function removeProviderApiKey(providerId: string): Promise<void> {
  deleteKeyringPassword(KEYRING_SERVICE, providerInternalSlotAccount(providerId, "apiKey"));
}

export function createDesktopExtensionStateStore(
  context: ExtensionManagementContext = {
    spiritDataDir: spiritDataDir(),
    hostKind: "desktop",
  },
  onSecretsChanged?: (extensionId: string) => void,
): ExtensionStateStore {
  return createKeyringExtensionStateStore(context, onSecretsChanged);
}

export async function loadHostMetadata(
  workspaceRoot: string,
  agentMode: DesktopAgentMode = "agent",
  options?: { activePlanPath?: string; workspaceBinding?: DesktopWorkspaceBinding },
): Promise<HostMetadataSummary> {
  const workspaceBinding = options?.workspaceBinding ?? "project";
  return loadHostInstructionMetadata(
    {
      workspaceRoot,
      spiritDataDir: spiritDataDir(),
      includeWorkspaceScope: workspaceBinding === "project",
    },
    {
      agentMode,
      activePlanPath: options?.activePlanPath,
    },
  );
}

function defaultConfig(): DesktopConfigFile {
  return {
    schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
    providers: [],
    activeModel: emptyModelRef(),
    recentWorkspaces: [],
    translucency: DEFAULT_TRANSLUCENCY,
    systemNotifications: true,
    trayIcon: true,
    onboardingCompleted: false,
    agentMode: "agent",
    webHost: defaultWebHostConfig(),
    dreams: defaultDreamConfig(),
    agents: defaultAgentsConfig(),
  };
}

export function defaultWebHostConfig(): DesktopWebHostConfigFile {
  return normalizeRemoteControlConfig(undefined);
}

export function defaultDreamConfig(): DesktopDreamConfigFile {
  return {
    enabled: false,
    debugMode: false,
  };
}

export function defaultAgentsConfig(): DesktopAgentsConfigFile {
  return {
    lsp: {
      enabled: true,
    },
    codeCompletion: {
      enabled: true,
    },
    attribution: {
      commit: {
        enabled: true,
      },
      pr: {
        enabled: true,
      },
    },
    providerTools: {
      enabled: true,
    },
    webFetch: {
      enabled: true,
    },
    codeMode: DEFAULT_CODE_MODE,
  };
}

function resolveDesktopPackageJsonPath(): string {
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(moduleDir, "../../../package.json"),
    path.join(moduleDir, "../../package.json"),
  ];
  const packageJsonPath = candidates.find((candidate) => existsSync(candidate));
  if (!packageJsonPath) {
    throw new Error(`Desktop package.json not found (searched upward from ${moduleDir})`);
  }
  return packageJsonPath;
}

let cachedDesktopAppVersion: string | undefined;

export function resolveDesktopAppVersion(): string {
  cachedDesktopAppVersion ??= (
    JSON.parse(readFileSync(resolveDesktopPackageJsonPath(), "utf8")) as { version: string }
  ).version;
  return cachedDesktopAppVersion;
}

export function applyLlmClientVersionFromApp(): void {
  configureLlmClientVersion(resolveDesktopAppVersion());
}

export function normalizeAgentsConfig(raw: unknown): DesktopAgentsConfigFile {
  const record =
    typeof raw === "object" && raw !== null ? (raw as Partial<DesktopAgentsConfigFile>) : {};
  const lspRaw =
    typeof record.lsp === "object" && record.lsp !== null
      ? (record.lsp as Partial<DesktopLspConfigFile>)
      : {};
  const codeCompletionRaw =
    typeof record.codeCompletion === "object" && record.codeCompletion !== null
      ? (record.codeCompletion as Partial<DesktopCodeCompletionConfigFile>)
      : {};
  const attributionRaw =
    typeof record.attribution === "object" && record.attribution !== null
      ? (record.attribution as Partial<DesktopAttributionConfigFile>)
      : {};
  const commitRaw =
    typeof attributionRaw.commit === "object" && attributionRaw.commit !== null
      ? (attributionRaw.commit as Partial<DesktopAttributionToggleConfigFile>)
      : {};
  const prRaw =
    typeof attributionRaw.pr === "object" && attributionRaw.pr !== null
      ? (attributionRaw.pr as Partial<DesktopAttributionToggleConfigFile>)
      : {};
  const providerToolsRaw =
    typeof record.providerTools === "object" && record.providerTools !== null
      ? (record.providerTools as Partial<DesktopWebToolToggleConfigFile>)
      : {};
  const webFetchRaw =
    typeof record.webFetch === "object" && record.webFetch !== null
      ? (record.webFetch as Partial<DesktopWebToolToggleConfigFile>)
      : {};
  return {
    lsp: {
      enabled: lspRaw.enabled !== false,
    },
    codeCompletion: {
      enabled: codeCompletionRaw.enabled !== false,
    },
    // Desktop: default / OOBE enables it (opt-out); on the CLI side a missing field is treated as OFF
    attribution: {
      commit: {
        enabled: commitRaw.enabled !== false,
      },
      pr: {
        enabled: prRaw.enabled !== false,
      },
    },
    // Opt-out everywhere: provider tools ship in the default tool surface; only explicit false hides them.
    providerTools: {
      enabled: providerToolsRaw.enabled !== false,
    },
    webFetch: {
      enabled: webFetchRaw.enabled !== false,
    },
    codeMode: normalizeCodeModeSetting(record.codeMode),
  };
}

function normalizeConfig(raw: Partial<DesktopConfigFile>): DesktopConfigFile {
  // loadConfig validates the provider section fail-fast before this runs, so entries are
  // already schema-clean; normalization here only covers desktop-owned fields and ref slots.
  const providers = Array.isArray(raw.providers) ? raw.providers : [];

  const allRefs = listAllModelRefs(providers);
  const activeModel =
    parseModelRef(raw.activeModel) ?? (allRefs[0] ? { ...allRefs[0] } : emptyModelRef());
  const resolvedActive = findModelByRef(providers, activeModel)
    ? activeModel
    : allRefs[0]
      ? { ...allRefs[0] }
      : emptyModelRef();

  const imageGenerationModel = normalizeImageGenerationModelRef(
    raw.imageGenerationModel,
    providers,
  );
  const videoGenerationModel = normalizeVideoGenerationModelRef(
    raw.videoGenerationModel,
    providers,
  );
  const dreams = normalizeDreamConfig(raw.dreams, providers);
  const secondaryLanguageModel = normalizeSecondaryLanguageModelRef(
    raw.secondaryLanguageModel ?? dreams.collectorModel,
    providers,
  );

  return {
    schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
    providers,
    activeModel: resolvedActive,
    ...(imageGenerationModel ? { imageGenerationModel } : {}),
    ...(videoGenerationModel ? { videoGenerationModel } : {}),
    ...(secondaryLanguageModel ? { secondaryLanguageModel } : {}),
    recentWorkspaces: normalizeRecentWorkspaceRoots(raw.recentWorkspaces),
    workspaceBinding: normalizeWorkspaceBinding(raw.workspaceBinding),
    ...(typeof raw.lastProjectWorkspaceRoot === "string" && raw.lastProjectWorkspaceRoot.trim()
      ? { lastProjectWorkspaceRoot: path.resolve(raw.lastProjectWorkspaceRoot.trim()) }
      : {}),
    ...(typeof raw.uiLocale === "string" && raw.uiLocale.trim()
      ? { uiLocale: raw.uiLocale.trim() }
      : {}),
    translucency: parseTranslucencyPreference(raw.translucency),
    systemNotifications: raw.systemNotifications !== false,
    trayIcon: raw.trayIcon !== false,
    onboardingCompleted: raw.onboardingCompleted === true,
    agentMode: resolveDesktopAgentMode({ agentMode: raw.agentMode, planMode: raw.planMode }),
    webHost: normalizeWebHostConfig(raw.webHost),
    dreams,
    agents: normalizeAgentsConfig(raw.agents),
    // Rule-level validation lives in permissions/config-io; desktop only
    // round-trips the block so saves do not strip it.
    ...(typeof raw.permission === "object" &&
    raw.permission !== null &&
    !Array.isArray(raw.permission)
      ? { permission: raw.permission }
      : {}),
    ...(raw.tui === "inline" || raw.tui === "fullscreen" ? { tui: raw.tui } : {}),
  };
}

/** Capability checks read the effective entry: provider-level flat declarations inherit down. */
function effectiveCapabilities(
  providers: readonly ProviderEntry[],
  ref: ModelRef,
): readonly DesktopModelCapability[] | undefined {
  const resolved = resolveModelByRef(providers, ref);
  return resolved?.model.capabilities;
}

function normalizeImageGenerationModelRef(
  value: unknown,
  providers: readonly ProviderEntry[],
): ModelRef | undefined {
  const ref = parseModelRef(value);
  if (!ref) {
    return undefined;
  }
  return effectiveCapabilities(providers, ref)?.includes("imageGeneration") ? ref : undefined;
}

function normalizeVideoGenerationModelRef(
  value: unknown,
  providers: readonly ProviderEntry[],
): ModelRef | undefined {
  const ref = parseModelRef(value);
  if (!ref) {
    return undefined;
  }
  return effectiveCapabilities(providers, ref)?.includes("videoGeneration") ? ref : undefined;
}

function normalizeSecondaryLanguageModelRef(
  value: unknown,
  providers: readonly ProviderEntry[],
): ModelRef | undefined {
  const ref = parseModelRef(value);
  if (!ref) {
    return undefined;
  }
  const capabilities = effectiveCapabilities(providers, ref);
  if (capabilities === undefined) {
    // No capability declaration: the model counts as a language model (legacy default).
    return ref;
  }
  return capabilities.includes("languageModel") ? ref : undefined;
}

export function normalizeModelCapabilities(value: unknown): DesktopModelCapability[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const allowed = new Set<string>(MODEL_CAPABILITIES);
  const seen = new Set<DesktopModelCapability>();
  const normalized: DesktopModelCapability[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      continue;
    }
    const normalizedItem = item === "vision" ? "image" : item;
    if (!allowed.has(normalizedItem)) {
      continue;
    }
    const capability = normalizedItem as DesktopModelCapability;
    if (seen.has(capability)) {
      continue;
    }
    seen.add(capability);
    normalized.push(capability);
  }

  return normalized.length > 0 ? normalized : undefined;
}

export function defaultCustomModelCapabilities(): DesktopModelCapability[] {
  return [...DEFAULT_CUSTOM_MODEL_CAPABILITIES];
}

export function normalizeSupportedReasoningEfforts(
  value: unknown,
): DesktopModelReasoningEffort[] | undefined {
  if (!Array.isArray(value)) {
    return undefined;
  }

  const seen = new Set<string>();
  const normalized: DesktopModelReasoningEffort[] = [];
  for (const item of value) {
    const effort = normalizeModelReasoningEffort(item);
    if (!effort || effort === "default" || seen.has(effort)) {
      continue;
    }
    seen.add(effort);
    normalized.push(effort);
  }

  return normalized;
}

export function normalizeDreamConfig(
  raw?: Partial<DesktopDreamConfigFile>,
  providers: readonly ProviderEntry[] = [],
): DesktopDreamConfigFile {
  const collectorModel = normalizeSecondaryLanguageModelRef(raw?.collectorModel, providers);
  return {
    enabled: raw?.enabled === true,
    ...(collectorModel ? { collectorModel } : {}),
    debugMode: raw?.debugMode === true,
  };
}

export function normalizeWebHostConfig(
  raw?: Partial<DesktopWebHostConfigFile>,
): DesktopWebHostConfigFile {
  return normalizeRemoteControlConfig(raw);
}

function normalizeWorkspaceKey(value: string): string {
  return path.resolve(value).replace(/\\/g, "/").replace(/\/+$/g, "").toLowerCase();
}

export function resolveStoredWorkspaceRoot(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) {
    return undefined;
  }
  return path.resolve(value.trim());
}

function normalizeRecentWorkspaceRoots(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }

  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const entry of value) {
    const workspaceRoot = resolveStoredWorkspaceRoot(entry);
    if (!workspaceRoot) {
      continue;
    }
    const key = normalizeWorkspaceKey(workspaceRoot);
    if (key === normalizeWorkspaceKey(resolveDesktopHomeDirectory())) {
      continue;
    }
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    normalized.push(workspaceRoot);
    if (normalized.length >= MAX_RECENT_WORKSPACES) {
      break;
    }
  }

  return normalized;
}

export function mergeRecentWorkspaceRoots(
  existing: string[] | undefined,
  workspaceRoot: string,
): string[] {
  const resolvedWorkspaceRoot = path.resolve(workspaceRoot);
  const targetKey = normalizeWorkspaceKey(resolvedWorkspaceRoot);
  if (targetKey === normalizeWorkspaceKey(resolveDesktopHomeDirectory())) {
    return normalizeRecentWorkspaceRoots(existing);
  }
  return [
    resolvedWorkspaceRoot,
    ...normalizeRecentWorkspaceRoots(existing).filter(
      (entry) => normalizeWorkspaceKey(entry) !== targetKey,
    ),
  ].slice(0, MAX_RECENT_WORKSPACES);
}

export function removeRecentWorkspaceRoot(
  existing: string[] | undefined,
  workspaceRoot: string,
): string[] {
  const targetKey = normalizeWorkspaceKey(path.resolve(workspaceRoot));
  return normalizeRecentWorkspaceRoots(existing).filter(
    (entry) => normalizeWorkspaceKey(entry) !== targetKey,
  );
}
