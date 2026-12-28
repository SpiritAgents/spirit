import path from "node:path";

import { isEmptyModelRef } from "@spiritagent/config";
import {
  discoverWorkspaceRoot,
  applyLlmClientVersionFromApp,
  loadConfig,
  loadHostMetadata,
  normalizeWorkspaceBinding,
  resolveDesktopHomeDirectory,
  saveConfig,
  type DesktopConfigFile,
  type DesktopWorkspaceBinding,
  type HostMetadataSummary,
} from "@spiritagent/sessions/host/storage";
import {
  applyGitRevision,
  readPrimaryRepoRoot,
  readWorkspaceGitSnapshot,
  workspaceGitSnapshotsEqual,
} from "@spiritagent/workspace/git";
import type { SessionRegistry } from "@spiritagent/sessions/host/session-registry";
import type { DesktopToolExecutor } from "@spiritagent/sessions/host/tool-executor";
import type {
  DesktopGitSnapshot,
  DesktopExtensionCssLayer,
  DesktopExtensionListItem,
  DesktopMarketplaceCatalogEntry,
  DesktopMarketplaceSource,
  DesktopWorkspaceListItem,
} from "@spiritagent/api/types";
import type { EphemeralSessionRecord } from "@spiritagent/sessions/host/sessions";
import { ensureBuiltInSkills, ensurePersonalMarketplace } from "@spiritagent/extensions";
import type { HostExtensionInstructionContributions } from "@spiritagent/extensions";
import {
  resolveWorkspaceBindingForRequestedRoot,
  sameWorkspaceRoot,
} from "@spiritagent/sessions/host/service-utils";
import { spiritDataDir } from "@spiritagent/sessions/host/storage";
import type { ExtensionWarmupTrigger } from "@spiritagent/sessions/host/extension-warmup";

export interface InitializationState {
  workspaceRoot: string;
  workspaceBinding: DesktopWorkspaceBinding;
  availableWorkspaces: DesktopWorkspaceListItem[];
  config: DesktopConfigFile;
  git: DesktopGitSnapshot;
  metadata: HostMetadataSummary;
  extensionsList: DesktopExtensionListItem[];
  marketplaceSources: DesktopMarketplaceSource[];
  marketplaceCatalogs: Record<string, DesktopMarketplaceCatalogEntry[]>;
  marketplaceCatalogAll: DesktopMarketplaceCatalogEntry[];
  marketplaceWarnings: string[];
  extensionCss: DesktopExtensionCssLayer[];
  extensionInstructionContributions: HostExtensionInstructionContributions;
  ephemeralSessions: EphemeralSessionRecord[];
}

export interface HostInitializationContext {
  initialized(): boolean;
  state(): InitializationState | undefined;
  setState(state: InitializationState): void;
  setInitialized(initialized: boolean): void;
  setLastRuntimeError(error: string): void;
  setToolExecutor(executor: DesktopToolExecutor | undefined): void;
  sessionRegistry(): SessionRegistry;
  resetStreamingPlacementState(full: boolean): void;
  seedBuiltInExtensions(): Promise<void>;
  refreshExtensionsList(options?: { metadataOnly?: boolean }): Promise<void>;
  refreshRuntime(options?: { skipMetadataRefresh?: boolean }): Promise<void>;
  refreshLspSnapshot(): Promise<void>;
  deactivateExtensions(): Promise<void>;
  invalidateExtensionWarmup(): void;
  scheduleExtensionWarmup(trigger: ExtensionWarmupTrigger): void;
  notifyWorkspaceStartup?(workspaceRoot: string): void;
  listAvailableWorkspaces(): Promise<DesktopWorkspaceListItem[]>;
  rememberWorkspaceInDaemon(workspaceRoot: string): Promise<DesktopWorkspaceListItem[]>;
}

