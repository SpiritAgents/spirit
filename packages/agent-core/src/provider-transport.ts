import type {
  EffectiveModelKnobs,
  ProviderAssetRef,
  ProviderAssistantMessage,
  ProviderChatCapability,
  ProviderMessage,
  ProviderStateEnvelope,
  ProviderStreamEvent,
  ProviderToolDefinition,
  ProviderToolResultMediaPart,
  ProviderTurnRequest,
  ProviderUsage,
  ProviderUserContentPart,
  ResolvedModelProfile,
} from "@spiritagent/provider";
import {
  compactProviderToolValue,
  isJsonObject as isProviderJsonObject,
} from "@spiritagent/provider";

import { describeError } from "./errors.js";
import {
  includesCompactSummaryBlock,
  unwrapCompactSummaryBlock,
  wrapCompactSummaryBlock,
} from "./llm-context-block.js";
import type {
  CompactHistoryManualContext,
  JsonObject,
  JsonValue,
  LlmContentPart,
  LlmMessage,
  LlmProviderToolContentPart,
  LlmStreamEvent,
  LlmTokenUsage,
  LlmToolCall,
  LlmTransport,
  StartedToolAgentRound,
  ToolAgentRoundCompletion,
  ToolCallRequest,
} from "./ports.js";
import {
  cloneLlmMessageContent,
  extractStoredProviderToolParts,
  llmMessageTextContent,
} from "./ports.js";
import {
  buildCompactHistoryPromptMessages,
  isJsonObject,
  type ToolAgentState,
} from "./tool-agent.js";

/** Configuration passed to `ProviderContractLlmTransport` for a single session runtime. */
export interface ProviderRuntimeConfig {
  instanceId: string;
  model: string;
  /** Default-locale (English) display name of the provider contribution for system prompts. */
  providerDisplayName: string;
  profile: ResolvedModelProfile | undefined;
  /** Optional dynamic knob resolver invoked per turn (allows conditional serviceTier on latest inputTokens). */
  resolveKnobs: (lastInputTokens?: number) => EffectiveModelKnobs;
  chat: ProviderChatCapability;
  promptCacheKey?: string;
  systemPrompts?: readonly string[];
  maxOutputTokens?: number;
  webFetchEnabled?: boolean;
  /** Optional asset-ref resolver mapping local attachment paths to host-managed `ProviderAssetRef`s. */
  resolveAssetRef?: (
    localPath: string,
    kind: "image" | "audio" | "video" | "document",
  ) => {
    id: string;
    mimeType?: string;
    filename?: string;
  };
}

/** Validates whether a persisted `providerState` object carries a `{ producer: { instanceId, model }, data }` envelope. */
export function isProducerScopedProviderState(value: unknown): value is ProviderStateEnvelope {
  if (!isProviderJsonObject(value)) {
    return false;
  }
  const producer = value.producer;
  const data = value.data;
  if (!isProviderJsonObject(producer) || !isProviderJsonObject(data)) {
    return false;
  }
  return (
    typeof producer.instanceId === "string" &&
    producer.instanceId.length > 0 &&
    typeof producer.model === "string" &&
    producer.model.length > 0
  );
}

/**
 * Returns the `ProviderStateEnvelope` only when its `producer.instanceId` matches the active
 * instance; otherwise returns `undefined` so cross-instance state never leaks across endpoints.
 */
export function filterProviderStateForInstance(
  providerState: JsonObject | undefined,
  currentInstanceId: string,
): ProviderStateEnvelope | undefined {
  if (!isProducerScopedProviderState(providerState)) {
    return undefined;
  }
  if (providerState.producer.instanceId !== currentInstanceId) {
    return undefined;
  }
  return providerState;
}

function toLlmTokenUsage(usage: ProviderUsage): LlmTokenUsage {
  return {
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    totalTokens: usage.inputTokens + usage.outputTokens,
    ...(usage.reasoningTokens !== undefined ? { reasoningTokens: usage.reasoningTokens } : {}),
    ...(usage.cacheReadTokens !== undefined ? { cachedInputTokens: usage.cacheReadTokens } : {}),
  };
}

