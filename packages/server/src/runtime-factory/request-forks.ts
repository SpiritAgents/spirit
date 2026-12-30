import {
  llmMessagesToProviderMessages,
  llmMessageTextContent,
  sampleComposerPrediction,
  sampleProcessGroupTitle,
  type ProcessGroupTitleInput,
  sampleSessionTitle,
  sampleWorktreeNames,
  stateMessagesToNeutral,
  type ForkRequestContext,
  type LlmMessage,
} from "@spiritagent/agent-core";
import type { HostToolExecutorProxy } from "@spiritagent/agent-core/host-bridge";
import { modelRefsEqual } from "@spiritagent/config";
import { computeInstanceConfigHash } from "@spiritagent/provider-host";
import type { StoredRequestSource } from "@spiritagent/sessions/store/session-store";
import {
  localWorktreeNames,
  normalizeGeneratedWorktreeNames,
} from "@spiritagent/workspace/worktree-naming";
import type { DaemonProviderRuntime } from "../provider-runtime.js";
import { forkSession } from "../session-fork.js";
import type { ResolvedProviderSession } from "./provider-binding.js";
import type { RuntimeStateFactories } from "./state-export.js";

// A retry can trim history, and an interrupted turn can leave local messages
// the provider never saw. Only reuse a suffix covered by the actual request.
function coveredHistoryStart(history: readonly LlmMessage[], request: ForkRequestContext) {
  let cursor = request.messages.length;
  let start = history.length;
  for (let i = history.length - 1; i >= 0; i--) {
    const entry = history[i]!;
    if (entry.role !== "user" && entry.role !== "assistant") continue;
    const text = llmMessageTextContent(entry.content).trim();
    if (!text) continue;
    let matched = false;
    while (cursor > 0) {
      const message = request.messages[--cursor]!;
      if (message.role !== "user" && message.role !== "assistant") continue;
      const sent = message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      if (!sent.trim()) continue;
      matched = message.role === entry.role && sent.includes(text);
      break;
    }
    if (!matched) break;
    start = i;
  }
  return start;
}

interface RequestForkOptions {
  sessionId: string;
  nativeTitle?: Promise<string | undefined>;
  providerSession: ResolvedProviderSession;
  providerRuntime: DaemonProviderRuntime;
  stateFactories: RuntimeStateFactories;
  toolExecutor: HostToolExecutorProxy;
  lastInputTokens: () => number | undefined;
}

