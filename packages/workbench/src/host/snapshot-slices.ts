import type {
  DesktopExtensionSkillSlashItem,
  DesktopMarketplaceCatalogEntry,
  DesktopSnapshot,
  PaneSessionSlice,
} from "@spiritagent/api/types";
import type { ProviderEntry } from "@spiritagent/config";

import { flattenProviders } from "@spiritagent/sessions/host/model-config-access";
import {
  normalizeAgentsConfig,
  normalizeWorkspaceBinding,
  type DesktopConfigFile,
  type HostMetadataSummary,
} from "@spiritagent/sessions/host/storage";
import { parseTranslucencyPreference } from "@spiritagent/api/lib/translucency";
import { buildWebHostSnapshot } from "@spiritagent/sessions/host/service-utils";
import {
  getDesktopWebHostRuntimeStatusRevision,
  isDesktopWebHostDeviceOnline,
} from "@spiritagent/sessions/host/web-host-state";

function isSettingsInstructionScope<T extends { source: { scope: string } }>(
  entry: T,
): entry is T & { source: { scope: "workspace" | "user" } } {
  return entry.source.scope === "workspace" || entry.source.scope === "user";
}

/** Renderer-facing provider entries: credential channels never cross the IPC boundary. */
function buildSnapshotProviders(config: DesktopConfigFile): DesktopSnapshot["config"]["providers"] {
  return config.providers.map((provider) => {
    const entry: Partial<ProviderEntry> = {
      ...provider,
      ...(provider.manualModels !== undefined
        ? {
            manualModels: provider.manualModels.map((model) => ({
              ...model,
              ...(model.profile !== undefined ? { profile: { ...model.profile } } : {}),
            })),
          }
        : {}),
      ...(provider.modelPreferences !== undefined
        ? {
            modelPreferences: Object.fromEntries(
              Object.entries(provider.modelPreferences).map(([name, prefs]) => [
                name,
                {
                  ...prefs,
                  ...(prefs.profile !== undefined ? { profile: { ...prefs.profile } } : {}),
                },
              ]),
            ),
          }
        : {}),
    };
    delete entry.credentials;
    return entry as DesktopSnapshot["config"]["providers"][number];
  });
}

interface CachedConfigProjection {
  sourceProviders: DesktopConfigFile["providers"];
  sourceWebHost: DesktopConfigFile["webHost"];
  sourceDreamsEnabled: boolean;
  sourceDreamsDebugMode: boolean;
  sourceAgents: DesktopConfigFile["agents"];
  sourceActiveModel: DesktopConfigFile["activeModel"];
  sourceImageGenerationModel: DesktopConfigFile["imageGenerationModel"];
  sourceVideoGenerationModel: DesktopConfigFile["videoGenerationModel"];
  sourceSecondaryLanguageModel: DesktopConfigFile["secondaryLanguageModel"];
  sourceUiLocale: DesktopConfigFile["uiLocale"];
  sourceTranslucency: DesktopConfigFile["translucency"];
  sourceSystemNotifications: DesktopConfigFile["systemNotifications"];
  sourceComposerPredictions: DesktopConfigFile["composerPredictions"];
  sourceTrayIcon: DesktopConfigFile["trayIcon"];
  sourceOnboardingCompleted: DesktopConfigFile["onboardingCompleted"];
  sourceWorkspaceBinding: DesktopConfigFile["workspaceBinding"];
  workspaceBinding: DesktopSnapshot["workspaceBinding"];
  providers: DesktopSnapshot["config"]["providers"];
  models: DesktopSnapshot["config"]["models"];
  remoteControl: DesktopSnapshot["remoteControl"];
  webHostRuntimeStatusRevision: number;
  dreamsSettings: DesktopSnapshot["dreams"]["settings"];
  attribution: DesktopSnapshot["attribution"];
  webToolExposure: DesktopSnapshot["webToolExposure"];
  configSliceByApiKey: Map<
    boolean,
    { providerRevision: number | undefined; slice: DesktopSnapshot["config"] }
  >;
}