function parseArgumentsObject(argumentsJson: string): JsonObject {
  if (!argumentsJson.trim()) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(argumentsJson);
    return isProviderJsonObject(parsed) ? (parsed as JsonObject) : {};
  } catch {
    return {};
  }
}

const MAX_ERROR_MESSAGE_CHARS = 2_000;

/** Request failures are shown and saved in the thread, so they must not carry request payloads. */
function boundedErrorMessage(message: string): string {
  const omitted = message.length - MAX_ERROR_MESSAGE_CHARS;
  return omitted > 0
    ? `${message.slice(0, MAX_ERROR_MESSAGE_CHARS)}… [${omitted} characters omitted]`
    : message;
}

const IMAGE_MIME_TYPES: ReadonlyMap<string, string> = new Map([
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
]);

/** Providers reject an image whose declared type does not match its bytes. */
function imageMimeTypeFromPath(localPath: string): string {
  const extension = /\.[a-z]+$/iu.exec(localPath)?.[0].toLowerCase() ?? "";
  return IMAGE_MIME_TYPES.get(extension) ?? "image/png";
}

function defaultAssetRef(
  localPath: string,
  kind: "image" | "audio" | "video" | "document",
): ProviderAssetRef {
  return {
    id: localPath,
    mimeType:
      kind === "image"
        ? imageMimeTypeFromPath(localPath)
        : kind === "audio"
          ? "audio/mpeg"
          : kind === "video"
            ? "video/mp4"
            : "application/pdf",
  };
}

/**
 * Converts Spirit's `LlmMessage[]` history into neutral `ProviderMessage[]` for the active
 * instance, stripping any `providerState` whose `producer.instanceId` differs from `currentInstanceId`.
 */
