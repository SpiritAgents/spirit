import path from "node:path";

import {
  deriveSessionPromptCacheKey,
  type ComposerPredictionContext,
  type ActiveMcpProviderContext,
  type ProviderRuntimeConfig,
} from "@spiritagent/agent-core";
import { evaluateProviderModelReadiness } from "@spiritagent/api/provider-readiness";
import { isEmptyModelRef, resolveAgentsWebFetchExposure, type ModelRef } from "@spiritagent/config";
import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import {
  resolveEffectiveKnobs,
  type EffortToken,
  type ModelKnobSelection,
  type ProviderChatCapability,
  type ProviderMessage,
  type ProviderUserContentPart,
  type ResolvedModelProfile,
} from "@spiritagent/provider";
import {
  listResolvedLanguageModelSelectors,
  ProviderInstanceUnavailableError,
  ProviderModelNotFoundError,
} from "@spiritagent/provider-host";
import { parseManagedGeneratedAssetReference } from "@spiritagent/workspace";

import type { DaemonProviderRuntime } from "../provider-runtime.js";

export interface ExtensionProviderSessionBinding {
  config: ExtensionSpiritConfigFile;
  extensionId: string;
  providerId: string;
  instanceId: string;
  modelName: string;
  defaultDisplayName: string;
  profile: ResolvedModelProfile | undefined;
  selection: ModelKnobSelection;
  webFetchEnabled: boolean;
}

export interface AllowRequestAssetInput {
  filePath: string;
  mimeType?: string;
  filename?: string;
}

export interface AllowRequestAssetHandle {
  id: string;
  release: () => void;
}

const NOOP_RELEASE = (): void => {};

export function allowMessageAssets(
  messages: readonly ProviderMessage[],
  allowRequestAsset: (input: AllowRequestAssetInput) => AllowRequestAssetHandle,
): { messages: ProviderMessage[]; release: () => void } {
  let releases: Array<() => void> | undefined;
  const allowAssetPart = (part: ProviderUserContentPart): ProviderUserContentPart => {
    if (part.type === "text" || !part.asset) {
      return part;
    }
    const asset = part.asset;
    const targetId = asset.id.trim();
    if (!targetId || parseManagedGeneratedAssetReference(targetId) || !path.isAbsolute(targetId)) {
      return part;
    }
    const handle = allowRequestAsset({
      filePath: targetId,
      ...(asset.mimeType ? { mimeType: asset.mimeType } : {}),
      ...(asset.filename ? { filename: asset.filename } : {}),
    });
    releases ??= [];
    releases.push(handle.release);
    return {
      ...part,
      asset: {
        ...asset,
        id: handle.id,
      },
    };
  };

  let rewritten: ProviderMessage[] | undefined;
  for (let i = 0; i < messages.length; i += 1) {
    const message = messages[i]!;
    let nextMessage: ProviderMessage = message;
    if (message.role === "user") {
      let nextContent: ProviderUserContentPart[] | undefined;
      for (let j = 0; j < message.content.length; j += 1) {
        const part = message.content[j]!;
        const updated = allowAssetPart(part);
        if (updated !== part) {
          if (!nextContent) {
            nextContent = message.content.slice();
          }
          nextContent[j] = updated;
        }
      }
      if (nextContent) {
        nextMessage = { ...message, content: nextContent };
      }
    } else if (message.role === "tool") {
      let nextToolContent: typeof message.content | undefined;
      for (let j = 0; j < message.content.length; j += 1) {
        const toolResult = message.content[j]!;
        if (!Array.isArray(toolResult.output)) {
          continue;
        }
        let nextOutput: ProviderUserContentPart[] | undefined;
        for (let k = 0; k < toolResult.output.length; k += 1) {
          const part = toolResult.output[k]!;
          const updated = allowAssetPart(part);
          if (updated !== part) {
            if (!nextOutput) {
              nextOutput = toolResult.output.slice();
            }
            nextOutput[k] = updated;
          }
        }
        if (nextOutput) {
          if (!nextToolContent) {
            nextToolContent = message.content.slice();
          }
          nextToolContent[j] = { ...toolResult, output: nextOutput };
        }
      }
      if (nextToolContent) {
        nextMessage = { ...message, content: nextToolContent };
      }
    }
    if (nextMessage !== message) {
      if (!rewritten) {
        rewritten = messages.slice();
      }
      rewritten[i] = nextMessage;
    }
  }

  if (!rewritten) {
    return {
      messages: messages as ProviderMessage[],
      release: NOOP_RELEASE,
    };
  }

  const activeReleases = releases ?? [];
  return {
    messages: rewritten,
    release: () => {
      for (let i = 0; i < activeReleases.length; i += 1) {
        activeReleases[i]!();
      }
    },
  };
}