const EMPTY_PANE_SESSIONS: Record<string, PaneSessionSlice> = Object.freeze({});

export function sameWebHostSnapshot(
  left: DesktopSnapshot["remoteControl"],
  right: DesktopSnapshot["remoteControl"],
): boolean {
  if (left === right) {
    return true;
  }
  if (
    left.policy !== right.policy ||
    !shallowObjectsEqual(left.config, right.config) ||
    !shallowObjectsEqual(left.status, right.status)
  ) {
    return false;
  }
  if (left.pendingPairing !== right.pendingPairing) {
    if (
      !left.pendingPairing ||
      !right.pendingPairing ||
      !shallowObjectsEqual(left.pendingPairing, right.pendingPairing)
    ) {
      return false;
    }
  }
  if (left.devices.length !== right.devices.length) {
    return false;
  }
  for (let i = 0; i < left.devices.length; i += 1) {
    if (!shallowObjectsEqual(left.devices[i]!, right.devices[i]!)) {
      return false;
    }
  }
  return true;
}

const configProjectionCache = new WeakMap<DesktopConfigFile, CachedConfigProjection>();

function isCachedConfigProjectionValid(
  config: DesktopConfigFile,
  cached: CachedConfigProjection,
): boolean {
  return (
    cached.sourceProviders === config.providers &&
    cached.sourceWebHost === config.webHost &&
    cached.sourceDreamsEnabled === (config.dreams.enabled === true) &&
    cached.sourceDreamsDebugMode === (config.dreams.debugMode === true) &&
    cached.sourceAgents === config.agents &&
    cached.sourceActiveModel === config.activeModel &&
    cached.sourceImageGenerationModel === config.imageGenerationModel &&
    cached.sourceVideoGenerationModel === config.videoGenerationModel &&
    cached.sourceSecondaryLanguageModel === config.secondaryLanguageModel &&
    cached.sourceUiLocale === config.uiLocale &&
    cached.sourceTranslucency === config.translucency &&
    cached.sourceSystemNotifications === config.systemNotifications &&
    cached.sourceComposerPredictions === config.composerPredictions &&
    cached.sourceTrayIcon === config.trayIcon &&
    cached.sourceOnboardingCompleted === config.onboardingCompleted &&
    cached.sourceWorkspaceBinding === config.workspaceBinding
  );
}