export function llmMessagesToProviderMessages(
  messages: readonly LlmMessage[],
  options: {
    currentInstanceId: string;
    resolveAssetRef?: ProviderRuntimeConfig["resolveAssetRef"];
  },
): ProviderMessage[] {
  const resolveAsset = options.resolveAssetRef ?? defaultAssetRef;
  const result: ProviderMessage[] = [];
  const toolNameByCallId = new Map<string, string>();

  for (const msg of messages) {
    if (msg.role === "assistant" && msg.toolCalls) {
      for (const call of msg.toolCalls) {
        toolNameByCallId.set(call.id, call.name);
      }
    }
  }

  for (const msg of messages) {
    if (msg.role === "system") {
      const text = llmMessageTextContent(msg.content);
      if (text.trim().length > 0) {
        result.push({ role: "system", content: text });
      }
      continue;
    }

    if (msg.role === "user") {
      const content: ProviderUserContentPart[] = [];
      for (const part of msg.content) {
        if (part.type === "text") {
          content.push({ type: "text", text: part.text });
        } else if (part.type === "image") {
          const ref = resolveAsset(part.path, "image");
          content.push({
            type: "image",
            asset: ref,
            ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
          });
        } else if (part.type === "audio") {
          const ref = resolveAsset(part.path, "audio");
          content.push({
            type: "audio",
            asset: ref,
            ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
          });
        } else if (part.type === "video") {
          const ref = resolveAsset(part.path, "video");
          content.push({
            type: "video",
            asset: ref,
            ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
          });
        } else if (part.type === "document") {
          const ref = resolveAsset(part.path, "document");
          content.push({
            type: "file",
            asset: ref,
            mimeType: ref.mimeType ?? "application/pdf",
            ...(ref.filename ? { filename: ref.filename } : {}),
          });
        }
      }
      result.push({
        role: "user",
        content: content.length > 0 ? content : [{ type: "text", text: "" }],
      });
      continue;
    }

    if (msg.role === "assistant") {
      const content: ProviderAssistantMessage["content"] = [];
      for (const part of msg.content) {
        if (part.type === "text") {
          content.push({ type: "text", text: part.text });
        } else if (part.type === "reasoning") {
          content.push({ type: "reasoning", text: part.text });
        } else if (part.type === "provider-tool") {
          content.push({
            type: "provider-tool",
            id: part.id,
            name: part.name,
            status: part.status,
            ...(part.input !== undefined ? { input: part.input } : {}),
            ...(part.output !== undefined ? { output: part.output } : {}),
          });
        }
      }

      const toolCalls = msg.toolCalls?.map((call) => ({
        id: call.id,
        name: call.name,
        arguments: parseArgumentsObject(call.argumentsJson),
        rawArguments: call.argumentsJson,
      }));

      const scopedState = filterProviderStateForInstance(
        msg.providerState,
        options.currentInstanceId,
      );

      result.push({
        role: "assistant",
        content,
        ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
        ...(scopedState ? { providerState: scopedState } : {}),
      });
      continue;
    }

    if (msg.role === "tool") {
      const toolCallId = msg.toolCallId ?? "";
      const toolName = toolNameByCallId.get(toolCallId) ?? "tool";
      const hasMedia = msg.content.some(
        (p) =>
          p.type === "image" || p.type === "audio" || p.type === "video" || p.type === "document",
      );
      let output: string | ProviderToolResultMediaPart[];
      if (hasMedia) {
        const mediaParts: ProviderToolResultMediaPart[] = [];
        for (const part of msg.content) {
          if (part.type === "text") {
            mediaParts.push({ type: "text", text: part.text });
          } else if (part.type === "image") {
            const ref = resolveAsset(part.path, "image");
            mediaParts.push({
              type: "image",
              asset: ref,
              ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
            });
          } else if (part.type === "audio") {
            const ref = resolveAsset(part.path, "audio");
            mediaParts.push({
              type: "audio",
              asset: ref,
              ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
            });
          } else if (part.type === "video") {
            const ref = resolveAsset(part.path, "video");
            mediaParts.push({
              type: "video",
              asset: ref,
              ...(ref.mimeType ? { mimeType: ref.mimeType } : {}),
            });
          } else if (part.type === "document") {
            const ref = resolveAsset(part.path, "document");
            mediaParts.push({
              type: "file",
              asset: ref,
              mimeType: ref.mimeType ?? "application/pdf",
            });
          }
        }
        output = mediaParts;
      } else {
        output = llmMessageTextContent(msg.content);
      }

      result.push({
        role: "tool",
        content: [
          {
            type: "tool-result",
            toolCallId,
            toolName,
            output,
          },
        ],
      });
    }
  }

  return result;
}

/** Converts a completed `ProviderAssistantMessage` back into Spirit's neutral `LlmMessage`. */
export function providerAssistantToLlmMessage(
  assistant: ProviderAssistantMessage,
  providerState?: ProviderStateEnvelope,
): LlmMessage {
  const content: LlmContentPart[] = [];
  for (const part of assistant.content) {
    if (part.type === "text") {
      content.push({ type: "text", text: part.text });
    } else if (part.type === "reasoning") {
      content.push({ type: "reasoning", text: part.text });
    } else if (part.type === "provider-tool") {
      const compactedInput = compactProviderToolValue(part.input);
      const compactedOutput = compactProviderToolValue(part.output);
      content.push({
        type: "provider-tool",
        id: part.id,
        name: part.name,
        status: part.status,
        ...(compactedInput !== undefined ? { input: compactedInput } : {}),
        ...(compactedOutput !== undefined ? { output: compactedOutput } : {}),
      });
    }
  }

  const toolCalls: LlmToolCall[] = (assistant.toolCalls ?? []).map((call) => ({
    id: call.id,
    name: call.name,
    argumentsJson: call.rawArguments ?? JSON.stringify(call.arguments),
  }));

  const envelope = providerState ?? assistant.providerState;
  return {
    role: "assistant",
    content,
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
    ...(envelope
      ? {
          providerState: {
            producer: {
              instanceId: envelope.producer.instanceId,
              model: envelope.producer.model,
            },
            data: envelope.data,
          },
        }
      : {}),
  };
}