export interface ResolveProviderSessionBindingInput {
  sessionId: string;
  providerRuntime: DaemonProviderRuntime;
  modelRef?: ModelRef;
  effort?: EffortToken;
  requireConfiguredModel?: boolean;
  deferCatalogRefresh?: boolean;
  getLatestInputTokens: () => number | undefined;
  promptCacheKey?: string;
}

export interface ResolvedProviderSession {
  extConfig: ExtensionSpiritConfigFile;
  webFetchEnabled: boolean;
  extensionBinding?: ExtensionProviderSessionBinding;
  activeMcpProvider?: ActiveMcpProviderContext;
  hostPromptProviderId?: string;
  unconfiguredReason?: string;
  unconfiguredError?: Error;
  transportConfig: ProviderRuntimeConfig;
  lastAgentRequest: () => ComposerPredictionContext | undefined;
  getLanguageModelSelectors: () => string[];
  refreshLanguageModelSelectors: (config: ExtensionSpiritConfigFile) => Promise<void>;
  clearLanguageModelSelectors: () => void;
}

export async function resolveProviderSessionBinding(
  input: ResolveProviderSessionBindingInput,
): Promise<ResolvedProviderSession> {
  const { sessionId, providerRuntime, getLatestInputTokens } = input;

  let configRead: Awaited<ReturnType<DaemonProviderRuntime["readConfig"]>> | undefined;
  let configReadError: string | undefined;
  try {
    configRead = await providerRuntime.readConfig();
  } catch (error) {
    configReadError = error instanceof Error ? error.message : String(error);
  }
  const extConfig: ExtensionSpiritConfigFile =
    configRead?.kind === "extension" ? configRead.config : { schemaVersion: 1, providers: [] };
  const webFetchEnabled = resolveAgentsWebFetchExposure(extConfig).webFetchEnabled;

  let unconfiguredReason: string | undefined;
  let unconfiguredError: Error | undefined;
  let hostPromptProviderId: string | undefined;
  let extensionBinding: ExtensionProviderSessionBinding | undefined;
  let cachedLanguageModelSelectors: string[] = [];

  const refreshLanguageModelSelectors = async (
    config: ExtensionSpiritConfigFile,
  ): Promise<void> => {
    const inspected = await providerRuntime.registry.inspectInstances(config);
    cachedLanguageModelSelectors = listResolvedLanguageModelSelectors(inspected);
  };

  let inspectedInstances = await providerRuntime.registry.inspectInstances(extConfig, "en-US");
  cachedLanguageModelSelectors = listResolvedLanguageModelSelectors(inspectedInstances);

  const targetRef = configReadError ? undefined : (input.modelRef ?? extConfig.activeModel);
  if (configReadError) {
    unconfiguredReason = `Invalid configuration: ${configReadError}`;
  } else if (!targetRef || isEmptyModelRef(targetRef)) {
    unconfiguredReason = "No active model configured.";
  } else {
    let inspected = inspectedInstances.find((inst) => inst.id === targetRef.providerId);
    if (
      inspected &&
      inspected.enabled &&
      inspected.status === "ready" &&
      inspected.credentialsConfigured &&
      (inspected.catalog?.state === "unloaded" || inspected.catalog?.state === "loading") &&
      !inspected.models.some((m) => m.name === targetRef.name)
    ) {
      if (input.deferCatalogRefresh && !input.requireConfiguredModel) {
        providerRuntime.scheduleBackgroundCatalogRefreshIfNeeded(extConfig, [inspected]);
      } else {
        await providerRuntime.registry.refreshCatalog(extConfig, inspected.id);
        inspectedInstances = await providerRuntime.registry.inspectInstances(extConfig, "en-US");
        cachedLanguageModelSelectors = listResolvedLanguageModelSelectors(inspectedInstances);
        inspected = inspectedInstances.find((inst) => inst.id === targetRef.providerId);
      }
    }
    if (!inspected) {
      unconfiguredError = new ProviderInstanceUnavailableError(
        targetRef.providerId,
        "contribution-missing",
        `Provider instance "${targetRef.providerId}" is not configured.`,
      );
      unconfiguredReason = unconfiguredError.message;
    } else if (!inspected.enabled || inspected.status === "unavailable") {
      unconfiguredError = new ProviderInstanceUnavailableError(
        targetRef.providerId,
        inspected.unavailableReason ??
          (!inspected.enabled ? "instance-disabled" : "activation-failed"),
        inspected.unavailableDetail,
      );
      unconfiguredReason = unconfiguredError.message;
    } else {
      const inspectedModel = inspected.models.find((m) => m.name === targetRef.name);
      if (!inspectedModel) {
        unconfiguredError = new ProviderModelNotFoundError(targetRef.providerId, targetRef.name);
        unconfiguredReason = unconfiguredError.message;
      } else {
        const defaultDisplayName = inspected.contribution?.defaultDisplayName ?? inspected.id;
        const prefs = inspectedModel.preferences;
        const selection: ModelKnobSelection = {
          ...(prefs?.effort !== undefined ? { effort: prefs.effort } : {}),
          ...(prefs?.thinkingEnabled !== undefined
            ? { thinkingEnabled: prefs.thinkingEnabled }
            : {}),
          ...(prefs?.serviceTier !== undefined ? { serviceTier: prefs.serviceTier } : {}),
          ...(prefs?.mode !== undefined ? { mode: prefs.mode } : {}),
          ...(input.effort !== undefined ? { effort: input.effort } : {}),
        };
        extensionBinding = {
          config: extConfig,
          extensionId: inspected.extensionId,
          providerId: inspected.provider,
          instanceId: inspected.id,
          modelName: inspectedModel.name,
          defaultDisplayName,
          profile: inspectedModel.profile,
          selection,
          webFetchEnabled,
        };
        hostPromptProviderId = defaultDisplayName;
      }
    }
  }

  if (input.requireConfiguredModel) {
    if (unconfiguredError) {
      throw unconfiguredError;
    }
    if (unconfiguredReason) {
      throw new Error(unconfiguredReason);
    }
    const readiness = evaluateProviderModelReadiness(inspectedInstances, targetRef);
    if (!readiness.ready) {
      if (readiness.reason === "credentials-missing") {
        throw new Error("Provider credentials are not configured. Run --setup again.");
      }
      if (readiness.reason === "instance-disabled" || readiness.reason === "instance-unavailable") {
        throw new ProviderInstanceUnavailableError(
          targetRef?.providerId ?? "",
          readiness.unavailableReason ?? "activation-failed",
          readiness.unavailableDetail,
        );
      }
      throw new Error("No active model configured.");
    }
  }

  const promptCacheKey = input.promptCacheKey ?? deriveSessionPromptCacheKey(sessionId);
  let latest: ComposerPredictionContext | undefined;
  const chat: ProviderChatCapability = extensionBinding
    ? {
        streamTurn(req) {
          // Capture before asset paths are rebound to request-scoped handles.
          const snapshot: ComposerPredictionContext | undefined =
            req.purpose === "agent"
              ? {
                  model: req.model,
                  knobs: req.knobs,
                  system: req.system,
                  messages: req.messages,
                  tools: req.tools,
                  ...(req.maxOutputTokens !== undefined
                    ? { maxOutputTokens: req.maxOutputTokens }
                    : {}),
                  ...(req.promptCacheKey ? { promptCacheKey: req.promptCacheKey } : {}),
                }
              : undefined;
          if (snapshot) latest = snapshot;
          const bound = allowMessageAssets(req.messages, (assetInput) =>
            providerRuntime.assets.allowRequestAsset(assetInput),
          );
          const latestInputTokens = getLatestInputTokens();
          const stream = providerRuntime.registry.streamChatTurn(extensionBinding.config, {
            instanceId: extensionBinding.instanceId,
            modelName: req.model.name,
            purpose: req.purpose,
            ...(req.purpose === "composer-prediction"
              ? { resolvedModel: { profile: req.model.profile, knobs: req.knobs } }
              : {}),
            ...(snapshot
              ? {
                  onResolvedModel: ({ profile, knobs }) => {
                    snapshot.model = { name: req.model.name, profile };
                    snapshot.knobs = knobs;
                  },
                }
              : {}),
            system: req.system,
            messages: bound.messages,
            tools: req.tools,
            ...(req.maxOutputTokens !== undefined ? { maxOutputTokens: req.maxOutputTokens } : {}),
            ...(req.promptCacheKey !== undefined ? { promptCacheKey: req.promptCacheKey } : {}),
            ...(latestInputTokens !== undefined ? { lastInputTokens: latestInputTokens } : {}),
            ...(req.purpose === "utility"
              ? { knobsOverride: {} }
              : input.effort !== undefined
                ? { knobsOverride: extensionBinding.selection }
                : {}),
            signal: req.signal,
          });
          return (async function* () {
            try {
              for await (const chunk of stream) {
                if (
                  snapshot &&
                  chunk.type === "finish" &&
                  !chunk.result.assistant.toolCalls?.length
                ) {
                  snapshot.messages = [
                    ...req.messages,
                    {
                      ...chunk.result.assistant,
                      ...(chunk.result.providerState
                        ? { providerState: chunk.result.providerState }
                        : {}),
                    },
                  ];
                }
                yield chunk;
              }
            } finally {
              bound.release();
            }
          })();
        },
      }
    : {
        streamTurn(): AsyncIterable<never> {
          return {
            [Symbol.asyncIterator]() {
              return {
                next() {
                  return Promise.reject(
                    unconfiguredError ??
                      new Error(unconfiguredReason ?? "No active model configured."),
                  );
                },
              };
            },
          };
        },
      };

  const transportConfig: ProviderRuntimeConfig = {
    instanceId: extensionBinding?.instanceId ?? targetRef?.providerId ?? "",
    model: extensionBinding?.modelName ?? targetRef?.name ?? "",
    providerDisplayName: extensionBinding?.defaultDisplayName ?? targetRef?.providerId ?? "",
    profile: extensionBinding?.profile,
    resolveKnobs: extensionBinding
      ? (inputTokens) =>
          resolveEffectiveKnobs({
            profile: extensionBinding.profile,
            selection: extensionBinding.selection,
            ...(inputTokens !== undefined ? { lastInputTokens: inputTokens } : {}),
          })
      : () => ({}),
    chat,
    ...(promptCacheKey !== undefined ? { promptCacheKey } : {}),
    webFetchEnabled,
  };

  const activeMcpProvider: ActiveMcpProviderContext | undefined = extensionBinding
    ? {
        extensionId: extensionBinding.extensionId,
        providerId: extensionBinding.providerId,
        instanceId: extensionBinding.instanceId,
      }
    : undefined;

  return {
    extConfig,
    webFetchEnabled,
    ...(extensionBinding ? { extensionBinding } : {}),
    ...(activeMcpProvider ? { activeMcpProvider } : {}),
    ...(hostPromptProviderId ? { hostPromptProviderId } : {}),
    ...(unconfiguredReason ? { unconfiguredReason } : {}),
    ...(unconfiguredError ? { unconfiguredError } : {}),
    transportConfig,
    lastAgentRequest: () => latest,
    getLanguageModelSelectors: () => cachedLanguageModelSelectors,
    refreshLanguageModelSelectors,
    clearLanguageModelSelectors: () => {
      cachedLanguageModelSelectors = [];
    },
  };
}
