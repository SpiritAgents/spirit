import {
  emptyModelRef,
  findProviderEntry,
  getProviderModelPreferences,
  isEmptyModelRef,
  modelRefsEqual,
  type ModelRef,
  type ProviderModelPreferences,
  type ProviderModelPreferencesPatch,
} from "@spiritagent/config";
import {
  applyProviderModelPreferencesPatch,
  withProviderModelPreferences,
} from "@spiritagent/config/provider-config";
import { normalizeEffortToken } from "@spiritagent/provider";
import i18n from "@spiritagent/i18n/host";
import { parseTranslucencyPreference } from "@spiritagent/api/lib/translucency";
import type {
  DesktopSnapshot,
  DesktopWorkspaceBinding,
  ProviderInspectedModelDto,
  UpdateConfigRequest,
} from "@spiritagent/api/types";
import {
  modelSupportsImageGeneration,
  modelSupportsLanguageModel,
  modelSupportsVideoGeneration,
  normalizeSlotModelRef,
  resolveModelProfile,
} from "./model-config-access.js";
import { callDesktopRemoteControl } from "./remote-control-client.js";
import {
  deferRuntimeRefreshWhileBusy,
  type DeferredRuntimeRefreshIntent,
} from "./session-bundle.js";
import {
  loadConfig,
  loadHostMetadata,
  normalizeAgentsConfig,
  normalizeDreamConfig,
  saveConfig,
  spiritDataDir,
  type DesktopConfigFile,
  type HostMetadataSummary,
} from "./storage.js";

interface HostModelState {
  workspaceRoot: string;
  workspaceBinding: DesktopWorkspaceBinding;
  config: DesktopConfigFile;
  metadata: HostMetadataSummary;
}

interface HostModelBundle {
  activePlanPath?: string;
  activeModel?: ModelRef;
  deferredRuntimeRefreshWhileBusy?: DeferredRuntimeRefreshIntent;
}

export interface HostModelCommandContext {
  runSerialized<T>(work: () => Promise<T>, label?: string): Promise<T>;
  ensureInitialized(options?: { fastPath?: boolean }): Promise<void>;
  requireState(): HostModelState;
  activeBundle(): HostModelBundle;
  isRuntimeBusy(): boolean;
  refreshRuntime(): Promise<void>;
  refreshActiveModelTransportConfig(): Promise<void>;
  flushDeferredRuntimeRefreshIfIdle(): Promise<void>;
  persistCurrentSessionIfNeeded(): Promise<void>;
  clearActiveContextUsage(): void;
  setLastRuntimeError(error: string): void;
  buildSnapshot(): DesktopSnapshot;
  disposeAllLspServices(): Promise<void>;
  invalidateToolExecutors(): void;
  applyWebToolExposureToRuntimes(exposure: { webFetchEnabled: boolean }): Promise<void>;
  refreshLspSnapshot(): Promise<void>;
  resolveInspectedModel?(
    ref: ModelRef,
  ): Promise<ProviderInspectedModelDto | undefined> | ProviderInspectedModelDto | undefined;
  updateProviderModelPreferences?(
    instanceId: string,
    modelName: string,
    patch: ProviderModelPreferencesPatch,
  ): Promise<ProviderModelPreferences | undefined>;
}

