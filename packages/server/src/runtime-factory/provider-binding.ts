import path from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  deriveSessionPromptCacheKey,
  type ForkRequestContext,
  type ActiveMcpProviderContext,
  type ProviderRuntimeConfig,
} from "@spiritagent/agent-core";
import { evaluateProviderModelReadiness } from "@spiritagent/api/provider-readiness";
import { isEmptyModelRef, resolveAgentsWebFetchExposure } from "@spiritagent/config";
import type { ExtensionSpiritConfigFile } from "@spiritagent/config/provider-config";
import {
  resolveEffectiveKnobs,
  resolveDirectModelCapability,
  supportsConversationModel,
  type ResolvedModelCapability,
  type EffectiveModelKnobs,
  type EffortToken,
  type ModelKnobSelection,
  type ProviderChatCapability,
  type ProviderMessage,
  type ProviderUsage,
  type ProviderUserContentPart,
  type ResolvedModelProfile,
} from "@spiritagent/provider";
import {
  computeInstanceConfigHash,
  modelKnobSelection,
  ProviderInstanceUnavailableError,
  ProviderModelNotFoundError,
} from "@spiritagent/provider-host";
import type { SessionUsage, StoredSessionModel } from "@spiritagent/sessions/store/session-store";
import { parseManagedGeneratedAssetReference } from "@spiritagent/workspace";

import type { DaemonProviderRuntime } from "../provider-runtime.js";
import { validateThreadModel } from "../thread-model.js";
import { updateUsage } from "./usage.js";

export interface ExtensionProviderSessionBinding {
  harness?: boolean;
  config: ExtensionSpiritConfigFile;
  extensionId: string;
  providerId: string;
  instanceId: string;
  modelName: string;
  defaultDisplayName: string;
  profile: ResolvedModelProfile | undefined;
  directOperation?: ResolvedModelCapability;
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
  recordUsage?: (entry: SessionUsage) => void;
  sessionId: string;
  providerRuntime: DaemonProviderRuntime;
  modelRef?: StoredSessionModel;
  effort?: EffortToken;
  requireConfiguredModel?: boolean;
  expectedInstanceHash?: string;
  dreamCollector?: { knobs?: EffectiveModelKnobs };
  deferCatalogRefresh?: boolean;
  getLatestInputTokens: () => number | undefined;
  promptCacheKey?: string;
}

