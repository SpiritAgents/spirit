import type { ProviderModelSuggestion } from "./model-listing.js";
import type { LocalizedToolCardHeadlines } from "./tool-card.js";
import type {
  AuthorizationStep,
  InstallConfirmation,
  ProviderConfigSchema,
} from "./connect-form.js";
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

/** Read-only forks inherit agent settings but must prevent provider-side tool execution. */
export type ProviderForkPurpose =
  | "compaction-summary"
  | "composer-prediction"
  | "process-group-title"
  | "session-title"
  | "worktree-naming";
export type ProviderTurnPurpose = "agent" | "utility" | "dream-collector" | ProviderForkPurpose;

/** These read-only requests reuse the agent tool prefix with selection disabled. */
export function isToolPrefixFork(purpose: ProviderTurnPurpose): boolean {
  return purpose === "composer-prediction" || purpose === "process-group-title";
}

export interface ProviderRequestModel {
  name: string;
  profile: ResolvedModelProfile | undefined;
  /** Opaque value from the provider's model protocol select. */
  protocol?: string;
}

export interface ProviderTurnRequest {
  purpose: ProviderTurnPurpose;
  model: ProviderRequestModel;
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
  model: ProviderRequestModel;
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

/** Structured output for independent requests with a provider-enforced JSON schema. */
export interface ProviderJsonSchemaCapability {
  generate(request: ProviderJsonSchemaRequest): Promise<ProviderJsonSchemaResult>;
}

/** The owner supplies the shared model vocabulary and presentation for its operation. */
export interface ModelCapabilityDefinition {
  id: string;
  displayName: string;
  description: string;
  tool: { server: string; name: string };
  output: "image" | "video";
  optionsSchema?: ProviderConfigSchema;
  headlines: LocalizedToolCardHeadlines;
  referenceImages?: { argument: string; maxItems: number };
}

/** Declare the subset of an operation implemented by a provider adapter. */
export interface ProviderModelCapabilityBinding {
  extensionId: string;
  options: string[];
  maxReferenceImages?: number;
}

/** A provider opts into the exact owner of an operation. The host resolves enabled owners only. */
export interface ResolvedModelCapability extends ModelCapabilityDefinition {
  extensionId: string;
}

export interface ProviderGeneratedMediaItem {
  asset: ProviderAssetRef;
  revisedPrompt?: string;
}

/** The owning extension validates options and adapts this invocation to its typed provider API. */
export interface ProviderModelCapabilityRequest {
  model: string;
  profile?: ResolvedModelProfile;
  prompt: string;
  options: JsonObject;
  references: ProviderAssetRef[];
  signal: AbortSignal;
}

export interface ProviderModelCapability {
  invoke(request: ProviderModelCapabilityRequest): Promise<ProviderGeneratedMediaItem[]>;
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
  /** Consume the client's single-use input after yielding an authorization-code step. */
  requestAuthorizationCode(signal?: AbortSignal): Promise<string>;
  /** Absolute directory where the extension may store non-secret host metadata if needed. */
  dataDir: string;
  signal: AbortSignal;
}

export interface ProviderConnectionResult {
  /** Candidates for manual review. Only explicitly saved models become available. */
  suggestedModels?: ProviderModelSuggestion[];
}

export interface ProviderInstance {
  harness?: import("./harness.js").ProviderHarnessCapability;
  chat?: ProviderChatCapability;
  jsonSchema?: ProviderJsonSchemaCapability;
  modelCapabilities?: Record<string, ProviderModelCapability>;
  catalog?: ProviderCatalogCapability;
  describeModel?(name: string, protocol?: string): ModelProfile | undefined;
  testConnection?(signal: AbortSignal): Promise<void | ProviderConnectionResult>;
  dispose?(): void | Promise<void>;
}

/** Entry exported by a provider extension under `activate().providers[providerId]`. */
export interface ProviderImplementation {
  createInstance(ctx: ProviderInstanceContext): ProviderInstance | Promise<ProviderInstance>;
  /** Optional headless provider-instance authorization step generator. */
  authorize?(
    ctx: ProviderAuthorizationContext,
  ): AsyncIterable<AuthorizationStep, void, InstallConfirmation | undefined>;
}
