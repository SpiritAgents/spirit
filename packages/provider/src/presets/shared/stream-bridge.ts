import { channel } from "node:diagnostics_channel";
import {
  generateText,
  jsonSchema,
  Output,
  streamText,
  tool,
  type LanguageModel,
  type ModelMessage,
  type ToolSet,
} from "ai";

import type {
  ProviderInstanceContext,
  ProviderJsonSchemaRequest,
  ProviderJsonSchemaResult,
  ProviderStreamEvent,
  ProviderTurnRequest,
  ProviderTurnResult,
} from "../../contract.js";
import { ProviderContractError } from "../../error.js";
import type {
  JsonObject,
  JsonValue,
  ProviderAssistantContentPart,
  ProviderError,
  ProviderFinishReason,
  ProviderStateEnvelope,
  ProviderToolCall,
  ProviderToolDefinition,
  ProviderToolPart,
  ProviderUsage,
} from "../../types.js";
import { isJsonObject } from "../../types.js";
import { classifyPresetError } from "./error-classify.js";
import { providerMessagesToAiSdkMessages } from "./messages.js";

export function toJsonValue(value: unknown): JsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }
  if (typeof value === "object") {
    const out: JsonObject = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      if (entry !== undefined) {
        out[key] = toJsonValue(entry);
      }
    }
    return out;
  }
  return String(value);
}

/** Coerces an arbitrary runtime value into a `JsonObject`, falling back to `{}`. */
export function toJsonObject(value: unknown): JsonObject {
  const converted = toJsonValue(value);
  return isJsonObject(converted) ? converted : {};
}

export function normalizeFinishReason(reason: unknown): ProviderFinishReason {
  switch (reason) {
    case "stop":
    case "tool-calls":
    case "length":
    case "content-filter":
    case "error":
      return reason;
    default:
      return "other";
  }
}

