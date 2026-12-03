/** Serializable JSON primitive value. */
export type JsonPrimitive = string | number | boolean | null;

/** Serializable JSON value. */
export type JsonValue = JsonPrimitive | JsonObject | JsonValue[];

/** Serializable JSON object. */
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

/** Neutral text content part. */
export interface ProviderTextPart {
  type: "text";
  text: string;
}

/** Neutral reasoning text part (replaces legacy untagged `reasoning_content` keys). */
export interface ProviderReasoningPart {
  type: "reasoning";
  text: string;
}

/** Neutral image attachment part referencing a host-managed asset or remote URL. */
export interface ProviderImagePart {
  type: "image";
  asset?: ProviderAssetRef;
  url?: string;
  mimeType?: string;
  alt?: string;
}

/** Neutral audio attachment part referencing a host-managed asset or remote URL. */
export interface ProviderAudioPart {
  type: "audio";
  asset?: ProviderAssetRef;
  url?: string;
  mimeType?: string;
}

/** Neutral video attachment part referencing a host-managed asset or remote URL. */
export interface ProviderVideoPart {
  type: "video";
  asset?: ProviderAssetRef;
  url?: string;
  mimeType?: string;
}

/** Neutral generic file attachment part (e.g. PDF) referencing a host-managed asset or URL. */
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
  status: "done" | "error";
  input?: JsonValue;
  output?: JsonValue;
  expandable?: boolean;
}

/** Neutral assistant tool invocation. */
export interface ProviderToolCall {
  id: string;
  name: string;
  arguments: JsonObject;
  rawArguments?: string;
}

/** Neutral tool-call content part inside an assistant message. */
export interface ProviderToolCallPart {
  type: "tool-call";
  toolCallId: string;
  toolName: string;
  arguments: JsonObject;
  rawArguments?: string;
}

/** Neutral tool-result content part inside a tool message. */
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

/** Neutral, serializable conversation history message passed across the provider boundary. */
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

/** Token usage summary reported during streaming and at turn completion. */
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
  phase: "start" | "done" | "error";
  input?: JsonValue;
  output?: JsonValue;
  expandable?: boolean;
}

/** Structured diagnostic metadata attached to provider errors. */
export interface ProviderErrorDetail {
  code?: string;
  status?: number;
  param?: string;
  requestId?: string;
  providerId?: string;
}

/** Host-understood provider error categories. */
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