export function projectConfigSlices(
  config: DesktopConfigFile,
  activeApiKeyConfigured: boolean,
  providerRevision?: number,
): {
  workspaceBinding: DesktopSnapshot["workspaceBinding"];
  configSlice: DesktopSnapshot["config"];
  remoteControl: DesktopSnapshot["remoteControl"];
  dreamsSettings: DesktopSnapshot["dreams"]["settings"];
  attribution: DesktopSnapshot["attribution"];
  webToolExposure: DesktopSnapshot["webToolExposure"];
} {
  let cached = configProjectionCache.get(config);
  if (!cached || !isCachedConfigProjectionValid(config, cached)) {
    const workspaceBinding = normalizeWorkspaceBinding(config.workspaceBinding);
    const providers = buildSnapshotProviders(config);
    const models = flattenProviders(config);
    const agents = normalizeAgentsConfig(config.agents);
    cached = {
      sourceProviders: config.providers,
      sourceWebHost: config.webHost,
      sourceDreamsEnabled: config.dreams.enabled === true,
      sourceDreamsDebugMode: config.dreams.debugMode === true,
      sourceAgents: config.agents,
      sourceActiveModel: config.activeModel,
      sourceImageGenerationModel: config.imageGenerationModel,
      sourceVideoGenerationModel: config.videoGenerationModel,
      sourceSecondaryLanguageModel: config.secondaryLanguageModel,
      sourceUiLocale: config.uiLocale,
      sourceTranslucency: config.translucency,
      sourceSystemNotifications: config.systemNotifications,
      sourceComposerPredictions: config.composerPredictions,
      sourceTrayIcon: config.trayIcon,
      sourceOnboardingCompleted: config.onboardingCompleted,
      sourceWorkspaceBinding: config.workspaceBinding,
      workspaceBinding,
      providers,
      models,
      remoteControl: buildWebHostSnapshot(config.webHost),
      webHostRuntimeStatusRevision: getDesktopWebHostRuntimeStatusRevision(),
      dreamsSettings: {
        enabled: config.dreams.enabled === true,
        debugMode: config.dreams.debugMode === true,
      },
      attribution: {
        commitEnabled: agents.attribution.commit.enabled,
        prEnabled: agents.attribution.pr.enabled,
      },
      webToolExposure: {
        providerToolsEnabled: agents.providerTools.enabled,
        webFetchEnabled: agents.webFetch.enabled,
      },
      configSliceByApiKey: new Map(),
    };
    configProjectionCache.set(config, cached);
  }

  let cachedConfigSlice = cached.configSliceByApiKey.get(activeApiKeyConfigured);
  if (!cachedConfigSlice || cachedConfigSlice.providerRevision !== providerRevision) {
    const slice: DesktopSnapshot["config"] = {
      providers: cached.providers,
      models: cached.models,
      activeModel: config.activeModel,
      ...(config.imageGenerationModel ? { imageGenerationModel: config.imageGenerationModel } : {}),
      ...(config.videoGenerationModel ? { videoGenerationModel: config.videoGenerationModel } : {}),
      ...(config.secondaryLanguageModel
        ? { secondaryLanguageModel: config.secondaryLanguageModel }
        : {}),
      ...(config.uiLocale ? { uiLocale: config.uiLocale } : {}),
      activeApiKeyConfigured,
      ...(providerRevision !== undefined ? { providerRevision } : {}),
      translucency: parseTranslucencyPreference(config.translucency),
      systemNotifications: config.systemNotifications !== false,
      composerPredictions: config.composerPredictions !== false,
      trayIcon: config.trayIcon !== false,
      onboardingCompleted: config.onboardingCompleted === true,
    };
    cachedConfigSlice = { providerRevision, slice };
    cached.configSliceByApiKey.set(activeApiKeyConfigured, cachedConfigSlice);
  }
  const configSlice = cachedConfigSlice.slice;

  // `buildWebHostSnapshot` also reflects live runtime status and device online state outside
  // `config.webHost`; skip reconstruction when neither runtime status revision nor device online state changed.
  const webHostStatusRevision = getDesktopWebHostRuntimeStatusRevision();
  let remoteControlMayHaveChanged = cached.webHostRuntimeStatusRevision !== webHostStatusRevision;
  if (!remoteControlMayHaveChanged && config.webHost.devices.length > 0) {
    const cachedDevices = cached.remoteControl.devices;
    if (cachedDevices.length !== config.webHost.devices.length) {
      remoteControlMayHaveChanged = true;
    } else {
      for (let i = 0; i < config.webHost.devices.length; i += 1) {
        const expectedStatus = isDesktopWebHostDeviceOnline(config.webHost.devices[i]!.id)
          ? "online"
          : "offline";
        if (cachedDevices[i]!.status !== expectedStatus) {
          remoteControlMayHaveChanged = true;
          break;
        }
      }
    }
  }
  if (remoteControlMayHaveChanged) {
    cached.webHostRuntimeStatusRevision = webHostStatusRevision;
    const nextRemoteControl = buildWebHostSnapshot(config.webHost);
    if (!sameWebHostSnapshot(cached.remoteControl, nextRemoteControl)) {
      cached.remoteControl = nextRemoteControl;
    }
  }

  return {
    workspaceBinding: cached.workspaceBinding,
    configSlice,
    remoteControl: cached.remoteControl,
    dreamsSettings: cached.dreamsSettings,
    attribution: cached.attribution,
    webToolExposure: cached.webToolExposure,
  };
}

interface CachedMetadataProjection {
  rules: DesktopSnapshot["rules"];
  skills: DesktopSnapshot["skills"];
  rulesListByBinding: Map<string, DesktopSnapshot["rulesList"]>;
  skillsListByBinding: Map<string, DesktopSnapshot["skillsList"]>;
}

const metadataProjectionCache = new WeakMap<HostMetadataSummary, CachedMetadataProjection>();