/** Normalizes AI SDK v5/v7 usage records into `ProviderUsage`. */
export function normalizeAiSdkUsage(usage: unknown): ProviderUsage {
  if (typeof usage !== "object" || usage === null) {
    return { inputTokens: 0, outputTokens: 0 };
  }
  const rec = usage as Record<string, unknown>;
  const inputTokens =
    typeof rec.inputTokens === "number" && Number.isFinite(rec.inputTokens)
      ? rec.inputTokens
      : typeof rec.promptTokens === "number" && Number.isFinite(rec.promptTokens)
        ? rec.promptTokens
        : 0;
  const outputTokens =
    typeof rec.outputTokens === "number" && Number.isFinite(rec.outputTokens)
      ? rec.outputTokens
      : typeof rec.completionTokens === "number" && Number.isFinite(rec.completionTokens)
        ? rec.completionTokens
        : 0;
  const inputDetails =
    typeof rec.inputTokenDetails === "object" && rec.inputTokenDetails !== null
      ? (rec.inputTokenDetails as Record<string, unknown>)
      : undefined;
  const outputDetails =
    typeof rec.outputTokenDetails === "object" && rec.outputTokenDetails !== null
      ? (rec.outputTokenDetails as Record<string, unknown>)
      : undefined;

  const reasoningTokens =
    typeof outputDetails?.reasoningTokens === "number"
      ? outputDetails.reasoningTokens
      : typeof rec.reasoningTokens === "number"
        ? rec.reasoningTokens
        : undefined;
  const cacheReadTokens =
    typeof inputDetails?.cacheReadTokens === "number"
      ? inputDetails.cacheReadTokens
      : typeof rec.cachedInputTokens === "number"
        ? rec.cachedInputTokens
        : undefined;
  const cacheWriteTokens =
    typeof inputDetails?.cacheWriteTokens === "number" ? inputDetails.cacheWriteTokens : undefined;

  return {
    inputTokens,
    outputTokens,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

/** Deterministic cache key for static preset headers; empty string when unset or empty. */
export function serializePresetHeadersKey(headers: Record<string, string> | undefined): string {
  if (!headers) {
    return "";
  }
  const keys = Object.keys(headers);
  if (keys.length === 0) {
    return "";
  }
  if (keys.length === 1) {
    const key = keys[0]!;
    return `${JSON.stringify(key)}:${JSON.stringify(headers[key] ?? "")}`;
  }
  keys.sort();
  let out = "";
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (i > 0) {
      out += ",";
    }
    out += `${JSON.stringify(key)}:${JSON.stringify(headers[key] ?? "")}`;
  }
  return out;
}

interface CachedSingleAiSdkTool {
  readonly description: string;
  readonly inputSchema: ProviderToolDefinition["inputSchema"];
  readonly baseTool: ToolSet[string];
  frozenLastOptsRef?: Record<string, Record<string, unknown>> | undefined;
  lastOptionsKey?: string;
  withLastOptionsTool?: ToolSet[string];
}

// Key by individual ProviderToolDefinition rather than the outer tools array because
// ProviderContractLlmTransport passes shallow `[...tools]` copies on every turn while
// HostToolExecutor reuses stable ProviderToolDefinition object references.
const AI_SDK_TOOL_CACHE = new WeakMap<ProviderToolDefinition, CachedSingleAiSdkTool>();

function buildSingleAiSdkTool(
  def: ProviderToolDefinition,
  providerOptions?: Record<string, Record<string, unknown>>,
): ToolSet[string] {
  return tool({
    description: def.description,
    inputSchema: jsonSchema(def.inputSchema as Parameters<typeof jsonSchema>[0]),
    ...(providerOptions
      ? {
          providerOptions: providerOptions as NonNullable<
            Parameters<typeof tool>[0]["providerOptions"]
          >,
        }
      : {}),
  });
}

function getOrBuildCachedSingleTool(def: ProviderToolDefinition): CachedSingleAiSdkTool {
  const existing = AI_SDK_TOOL_CACHE.get(def);
  if (
    existing &&
    existing.description === def.description &&
    existing.inputSchema === def.inputSchema
  ) {
    return existing;
  }
  const entry: CachedSingleAiSdkTool = {
    description: def.description,
    inputSchema: def.inputSchema,
    baseTool: buildSingleAiSdkTool(def),
  };
  AI_SDK_TOOL_CACHE.set(def, entry);
  return entry;
}

function getOrBuildToolWithLastOptions(
  def: ProviderToolDefinition,
  cached: CachedSingleAiSdkTool,
  lastOpts: Record<string, Record<string, unknown>>,
): ToolSet[string] {
  const isFrozenRef = Object.isFrozen(lastOpts);
  if (
    isFrozenRef &&
    cached.frozenLastOptsRef === lastOpts &&
    cached.withLastOptionsTool !== undefined
  ) {
    return cached.withLastOptionsTool;
  }
  const optsKey = JSON.stringify(lastOpts);
  if (cached.lastOptionsKey === optsKey && cached.withLastOptionsTool !== undefined) {
    if (isFrozenRef) {
      cached.frozenLastOptsRef = lastOpts;
    }
    return cached.withLastOptionsTool;
  }
  const compiled = buildSingleAiSdkTool(def, isFrozenRef ? lastOpts : structuredClone(lastOpts));
  cached.lastOptionsKey = optsKey;
  cached.withLastOptionsTool = compiled;
  cached.frozenLastOptsRef = isFrozenRef ? lastOpts : undefined;
  return compiled;
}

/** Converts neutral `ProviderToolDefinition[]` to an AI SDK `ToolSet` without renaming tools. */
export function buildAiSdkTools(
  tools: readonly ProviderToolDefinition[],
  extraTools?: ToolSet,
  options?: {
    lastToolProviderOptions?: Record<string, Record<string, unknown>>;
  },
): ToolSet | undefined {
  const hasExtraTools = extraTools !== undefined && Object.keys(extraTools).length > 0;
  if (tools.length === 0) {
    return hasExtraTools ? { ...extraTools } : undefined;
  }

  const result: ToolSet = hasExtraTools ? { ...extraTools } : {};
  const lastOpts = options?.lastToolProviderOptions;
  const lastIndex = tools.length - 1;
  for (let index = 0; index < tools.length; index += 1) {
    const def = tools[index]!;
    const cached = getOrBuildCachedSingleTool(def);
    result[def.name] =
      index === lastIndex && lastOpts
        ? getOrBuildToolWithLastOptions(def, cached, lastOpts)
        : cached.baseTool;
  }
  return result;
}

export interface ExtractProviderStateInput {
  response: unknown;
  providerMetadata: unknown;
  reasoning?: unknown;
  /** Per-host-tool-call `providerMetadata` captured from `tool-call` stream parts. */
  toolCallMetadata: ReadonlyMap<string, unknown>;
}

export interface StreamAiSdkTurnOptions {
  ctx: ProviderInstanceContext;
  request: ProviderTurnRequest;
  model: LanguageModel;
  messages?: ModelMessage[];
  extraTools?: ToolSet;
  toolChoice?: "none";
  lastToolProviderOptions?: Record<string, Record<string, unknown>>;
  providerOptions?: Record<string, Record<string, unknown>>;
  headers?: Record<string, string>;
  nonRetryableCodes?: ReadonlySet<string>;
  defaultErrorMessage?: string;
  extractProviderState?: (input: ExtractProviderStateInput) => JsonObject | undefined;
}

interface StreamTurnState {
  textBuffer: string;
  reasoningBuffer: string;
  toolPreviewBuffers: Map<string, { toolName: string; argsJson: string }>;
  providerToolInputBuffers: Map<string, { toolName: string; argsJson: string }>;
  toolCalls: ProviderToolCall[];
  toolCallMetadata: Map<string, unknown>;
  seenToolCallIds: Set<string>;
  providerToolParts: Map<string, ProviderToolPart>;
  latestUsage: ProviderUsage;
  finishReason: ProviderFinishReason;
  lastProviderMetadata: unknown;
  lastResponse: unknown;
}

interface StreamPartContext {
  hostToolNames: ReadonlySet<string>;
  providerToolNames: ReadonlySet<string>;
  signal: AbortSignal;
  nonRetryableCodes?: ReadonlySet<string>;
  defaultErrorMessage?: string;
}

interface StreamPartOutcome {
  event?: ProviderStreamEvent;
  terminate?: true;
}

function createStreamTurnState(): StreamTurnState {
  return {
    textBuffer: "",
    reasoningBuffer: "",
    toolPreviewBuffers: new Map(),
    providerToolInputBuffers: new Map(),
    toolCalls: [],
    toolCallMetadata: new Map(),
    seenToolCallIds: new Set(),
    providerToolParts: new Map(),
    latestUsage: { inputTokens: 0, outputTokens: 0 },
    finishReason: "stop",
    lastProviderMetadata: undefined,
    lastResponse: undefined,
  };
}

function readStreamTextDelta(part: Record<string, unknown>): string {
  if (typeof part.text === "string") {
    return part.text;
  }
  if (typeof part.textDelta === "string") {
    return part.textDelta;
  }
  return "";
}

function buildAbortError(reason: unknown): ProviderError {
  const message =
    reason instanceof Error && reason.message.trim().length > 0
      ? reason.message.trim()
      : typeof reason === "string" && reason.trim().length > 0
        ? reason.trim()
        : "Request aborted.";
  return {
    kind: "aborted",
    retryable: false,
    message,
  };
}

function classifyTurnError(error: unknown, ctx: StreamPartContext): ProviderError {
  return classifyPresetError(error, {
    ...(ctx.nonRetryableCodes ? { nonRetryableCodes: ctx.nonRetryableCodes } : {}),
    ...(ctx.defaultErrorMessage ? { defaultMessage: ctx.defaultErrorMessage } : {}),
    aborted: ctx.signal.aborted,
  });
}

function isProviderBuiltinTool(
  toolName: string,
  providerExecuted: unknown,
  ctx: StreamPartContext,
): boolean {
  if (ctx.hostToolNames.has(toolName)) {
    return false;
  }
  return providerExecuted === true || ctx.providerToolNames.has(toolName);
}

function handleToolInputStart(
  part: Record<string, unknown>,
  state: StreamTurnState,
  ctx: StreamPartContext,
): StreamPartOutcome {
  const id = String(part.id ?? part.toolCallId ?? "");
  const toolName = String(part.toolName ?? "");
  if (!id || !toolName) {
    return {};
  }
  if (isProviderBuiltinTool(toolName, part.providerExecuted, ctx)) {
    state.providerToolInputBuffers.set(id, { toolName, argsJson: "" });
    return {
      event: {
        type: "provider-tool",
        id,
        name: toolName,
        phase: "start",
      },
    };
  }
  state.toolPreviewBuffers.set(id, { toolName, argsJson: "" });
  return {
    event: {
      type: "tool-call-preview",
      toolCallId: id,
      toolName,
      argumentsJson: "",
      done: false,
    },
  };
}

function handleToolInputDelta(
  part: Record<string, unknown>,
  state: StreamTurnState,
): StreamPartOutcome {
  const id = String(part.id ?? part.toolCallId ?? "");
  const delta = String(part.delta ?? part.argsTextDelta ?? "");
  if (!id || delta.length === 0) {
    return {};
  }
  const providerExisting = state.providerToolInputBuffers.get(id);
  if (providerExisting) {
    providerExisting.argsJson += delta;
    return {
      event: {
        type: "provider-tool",
        id,
        name: providerExisting.toolName,
        phase: "start",
        argumentsJson: providerExisting.argsJson,
      },
    };
  }
  const existing = state.toolPreviewBuffers.get(id);
  if (!existing) {
    return {};
  }
  existing.argsJson += delta;
  return {
    event: {
      type: "tool-call-preview",
      toolCallId: id,
      toolName: existing.toolName,
      argumentsJson: existing.argsJson,
      done: false,
    },
  };
}

function handleToolInputEnd(
  part: Record<string, unknown>,
  state: StreamTurnState,
): StreamPartOutcome {
  const id = String(part.id ?? part.toolCallId ?? "");
  if (state.providerToolInputBuffers.has(id)) {
    return {};
  }
  const existing = state.toolPreviewBuffers.get(id);
  if (!existing) {
    return {};
  }
  return {
    event: {
      type: "tool-call-preview",
      toolCallId: id,
      toolName: existing.toolName,
      argumentsJson: existing.argsJson,
      done: true,
    },
  };
}

function handleToolCallPart(
  part: Record<string, unknown>,
  state: StreamTurnState,
  ctx: StreamPartContext,
): StreamPartOutcome {
  const toolCallId = String(part.toolCallId ?? "");
  const toolName = String(part.toolName ?? "");
  if (!toolCallId || !toolName) {
    return {};
  }
  const args = toJsonObject(part.input ?? part.args);
  const isBuiltin = !ctx.hostToolNames.has(toolName) && part.providerExecuted === true;
  if (isBuiltin) {
    state.toolPreviewBuffers.delete(toolCallId);
    state.providerToolInputBuffers.delete(toolCallId);
    state.providerToolParts.set(toolCallId, {
      type: "provider-tool",
      id: toolCallId,
      name: toolName,
      status: "done",
      input: args,
    });
    return {
      event: {
        type: "provider-tool",
        id: toolCallId,
        name: toolName,
        phase: "start",
        input: args,
      },
    };
  }
  if (!state.seenToolCallIds.has(toolCallId)) {
    state.seenToolCallIds.add(toolCallId);
    if (part.providerMetadata !== undefined) {
      state.toolCallMetadata.set(toolCallId, part.providerMetadata);
    }
    const rawArgs =
      state.toolPreviewBuffers.get(toolCallId)?.argsJson ??
      state.providerToolInputBuffers.get(toolCallId)?.argsJson;
    state.providerToolInputBuffers.delete(toolCallId);
    state.toolCalls.push({
      id: toolCallId,
      name: toolName,
      arguments: args,
      ...(rawArgs !== undefined ? { rawArguments: rawArgs } : {}),
    });
  }
  return {};
}

function isProviderToolOutcomePart(
  part: Record<string, unknown>,
  toolCallId: string,
  toolName: string,
  state: StreamTurnState,
  ctx: StreamPartContext,
): boolean {
  if (!toolCallId || !toolName || ctx.hostToolNames.has(toolName)) {
    return false;
  }
  if (state.seenToolCallIds.has(toolCallId)) {
    return false;
  }
  return part.providerExecuted === true || state.providerToolParts.has(toolCallId);
}

function handleToolResultPart(
  part: Record<string, unknown>,
  state: StreamTurnState,
  ctx: StreamPartContext,
): StreamPartOutcome {
  const toolCallId = String(part.toolCallId ?? "");
  const toolName = String(part.toolName ?? "");
  if (!isProviderToolOutcomePart(part, toolCallId, toolName, state, ctx)) {
    return {};
  }
  state.providerToolInputBuffers.delete(toolCallId);
  const output = toJsonValue(part.output ?? part.result);
  const prev = state.providerToolParts.get(toolCallId);
  const merged: ProviderToolPart = {
    type: "provider-tool",
    id: toolCallId,
    name: toolName,
    status: "done",
    ...(prev?.input !== undefined ? { input: prev.input } : {}),
    output,
    expandable: true,
  };
  state.providerToolParts.set(toolCallId, merged);
  return {
    event: {
      type: "provider-tool",
      id: toolCallId,
      name: toolName,
      phase: "done",
      ...(prev?.input !== undefined ? { input: prev.input } : {}),
      output,
      expandable: true,
    },
  };
}

function handleToolErrorPart(
  part: Record<string, unknown>,
  state: StreamTurnState,
  ctx: StreamPartContext,
): StreamPartOutcome {
  const toolCallId = String(part.toolCallId ?? "");
  const toolName = String(part.toolName ?? "");
  if (!isProviderToolOutcomePart(part, toolCallId, toolName, state, ctx)) {
    return {};
  }
  state.providerToolInputBuffers.delete(toolCallId);
  const errOutput = toJsonValue(part.error ?? "Provider tool failed");
  const prev = state.providerToolParts.get(toolCallId);
  state.providerToolParts.set(toolCallId, {
    type: "provider-tool",
    id: toolCallId,
    name: toolName,
    status: "error",
    ...(prev?.input !== undefined ? { input: prev.input } : {}),
    output: errOutput,
  });
  return {
    event: {
      type: "provider-tool",
      id: toolCallId,
      name: toolName,
      phase: "error",
      ...(prev?.input !== undefined ? { input: prev.input } : {}),
      output: errOutput,
    },
  };
}

function processStreamPart(
  rawPart: unknown,
  state: StreamTurnState,
  ctx: StreamPartContext,
): StreamPartOutcome {
  const part = rawPart as Record<string, unknown>;
  const partType = typeof part.type === "string" ? part.type : "";

  switch (partType) {
    case "text-delta": {
      const delta = readStreamTextDelta(part);
      if (delta.length === 0) return {};
      state.textBuffer += delta;
      return { event: { type: "text-delta", delta } };
    }
    case "reasoning-delta": {
      const delta = readStreamTextDelta(part);
      if (delta.length === 0) return {};
      state.reasoningBuffer += delta;
      return { event: { type: "reasoning-delta", delta } };
    }
    case "tool-input-start":
      return handleToolInputStart(part, state, ctx);
    case "tool-input-delta":
      return handleToolInputDelta(part, state);
    case "tool-input-end":
      return handleToolInputEnd(part, state);
    case "tool-call":
      return handleToolCallPart(part, state, ctx);
    case "tool-result":
      return handleToolResultPart(part, state, ctx);
    case "tool-error":
      return handleToolErrorPart(part, state, ctx);
    case "finish-step": {
      if (part.providerMetadata !== undefined) {
        state.lastProviderMetadata = part.providerMetadata;
      }
      if (part.response !== undefined) {
        state.lastResponse = part.response;
      }
      if (part.usage) {
        state.latestUsage = normalizeAiSdkUsage(part.usage);
        return { event: { type: "usage", usage: state.latestUsage } };
      }
      return {};
    }
    case "finish": {
      state.finishReason = normalizeFinishReason(part.finishReason);
      if (part.totalUsage || part.usage) {
        state.latestUsage = normalizeAiSdkUsage(part.totalUsage ?? part.usage);
        return { event: { type: "usage", usage: state.latestUsage } };
      }
      return {};
    }
    case "abort":
      return {
        event: { type: "error", error: buildAbortError(part.reason) },
        terminate: true,
      };
    case "error":
      return {
        event: { type: "error", error: classifyTurnError(part.error, ctx) },
        terminate: true,
      };
    default:
      return {};
  }
}

function assembleTurnResult(
  state: StreamTurnState,
  options: StreamAiSdkTurnOptions,
  finals: {
    response: unknown;
    providerMetadata: unknown;
    reasoning: unknown;
  },
): ProviderTurnResult {
  const content: ProviderAssistantContentPart[] = [];
  if (state.reasoningBuffer.length > 0) {
    content.push({ type: "reasoning", text: state.reasoningBuffer });
  }
  for (const toolPart of state.providerToolParts.values()) {
    content.push(toolPart);
  }
  if (state.textBuffer.length > 0) {
    content.push({ type: "text", text: state.textBuffer });
  }
  for (const call of state.toolCalls) {
    content.push({
      type: "tool-call",
      toolCallId: call.id,
      toolName: call.name,
      arguments: call.arguments,
      ...(call.rawArguments !== undefined ? { rawArguments: call.rawArguments } : {}),
    });
  }

  const extractedData = options.extractProviderState?.({
    response: finals.response ?? state.lastResponse,
    providerMetadata: finals.providerMetadata ?? state.lastProviderMetadata,
    reasoning: finals.reasoning,
    toolCallMetadata: state.toolCallMetadata,
  });
  const providerState: ProviderStateEnvelope | undefined =
    extractedData && Object.keys(extractedData).length > 0
      ? {
          producer: {
            instanceId: options.ctx.instanceId,
            model: options.request.model.name,
          },
          data: extractedData,
        }
      : undefined;

  return {
    assistant: {
      role: "assistant",
      content,
      ...(state.toolCalls.length > 0 ? { toolCalls: state.toolCalls } : {}),
      ...(providerState ? { providerState } : {}),
    },
    ...(providerState ? { providerState } : {}),
    usage: state.latestUsage,
    finishReason:
      state.toolCalls.length > 0 && state.finishReason === "stop"
        ? "tool-calls"
        : state.finishReason,
  };
}

/** Stream provider events while deduplicating tool calls and retaining producer-scoped state. */
export async function* streamAiSdkTurn(
  options: StreamAiSdkTurnOptions,
): AsyncIterable<ProviderStreamEvent> {
  const { ctx, request } = options;
  const providerToolNames = new Set(
    Object.entries(options.extraTools ?? {})
      .filter(([, def]) => (def as { type?: unknown } | undefined)?.type === "provider")
      .map(([name]) => name),
  );
  const partCtx: StreamPartContext = {
    hostToolNames: new Set(request.tools.map((t) => t.name)),
    providerToolNames,
    signal: request.signal,
    ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
    ...(options.defaultErrorMessage ? { defaultErrorMessage: options.defaultErrorMessage } : {}),
  };

  let messages: ModelMessage[];
  try {
    messages =
      options.messages ??
      (await providerMessagesToAiSdkMessages({
        system: request.system,
        messages: request.messages,
        assets: ctx.assets,
      }));
  } catch (error) {
    yield { type: "error", error: classifyTurnError(error, partCtx) };
    return;
  }

  const tools = buildAiSdkTools(
    request.tools,
    options.extraTools,
    options.lastToolProviderOptions
      ? { lastToolProviderOptions: options.lastToolProviderOptions }
      : undefined,
  );

  const state = createStreamTurnState();

  try {
    const streamResult = streamText({
      model: options.model,
      messages,
      // fullStream carries errors for classification. The SDK's default logger can expose
      // request data, including prompt cache keys, and raw response headers and bodies.
      onError() {},
      allowSystemInMessages: true,
      ...(tools ? { tools, toolChoice: options.toolChoice } : {}),
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.providerOptions
        ? {
            providerOptions: options.providerOptions as NonNullable<
              Parameters<typeof streamText>[0]["providerOptions"]
            >,
          }
        : {}),
      abortSignal: request.signal,
    });

    // Presets may run inside separately bundled extensions. Only publish the
    // part category, never the SDK object (which can include credentials).
    const parts = channel("spirit.provider.sdk-part");
    for await (const rawPart of streamResult.fullStream) {
      if (parts.hasSubscribers) parts.publish(rawPart.type);
      const outcome = processStreamPart(rawPart, state, partCtx);
      if (outcome.event !== undefined) {
        yield outcome.event;
      }
      if (outcome.terminate) {
        return;
      }
    }

    if (request.signal.aborted) {
      yield { type: "error", error: buildAbortError(request.signal.reason) };
      return;
    }

    const [finalResponse, finalMetadata, finalReasoning] = await Promise.all([
      Promise.resolve(streamResult.response).catch(() => state.lastResponse),
      Promise.resolve(streamResult.providerMetadata).catch(() => state.lastProviderMetadata),
      Promise.resolve(streamResult.reasoning).catch(() => undefined),
    ]);

    yield {
      type: "finish",
      result: assembleTurnResult(state, options, {
        response: finalResponse,
        providerMetadata: finalMetadata,
        reasoning: finalReasoning,
      }),
    };
  } catch (error) {
    yield { type: "error", error: classifyTurnError(error, partCtx) };
  }
}

