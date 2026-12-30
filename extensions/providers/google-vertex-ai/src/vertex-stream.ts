import { isToolPrefixFork } from "@spiritagent/provider";
import type { LanguageModel, ModelMessage } from "ai";

import {
  isJsonObject,
  ProviderContractError,
  type JsonObject,
  type JsonValue,
  type ModelProfile,
  type ProviderAssetsAccessor,
  type ProviderAssistantMessage,
  type ProviderError,
  type ProviderInstanceContext,
  type ProviderJsonSchemaRequest,
  type ProviderJsonSchemaResult,
  type ProviderMessage,
  type ProviderStreamEvent,
  type ProviderTurnRequest,
} from "@spiritagent/provider";
import { asRecord } from "@spiritagent/provider/helpers";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";
import {
  classifyPresetError,
  generateAiSdkJsonSchema,
  providerMessagesToAiSdkMessages,
  streamAiSdkTurn,
  type ExtractProviderStateInput,
} from "@spiritagent/provider/presets/stream-bridge";

function extractBareGeminiModelId(model: string): string {
  const normalized = model.trim().toLowerCase();
  const slashIndex = normalized.lastIndexOf("/");
  return slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
}

function parseGeminiMajorVersion(model: string): number | undefined {
  const bareId = extractBareGeminiModelId(model);
  const match = /^gemini-(\d+)/u.exec(bareId);
  if (!match) {
    return undefined;
  }
  const major = Number(match[1]);
  return Number.isInteger(major) ? major : undefined;
}

function usesGeminiThinkingLevel(model: string): boolean {
  const major = parseGeminiMajorVersion(model);
  if (major !== undefined && major >= 3) {
    return true;
  }
  return /^gemini-helium(?:$|[-_.])/u.test(extractBareGeminiModelId(model));
}

/**
 * Gemini thinking configuration: Gemini 3+ and unversioned Gemini Helium speak `thinkingLevel`;
 * earlier generations speak `thinkingBudget`.
 */
export function buildGeminiThinkingConfigForEffort(
  model: string,
  effort: string | undefined,
): Record<string, unknown> | undefined {
  if (effort === undefined) {
    return undefined;
  }

  if (usesGeminiThinkingLevel(model)) {
    switch (effort) {
      case "minimal":
        return { thinkingLevel: "minimal" };
      case "low":
      case "medium":
      case "high":
      case "xhigh":
        return { thinkingLevel: effort, includeThoughts: true };
      default:
        return undefined;
    }
  }

  switch (effort) {
    case "none":
      return { thinkingBudget: 0 };
    case "low":
      return { thinkingBudget: 1024, includeThoughts: true };
    case "medium":
      return { thinkingBudget: 4096, includeThoughts: true };
    case "high":
      return { thinkingBudget: 8192, includeThoughts: true };
    default:
      return undefined;
  }
}

const GEMINI_LOWEST_EFFORT_ORDER = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

/**
 * Some Gemini models reject a zero budget or minimal thinking level. When thinking is off,
 * use the lowest effort the model accepts.
 */
export function resolveLowestAllowedVertexGeminiEffort(
  modelName: string,
  profile?: ModelProfile,
): string | undefined {
  const allowed = profile?.effort?.values ?? describeModelFromKnowledge(modelName)?.effort?.values;
  if (allowed && allowed.length > 0) {
    for (const candidate of GEMINI_LOWEST_EFFORT_ORDER) {
      if (allowed.includes(candidate)) {
        return candidate;
      }
    }
    return allowed[0];
  }
  const major = parseGeminiMajorVersion(modelName);
  if (major === undefined) {
    return undefined;
  }
  return major >= 3 ? "low" : "none";
}

export function buildVertexTurnProviderOptions(
  request: ProviderTurnRequest,
): Record<string, Record<string, unknown>> | undefined {
  const effectiveEffort =
    request.knobs.effort !== undefined
      ? request.knobs.effort
      : request.knobs.thinking === false
        ? resolveLowestAllowedVertexGeminiEffort(request.model.name, request.model.profile)
        : undefined;

  const thinkingConfig = buildGeminiThinkingConfigForEffort(request.model.name, effectiveEffort);
  if (!thinkingConfig) {
    return undefined;
  }
  return {
    vertex: {
      thinkingConfig,
    },
  };
}