export async function ensureInitializedCommand(
  ctx: HostInitializationContext,
  workspaceRootOverride?: string,
  options: {
    fastPath?: boolean;
    preserveRecentWorkspaces?: boolean;
    /** Skip global runtime rebuild after workspace switch; caller will activate a session bundle. */
    deferRuntimeRefresh?: boolean;
    /** Skip extension warmup scheduling; caller will schedule after serialized work completes. */
    deferExtensionWarmup?: boolean;
    workspaceBinding?: DesktopWorkspaceBinding;
  } = {},
): Promise<void> {
  const requestedWorkspaceRoot = workspaceRootOverride?.trim()
    ? path.resolve(workspaceRootOverride.trim())
    : undefined;

  const wasInitialized = ctx.initialized();
  const initialState = ctx.state();
  if (
    options.fastPath === true &&
    wasInitialized &&
    initialState?.workspaceRoot &&
    !requestedWorkspaceRoot &&
    !options.workspaceBinding &&
    (normalizeWorkspaceBinding(initialState.workspaceBinding) === "project" ||
      sameWorkspaceRoot(initialState.workspaceRoot, resolveDesktopHomeDirectory()))
  ) {
    return;
  }

  const loadedConfig = await loadConfig();
  applyLlmClientVersionFromApp();
  if (!wasInitialized) {
    await Promise.all([
      ensureBuiltInSkills(spiritDataDir()),
      ensurePersonalMarketplace(spiritDataDir()),
    ]);
  }
  const previousState = ctx.state();
  const previousBinding = normalizeWorkspaceBinding(
    previousState?.workspaceBinding ?? loadedConfig.workspaceBinding,
  );
  const workspaceBinding = resolveWorkspaceBindingForRequestedRoot({
    requestedWorkspaceRoot,
    explicitBinding: options.workspaceBinding,
    previousBinding,
    persistedBinding: normalizeWorkspaceBinding(loadedConfig.workspaceBinding),
  });

  const workspaceRoot =
    workspaceBinding === "none"
      ? resolveDesktopHomeDirectory()
      : (requestedWorkspaceRoot ??
        (previousState?.workspaceBinding === "project" ? previousState.workspaceRoot : undefined) ??
        loadedConfig.lastProjectWorkspaceRoot ??
        loadedConfig.recentWorkspaces?.[0] ??
        discoverWorkspaceRoot());

  const sameWorkspaceAndBinding = Boolean(
    wasInitialized &&
    previousState?.workspaceRoot &&
    sameWorkspaceRoot(previousState.workspaceRoot, workspaceRoot) &&
    previousBinding === workspaceBinding,
  );

  if (options.fastPath === true && sameWorkspaceAndBinding) {
    return;
  }

  // Kick off git status immediately so it overlaps with config/metadata/runtime work.
  const gitPromise = readWorkspaceGitSnapshot(workspaceRoot);

  let lastProjectWorkspaceRoot = loadedConfig.lastProjectWorkspaceRoot;
  if (
    workspaceBinding === "none" &&
    previousBinding === "project" &&
    previousState?.workspaceRoot &&
    !sameWorkspaceRoot(previousState.workspaceRoot, resolveDesktopHomeDirectory())
  ) {
    lastProjectWorkspaceRoot = previousState.workspaceRoot;
  }

  const preserveRecent = workspaceBinding === "none" || options.preserveRecentWorkspaces === true;
  const primaryRepoRoot = preserveRecent
    ? undefined
    : await readPrimaryRepoRoot(workspaceRoot).catch(() => undefined);
  const availableWorkspacesPromise = preserveRecent
    ? ctx.listAvailableWorkspaces()
    : ctx.rememberWorkspaceInDaemon(primaryRepoRoot ?? workspaceRoot);

  const bindingChanged =
    normalizeWorkspaceBinding(loadedConfig.workspaceBinding) !== workspaceBinding;
  const lastProjectChanged = loadedConfig.lastProjectWorkspaceRoot !== lastProjectWorkspaceRoot;
  const availableWorkspaces = await availableWorkspacesPromise;
  // Without a requested workspace the saved choice stays: a browser page may have made it.
  const keepSavedWorkspace =
    sameWorkspaceAndBinding && !requestedWorkspaceRoot && !options.workspaceBinding;
  const config: DesktopConfigFile = keepSavedWorkspace
    ? loadedConfig
    : {
        ...loadedConfig,
        workspaceBinding,
        ...(lastProjectWorkspaceRoot ? { lastProjectWorkspaceRoot } : {}),
      };

  const saveConfigPromise =
    !keepSavedWorkspace && (bindingChanged || lastProjectChanged)
      ? saveConfig(config)
      : Promise.resolve();

  if (sameWorkspaceAndBinding) {
    const [git] = await Promise.all([gitPromise, saveConfigPromise]);
    const currentState = ctx.state();
    if (!currentState) {
      return;
    }
    // The saved model is the default of new threads; the foreground thread keeps its own.
    const { activeModel } = currentState.config;
    currentState.config = isEmptyModelRef(activeModel) ? config : { ...config, activeModel };
    currentState.availableWorkspaces = availableWorkspaces;
    // Open views reread when the revision changes, so only a real change may raise it.
    if (!workspaceGitSnapshotsEqual(currentState.git, git)) {
      currentState.git = applyGitRevision(git, currentState.git.revision ?? 0);
    }
    currentState.workspaceBinding = workspaceBinding;
    await ctx.refreshLspSnapshot();
    return;
  }

  // Seed built-ins only once on first launch; production built-in updates ship with
  // app updates (which restart the host) and are global to spiritDataDir, not per-workspace.
  const [, , metadata] = await Promise.all([
    saveConfigPromise,
    wasInitialized ? Promise.resolve() : ctx.seedBuiltInExtensions(),
    loadHostMetadata(workspaceRoot, {
      workspaceBinding,
    }),
  ]);
  const state = ctx.state();
  const previousWorkspaceRoot = state?.workspaceRoot;
  const switchingWorkspace = Boolean(
    previousWorkspaceRoot && !sameWorkspaceRoot(previousWorkspaceRoot, workspaceRoot),
  );
  if (switchingWorkspace) {
    await ctx.deactivateExtensions();
    if (!wasInitialized) {
      ctx.invalidateExtensionWarmup();
    }
  }

  if (switchingWorkspace) {
    ctx.setLastRuntimeError("");
    ctx.setToolExecutor(undefined);
    ctx.sessionRegistry().clearForWorkspaceSwitch(workspaceRoot);
    ctx.resetStreamingPlacementState(true);
  } else if (!ctx.sessionRegistry().hasActive()) {
    ctx.sessionRegistry().ensureDraft(workspaceRoot);
  } else {
    ctx.sessionRegistry().requireActive().workspaceRoot = workspaceRoot;
  }

  const nextState: InitializationState = {
    workspaceRoot,
    workspaceBinding,
    availableWorkspaces,
    config,
    git: applyGitRevision(
      {
        isRepository: false,
        hasChanges: false,
        branches: [],
        aheadCount: 0,
        behindCount: 0,
        needsPush: false,
      },
      0,
      { reset: true },
    ),
    metadata,
    extensionsList: state?.extensionsList ?? [],
    marketplaceSources: state?.marketplaceSources ?? [],
    marketplaceCatalogs: state?.marketplaceCatalogs ?? {},
    marketplaceCatalogAll: state?.marketplaceCatalogAll ?? [],
    marketplaceWarnings: state?.marketplaceWarnings ?? [],
    extensionCss: state?.extensionCss ?? [],
    extensionInstructionContributions: state?.extensionInstructionContributions ?? {
      mcp: { servers: {} },
      mcpOwnership: {},
      hooks: [],
      skills: [],
      rules: [],
    },
    ephemeralSessions: state?.ephemeralSessions ?? [],
  };
  ctx.setState(nextState);
  ctx.setInitialized(true);

  const skipRuntimeRefresh = switchingWorkspace && options.deferRuntimeRefresh === true;
  if (!wasInitialized) {
    await Promise.all([
      ctx.refreshExtensionsList({ metadataOnly: true }),
      ctx.refreshLspSnapshot(),
    ]);
  }
  const [git] = await Promise.all([
    gitPromise,
    skipRuntimeRefresh ? Promise.resolve() : ctx.refreshRuntime({ skipMetadataRefresh: true }),
  ]);
  nextState.git = applyGitRevision(git, 0, { reset: true });
  if (options.deferExtensionWarmup !== true) {
    if (wasInitialized && ctx.notifyWorkspaceStartup) {
      ctx.notifyWorkspaceStartup(workspaceRoot);
    } else {
      ctx.scheduleExtensionWarmup({ type: "startup", workspaceRoot });
    }
  }
}