export function projectMetadataSlices(
  metadata: HostMetadataSummary,
  workspaceBinding: DesktopSnapshot["workspaceBinding"],
): {
  rules: DesktopSnapshot["rules"];
  skills: DesktopSnapshot["skills"];
  rulesList: DesktopSnapshot["rulesList"];
  skillsList: DesktopSnapshot["skillsList"];
} {
  let cached = metadataProjectionCache.get(metadata);
  if (!cached) {
    cached = {
      rules: {
        discovered: metadata.rules.discovered,
        enabled: metadata.rules.enabled,
      },
      skills: {
        discovered: metadata.skills.discovered,
        enabled: metadata.skills.enabled,
      },
      rulesListByBinding: new Map(),
      skillsListByBinding: new Map(),
    };
    metadataProjectionCache.set(metadata, cached);
  }

  let rulesList = cached.rulesListByBinding.get(workspaceBinding);
  if (!rulesList) {
    rulesList = metadata.rules.entries
      .filter(isSettingsInstructionScope)
      .filter((entry) => entry.exists)
      .filter((entry) => workspaceBinding !== "none" || entry.source.scope === "user")
      .map((entry) => ({
        id: entry.source.id,
        shortLabel: entry.source.shortLabel,
        rootKind: entry.source.rootKind,
        enabled: entry.enabled,
        ...(entry.preview ? { previewExcerpt: entry.preview.excerpt } : {}),
      }));
    cached.rulesListByBinding.set(workspaceBinding, rulesList);
  }

  let skillsList = cached.skillsListByBinding.get(workspaceBinding);
  if (!skillsList) {
    skillsList = metadata.skills.entries
      .filter(isSettingsInstructionScope)
      .filter((entry) => workspaceBinding !== "none" || entry.source.scope === "user")
      .map((entry) => ({
        id: entry.source.id,
        name: entry.source.name,
        description: entry.source.description,
        shortLabel: entry.source.shortLabel,
        rootKind: entry.source.rootKind,
        enabled: entry.enabled,
        path: entry.source.path,
      }));
    cached.skillsListByBinding.set(workspaceBinding, skillsList);
  }

  return {
    rules: cached.rules,
    skills: cached.skills,
    rulesList,
    skillsList,
  };
}

const shallowObjectCloneCache = new WeakMap<object, object>();
const shallowArrayItemCloneCache = new WeakMap<readonly object[], object[]>();
const stringArrayCloneCache = new WeakMap<readonly string[], string[]>();
const marketplaceCatalogsCache = new WeakMap<
  Record<string, DesktopMarketplaceCatalogEntry[]>,
  Record<string, DesktopMarketplaceCatalogEntry[]>
>();
const extensionSkillsProjectionCache = new WeakMap<
  readonly { id: string; name: string; description: string; path: string }[],
  DesktopExtensionSkillSlashItem[]
>();
const EMPTY_ARRAY: never[] = [];
const EMPTY_CATALOGS: Record<string, DesktopMarketplaceCatalogEntry[]> = {};

export function shallowObjectsEqual<T extends object>(left: T, right: T): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  const leftKeys = Object.keys(left) as Array<keyof T>;
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  for (let i = 0; i < leftKeys.length; i += 1) {
    const key = leftKeys[i]!;
    if (!Object.hasOwn(right, key) || !Object.is(left[key], right[key])) {
      return false;
    }
  }
  return true;
}

export function memoizeShallowObject<T extends object>(value: T): T {
  const cached = shallowObjectCloneCache.get(value) as T | undefined;
  if (cached && shallowObjectsEqual(value, cached)) {
    return cached;
  }
  const cloned = { ...value };
  shallowObjectCloneCache.set(value, cloned);
  return cloned;
}

export function memoizeShallowArray<T extends object>(items: readonly T[] | undefined): T[] {
  if (!items || items.length === 0) {
    return EMPTY_ARRAY as T[];
  }
  const cached = shallowArrayItemCloneCache.get(items);
  if (cached) {
    return cached as T[];
  }
  const cloned = items.map((item) => ({ ...item }));
  shallowArrayItemCloneCache.set(items, cloned);
  return cloned;
}