export interface GenerateAiSdkJsonSchemaOptions {
  ctx: ProviderInstanceContext;
  request: ProviderJsonSchemaRequest;
  model: LanguageModel;
  messages?: ModelMessage[];
  providerOptions?: Record<string, Record<string, unknown>>;
  headers?: Record<string, string>;
  nonRetryableCodes?: ReadonlySet<string>;
  defaultErrorMessage?: string;
}

export async function generateAiSdkJsonSchema(
  options: GenerateAiSdkJsonSchemaOptions,
): Promise<ProviderJsonSchemaResult> {
  const { ctx, request } = options;
  try {
    const messages =
      options.messages ??
      (await providerMessagesToAiSdkMessages({
        ...(request.system ? { system: request.system } : {}),
        messages: request.messages,
        assets: ctx.assets,
      }));

    const response = await generateText({
      model: options.model,
      messages,
      allowSystemInMessages: true,
      output: Output.object({
        name: request.schemaName,
        schema: jsonSchema(request.schema as Parameters<typeof jsonSchema>[0]),
      }),
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.providerOptions
        ? {
            providerOptions: options.providerOptions as NonNullable<
              Parameters<typeof generateText>[0]["providerOptions"]
            >,
          }
        : {}),
      abortSignal: request.signal,
    });

    return {
      value: toJsonValue(response.output),
      usage: normalizeAiSdkUsage(response.usage),
    };
  } catch (error) {
    throw new ProviderContractError(
      classifyPresetError(error, {
        ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
        ...(options.defaultErrorMessage ? { defaultMessage: options.defaultErrorMessage } : {}),
        aborted: request.signal.aborted,
      }),
      { cause: error },
    );
  }
}

