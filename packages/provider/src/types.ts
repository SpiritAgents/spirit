import type { LocalizedToolCardHeadlines } from "./tool-card.js";

export type JsonPrimitive = string | number | boolean | null;

export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

export type JsonObject = { [key: string]: JsonValue };

/** Producer tag binding opaque provider state to a specific instance and model. */
export interface ProviderStateProducer {
  instanceId: string;
  model: string;
}

/** Opaque provider state persisted alongside an assistant message. */
export interface ProviderStateEnvelope {
  producer: ProviderStateProducer;
  data: JsonObject;
}

/** Neutral reference to a host-managed binary asset (attachment or generated media). */
export interface ProviderAssetRef {
  id: string;
  mimeType?: string;
  filename?: string;
  byteLength?: number;
}

export interface ProviderTextPart {
  type: "text";
  text: string;
}

export interface ProviderReasoningPart {
  type: "reasoning";
  text: string;
}

export interface ProviderImagePart {
  type: "image";
  asset?: ProviderAssetRef;
  url?: string;
  mimeType?: string;
  alt?: string;
}

export interface ProviderAudioPart {
  type: "audio";
  asset?: ProviderAssetRef;
  url?: string;
  mimeType?: string;
}

export interface ProviderVideoPart {
  type: "video";
  asset?: ProviderAssetRef;
  url?: string;
  mimeType?: string;
}

export interface ProviderFilePart {
  type: "file";
  asset?: ProviderAssetRef;
  url?: string;
  mimeType: string;
  filename?: string;
}

/** Neutral upstream built-in (in-band) provider tool execution record for display/history. */
export interface ProviderToolPart {
  type: "provider-tool";
  id: string;
  name: string;
  label?: string;
  headlines?: LocalizedToolCardHeadlines;
  detail?: string;
  status: "done" | "error";
  input?: JsonValue;
  output?: JsonValue;
  expandable?: boolean;
}

export interface ProviderToolCall {
  id: string;
  name: string;
  arguments: JsonObject;
  rawArguments?: string;
}

export interface ProviderToolCallPart {
  type: "tool-call";
  toolCallId: string;
  toolName: string;
  arguments: JsonObject;
  rawArguments?: string;
}

export interface ProviderToolResultPart {
  type: "tool-result";
  toolCallId: string;
  toolName: string;
  output: string | ProviderToolResultMediaPart[];
  isError?: boolean;
}

export type ProviderToolResultMediaPart =
  | ProviderTextPart
  | ProviderImagePart
  | ProviderAudioPart
  | ProviderVideoPart
  | ProviderFilePart;

export type ProviderUserContentPart =
  | ProviderTextPart
  | ProviderImagePart
  | ProviderAudioPart
  | ProviderVideoPart
  | ProviderFilePart;

export type ProviderAssistantContentPart =
  | ProviderTextPart
  | ProviderReasoningPart
  | ProviderProviderToolPartAlias
  | ProviderToolCallPart;

type ProviderProviderToolPartAlias = ProviderToolPart;

export interface ProviderSystemMessage {
  role: "system";
  content: string;
}

export interface ProviderUserMessage {
  role: "user";
  content: ProviderUserContentPart[];
}

export interface ProviderAssistantMessage {
  role: "assistant";
  content: ProviderAssistantContentPart[];
  toolCalls?: ProviderToolCall[];
  /**
   * Producer-scoped opaque provider state. The host only passes `providerState` back to an
   * extension when `providerState.producer.instanceId` equals the active instance ID.
   */
  providerState?: ProviderStateEnvelope;
}

export interface ProviderToolMessage {
  role: "tool";
  content: ProviderToolResultPart[];
}

export type ProviderMessage =
  | ProviderSystemMessage
  | ProviderUserMessage
  | ProviderAssistantMessage
  | ProviderToolMessage;

/** Neutral JSON-Schema tool declaration passed to providers. Extensions must not rename tools. */
export interface ProviderToolDefinition {
  name: string;
  description: string;
  inputSchema: JsonObject;
}

export interface ProviderUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

/** Typed upstream built-in (in-band) tool event emitted by a provider during streaming. */
export interface ProviderBuiltinToolEvent {
  type: "provider-tool";
  id: string;
  name: string;
  label?: string;
  headlines?: LocalizedToolCardHeadlines;
  detail?: string;
  argumentsJson?: string;
  phase: "start" | "done" | "error";
  input?: JsonValue;
  output?: JsonValue;
  expandable?: boolean;
}

export interface ProviderErrorDetail {
  code?: string;
  status?: number;
  param?: string;
  requestId?: string;
  providerId?: string;
}

export type ProviderErrorKind =
  | "context-overflow"
  | "rate-limit"
  | "auth"
  | "invalid-request"
  | "server"
  | "network"
  | "aborted"
  | "unknown";

/** Serializable provider error payload emitted via stream events or thrown via ProviderContractError. */
export interface ProviderError {
  kind: ProviderErrorKind;
  retryable: boolean;
  message: string;
  detail?: ProviderErrorDetail;
}

export type ProviderFinishReason =
  | "stop"
  | "tool-calls"
  | "length"
  | "content-filter"
  | "error"
  | "other";

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