export async function updateConfigCommand(
  ctx: HostModelCommandContext,
  request: UpdateConfigRequest,
): Promise<DesktopSnapshot> {
  return ctx.runSerialized(async () => {
    await ctx.ensureInitialized({ fastPath: true });
    const state = ctx.requireState();
    const wasBusy = ctx.isRuntimeBusy();
    const prevActiveModel = state.config.activeModel;
    const prevSecondaryLanguageModel = state.config.secondaryLanguageModel;
    const prevImageGenerationModel = state.config.imageGenerationModel;
    const prevVideoGenerationModel = state.config.videoGenerationModel;
    const prevAgentMode = state.config.agentMode ?? "agent";
    const prevLspEnabled = state.config.agents.lsp.enabled;
    const prevWebFetchEnabled = state.config.agents.webFetch.enabled;
    const prevActiveModelProfile = resolveModelProfile(state.config, state.config.activeModel);
    const prevActiveModelInference = prevActiveModelProfile
      ? {
          effort: prevActiveModelProfile.effort,
          reasoningMode: prevActiveModelProfile.reasoningMode,
          serviceTier: prevActiveModelProfile.serviceTier,
          thinkingEnabled: prevActiveModelProfile.thinkingEnabled,
        }
      : undefined;

    const activeRef = request.activeModel;
    const requestedEffort = request.effort ?? request.reasoningEffort;
    const reasoningMode = request.reasoningMode;
    const thinkingEnabled = request.thinkingEnabled;
    const serviceTier = request.serviceTier;
    const hasModelKnobUpdate =
      requestedEffort !== undefined ||
      reasoningMode !== undefined ||
      serviceTier !== undefined ||
      thinkingEnabled !== undefined;
    if (!isEmptyModelRef(activeRef)) {
      const normalizedRef: ModelRef = {
        providerId: activeRef.providerId.trim(),
        name: activeRef.name.trim(),
      };
      const activeModelUnchanged = modelRefsEqual(normalizedRef, prevActiveModel);
      if (!activeModelUnchanged || hasModelKnobUpdate) {
        const provider = findProviderEntry(state.config.providers, normalizedRef.providerId);
        if (!provider) {
          throw new Error(i18n.t("error.modelNotFound", { name: normalizedRef.name }));
        }
        const inspectedModel = ctx.resolveInspectedModel
          ? await ctx.resolveInspectedModel(normalizedRef)
          : undefined;
        if (ctx.resolveInspectedModel && !inspectedModel) {
          throw new Error(i18n.t("error.modelNotFound", { name: normalizedRef.name }));
        }
        const localProfile =
          getProviderModelPreferences(provider, normalizedRef.name)?.profile ??
          provider.manualModels?.find((m) => m.name === normalizedRef.name)?.profile;
        const effectiveProfile = inspectedModel?.profile ?? localProfile;

        const modelPatch: ProviderModelPreferencesPatch = {};
        let modelKnobsUpdated = false;
        if (requestedEffort !== undefined) {
          const normalized = normalizeEffortToken(requestedEffort);
          if (!normalized) {
            throw new Error(`Invalid effort value "${String(requestedEffort)}".`);
          }
          const declaredEfforts = effectiveProfile?.effort?.values;
          if (
            normalized !== "default" &&
            Array.isArray(declaredEfforts) &&
            !declaredEfforts.includes(normalized)
          ) {
            throw new Error(
              `Effort "${normalized}" is not in the declared efforts for model "${normalizedRef.name}".`,
            );
          }
          modelPatch.effort = normalized === "default" ? null : normalized;
          modelKnobsUpdated = true;
        }
        if (reasoningMode !== undefined) {
          const declaredModes = effectiveProfile?.modes;
          if (
            reasoningMode !== "standard" &&
            Array.isArray(declaredModes) &&
            !declaredModes.includes(reasoningMode)
          ) {
            throw new Error(
              `Mode "${reasoningMode}" is not in the declared modes for model "${normalizedRef.name}".`,
            );
          }
          modelPatch.mode =
            reasoningMode === "standard" || reasoningMode.trim().length === 0
              ? null
              : reasoningMode;
          modelKnobsUpdated = true;
        }
        if (serviceTier !== undefined) {
          if (serviceTier === null || serviceTier.trim().length === 0) {
            modelPatch.serviceTier = null;
          } else {
            const declaredTiers = effectiveProfile?.serviceTiers?.map((t) => t.id);
            if (Array.isArray(declaredTiers) && !declaredTiers.includes(serviceTier)) {
              throw new Error(
                `Service tier "${serviceTier}" is not in the declared serviceTiers for model "${normalizedRef.name}".`,
              );
            }
            modelPatch.serviceTier = serviceTier;
          }
          modelKnobsUpdated = true;
        }
        if (thinkingEnabled !== undefined) {
          const thinkingSpec = effectiveProfile?.thinking;
          if (thinkingSpec && !("switchable" in thinkingSpec && thinkingSpec.switchable === true)) {
            throw new Error(
              `Model "${normalizedRef.name}" does not support switchable thinking; cannot set thinkingEnabled.`,
            );
          }
          modelPatch.thinkingEnabled = thinkingEnabled;
          modelKnobsUpdated = true;
        }
        if (modelKnobsUpdated) {
          const nextPrefs = ctx.updateProviderModelPreferences
            ? await ctx.updateProviderModelPreferences(provider.id, normalizedRef.name, modelPatch)
            : applyProviderModelPreferencesPatch(
                getProviderModelPreferences(provider, normalizedRef.name),
                modelPatch,
                "host.updateConfig.modelPatch",
              );
          const nextMap = withProviderModelPreferences(
            provider.modelPreferences,
            normalizedRef.name,
            nextPrefs,
          );
          if (nextMap !== undefined) {
            provider.modelPreferences = nextMap;
          } else {
            delete provider.modelPreferences;
          }
        }
      }
      state.config.activeModel = normalizedRef;
    } else {
      state.config.activeModel = emptyModelRef();
    }

    state.config.uiLocale = request.uiLocale?.trim() || undefined;
    if (request.imageGenerationModel !== undefined) {
      if (isEmptyModelRef(request.imageGenerationModel)) {
        delete state.config.imageGenerationModel;
      } else {
        const ref = {
          providerId: request.imageGenerationModel.providerId.trim(),
          name: request.imageGenerationModel.name.trim(),
        };
        if (modelRefsEqual(ref, prevImageGenerationModel)) {
          state.config.imageGenerationModel = ref;
        } else {
          const inspected = ctx.resolveInspectedModel
            ? await ctx.resolveInspectedModel(ref)
            : undefined;
          const imageRef = ctx.resolveInspectedModel
            ? inspected &&
              (inspected.profile === undefined ||
                inspected.profile.capabilities.includes("imageGeneration"))
              ? ref
              : undefined
            : normalizeSlotModelRef(
                ref,
                state.config,
                (profile) =>
                  profile.capabilities === undefined || modelSupportsImageGeneration(profile),
              );
          if (!imageRef) {
            throw new Error(
              i18n.t("error.imageGenModelNotFound", {
                model: request.imageGenerationModel.name,
              }),
            );
          }
          state.config.imageGenerationModel = imageRef;
        }
      }
    }
    if (request.videoGenerationModel !== undefined) {
      if (isEmptyModelRef(request.videoGenerationModel)) {
        delete state.config.videoGenerationModel;
      } else {
        const ref = {
          providerId: request.videoGenerationModel.providerId.trim(),
          name: request.videoGenerationModel.name.trim(),
        };
        if (modelRefsEqual(ref, prevVideoGenerationModel)) {
          state.config.videoGenerationModel = ref;
        } else {
          const inspected = ctx.resolveInspectedModel
            ? await ctx.resolveInspectedModel(ref)
            : undefined;
          const videoRef = ctx.resolveInspectedModel
            ? inspected &&
              (inspected.profile === undefined ||
                inspected.profile.capabilities.includes("videoGeneration"))
              ? ref
              : undefined
            : normalizeSlotModelRef(
                ref,
                state.config,
                (profile) =>
                  profile.capabilities === undefined || modelSupportsVideoGeneration(profile),
              );
          if (!videoRef) {
            throw new Error(
              i18n.t("error.videoGenModelNotFound", {
                model: request.videoGenerationModel.name,
              }),
            );
          }
          state.config.videoGenerationModel = videoRef;
        }
      }
    }
    if (request.secondaryLanguageModel !== undefined) {
      if (isEmptyModelRef(request.secondaryLanguageModel)) {
        delete state.config.secondaryLanguageModel;
      } else {
        const ref = {
          providerId: request.secondaryLanguageModel.providerId.trim(),
          name: request.secondaryLanguageModel.name.trim(),
        };
        if (modelRefsEqual(ref, prevSecondaryLanguageModel)) {
          state.config.secondaryLanguageModel = ref;
        } else {
          const inspected = ctx.resolveInspectedModel
            ? await ctx.resolveInspectedModel(ref)
            : undefined;
          const languageModelRef = ctx.resolveInspectedModel
            ? inspected &&
              (inspected.profile === undefined ||
                inspected.profile.capabilities.includes("languageModel"))
              ? ref
              : undefined
            : normalizeSlotModelRef(ref, state.config, modelSupportsLanguageModel);
          if (!languageModelRef) {
            throw new Error(
              i18n.t("error.secondaryLanguageModelNotFound", {
                model: request.secondaryLanguageModel.name,
              }),
            );
          }
          state.config.secondaryLanguageModel = languageModelRef;
        }
      }
    }
    if (request.translucency !== undefined) {
      state.config.translucency = parseTranslucencyPreference(request.translucency);
    }
    if (request.systemNotifications !== undefined) {
      state.config.systemNotifications = request.systemNotifications !== false;
    }
    if (request.trayIcon !== undefined) {
      state.config.trayIcon = request.trayIcon !== false;
    }
    if (request.onboardingCompleted !== undefined) {
      state.config.onboardingCompleted = request.onboardingCompleted === true;
    }
    if (request.agentMode !== undefined) {
      state.config.agentMode = request.agentMode;
    }
    if (request.webHost !== undefined) {
      const current = state.config.webHost;
      const next = request.webHost;
      if (
        (next.host !== undefined && next.host !== current.host) ||
        (next.port !== undefined && next.port !== current.port)
      ) {
        await callDesktopRemoteControl(spiritDataDir(), "remote.configure", {
          ...(next.host !== undefined ? { host: next.host } : {}),
          ...(next.port !== undefined ? { port: next.port } : {}),
        });
      }
      if (next.enabled !== undefined && next.enabled !== current.enabled) {
        await callDesktopRemoteControl(
          spiritDataDir(),
          next.enabled ? "remote.enable" : "remote.disable",
        );
      }
      state.config.webHost = (await loadConfig()).webHost;
    }
    if (request.dreams !== undefined) {
      const nextDreamConfig = {
        ...state.config.dreams,
        ...request.dreams,
      };
      if (request.dreams.clearCollectorModel === true) {
        delete nextDreamConfig.collectorModel;
      }
      state.config.dreams = normalizeDreamConfig(nextDreamConfig, state.config.providers);
    }
    if (request.agents?.lsp !== undefined) {
      state.config.agents = normalizeAgentsConfig({
        ...state.config.agents,
        lsp: {
          ...state.config.agents.lsp,
          ...request.agents.lsp,
        },
      });
    }
    if (request.agents?.codeCompletion !== undefined) {
      state.config.agents = normalizeAgentsConfig({
        ...state.config.agents,
        codeCompletion: {
          ...state.config.agents.codeCompletion,
          ...request.agents.codeCompletion,
        },
      });
    }
    if (request.agents?.attribution !== undefined) {
      state.config.agents = normalizeAgentsConfig({
        ...state.config.agents,
        attribution: {
          commit: {
            ...state.config.agents.attribution.commit,
            ...request.agents.attribution.commit,
          },
          pr: {
            ...state.config.agents.attribution.pr,
            ...request.agents.attribution.pr,
          },
        },
      });
    }
    if (request.agents?.webFetch !== undefined) {
      state.config.agents = normalizeAgentsConfig({
        ...state.config.agents,
        webFetch: {
          ...state.config.agents.webFetch,
          ...request.agents.webFetch,
        },
      });
    }
    await saveConfig(state.config);

    const agentModeNow = state.config.agentMode ?? "agent";
    const lspEnabledChanged = state.config.agents.lsp.enabled !== prevLspEnabled;
    const webToolExposureChanged = state.config.agents.webFetch.enabled !== prevWebFetchEnabled;
    const modelChanged = !modelRefsEqual(state.config.activeModel, prevActiveModel);
    const imageGenerationModelChanged =
      state.config.imageGenerationModel !== prevImageGenerationModel &&
      !modelRefsEqual(state.config.imageGenerationModel, prevImageGenerationModel);
    const videoGenerationModelChanged =
      state.config.videoGenerationModel !== prevVideoGenerationModel &&
      !modelRefsEqual(state.config.videoGenerationModel, prevVideoGenerationModel);

    if (agentModeNow !== prevAgentMode) {
      state.metadata = await loadHostMetadata(state.workspaceRoot, agentModeNow, {
        activePlanPath: ctx.activeBundle().activePlanPath,
        workspaceBinding: state.workspaceBinding,
      });
    }

    if (lspEnabledChanged) {
      await ctx.disposeAllLspServices();
      ctx.invalidateToolExecutors();
    }

    if (webToolExposureChanged) {
      ctx.invalidateToolExecutors();
      await ctx.applyWebToolExposureToRuntimes({
        webFetchEnabled: state.config.agents.webFetch.enabled,
      });
    }

    if (modelChanged) {
      ctx.clearActiveContextUsage();
      ctx.activeBundle().activeModel = state.config.activeModel;
    }

    const transportOrPlanChanged =
      agentModeNow !== prevAgentMode ||
      modelChanged ||
      imageGenerationModelChanged ||
      videoGenerationModelChanged;
    const activeModelProfile = resolveModelProfile(state.config, state.config.activeModel);
    const inferencePreferenceOnlyUpdate =
      !transportOrPlanChanged &&
      !lspEnabledChanged &&
      agentModeNow === prevAgentMode &&
      activeModelProfile !== null &&
      prevActiveModelInference !== undefined &&
      modelRefsEqual(state.config.activeModel, prevActiveModel) &&
      (activeModelProfile.effort !== prevActiveModelInference.effort ||
        activeModelProfile.reasoningMode !== prevActiveModelInference.reasoningMode ||
        activeModelProfile.thinkingEnabled !== prevActiveModelInference.thinkingEnabled ||
        activeModelProfile.serviceTier !== prevActiveModelInference.serviceTier);
    const deferRuntimeRefresh = wasBusy && transportOrPlanChanged;

    if (deferRuntimeRefresh) {
      deferRuntimeRefreshWhileBusy(ctx.activeBundle());
    } else if (inferencePreferenceOnlyUpdate) {
      await ctx.refreshActiveModelTransportConfig();
    } else {
      await ctx.refreshRuntime();
    }

    if (!inferencePreferenceOnlyUpdate) {
      await ctx.refreshLspSnapshot();
    }

    if (deferRuntimeRefresh) {
      ctx.setLastRuntimeError("");
      await ctx.flushDeferredRuntimeRefreshIfIdle();
    }
    return ctx.buildSnapshot();
  });
}