export function createRequestForks(input: RequestForkOptions) {
  const { sessionId, providerSession } = input;
  const config = providerSession.transportConfig;
  const instance = providerSession.extConfig.providers.find(
    (entry) => entry.id === config.instanceId,
  );
  const instanceHash = instance && computeInstanceConfigHash(instance);

  function canReuse(source?: StoredRequestSource): source is StoredRequestSource {
    return (
      !!source &&
      !providerSession.extensionBinding?.directOperation &&
      !providerSession.extensionBinding?.harness &&
      source.instanceHash === instanceHash &&
      modelRefsEqual(source.model, providerSession.modelRef)
    );
  }

  async function validatedFork(capture: () => ForkRequestContext) {
    if (
      !providerSession.extensionBinding ||
      providerSession.extensionBinding.directOperation ||
      providerSession.extensionBinding.harness
    )
      return;
    // An archive import can clear the completed request and replace the history
    // at its saved offsets. Capture that prefix before reading config.
    const snapshot = capture();
    try {
      const current = await input.providerRuntime.readExtensionConfigOrEmpty();
      if (!(await providerSession.needsRebind(current, snapshot))) return snapshot;
    } catch {
      return;
    }
  }

  function fork(context: ForkRequestContext): ForkRequestContext {
    const promptCacheKey = context.promptCacheKey ?? config.promptCacheKey;
    const { snapshot, promptCacheKey: key } = forkSession({
      sourceSessionId: sessionId,
      target: "ephemeral",
      ...(promptCacheKey ? { promptCacheKey } : {}),
      snapshot: () => context,
    });
    return { ...snapshot, promptCacheKey: key };
  }

  function settled(
    history: readonly LlmMessage[],
    source?: ForkRequestContext,
    route?: StoredRequestSource,
  ) {
    // A draft may not have sent anything. Cancellation repairs missing tool results,
    // while compaction and rewind replace history. Use the current settled messages.
    const state = input.stateFactories.createContinuationState([...history]);
    const { system, messages } = stateMessagesToNeutral(state);
    const configured = config.systemPrompts ?? [];
    // Keep the provider and agent prompts from the parent. The remaining system
    // messages belong to history and can include attachments reserved for retry.
    const forkSystem = source
      ? [...source.system.slice(0, configured.length + 1), ...system.slice(1)]
      : [...configured, ...system];
    return fork({
      model: source?.model ?? { name: config.model, profile: config.profile },
      knobs: source?.knobs ?? route?.knobs ?? config.resolveKnobs(input.lastInputTokens()),
      system: route && source ? source.system : forkSystem,
      messages: llmMessagesToProviderMessages(messages, {
        currentInstanceId: config.instanceId,
        ...(config.resolveAssetRef ? { resolveAssetRef: config.resolveAssetRef } : {}),
      }),
      tools: source?.tools ?? [...input.toolExecutor.toolDefinitionsJson()],
      ...(config.maxOutputTokens !== undefined ? { maxOutputTokens: config.maxOutputTokens } : {}),
    });
  }

  async function summaryFork(history: readonly LlmMessage[]) {
    const context = await validatedFork(() => settled(history, providerSession.lastAgentRequest()));
    if (!context) throw new Error("The model is unavailable or changed before compaction.");
    return context;
  }

  function bind(history: () => readonly LlmMessage[]) {
    function fromSource(useCompletedRequest: boolean, route?: StoredRequestSource) {
      const source = route && providerSession.lastAgentRequest();
      if (useCompletedRequest && source?.messages.at(-1)?.role === "assistant") return fork(source);
      return settled(route ? history().slice(route.start, route.end) : [], source, route);
    }

    return {
      clearAgentRequest: providerSession.clearAgentRequest,
      captureRequestSource(): StoredRequestSource | undefined {
        const request = providerSession.lastAgentRequest();
        if (!instanceHash || !request || request.messages.at(-1)?.role !== "assistant") return;
        const messages = history();
        const start = coveredHistoryStart(messages, request);
        if (start === messages.length) return;
        return {
          model: { providerId: config.instanceId, name: request.model.name },
          instanceHash,
          knobs: request.knobs,
          start,
          end: messages.length,
        };
      },
      captureProcessGroupSampler() {
        const source = providerSession.readyAgentRequest();
        if (
          !source ||
          !providerSession.extensionBinding ||
          providerSession.extensionBinding.directOperation ||
          providerSession.extensionBinding.harness
        )
          return;
        return async (input: ProcessGroupTitleInput, signal: AbortSignal) => {
          const context = await validatedFork(() => fork(source));
          if (!context || signal.aborted) return;
          return (await sampleProcessGroupTitle(config.chat, context, input, signal)).title;
        };
      },
      async predictComposerMessage(
        signal: AbortSignal,
        useCompletedRequest: boolean,
        route?: StoredRequestSource,
      ) {
        const context =
          canReuse(route) && (await validatedFork(() => fromSource(useCompletedRequest, route)));
        if (!context) return { outcome: "cancelled" as const, suggestion: null };
        return sampleComposerPrediction(config.chat, context, signal);
      },
      cancelPendingRequestFork: providerSession.cancelPendingRequestFork,
      async generateSessionTitle(signal: AbortSignal) {
        if (input.nativeTitle) {
          if (signal.aborted) return;
          return new Promise<string | undefined>((resolve) => {
            const abort = () => resolve(undefined);
            signal.addEventListener("abort", abort, { once: true });
            void input.nativeTitle!.then((title) => {
              signal.removeEventListener("abort", abort);
              resolve(title);
            });
          });
        }
        if (
          providerSession.extensionBinding?.directOperation ||
          providerSession.extensionBinding?.harness
        )
          return undefined;
        const submitted = await providerSession.nextAgentRequest(signal);
        if (!submitted || signal.aborted) return undefined;
        const context = await validatedFork(() => fork(submitted));
        if (!context || signal.aborted) return undefined;
        return sampleSessionTitle(config.chat, context, signal);
      },
      async generateWorktreeNames(
        request: {
          task: string;
          baseBranch: string;
          repoRoot: string;
          signal?: AbortSignal;
        },
        route?: StoredRequestSource,
      ) {
        const signal = request.signal ?? new AbortController().signal;
        signal.throwIfAborted();
        // An existing thread can derive the task from its title. A switched
        // provider must not receive that text before a new foreground request.
        if ((route || history().length) && !canReuse(route)) return localWorktreeNames();
        try {
          const context = await validatedFork(() => fromSource(true, route));
          signal.throwIfAborted();
          if (!context) return localWorktreeNames();
          const names = await sampleWorktreeNames(config.chat, context, request, signal);
          return normalizeGeneratedWorktreeNames(names);
        } catch {
          // Naming is optional. A tool preview or a malformed answer must not
          // prevent the user's worktree from being created.
          signal.throwIfAborted();
          return localWorktreeNames();
        }
      },
    };
  }

  return { summaryFork, bind };
}