/** Exports session history directly as neutral JSON without routing through any vendor transport. */
export function exportNeutralHistory(history: readonly LlmMessage[]): JsonValue[] {
  return history.map((msg) => ({
    role: msg.role,
    content: cloneLlmMessageContent(msg.content),
    ...(msg.toolCallId !== undefined ? { toolCallId: msg.toolCallId } : {}),
    ...(msg.toolCalls !== undefined
      ? {
          toolCalls: msg.toolCalls.map((c) => ({
            id: c.id,
            name: c.name,
            argumentsJson: c.argumentsJson,
          })),
        }
      : {}),
    ...(msg.providerState !== undefined ? { providerState: msg.providerState } : {}),
  }));
}

/** Finds the latest compact summary block from neutral history. */
export function findCompactSummaryTextInHistory(
  history: readonly LlmMessage[],
): string | undefined {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const msg = history[i];
    if (!msg) continue;
    const text = llmMessageTextContent(msg.content);
    if (includesCompactSummaryBlock(text)) {
      return unwrapCompactSummaryBlock(text);
    }
  }
  return undefined;
}

/**
 * Host-owned, cancellable compaction orchestration built directly on `ProviderChatCapability`
 * (`purpose: "utility"`, `tools: []`).
 */
export async function compactHistoryWithProviderChat(
  config: ProviderRuntimeConfig,
  history: LlmMessage[],
  onProgress?: (chunk: string) => void,
  context?: CompactHistoryManualContext,
): Promise<{
  droppedMessages: number;
  beforeLength: number;
  afterLength: number;
}> {
  const beforeLength = history.length;
  if (beforeLength === 0) {
    return { droppedMessages: 0, beforeLength: 0, afterLength: 0 };
  }

  const promptMessages = buildCompactHistoryPromptMessages(
    history,
    context?.transcriptDirPath !== undefined
      ? { transcriptDirPath: context.transcriptDirPath }
      : undefined,
  );
  const converted = llmMessagesToProviderMessages(promptMessages, {
    currentInstanceId: config.instanceId,
    ...(config.resolveAssetRef ? { resolveAssetRef: config.resolveAssetRef } : {}),
  });
  const system: string[] = [];
  const providerMessages: ProviderMessage[] = [];
  for (const item of converted) {
    if (item.role === "system") {
      if (item.content.trim().length > 0) {
        system.push(item.content);
      }
    } else {
      providerMessages.push(item);
    }
  }

  const signal = context?.signal ?? new AbortController().signal;
  let summaryText = "";

  for await (const event of config.chat.streamTurn({
    purpose: "utility",
    model: { name: config.model, profile: config.profile },
    knobs: {},
    system,
    messages: providerMessages,
    tools: [],
    signal,
  })) {
    if (event.type === "text-delta") {
      summaryText += event.delta;
      onProgress?.(event.delta);
    } else if (event.type === "error") {
      throw new Error(boundedErrorMessage(event.error.message));
    }
  }

  const trimmedSummary = summaryText.trim();
  if (!trimmedSummary) {
    throw new Error("Compaction returned an empty summary.");
  }

  const wrapped = wrapCompactSummaryBlock(trimmedSummary);
  history.splice(0, history.length, {
    role: "user",
    content: [{ type: "text", text: wrapped }],
  });

  return {
    droppedMessages: Math.max(0, beforeLength - history.length),
    beforeLength,
    afterLength: history.length,
  };
}