export function classifyVertexError(raw: unknown, aborted: boolean): ProviderError {
  return classifyPresetError(raw, {
    aborted,
    defaultMessage: "Google Vertex AI request failed.",
  });
}

function extractThoughtSignature(metadata: unknown): string | undefined {
  const meta = asRecord(metadata);
  if (!meta) {
    return undefined;
  }
  for (const key of ["vertex", "google"] as const) {
    const ns = asRecord(meta[key]);
    if (ns && typeof ns.thoughtSignature === "string" && ns.thoughtSignature.length > 0) {
      return ns.thoughtSignature;
    }
  }
  return undefined;
}

interface ParsedVertexReasoningPart {
  type: "reasoning";
  text: string;
  thoughtSignature?: string;
}

function readProducerScopedVertexData(
  msg: ProviderAssistantMessage,
  producerScope?: { instanceId: string; model: string },
): JsonObject | undefined {
  if (
    !producerScope ||
    !msg.providerState ||
    msg.providerState.producer.instanceId !== producerScope.instanceId ||
    msg.providerState.producer.model !== producerScope.model
  ) {
    return undefined;
  }
  return msg.providerState.data;
}

function parseVertexReasoningParts(data: JsonObject): ParsedVertexReasoningPart[] {
  const reasoningParts: ParsedVertexReasoningPart[] = [];
  if (Array.isArray(data.reasoningParts)) {
    for (const raw of data.reasoningParts) {
      if (!isJsonObject(raw) || raw.type !== "reasoning") {
        continue;
      }
      const text = typeof raw.text === "string" ? raw.text : "";
      const thoughtSignature =
        typeof raw.thoughtSignature === "string" && raw.thoughtSignature.length > 0
          ? raw.thoughtSignature
          : undefined;
      if (text.length === 0 && thoughtSignature === undefined) {
        continue;
      }
      reasoningParts.push({
        type: "reasoning",
        text,
        ...(thoughtSignature !== undefined ? { thoughtSignature } : {}),
      });
    }
  }
  return reasoningParts;
}

function extractVertexProviderState(input: ExtractProviderStateInput): JsonObject | undefined {
  const toolCallSignatures: Record<string, string> = {};
  for (const [toolCallId, metadata] of input.toolCallMetadata) {
    const sig = extractThoughtSignature(metadata);
    if (sig !== undefined) {
      toolCallSignatures[toolCallId] = sig;
    }
  }

  const storedReasoningParts: JsonValue[] = [];
  if (Array.isArray(input.reasoning)) {
    for (const rawPart of input.reasoning as readonly unknown[]) {
      const partObj = asRecord(rawPart);
      if (!partObj || partObj.type !== "reasoning") {
        continue;
      }
      const text = typeof partObj.text === "string" ? partObj.text : "";
      const thoughtSignature = extractThoughtSignature(
        partObj.providerMetadata ?? partObj.providerOptions,
      );
      if (thoughtSignature !== undefined) {
        storedReasoningParts.push({
          type: "reasoning",
          text,
          thoughtSignature,
        });
      }
    }
  }

  const stateData: JsonObject = {};
  if (Object.keys(toolCallSignatures).length > 0) {
    stateData.toolCallSignatures = toolCallSignatures;
  }
  if (storedReasoningParts.length > 0) {
    stateData.reasoningParts = storedReasoningParts;
  }
  return Object.keys(stateData).length > 0 ? stateData : undefined;
}