export function memoizeStringArray(items: readonly string[] | undefined): string[] | undefined {
  if (!items || items.length === 0) {
    return undefined;
  }
  const cached = stringArrayCloneCache.get(items);
  if (cached) {
    return cached;
  }
  const cloned = [...items];
  stringArrayCloneCache.set(items, cloned);
  return cloned;
}

export function memoizeMarketplaceCatalogs(
  catalogs: Record<string, DesktopMarketplaceCatalogEntry[]> | undefined,
): Record<string, DesktopMarketplaceCatalogEntry[]> {
  if (!catalogs) {
    return EMPTY_CATALOGS;
  }
  const cached = marketplaceCatalogsCache.get(catalogs);
  if (cached) {
    return cached;
  }
  const entries = Object.entries(catalogs);
  if (entries.length === 0) {
    marketplaceCatalogsCache.set(catalogs, EMPTY_CATALOGS);
    return EMPTY_CATALOGS;
  }
  const cloned = Object.fromEntries(
    entries.map(([sourceId, items]) => [sourceId, memoizeShallowArray(items)]),
  );
  marketplaceCatalogsCache.set(catalogs, cloned);
  return cloned;
}

export function projectExtensionSkills(
  skills: readonly { id: string; name: string; description: string; path: string }[],
): DesktopExtensionSkillSlashItem[] {
  if (skills.length === 0) {
    return EMPTY_ARRAY;
  }
  const cached = extensionSkillsProjectionCache.get(skills);
  if (cached) {
    return cached;
  }
  const projected = skills.map((skill) => ({
    id: skill.id,
    name: skill.name,
    description: skill.description,
    path: skill.path,
  }));
  extensionSkillsProjectionCache.set(skills, projected);
  return projected;
}

const dreamsCompositeCache = new WeakMap<
  DesktopSnapshot["dreams"]["settings"],
  WeakMap<DesktopSnapshot["dreams"]["collector"], DesktopSnapshot["dreams"]>
>();

export function memoizeDreamsSlice(
  settings: DesktopSnapshot["dreams"]["settings"],
  collector: DesktopSnapshot["dreams"]["collector"],
): DesktopSnapshot["dreams"] {
  const stableCollector = memoizeShallowObject(collector);
  let byCollector = dreamsCompositeCache.get(settings);
  if (!byCollector) {
    byCollector = new WeakMap();
    dreamsCompositeCache.set(settings, byCollector);
  }
  let combined = byCollector.get(stableCollector);
  if (!combined) {
    combined = { settings, collector: stableCollector };
    byCollector.set(stableCollector, combined);
  }
  return combined;
}

const dedupedPaneSessionsCache = new WeakMap<
  Record<string, PaneSessionSlice>,
  Map<string, Record<string, PaneSessionSlice> | undefined>
>();

/** The top-level conversation already carries the active transcript. */
export function dedupeActivePaneSessions(
  paneSessions: Record<string, PaneSessionSlice> | undefined,
  activeSessionId: string | undefined,
): Record<string, PaneSessionSlice> | undefined {
  if (!paneSessions) {
    return undefined;
  }
  if (!activeSessionId || !(activeSessionId in paneSessions)) {
    return paneSessions;
  }
  let byActiveId = dedupedPaneSessionsCache.get(paneSessions);
  if (byActiveId?.has(activeSessionId)) {
    return byActiveId.get(activeSessionId);
  }
  const filtered: Record<string, PaneSessionSlice> = {};
  let count = 0;
  for (const [sessionId, slice] of Object.entries(paneSessions)) {
    if (sessionId === activeSessionId) {
      continue;
    }
    filtered[sessionId] = slice;
    count += 1;
  }
  const result = count > 0 ? filtered : EMPTY_PANE_SESSIONS;
  if (!byActiveId) {
    byActiveId = new Map();
    dedupedPaneSessionsCache.set(paneSessions, byActiveId);
  }
  byActiveId.set(activeSessionId, result);
  return result;
}