export function stateMessagesToNeutral(state: ToolAgentState): {
  system: string[];
  messages: LlmMessage[];
} {
  const system: string[] = [];
  const messages: LlmMessage[] = [];
  for (const entry of state.messages) {
    if (!isJsonObject(entry)) continue;
    const role = entry.role;
    if (role === "system") {
      if (typeof entry.content === "string" && entry.content.trim()) {
        system.push(entry.content);
      }
      continue;
    }
    if (role !== "user" && role !== "assistant" && role !== "tool") continue;

    let content: LlmContentPart[] = [];
    if (typeof entry.content === "string") {
      if (entry.content.length > 0) content = [{ type: "text", text: entry.content }];
    } else if (Array.isArray(entry.content)) {
      content = entry.content.filter(
        (p): p is LlmContentPart => isJsonObject(p) && typeof p.type === "string",
      );
    }
    if (
      role === "assistant" &&
      typeof entry.reasoning === "string" &&
      entry.reasoning.length > 0 &&
      !content.some((part) => part.type === "reasoning")
    ) {
      content = [{ type: "reasoning", text: entry.reasoning }, ...content];
    }
    if (role === "assistant" && !content.some((part) => part.type === "provider-tool")) {
      const providerTools = extractStoredProviderToolParts(entry.providerTools);
      if (providerTools.length > 0) {
        const firstNonReasoningIndex = content.findIndex((part) => part.type !== "reasoning");
        if (firstNonReasoningIndex >= 0) {
          content = [
            ...content.slice(0, firstNonReasoningIndex),
            ...providerTools,
            ...content.slice(firstNonReasoningIndex),
          ];
        } else {
          content = [...content, ...providerTools];
        }
      }
    }

    const toolCallId =
      typeof entry.toolCallId === "string"
        ? entry.toolCallId
        : typeof entry.tool_call_id === "string"
          ? entry.tool_call_id
          : undefined;
    const rawToolCalls = Array.isArray(entry.toolCalls)
      ? entry.toolCalls
      : Array.isArray(entry.tool_calls)
        ? entry.tool_calls
        : undefined;
    const toolCalls: LlmToolCall[] | undefined = rawToolCalls
      ?.map((tc): LlmToolCall | undefined => {
        if (!isJsonObject(tc)) return undefined;
        const id = typeof tc.id === "string" ? tc.id : undefined;
        const fn = isJsonObject(tc.function) ? tc.function : tc;
        const name = typeof fn.name === "string" ? fn.name : undefined;
        const args =
          typeof fn.argumentsJson === "string"
            ? fn.argumentsJson
            : typeof fn.arguments === "string"
              ? fn.arguments
              : "{}";
        return id && name ? { id, name, argumentsJson: args } : undefined;
      })
      .filter((tc): tc is LlmToolCall => tc !== undefined);

    const providerState = isJsonObject(entry.providerState) ? entry.providerState : undefined;

    messages.push({
      role,
      content,
      ...(toolCallId ? { toolCallId } : {}),
      ...(toolCalls && toolCalls.length > 0 ? { toolCalls } : {}),
      ...(providerState ? { providerState } : {}),
    });
  }
  return { system, messages };
}

/**
 * `LlmTransport` implementation backed strictly by `@spiritagent/provider` (`ProviderChatCapability`),
 * operating on neutral messages, producer-namespaced `providerState`, typed `provider-tool`/`usage`
 * stream events, and host-owned cancellable compaction.
 */
export class ProviderContractLlmTransport implements LlmTransport<
  ProviderRuntimeConfig,
  ToolAgentState