export interface ResolvedProviderSession {
  modelRef?: StoredSessionModel;
  extConfig: ExtensionSpiritConfigFile;
  webFetchEnabled: boolean;
  extensionBinding?: ExtensionProviderSessionBinding;
  activeMcpProvider?: ActiveMcpProviderContext;
  hostPromptProviderId?: string;
  unconfiguredReason?: string;
  unconfiguredError?: Error;
  transportConfig: ProviderRuntimeConfig;
  needsRebind(
    config: ExtensionSpiritConfigFile | undefined,
    fork?: ForkRequestContext,
  ): Promise<boolean>;
  lastAgentRequest: () => ForkRequestContext | undefined;
  clearAgentRequest(): void;
  nextAgentRequest(signal: AbortSignal): Promise<ForkRequestContext | undefined>;
  cancelPendingRequestFork(): void;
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
  const requested: StoredSessionModel | undefined = input.modelRef ?? extConfig.activeModel;
  const instance = extConfig.providers.find((entry) => entry.id === requested?.providerId);
  const instanceHash = instance && computeInstanceConfigHash(instance);
  if (input.expectedInstanceHash && input.expectedInstanceHash !== instanceHash)
    throw new Error("The selected provider changed. Retry the request.");
  // Keep a saved connection pinned, including while the thread is open for inspection
  // with a missing or reconfigured provider. A subsequent send still needs consent.
  const pinned =
    requested && !requested.instanceHash && instanceHash
      ? { ...requested, instanceHash }
      : requested;
  const targetRef =
    pinned && input.effort !== undefined
      ? { ...pinned, options: { ...pinned.options, effort: input.effort } }
      : pinned && { ...pinned };
  let checkedRevision = providerRuntime.stateRevision;
  let checkedInstance = instance;
  let inspectedInstances = await providerRuntime.registry.inspectInstances(extConfig, "en-US");
  if (configReadError) {
    unconfiguredReason = `Invalid configuration: ${configReadError}`;
  } else if (!targetRef || isEmptyModelRef(targetRef)) {
    unconfiguredReason = "No active model configured.";
  } else if (targetRef.instanceHash && instanceHash && targetRef.instanceHash !== instanceHash) {
    unconfiguredError = new Error("The selected provider changed. Select the model again.");
    unconfiguredReason = unconfiguredError.message;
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
        if (
          inspected.contribution?.capabilities.includes("harness") &&
          targetRef.options?.mode !== undefined
        ) {
          const options = { ...targetRef.options };
          delete options.mode;
          targetRef.options = options;
        }
        const selection = {
          ...modelKnobSelection(inspectedModel.preferences),
          ...targetRef.options,
        };
        if (targetRef.selectedByThread) {
          // A saved selection can become incompatible while the thread is closed.
          // Keep its history readable without silently dropping the selected options.
          try {
            validateThreadModel(
              targetRef,
              inspectedModel.profile,
              inspected.modelCapabilities,
              selection,
              getLatestInputTokens(),
            );
          } catch (error) {
            unconfiguredError = error instanceof Error ? error : new Error(String(error));
            unconfiguredReason = unconfiguredError.message;
          }
        }
        const directOperation = resolveDirectModelCapability(
          inspectedModel.profile,
          inspected.modelCapabilities,
        );
        const harness =
          inspected.contribution?.capabilities.includes("harness") && !directOperation;
        if (input.dreamCollector && (directOperation || harness)) {
          throw new Error("The source model no longer supports conversation turns.");
        }
        if (
          !supportsConversationModel(inspectedModel, {
            capabilities: inspected.contribution?.capabilities ?? [],
            modelCapabilities: inspected.modelCapabilities,
          })
        ) {
          unconfiguredError = new Error(
            `Model "${targetRef.name}" has no enabled conversation or generation capability.`,
          );
          unconfiguredReason = unconfiguredError.message;
        }
        if (!unconfiguredError) {
          extensionBinding = {
            ...(harness ? { harness: true } : {}),
            ...(directOperation ? { directOperation } : {}),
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
  const dreamKnobs = input.dreamCollector?.knobs;
  let latest: ForkRequestContext | undefined;
  let pendingFork: ((context?: ForkRequestContext) => void) | undefined;
  const chat: ProviderChatCapability = extensionBinding
    ? {
        streamTurn(req) {
          // Capture before asset paths are rebound to request-scoped handles.
          const snapshot: ForkRequestContext | undefined =
            req.purpose === "agent" && !input.dreamCollector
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
          const bound = allowMessageAssets(req.messages, (assetInput) =>
            providerRuntime.assets.allowRequestAsset(assetInput),
          );
          const latestInputTokens = getLatestInputTokens();
          const startedAtUnixMs = Date.now();
          const purpose =
            req.purpose === "agent" && input.dreamCollector ? "dream-collector" : req.purpose;
          let resolvedKnobs = req.knobs;
          const stream = providerRuntime.registry.streamChatTurn(extensionBinding.config, {
            instanceId: extensionBinding.instanceId,
            modelName: req.model.name,
            purpose,
            ...(req.purpose !== "utility" && (req.purpose !== "agent" || dreamKnobs)
              ? { resolvedModel: { profile: req.model.profile, knobs: req.knobs } }
              : {}),
            onResolvedModel: ({ profile, knobs }) => {
              resolvedKnobs = knobs;
              if (snapshot) {
                snapshot.model = { name: req.model.name, profile };
                snapshot.knobs = knobs;
              }
            },
            system: req.system,
            messages: bound.messages,
            tools: req.tools,
            ...(req.maxOutputTokens !== undefined ? { maxOutputTokens: req.maxOutputTokens } : {}),
            ...(req.promptCacheKey !== undefined ? { promptCacheKey: req.promptCacheKey } : {}),
            ...(latestInputTokens !== undefined ? { lastInputTokens: latestInputTokens } : {}),
            ...(req.purpose === "utility"
              ? { knobsOverride: {} }
              : targetRef?.options !== undefined
                ? { knobsOverride: extensionBinding.selection }
                : {}),
            signal: req.signal,
          });
          // Wait for the first provider event before reusing a submitted prefix. This
          // pins the resolved model and lets the foreground request populate the cache.
          const ready = snapshot && pendingFork;
          if (snapshot) latest = snapshot;
          return (async function* () {
            let usage: ProviderUsage | undefined;
            try {
              for await (const chunk of stream) {
                if (chunk.type === "usage") usage = updateUsage(usage, chunk.usage);
                if (chunk.type === "finish") usage = updateUsage(usage, chunk.result.usage);
                if (ready && ready === pendingFork) {
                  ready(chunk.type === "error" ? undefined : snapshot);
                }
                if (
                  snapshot &&
                  latest === snapshot &&
                  chunk.type === "finish" &&
                  !chunk.result.assistant.toolCalls?.length
                ) {
                  latest = {
                    ...snapshot,
                    messages: [
                      ...req.messages,
                      {
                        ...chunk.result.assistant,
                        ...(chunk.result.providerState
                          ? { providerState: chunk.result.providerState }
                          : {}),
                      },
                    ],
                  };
                }
                yield chunk;
              }
            } finally {
              if (ready && ready === pendingFork) ready();
              bound.release();
              if (usage)
                input.recordUsage?.({
                  startedAtUnixMs,
                  harness: "spirit",
                  providerId: extensionBinding.providerId,
                  instanceId: extensionBinding.instanceId,
                  model: req.model.name,
                  purpose,
                  knobs: resolvedKnobs,
                  usage,
                });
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
    resolveKnobs: dreamKnobs
      ? () => dreamKnobs
      : extensionBinding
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
    ...(targetRef && !isEmptyModelRef(targetRef) ? { modelRef: targetRef } : {}),
    extConfig,
    webFetchEnabled,
    ...(extensionBinding ? { extensionBinding } : {}),
    ...(activeMcpProvider ? { activeMcpProvider } : {}),
    ...(hostPromptProviderId ? { hostPromptProviderId } : {}),
    ...(unconfiguredReason ? { unconfiguredReason } : {}),
    ...(unconfiguredError ? { unconfiguredError } : {}),
    transportConfig,
    async needsRebind(config, fork) {
      if (!extensionBinding || !targetRef || !instance) return false;
      const next = config?.providers.find((entry) => entry.id === targetRef.providerId);
      const revision = providerRuntime.stateRevision;
      if (revision === checkedRevision && isDeepStrictEqual(next, checkedInstance)) return false;
      if (!config || !next || computeInstanceConfigHash(next) !== targetRef.instanceHash)
        throw new Error("The selected provider changed. Select the model again.");

      // The transport reads the protocol from its bound config, outside the resolved profile.
      if (
        instance.manualModels?.find((model) => model.name === targetRef.name)?.protocol !==
        next.manualModels?.find((model) => model.name === targetRef.name)?.protocol
      )
        return true;

      // A catalog update can change the operation without changing the provider or model ID.
      // Inspect just the selected provider and leave unrelated updates off the rebind path.
      const [provider] = await providerRuntime.registry.inspectInstances(
        { ...config, providers: [next] },
        "en-US",
      );
      const model = provider?.models.find((item) => item.name === targetRef.name);
      if (
        !provider ||
        !model ||
        !evaluateProviderModelReadiness([provider], targetRef).ready ||
        // A provider can first describe the model when resolving the parent
        // request. Validate the fork against that actual request profile.
        !isDeepStrictEqual(model.profile, fork ? fork.model.profile : extensionBinding.profile) ||
        (provider.contribution?.capabilities.includes("harness") === true &&
          !extensionBinding.directOperation) !== Boolean(extensionBinding.harness) ||
        !isDeepStrictEqual(
          resolveDirectModelCapability(model.profile, provider.modelCapabilities),
          extensionBinding.directOperation,
        ) ||
        !isDeepStrictEqual(
          { ...modelKnobSelection(model.preferences), ...targetRef.options },
          extensionBinding.selection,
        )
      )
        return true;
      if (!fork) {
        checkedRevision = revision;
        checkedInstance = next;
      }
      return false;
    },
    lastAgentRequest: () => latest,
    clearAgentRequest() {
      latest = undefined;
    },
    nextAgentRequest(signal) {
      if (signal.aborted) return Promise.resolve(undefined);
      pendingFork?.();
      return new Promise((resolve) => {
        const cancel = () => finish();
        const finish = (context?: ForkRequestContext) => {
          signal.removeEventListener("abort", cancel);
          pendingFork = undefined;
          resolve(context);
        };
        pendingFork = finish;
        signal.addEventListener("abort", cancel, { once: true });
      });
    },
    cancelPendingRequestFork() {
      pendingFork?.();
    },
  };
}
