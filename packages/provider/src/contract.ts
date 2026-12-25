import type { AuthorizationStep } from "./connect-form.js";
import type { EffectiveModelKnobs, ModelProfile, ResolvedModelProfile } from "./profile.js";
import type {
  JsonObject,
  JsonValue,
  ProviderAssetRef,
  ProviderAssistantMessage,
  ProviderBuiltinToolEvent,
  ProviderError,
  ProviderFinishReason,
  ProviderMessage,
  ProviderStateEnvelope,
  ProviderToolDefinition,
  ProviderUsage,
} from "./types.js";

/** Composer predictions inherit agent settings but must never expose provider-executed tools. */
export type ProviderTurnPurpose = "agent" | "utility" | "composer-prediction";

export interface ProviderTurnRequest {
  purpose: ProviderTurnPurpose;
  model: {
    name: string;
    profile: ResolvedModelProfile | undefined;
  };
  /** Host-resolved effective semantic knob values. */
  knobs: EffectiveModelKnobs;
  system: string[];
  messages: ProviderMessage[];
  tools: ProviderToolDefinition[];
  maxOutputTokens?: number;
  /** Optional deterministic per-session prompt cache routing key (e.g. `spirit:<id>`). */
  promptCacheKey?: string;
  signal: AbortSignal;
}

/** Explicit turn completion payload; hosts never inspect extension-private state. */
export interface ProviderTurnResult {
  assistant: ProviderAssistantMessage;
  providerState?: ProviderStateEnvelope;
  usage: ProviderUsage;
  finishReason: ProviderFinishReason;
}

export type ProviderStreamEvent =
  | { type: "text-delta"; delta: string }
  | { type: "reasoning-delta"; delta: string }
  | {
      type: "tool-call-preview";
      toolCallId: string;
      toolName: string;
      argumentsJson: string;
      done?: boolean;
    }
  | ProviderBuiltinToolEvent
  | { type: "usage"; usage: ProviderUsage }
  | { type: "finish"; result: ProviderTurnResult }
  | { type: "error"; error: ProviderError };

export interface ProviderChatCapability {
  streamTurn(request: ProviderTurnRequest): AsyncIterable<ProviderStreamEvent>;
}

export interface ProviderJsonSchemaRequest {
  purpose: ProviderTurnPurpose;
  model: {
    name: string;
    profile: ResolvedModelProfile | undefined;
  };
  knobs?: EffectiveModelKnobs;
  system?: string[];
  messages: ProviderMessage[];
  schemaName: string;
  schema: JsonObject;
  maxOutputTokens?: number;
  signal: AbortSignal;
}

export interface ProviderJsonSchemaResult {
  value: JsonValue;
  usage?: ProviderUsage;
}

/** Structured output capability facet used for titles, worktree names, and approval review. */
export interface ProviderJsonSchemaCapability {
  generate(request: ProviderJsonSchemaRequest): Promise<ProviderJsonSchemaResult>;
}

export interface ProviderImageGenerationRequest {
  model: string;
  prompt: string;
  size?: string;
  aspectRatio?: string;
  count?: number;
  outputFormat?: string;
  referenceImages?: ProviderAssetRef[];
  signal: AbortSignal;
}

export interface ProviderGeneratedMediaItem {
  asset: ProviderAssetRef;
  revisedPrompt?: string;
}

export interface ProviderImageGenerationResult {
  images: ProviderGeneratedMediaItem[];
}

export interface ProviderImageGenerationCapability {
  generate(request: ProviderImageGenerationRequest): Promise<ProviderImageGenerationResult>;
}

export interface ProviderVideoGenerationRequest {
  model: string;
  prompt: string;
  durationSeconds?: number;
  aspectRatio?: string;
  resolution?: string;
  referenceImages?: ProviderAssetRef[];
  signal: AbortSignal;
}

export interface ProviderVideoGenerationResult {
  videos: ProviderGeneratedMediaItem[];
}

export interface ProviderVideoGenerationCapability {
  generate(request: ProviderVideoGenerationRequest): Promise<ProviderVideoGenerationResult>;
}

/** Model catalog capability facet (stateless; caching/dedup/TTL live in host). */
export interface ProviderCatalogCapability {
  list(signal: AbortSignal): Promise<ModelProfile[]>;
}

/** Credential accessor injected into provider instances; `update` holds a cross-process lock. */
export interface ProviderCredentialsAccessor {
  /** A delegated slot can supply short-lived access without exposing its refresh credential. */
  getAccessToken?(slot: string, rejectedToken?: string): Promise<string | undefined>;
  get(slot: string): Promise<string | undefined>;
  update(
    slot: string,
    updater: (current: string | undefined) => string | undefined | Promise<string | undefined>,
  ): Promise<string | undefined>;
}

/** Host-managed binary asset store; extensions must never read workspace paths directly. */
export interface ProviderAssetsAccessor {
  read(ref: ProviderAssetRef): Promise<{ bytes: Uint8Array; mimeType: string; filename?: string }>;
  save(data: Uint8Array, mimeType: string, filename?: string): Promise<ProviderAssetRef>;
}

export interface ProviderLogger {
  debug(message: string, data?: JsonObject): void;
  info(message: string, data?: JsonObject): void;
  warn(message: string, data?: JsonObject): void;
  error(message: string, data?: JsonObject): void;
}

export interface ProviderInstanceContext {
  instanceId: string;
  config: JsonObject;
  credentials: ProviderCredentialsAccessor;
  /** Host fetch carrying User-Agent, undici/long-timeout dispatcher, and retry observation hooks. */
  fetch: typeof globalThis.fetch;
  assets: ProviderAssetsAccessor;
  log: ProviderLogger;
  signal: AbortSignal;
}

/** Headless authorization context passed to `ProviderImplementation.authorize` (provider-instance scope). */
export interface ProviderAuthorizationContext {
  instanceId: string;
  config: JsonObject;
  credentials: ProviderCredentialsAccessor;
  fetch: typeof globalThis.fetch;
  log: ProviderLogger;
  /** True when the requesting client's browser is on the same host as the authorizing process. */
  loopbackAvailable: boolean;
  /** Absolute directory where the extension may store non-secret host metadata if needed. */
  dataDir: string;
  signal: AbortSignal;
}

export interface ProviderInstance {
  chat?: ProviderChatCapability;
  jsonSchema?: ProviderJsonSchemaCapability;
  imageGeneration?: ProviderImageGenerationCapability;
  videoGeneration?: ProviderVideoGenerationCapability;
  catalog?: ProviderCatalogCapability;
  describeModel?(name: string): ModelProfile | undefined;
  testConnection?(signal: AbortSignal): Promise<void>;
  dispose?(): void | Promise<void>;
}

/** Entry exported by a provider extension under `activate().providers[providerId]`. */
export interface ProviderImplementation {
  createInstance(ctx: ProviderInstanceContext): ProviderInstance | Promise<ProviderInstance>;
  /** Optional headless provider-instance authorization step generator (`open-url` / `device-code`). */
  authorize?(ctx: ProviderAuthorizationContext): AsyncIterable<AuthorizationStep>;
}
