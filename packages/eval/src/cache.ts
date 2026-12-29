import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

import {
  buildBuiltinHostToolDefinitions,
  buildCodeModeToolDescriptors,
  buildExecuteHostToolDefinition,
  buildToolAgentHostPrompt,
  deriveSessionPromptCacheKey,
  sampleComposerPrediction,
  type ComposerPredictionResult,
  type ForkRequestContext,
  type ProviderRuntimeConfig,
} from "@spiritagent/agent-core";

type Usage = NonNullable<ComposerPredictionResult["usage"]>;

interface CacheObservations {
  sameTools: boolean;
  selectionDisabled: boolean;
  responseKeyMatches: boolean | null;
  hasCacheReadTokens: boolean;
  hasReasoningTokens: boolean;
}

export interface CacheEvalTarget {
  chat: ProviderRuntimeConfig["chat"];
  providerDisplayName: string;
  knobs: ForkRequestContext["knobs"];
  /** Adapters compare private wire values in memory. Only export boolean observations. */
  observations?: () => Promise<CacheObservations>;
}

function contextFor(target: CacheEvalTarget, model: string): ForkRequestContext {
  const tools = buildBuiltinHostToolDefinitions({
    shellDisplayName: "zsh",
    commandParameterDescription: "Shell command to run.",
    backgroundTasksEnabled: true,
  });
  const text = [
    `Isolated prefix test ${randomUUID()}. No actions. Do not use tools. Respond with OK only.`,
    ...Array.from({ length: 178 }, (_, i) => `Neutral measurement record ${i} remains unchanged.`),
    "Reply only OK. Do not call tools.",
  ].join("\n");
  return {
    model: { name: model, profile: undefined },
    knobs: target.knobs,
    promptCacheKey: deriveSessionPromptCacheKey(randomUUID())!,
    system: [buildToolAgentHostPrompt(model, target.providerDisplayName)],
    messages: [{ role: "user", content: [{ type: "text", text }] }],
    tools: [
      buildExecuteHostToolDefinition({
        nonLazyTools: buildCodeModeToolDescriptors({ nonLazyFunctionDefinitions: tools }),
        hasLazyTools: false,
        backgroundTasksEnabled: true,
      }),
    ],
  };
}

async function sampleAgent(
  chat: CacheEvalTarget["chat"],
  context: ForkRequestContext,
  signal: AbortSignal,
) {
  for await (const event of chat.streamTurn({ ...context, purpose: "agent", signal })) {
    if (event.type === "finish") {
      const { assistant, finishReason, usage } = event.result;
      if (
        finishReason !== "stop" ||
        assistant.toolCalls?.length ||
        assistant.content.some((part) => part.type === "tool-call" || part.type === "provider-tool")
      )
        break;
      return usage;
    }
    if (event.type !== "text-delta" && event.type !== "reasoning-delta" && event.type !== "usage")
      break;
  }
  throw new Error("Incomplete or non-text agent sample.");
}

function counts(usage: Usage, wire?: CacheObservations) {
  const { inputTokens, outputTokens, cacheWriteTokens } = usage;
  // SDKs may normalize absent token details to zero.
  const reasoningTokens = wire && !wire.hasReasoningTokens ? undefined : usage.reasoningTokens;
  const cacheReadTokens = wire && !wire.hasCacheReadTokens ? undefined : usage.cacheReadTokens;
  for (const value of [
    inputTokens,
    outputTokens,
    reasoningTokens,
    cacheReadTokens,
    cacheWriteTokens,
  ]) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
      throw new Error("Invalid usage.");
  }
  return {
    inputTokens,
    outputTokens,
    reasoningTokens: reasoningTokens ?? null,
    cacheReadTokens: cacheReadTokens ?? null,
    cacheWriteTokens: cacheWriteTokens ?? null,
    hitRate:
      inputTokens > 0 && cacheReadTokens !== undefined ? cacheReadTokens / inputTokens : null,
  };
}

/** A fixed transcript keeps model output, execution and persistence out of the next sample. */
export async function* runCacheEval(target: CacheEvalTarget, model: string, intervalMs = 0) {
  const context = contextFor(target, model);
  let nextStart = 0;
  for (const step of ["first", "repeat", "append", "prediction"] as const) {
    if (nextStart > Date.now()) await wait(nextStart - Date.now());
    nextStart = Date.now() + intervalMs;
    const signal = AbortSignal.timeout(45_000);
    if (step === "append" || step === "prediction") {
      context.messages = [
        ...context.messages,
        { role: "assistant", content: [{ type: "text", text: "OK" }] },
      ];
    }
    if (step === "append") {
      context.messages.push({
        role: "user",
        content: [{ type: "text", text: "Repeat OK only. Do not use tools." }],
      });
    }
    let usage: Usage;
    if (step === "prediction") {
      const result = await sampleComposerPrediction(target.chat, context, signal);
      if (!result.usage || !["suggested", "abstained"].includes(result.outcome)) {
        throw new Error("Prediction failed or attempted a tool call.");
      }
      usage = result.usage;
    } else {
      usage = await sampleAgent(target.chat, context, signal);
    }
    const wire = await target.observations?.();
    yield {
      step,
      ...counts(usage, wire),
      ...(wire
        ? {
            sameTools: wire.sameTools === true,
            selectionDisabled: wire.selectionDisabled === true,
            responseKeyMatches:
              typeof wire.responseKeyMatches === "boolean" ? wire.responseKeyMatches : null,
          }
        : {}),
    };
  }
}