> {
  private lastInputTokens: number | undefined;

  async startToolAgentRound(
    config: ProviderRuntimeConfig,
    state: ToolAgentState,
    tools: readonly ProviderToolDefinition[],
  ): Promise<ToolAgentRoundCompletion<ToolAgentState>> {
    const started = await this.startToolAgentRoundStreaming(config, state, tools);
    for await (const _event of started.eventStream) {
      // Drain stream so completion resolves.
    }
    return started.completion;
  }

  async startToolAgentRoundStreaming(
    config: ProviderRuntimeConfig,
    state: ToolAgentState,
    tools: readonly ProviderToolDefinition[],
  ): Promise<StartedToolAgentRound<ToolAgentState>> {
    const abortController = new AbortController();
    const { system: stateSystem, messages: neutralMessages } = stateMessagesToNeutral(state);
    const system = [...(config.systemPrompts ?? []), ...stateSystem];
    const providerMessages = llmMessagesToProviderMessages(neutralMessages, {
      currentInstanceId: config.instanceId,
      ...(config.resolveAssetRef ? { resolveAssetRef: config.resolveAssetRef } : {}),
    });

    const turnRequest: ProviderTurnRequest = {
      purpose: "agent",
      model: { name: config.model, profile: config.profile },
      knobs: config.resolveKnobs(this.lastInputTokens),
      system,
      messages: providerMessages,
      tools: [...tools],
      ...(config.maxOutputTokens !== undefined ? { maxOutputTokens: config.maxOutputTokens } : {}),
      ...(config.promptCacheKey !== undefined ? { promptCacheKey: config.promptCacheKey } : {}),
      signal: abortController.signal,
    };

    let resolveCompletion!: (value: ToolAgentRoundCompletion<ToolAgentState>) => void;
    const completion = new Promise<ToolAgentRoundCompletion<ToolAgentState>>((resolve) => {
      resolveCompletion = resolve;
    });

    const recordInputTokens = (tokens: number): void => {
      this.lastInputTokens = tokens;
    };
    async function* eventStream(): AsyncIterable<LlmStreamEvent> {
      let finished = false;
      try {
        for await (const ev of config.chat.streamTurn(turnRequest)) {
          if (ev.type === "usage") {
            recordInputTokens(ev.usage.inputTokens);
          }
          if (ev.type === "finish") {
            finished = true;
            recordInputTokens(ev.result.usage.inputTokens);
            const llmAssistant = providerAssistantToLlmMessage(
              ev.result.assistant,
              ev.result.providerState,
            );
            const assistantText = llmMessageTextContent(llmAssistant.content);
            const reasoningText = llmAssistant.content
              .filter(
                (part): part is { type: "reasoning"; text: string } => part.type === "reasoning",
              )
              .map((part) => part.text)
              .join("");
            const providerTools = llmAssistant.content.filter(
              (part): part is LlmProviderToolContentPart => part.type === "provider-tool",
            );
            const nextState: ToolAgentState = {
              messages: [
                ...state.messages,
                {
                  role: "assistant",
                  content: assistantText,
                  ...(reasoningText ? { reasoning: reasoningText } : {}),
                  ...(providerTools.length > 0 ? { providerTools } : {}),
                  ...(llmAssistant.toolCalls
                    ? {
                        tool_calls: llmAssistant.toolCalls.map((c) => ({
                          id: c.id,
                          type: "function",
                          function: {
                            name: c.name,
                            arguments: c.argumentsJson,
                          },
                        })),
                      }
                    : {}),
                  ...(llmAssistant.providerState
                    ? { providerState: llmAssistant.providerState }
                    : {}),
                },
              ],
              steps: state.steps + 1,
            };
            const calls: ToolCallRequest[] = (ev.result.assistant.toolCalls ?? []).map((call) => ({
              id: call.id,
              name: call.name,
              argumentsJson: call.rawArguments ?? JSON.stringify(call.arguments),
            }));
            resolveCompletion({
              kind: "success",
              result: {
                state: nextState,
                step:
                  calls.length > 0
                    ? { kind: "tool-calls", calls }
                    : { kind: "final-response-ready" },
                requestTrace: [],
                usage: toLlmTokenUsage(ev.result.usage),
              },
            });
            yield { kind: "done" };
            return;
          }
          if (ev.type === "error") {
            finished = true;
            resolveCompletion({
              kind: "failure",
              error: boundedErrorMessage(ev.error.message),
              errorKind: ev.error.kind,
              retryable: ev.error.retryable,
              ...(ev.error.detail ? { providerError: ev.error.detail } : {}),
              requestTrace: [],
            });
            yield {
              kind: "error",
              error: boundedErrorMessage(ev.error.message),
              errorKind: ev.error.kind,
              retryable: ev.error.retryable,
              ...(ev.error.detail ? { providerError: ev.error.detail } : {}),
            };
            return;
          }
          const mapped = mapProviderStreamEvent(ev);
          if (mapped) {
            yield mapped;
          }
        }
      } catch (error) {
        if (!finished) {
          finished = true;
          const message = boundedErrorMessage(describeError(error));
          resolveCompletion({
            kind: "failure",
            error: message,
            errorKind: abortController.signal.aborted ? "aborted" : "unknown",
            retryable: false,
            requestTrace: [],
          });
          yield {
            kind: "error",
            error: message,
            errorKind: abortController.signal.aborted ? "aborted" : "unknown",
            retryable: false,
          };
        }
        return;
      }

      if (!finished) {
        resolveCompletion({
          kind: "failure",
          error: "Provider stream terminated without a finish or error event.",
          errorKind: "unknown",
          retryable: false,
          requestTrace: [],
        });
        yield {
          kind: "error",
          error: "Provider stream terminated without a finish or error event.",
          errorKind: "unknown",
          retryable: false,
        };
      }
    }

    return {
      eventStream: eventStream(),
      completion,
      cancel: () => abortController.abort(),
    };
  }

  compactHistoryManual(
    config: ProviderRuntimeConfig,
    history: LlmMessage[],
    onProgress?: (message: string) => void,
    context?: CompactHistoryManualContext,
  ): Promise<{ droppedMessages: number; beforeLength: number; afterLength: number }> {
    return compactHistoryWithProviderChat(config, history, onProgress, context);
  }
}