export async function buildVertexModelMessages(input: {
  system?: readonly string[];
  messages: readonly ProviderMessage[];
  assets: ProviderAssetsAccessor;
  producerScope?: { instanceId: string; model: string };
}): Promise<ModelMessage[]> {
  // Per-turn WeakMap caches avoid O(K^2) re-parsing of providerState across tool calls on the
  // same assistant message while guaranteeing zero stale state across turns.
  const scopedDataCache = new WeakMap<ProviderAssistantMessage, JsonObject | null>();
  const reasoningPartsCache = new WeakMap<
    ProviderAssistantMessage,
    readonly ParsedVertexReasoningPart[] | null
  >();

  const getScopedData = (msg: ProviderAssistantMessage): JsonObject | undefined => {
    const cached = scopedDataCache.get(msg);
    if (cached !== undefined) {
      return cached ?? undefined;
    }
    const data = readProducerScopedVertexData(msg, input.producerScope);
    scopedDataCache.set(msg, data ?? null);
    return data;
  };

  return providerMessagesToAiSdkMessages({
    ...(input.system ? { system: input.system } : {}),
    messages: input.messages,
    assets: input.assets,
    replayForeignReasoning: false,
    resolveAssistantReasoningParts: (msg) => {
      let parsedParts = reasoningPartsCache.get(msg);
      if (parsedParts === undefined) {
        const data = getScopedData(msg);
        parsedParts = data ? parseVertexReasoningParts(data) : null;
        reasoningPartsCache.set(msg, parsedParts);
      }
      if (!parsedParts || parsedParts.length === 0) {
        return undefined;
      }
      return parsedParts.map((rp) => ({
        type: "reasoning" as const,
        text: rp.text,
        ...(rp.thoughtSignature !== undefined
          ? { providerOptions: { vertex: { thoughtSignature: rp.thoughtSignature } } }
          : {}),
      }));
    },
    resolveToolCallProviderOptions: (msg, toolCallId) => {
      const data = getScopedData(msg);
      const signatures = data?.toolCallSignatures;
      if (!isJsonObject(signatures) || !Object.hasOwn(signatures, toolCallId)) {
        return undefined;
      }
      const sig = signatures[toolCallId];
      return typeof sig === "string" && sig.length > 0
        ? { vertex: { thoughtSignature: sig } }
        : undefined;
    },
  });
}

export async function* streamVertexTurn(options: {
  ctx: ProviderInstanceContext;
  request: ProviderTurnRequest;
  model: LanguageModel;
}): AsyncIterable<ProviderStreamEvent> {
  const { ctx, request, model } = options;

  let messages: ModelMessage[];
  try {
    messages = await buildVertexModelMessages({
      system: request.system,
      messages: request.messages,
      assets: ctx.assets,
      producerScope: {
        instanceId: ctx.instanceId,
        model: request.model.name,
      },
    });
  } catch (error) {
    yield { type: "error", error: classifyVertexError(error, request.signal.aborted) };
    return;
  }

  const providerOptions = buildVertexTurnProviderOptions(request);

  yield* streamAiSdkTurn({
    ctx,
    request,
    model,
    messages,
    ...(isToolPrefixFork(request.purpose) ? { toolChoice: "none" } : {}),
    ...(providerOptions ? { providerOptions } : {}),
    defaultErrorMessage: "Google Vertex AI request failed.",
    extractProviderState: extractVertexProviderState,
  });
}

export async function generateVertexJsonSchema(options: {
  ctx: ProviderInstanceContext;
  request: ProviderJsonSchemaRequest;
  model: LanguageModel;
}): Promise<ProviderJsonSchemaResult> {
  const { ctx, request, model } = options;
  let messages: ModelMessage[];
  try {
    messages = await buildVertexModelMessages({
      ...(request.system ? { system: request.system } : {}),
      messages: request.messages,
      assets: ctx.assets,
    });
  } catch (error) {
    throw new ProviderContractError(classifyVertexError(error, request.signal.aborted), {
      cause: error,
    });
  }

  const providerOptions = buildVertexTurnProviderOptions({
    purpose: request.purpose,
    model: request.model,
    knobs: request.knobs ?? {},
    system: request.system ?? [],
    messages: request.messages,
    tools: [],
    ...(request.maxOutputTokens !== undefined ? { maxOutputTokens: request.maxOutputTokens } : {}),
    signal: request.signal,
  });

  return generateAiSdkJsonSchema({
    ctx,
    request,
    model,
    messages,
    ...(providerOptions ? { providerOptions } : {}),
    defaultErrorMessage: "Google Vertex AI request failed.",
  });
}
