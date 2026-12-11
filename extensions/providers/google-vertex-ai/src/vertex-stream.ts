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

import {
  classifyHttpStatus,
  formatProviderToolReplayText,
  isJsonObject,
  isProviderContractError,
  ProviderContractError,
  type JsonObject,
  type JsonValue,
  type ModelProfile,
  type ProviderAssetsAccessor,
  type ProviderAssistantContentPart,
  type ProviderAssistantMessage,
  type ProviderError,
  type ProviderErrorDetail,
  type ProviderErrorKind,
  type ProviderFinishReason,
  type ProviderInstanceContext,
  type ProviderJsonSchemaRequest,
  type ProviderJsonSchemaResult,
  type ProviderMessage,
  type ProviderStateEnvelope,
  type ProviderStreamEvent,
  type ProviderToolCall,
  type ProviderToolDefinition,
  type ProviderToolPart,
  type ProviderToolResultMediaPart,
  type ProviderTurnRequest,
  type ProviderTurnResult,
  type ProviderUsage,
  type ProviderUserContentPart,
} from "@spiritagent/provider";
import { describeModelFromKnowledge } from "@spiritagent/provider/model-knowledge";

const CONTEXT_OVERFLOW_PATTERNS: readonly RegExp[] = [
  /\bcontext_length_exceeded\b/i,
  /\bprompt\s+(?:is\s+)?too\s+long\b/i,
  /\binput\s+(?:is\s+)?too\s+long\b/i,
  /\btoo\s+many\s+(?:input\s+|prompt\s+)?tokens\b/i,
  /\bexceed(?:s|ed)?\s+(?:the\s+)?(?:model'?s?\s+)?(?:maximum\s+)?(?:context|input\s+token|token)\b/i,
  /\bmaximum\s+context\s+length\b/i,
  /\binput\s+token\s+count\s+exceeds\b/i,
];

function parseGeminiMajorVersion(model: string): number | undefined {
  const normalized = model.trim().toLowerCase();
  const slashIndex = normalized.lastIndexOf("/");
  const bareId = slashIndex >= 0 ? normalized.slice(slashIndex + 1) : normalized;
  const match = /^gemini-(\d+)/u.exec(bareId);
  if (!match) {
    return undefined;
  }
  const major = Number(match[1]);
  return Number.isInteger(major) ? major : undefined;
}

/**
 * Gemini thinking configuration: Gemini 3+ speaks `thinkingLevel`, earlier generations speak
 * `thinkingBudget`.
 */
export function buildGeminiThinkingConfigForEffort(
  model: string,
  effort: string | undefined,
): Record<string, unknown> | undefined {
  if (effort === undefined) {
    return undefined;
  }

  const major = parseGeminiMajorVersion(model);
  if (major !== undefined && major >= 3) {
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
 * Selects the lowest thinking effort permitted for a Gemini model on `code-completion` /
 * thinking-off turns so models that reject `minimal` (Gemini 3+ Pro, 3.7/3.8 Flash, Gemini 4) or
 * `thinkingBudget: 0` (Gemini 2.5 Pro) never fail with HTTP 400.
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
    request.purpose === "code-completion"
      ? resolveLowestAllowedVertexGeminiEffort(request.model.name, request.model.profile)
      : request.knobs.effort !== undefined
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

function toJsonValue(value: unknown): JsonValue {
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

function toJsonObject(value: unknown): JsonObject {
  const converted = toJsonValue(value);
  return isJsonObject(converted) ? converted : {};
}

function normalizeFinishReason(reason: unknown): ProviderFinishReason {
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

function normalizeUsage(usage: unknown): ProviderUsage {
  if (typeof usage !== "object" || usage === null) {
    return { inputTokens: 0, outputTokens: 0 };
  }
  const rec = usage as Record<string, unknown>;
  const inputTokens =
    typeof rec.inputTokens === "number" && Number.isFinite(rec.inputTokens) ? rec.inputTokens : 0;
  const outputTokens =
    typeof rec.outputTokens === "number" && Number.isFinite(rec.outputTokens)
      ? rec.outputTokens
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
    typeof outputDetails?.reasoningTokens === "number" ? outputDetails.reasoningTokens : undefined;
  const cacheReadTokens =
    typeof inputDetails?.cacheReadTokens === "number" ? inputDetails.cacheReadTokens : undefined;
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

export function classifyVertexError(raw: unknown, aborted: boolean): ProviderError {
  if (isProviderContractError(raw)) {
    return raw.providerError;
  }
  const err = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  if (aborted || err.name === "AbortError") {
    return {
      kind: "aborted",
      retryable: false,
      message:
        typeof err.message === "string" && err.message.trim() ? err.message : "Request aborted.",
    };
  }

  const status =
    typeof err.statusCode === "number"
      ? err.statusCode
      : typeof err.status === "number"
        ? err.status
        : undefined;
  const responseBody = typeof err.responseBody === "string" ? err.responseBody : "";
  const rawMessage =
    typeof err.message === "string" && err.message.trim()
      ? err.message.trim()
      : "Google Vertex AI request failed.";
  const combined =
    responseBody && !rawMessage.includes(responseBody)
      ? `${rawMessage}: ${responseBody}`
      : rawMessage;
  const detail: ProviderErrorDetail | undefined = status !== undefined ? { status } : undefined;

  if (CONTEXT_OVERFLOW_PATTERNS.some((pattern) => pattern.test(combined))) {
    return {
      kind: "context-overflow",
      retryable: false,
      message: combined,
      ...(detail ? { detail } : {}),
    };
  }

  let kind: ProviderErrorKind = "unknown";
  let retryable = false;
  if (status !== undefined) {
    const classified = classifyHttpStatus(status);
    kind = classified.kind;
    retryable = classified.retryable;
  } else if (
    /\b(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed|network)\b/i.test(combined)
  ) {
    kind = "network";
    retryable = true;
  }
  if (err.isRetryable === false) {
    retryable = false;
  }

  return {
    kind,
    retryable,
    message: combined,
    ...(detail ? { detail } : {}),
  };
}

async function convertUserPart(
  part: ProviderUserContentPart,
  assets: ProviderAssetsAccessor,
): Promise<
  | { type: "text"; text: string }
  | { type: "image"; image: Uint8Array | URL; mediaType?: string }
  | { type: "file"; data: Uint8Array | URL; mediaType: string; filename?: string }
> {
  if (part.type === "text") {
    return { type: "text", text: part.text };
  }
  if (part.type === "image") {
    if (part.asset) {
      const loaded = await assets.read(part.asset);
      return { type: "image", image: loaded.bytes, mediaType: part.mimeType ?? loaded.mimeType };
    }
    if (part.url) {
      return {
        type: "image",
        image: new URL(part.url),
        ...(part.mimeType ? { mediaType: part.mimeType } : {}),
      };
    }
    throw new Error("Image part is missing both asset and URL.");
  }
  if (part.asset) {
    const loaded = await assets.read(part.asset);
    const filename = part.type === "file" ? part.filename : part.asset.filename;
    return {
      type: "file",
      data: loaded.bytes,
      mediaType: part.mimeType ?? loaded.mimeType,
      ...(filename ? { filename } : {}),
    };
  }
  if (part.url) {
    return {
      type: "file",
      data: new URL(part.url),
      mediaType: part.mimeType ?? "application/octet-stream",
      ...(part.type === "file" && part.filename ? { filename: part.filename } : {}),
    };
  }
  throw new Error("File part is missing both asset and URL.");
}

async function convertToolResultMedia(
  parts: readonly ProviderToolResultMediaPart[],
  assets: ProviderAssetsAccessor,
) {
  const out: Array<
    | { type: "text"; text: string }
    | {
        type: "file";
        data: { type: "data"; data: Uint8Array };
        mediaType: string;
        filename?: string;
      }
  > = [];
  for (const part of parts) {
    if (part.type === "text") {
      out.push({ type: "text", text: part.text });
    } else if (part.asset) {
      const loaded = await assets.read(part.asset);
      const filename = part.type === "file" ? part.filename : part.asset.filename;
      out.push({
        type: "file",
        data: { type: "data", data: loaded.bytes },
        mediaType: part.mimeType ?? loaded.mimeType,
        ...(filename ? { filename } : {}),
      });
    } else if (part.url) {
      out.push({ type: "text", text: `[${part.type}: ${part.url}]` });
    }
  }
  return out;
}

function extractThoughtSignature(metadata: unknown): string | undefined {
  if (!isJsonObject(metadata as JsonValue | undefined)) {
    return undefined;
  }
  const meta = metadata as JsonObject;
  for (const key of ["vertex", "google"] as const) {
    const ns = meta[key];
    if (isJsonObject(ns as JsonValue | undefined)) {
      const sig = (ns as JsonObject).thoughtSignature;
      if (typeof sig === "string" && sig.length > 0) {
        return sig;
      }
    }
  }
  return undefined;
}

function readProducerScopedVertexState(
  msg: ProviderAssistantMessage,
  producerScope?: { instanceId: string; model: string },
):
  | {
      toolCallSignatures: Record<string, string>;
      reasoningParts: Array<{ type: "reasoning"; text: string; thoughtSignature?: string }>;
    }
  | undefined {
  if (
    !producerScope ||
    !msg.providerState ||
    msg.providerState.producer.instanceId !== producerScope.instanceId ||
    msg.providerState.producer.model !== producerScope.model
  ) {
    return undefined;
  }
  const data = msg.providerState.data;
  const toolCallSignatures: Record<string, string> = {};
  if (isJsonObject(data.toolCallSignatures)) {
    for (const [id, sig] of Object.entries(data.toolCallSignatures)) {
      if (typeof sig === "string" && sig.length > 0) {
        toolCallSignatures[id] = sig;
      }
    }
  }
  const reasoningParts: Array<{ type: "reasoning"; text: string; thoughtSignature?: string }> = [];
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
  return { toolCallSignatures, reasoningParts };
}

export async function buildVertexModelMessages(input: {
  system?: readonly string[];
  messages: readonly ProviderMessage[];
  assets: ProviderAssetsAccessor;
  producerScope?: { instanceId: string; model: string };
}): Promise<ModelMessage[]> {
  const converted: ModelMessage[] = [];

  const systemText = (input.system ?? [])
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .join("\n\n");
  if (systemText.length > 0) {
    converted.push({ role: "system", content: systemText });
  }

  for (const msg of input.messages) {
    switch (msg.role) {
      case "system":
        if (msg.content.trim().length > 0) {
          converted.push({ role: "system", content: msg.content });
        }
        break;
      case "user": {
        const parts = await Promise.all(msg.content.map((p) => convertUserPart(p, input.assets)));
        converted.push({
          role: "user",
          content: parts.length > 0 ? parts : [{ type: "text", text: "" }],
        });
        break;
      }
      case "assistant": {
        const scopedState = readProducerScopedVertexState(msg, input.producerScope);
        const parts: Array<
          | { type: "text"; text: string }
          | {
              type: "reasoning";
              text: string;
              providerOptions?: Record<string, Record<string, unknown>>;
            }
          | {
              type: "tool-call";
              toolCallId: string;
              toolName: string;
              input: unknown;
              providerOptions?: Record<string, Record<string, unknown>>;
            }
        > = [];
        if (scopedState) {
          for (const rp of scopedState.reasoningParts) {
            parts.push({
              type: "reasoning",
              text: rp.text,
              ...(rp.thoughtSignature !== undefined
                ? {
                    providerOptions: {
                      vertex: { thoughtSignature: rp.thoughtSignature },
                    },
                  }
                : {}),
            });
          }
        }
        const providerToolParts: ProviderToolPart[] = [];
        for (const part of msg.content) {
          if (part.type === "text" && part.text.length > 0) {
            parts.push({ type: "text", text: part.text });
          } else if (part.type === "provider-tool") {
            providerToolParts.push(part);
          } else if (part.type === "tool-call") {
            const sig = scopedState?.toolCallSignatures[part.toolCallId];
            parts.push({
              type: "tool-call",
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              input: part.arguments,
              ...(sig !== undefined
                ? { providerOptions: { vertex: { thoughtSignature: sig } } }
                : {}),
            });
          }
        }
        const providerToolReplayText = formatProviderToolReplayText(providerToolParts);
        if (providerToolReplayText !== undefined) {
          const firstTextIndex = parts.findIndex((part) => part.type === "text");
          if (firstTextIndex >= 0) {
            const firstText = parts[firstTextIndex] as { type: "text"; text: string };
            parts[firstTextIndex] = {
              type: "text",
              text: `${providerToolReplayText}\n\n${firstText.text}`,
            };
          } else {
            const firstToolCallIndex = parts.findIndex((part) => part.type === "tool-call");
            const insertAt = firstToolCallIndex >= 0 ? firstToolCallIndex : parts.length;
            parts.splice(insertAt, 0, { type: "text", text: providerToolReplayText });
          }
        }
        const emitted = new Set(
          parts.filter((p) => p.type === "tool-call").map((p) => p.toolCallId),
        );
        for (const call of msg.toolCalls ?? []) {
          if (!emitted.has(call.id)) {
            emitted.add(call.id);
            const sig = scopedState?.toolCallSignatures[call.id];
            parts.push({
              type: "tool-call",
              toolCallId: call.id,
              toolName: call.name,
              input: call.arguments,
              ...(sig !== undefined
                ? { providerOptions: { vertex: { thoughtSignature: sig } } }
                : {}),
            });
          }
        }
        if (parts.length === 0) {
          parts.push({ type: "text", text: "" });
        }
        converted.push({
          role: "assistant",
          content: parts as Extract<ModelMessage, { role: "assistant" }>["content"],
        });
        break;
      }
      case "tool": {
        const results = await Promise.all(
          msg.content.map(async (part) => {
            if (typeof part.output === "string") {
              return {
                type: "tool-result" as const,
                toolCallId: part.toolCallId,
                toolName: part.toolName,
                output: part.isError
                  ? { type: "error-text" as const, value: part.output }
                  : { type: "text" as const, value: part.output },
              };
            }
            const mediaContent = await convertToolResultMedia(part.output, input.assets);
            return {
              type: "tool-result" as const,
              toolCallId: part.toolCallId,
              toolName: part.toolName,
              output: { type: "content" as const, value: mediaContent },
            };
          }),
        );
        converted.push({ role: "tool", content: results });
        break;
      }
    }
  }

  return converted;
}

function buildAiSdkTools(tools: readonly ProviderToolDefinition[]): ToolSet | undefined {
  if (tools.length === 0) {
    return undefined;
  }
  const result: ToolSet = {};
  for (const def of tools) {
    result[def.name] = tool({
      description: def.description,
      inputSchema: jsonSchema(def.inputSchema as Parameters<typeof jsonSchema>[0]),
    });
  }
  return result;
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

  const tools = buildAiSdkTools(request.tools);
  const providerOptions = buildVertexTurnProviderOptions(request);

  let textBuffer = "";
  let reasoningBuffer = "";
  const toolPreviewBuffers = new Map<string, { toolName: string; argsJson: string }>();
  const toolCalls: ProviderToolCall[] = [];
  const toolCallSignatures: Record<string, string> = {};
  const seenToolCallIds = new Set<string>();
  let latestUsage: ProviderUsage = { inputTokens: 0, outputTokens: 0 };
  let finishReason: ProviderFinishReason = "stop";

  try {
    const streamResult = streamText({
      model,
      messages,
      allowSystemInMessages: true,
      ...(tools ? { tools } : {}),
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(providerOptions
        ? {
            providerOptions: providerOptions as NonNullable<
              Parameters<typeof streamText>[0]["providerOptions"]
            >,
          }
        : {}),
      abortSignal: request.signal,
    });

    for await (const rawPart of streamResult.fullStream) {
      const part = rawPart as Record<string, unknown>;
      const partType = typeof part.type === "string" ? part.type : "";

      switch (partType) {
        case "text-delta": {
          const delta =
            typeof part.text === "string"
              ? part.text
              : typeof part.textDelta === "string"
                ? part.textDelta
                : "";
          if (delta.length > 0) {
            textBuffer += delta;
            yield { type: "text-delta", delta };
          }
          break;
        }
        case "reasoning-delta": {
          const delta =
            typeof part.text === "string"
              ? part.text
              : typeof part.textDelta === "string"
                ? part.textDelta
                : "";
          if (delta.length > 0) {
            reasoningBuffer += delta;
            yield { type: "reasoning-delta", delta };
          }
          break;
        }
        case "tool-input-start": {
          const id = String(part.id ?? part.toolCallId ?? "");
          const toolName = String(part.toolName ?? "");
          if (!id || !toolName) break;
          toolPreviewBuffers.set(id, { toolName, argsJson: "" });
          yield {
            type: "tool-call-preview",
            toolCallId: id,
            toolName,
            argumentsJson: "",
            done: false,
          };
          break;
        }
        case "tool-input-delta": {
          const id = String(part.id ?? part.toolCallId ?? "");
          const delta = String(part.delta ?? part.argsTextDelta ?? "");
          const existing = toolPreviewBuffers.get(id);
          if (existing && delta.length > 0) {
            existing.argsJson += delta;
            yield {
              type: "tool-call-preview",
              toolCallId: id,
              toolName: existing.toolName,
              argumentsJson: existing.argsJson,
              done: false,
            };
          }
          break;
        }
        case "tool-input-end": {
          const id = String(part.id ?? part.toolCallId ?? "");
          const existing = toolPreviewBuffers.get(id);
          if (existing) {
            yield {
              type: "tool-call-preview",
              toolCallId: id,
              toolName: existing.toolName,
              argumentsJson: existing.argsJson,
              done: true,
            };
          }
          break;
        }
        case "tool-call": {
          const toolCallId = String(part.toolCallId ?? "");
          const toolName = String(part.toolName ?? "");
          if (!toolCallId || !toolName || seenToolCallIds.has(toolCallId)) break;
          seenToolCallIds.add(toolCallId);
          const sig = extractThoughtSignature(part.providerMetadata);
          if (sig !== undefined) {
            toolCallSignatures[toolCallId] = sig;
          }
          const rawArgs = toolPreviewBuffers.get(toolCallId)?.argsJson;
          toolCalls.push({
            id: toolCallId,
            name: toolName,
            arguments: toJsonObject(part.input ?? part.args),
            ...(rawArgs !== undefined ? { rawArguments: rawArgs } : {}),
          });
          break;
        }
        case "finish-step": {
          if (part.usage) {
            latestUsage = normalizeUsage(part.usage);
            yield { type: "usage", usage: latestUsage };
          }
          break;
        }
        case "finish": {
          finishReason = normalizeFinishReason(part.finishReason);
          if (part.totalUsage || part.usage) {
            latestUsage = normalizeUsage(part.totalUsage ?? part.usage);
            yield { type: "usage", usage: latestUsage };
          }
          break;
        }
        case "error": {
          yield { type: "error", error: classifyVertexError(part.error, request.signal.aborted) };
          return;
        }
      }
    }

    const finalReasoning = await Promise.resolve(streamResult.reasoning).catch(() => undefined);
    const storedReasoningParts: JsonValue[] = [];
    if (Array.isArray(finalReasoning)) {
      for (const rawPart of finalReasoning as readonly unknown[]) {
        if (typeof rawPart !== "object" || rawPart === null || Array.isArray(rawPart)) {
          continue;
        }
        const partObj = rawPart as Record<string, unknown>;
        if (partObj.type !== "reasoning") {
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
    const providerState: ProviderStateEnvelope | undefined =
      Object.keys(stateData).length > 0
        ? {
            producer: {
              instanceId: ctx.instanceId,
              model: request.model.name,
            },
            data: stateData,
          }
        : undefined;

    const content: ProviderAssistantContentPart[] = [];
    if (reasoningBuffer.length > 0) {
      content.push({ type: "reasoning", text: reasoningBuffer });
    }
    if (textBuffer.length > 0) {
      content.push({ type: "text", text: textBuffer });
    }
    for (const call of toolCalls) {
      content.push({
        type: "tool-call",
        toolCallId: call.id,
        toolName: call.name,
        arguments: call.arguments,
        ...(call.rawArguments !== undefined ? { rawArguments: call.rawArguments } : {}),
      });
    }

    const result: ProviderTurnResult = {
      assistant: {
        role: "assistant",
        content,
        ...(toolCalls.length > 0 ? { toolCalls } : {}),
        ...(providerState ? { providerState } : {}),
      },
      ...(providerState ? { providerState } : {}),
      usage: latestUsage,
      finishReason: toolCalls.length > 0 && finishReason === "stop" ? "tool-calls" : finishReason,
    };

    yield { type: "finish", result };
  } catch (error) {
    yield { type: "error", error: classifyVertexError(error, request.signal.aborted) };
  }
}

export async function generateVertexJsonSchema(options: {
  ctx: ProviderInstanceContext;
  request: ProviderJsonSchemaRequest;
  model: LanguageModel;
}): Promise<ProviderJsonSchemaResult> {
  const { ctx, request, model } = options;
  try {
    const messages = await buildVertexModelMessages({
      ...(request.system ? { system: request.system } : {}),
      messages: request.messages,
      assets: ctx.assets,
    });

    const providerOptions = buildVertexTurnProviderOptions({
      purpose: request.purpose,
      model: request.model,
      knobs: request.knobs ?? {},
      system: request.system ?? [],
      messages: request.messages,
      tools: [],
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      signal: request.signal,
    });

    const response = await generateText({
      model,
      messages,
      allowSystemInMessages: true,
      output: Output.object({
        name: request.schemaName,
        schema: jsonSchema(request.schema as Parameters<typeof jsonSchema>[0]),
      }),
      ...(request.maxOutputTokens !== undefined
        ? { maxOutputTokens: request.maxOutputTokens }
        : {}),
      ...(providerOptions
        ? {
            providerOptions: providerOptions as NonNullable<
              Parameters<typeof generateText>[0]["providerOptions"]
            >,
          }
        : {}),
      abortSignal: request.signal,
    });

    return {
      value: toJsonValue(response.output),
      usage: normalizeUsage(response.usage),
    };
  } catch (error) {
    throw new ProviderContractError(classifyVertexError(error, request.signal.aborted), {
      cause: error,
    });
  }
}