/**
 * Structural extension of `LlmStreamEvent` `"streaming-tool-preview"` carrying the provider's
 * argument-stream completion flag so runtime streaming can skip partial-JSON parsing until done.
 */
export interface StreamingToolPreviewStreamEvent {
  kind: "streaming-tool-preview";
  toolCallId: string;
  toolName: string;
  argumentsJson: string;
  done?: boolean;
}

/** Reads the optional `done` completion flag forwarded on a `streaming-tool-preview` stream event. */
export function readStreamingToolPreviewDone(
  event: Extract<LlmStreamEvent, { kind: "streaming-tool-preview" }>,
): boolean | undefined {
  const done = (event as StreamingToolPreviewStreamEvent).done;
  return typeof done === "boolean" ? done : undefined;
}

function mapProviderStreamEvent(ev: ProviderStreamEvent): LlmStreamEvent | undefined {
  switch (ev.type) {
    case "text-delta":
      return { kind: "assistant-chunk", text: ev.delta };
    case "reasoning-delta":
      return { kind: "thinking-chunk", text: ev.delta };
    case "tool-call-preview": {
      const preview: StreamingToolPreviewStreamEvent = {
        kind: "streaming-tool-preview",
        toolCallId: ev.toolCallId,
        toolName: ev.toolName,
        argumentsJson: ev.argumentsJson,
        ...(ev.done !== undefined ? { done: ev.done } : {}),
      };
      return preview;
    }
    case "provider-tool":
      return {
        kind: "provider-tool",
        id: ev.id,
        name: ev.name,
        ...(ev.headlines !== undefined ? { headlines: ev.headlines } : {}),
        ...(ev.detail !== undefined ? { detail: ev.detail } : {}),
        ...(ev.argumentsJson !== undefined ? { argumentsJson: ev.argumentsJson } : {}),
        phase: ev.phase,
        ...(ev.input !== undefined ? { input: ev.input } : {}),
        ...(ev.output !== undefined ? { output: ev.output } : {}),
        ...(ev.expandable !== undefined ? { expandable: ev.expandable } : {}),
      };
    case "usage":
      return { kind: "usage", usage: toLlmTokenUsage(ev.usage) };
    case "finish":
    case "error":
      return undefined;
  }
}