export interface StreamAiSdkJsonSchemaOptions extends GenerateAiSdkJsonSchemaOptions {
  /** Omit `maxOutputTokens` even when set on `request` (e.g. endpoints rejecting `max_output_tokens`). */
  omitMaxOutputTokens?: boolean;
}

/** Streaming-only endpoints cannot use generateText for structured output. */
export async function streamAiSdkJsonSchema(
  options: StreamAiSdkJsonSchemaOptions,
): Promise<ProviderJsonSchemaResult> {
  const { ctx, request } = options;
  try {
    const messages =
      options.messages ??
      (await providerMessagesToAiSdkMessages({
        ...(request.system ? { system: request.system } : {}),
        messages: request.messages,
        assets: ctx.assets,
      }));

    const streamed = streamText({
      model: options.model,
      messages,
      allowSystemInMessages: true,
      output: Output.object({
        name: request.schemaName,
        schema: jsonSchema(request.schema as Parameters<typeof jsonSchema>[0]),
      }),
      ...(!options.omitMaxOutputTokens && request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(options.headers ? { headers: options.headers } : {}),
      ...(options.providerOptions
        ? {
            providerOptions: options.providerOptions as NonNullable<
              Parameters<typeof streamText>[0]["providerOptions"]
            >,
          }
        : {}),
      abortSignal: request.signal,
    });

    const [output, usage] = await Promise.all([streamed.output, streamed.usage]);
    return {
      value: toJsonValue(output),
      usage: normalizeAiSdkUsage(usage),
    };
  } catch (error) {
    throw new ProviderContractError(
      classifyPresetError(error, {
        ...(options.nonRetryableCodes ? { nonRetryableCodes: options.nonRetryableCodes } : {}),
        ...(options.defaultErrorMessage ? { defaultMessage: options.defaultErrorMessage } : {}),
        aborted: request.signal.aborted,
      }),
      { cause: error },
    );
  }
}
