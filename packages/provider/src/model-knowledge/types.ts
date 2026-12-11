import type { EffortToken, ModelCapability, ModelPricingProfile } from "../profile.js";

/** Effort semantics distinguishing output-effort ladders from reasoning-effort ladders. */
export type ModelKnowledgeEffortSemantics = "output" | "reasoning";

/** Canonical wire thinking mode values used across model-knowledge records. */
export type ModelKnowledgeThinkingType = "adaptive" | "enabled" | "disabled" | "between_tools";

/** Normalized camelCase thinking configuration (canonical `budgetTokens`, never snake_case). */
export type ModelKnowledgeThinkingConfig = {
  readonly type: ModelKnowledgeThinkingType;
  readonly display?: string;
  readonly budgetTokens?: number;
};

/** Raw request-body thinking configuration as authored in wire body patches. */
export type ModelKnowledgeThinkingBodyConfig = {
  readonly type: ModelKnowledgeThinkingType;
  readonly display?: string;
  readonly budget_tokens?: number;
};

/** One branch (`on` or `off`) of a model's thinking switch declaration. */
export type ModelKnowledgeThinkingSwitchBranch = {
  /**
   * Canonical normalized thinking configuration derived at load time (always camelCase
   * `budgetTokens`), eliminating runtime casts and snake-to-camel rewrites in presets.
   */
  readonly thinking?: ModelKnowledgeThinkingConfig;
  readonly body?: Readonly<Record<string, unknown>> & {
    readonly thinking?: ModelKnowledgeThinkingBodyConfig;
  };
  readonly providerOptions?: Readonly<
    Record<
      string,
      Readonly<Record<string, unknown>> & {
        readonly thinking?: ModelKnowledgeThinkingConfig;
      }
    >
  >;
};

/** Thinking toggle behavior declared for a model family. */
export type ModelKnowledgeThinkingSwitch = {
  readonly defaultState?: "on" | "off";
  readonly offBlockedEfforts?: readonly EffortToken[];
  readonly on?: ModelKnowledgeThinkingSwitchBranch;
  readonly off?: "omit" | ModelKnowledgeThinkingSwitchBranch;
};

/** Supported thinking mode flags declared for a model family. */
export type ModelKnowledgeThinkingTypes = {
  readonly adaptive?: boolean;
  readonly betweenTools?: boolean;
  readonly disabled?: boolean;
  readonly enabled?: boolean;
};

/** Structured thinking capability flags declared for a model family. */
export type ModelKnowledgeThinkingCapabilities = {
  readonly supported: boolean;
  readonly types?: ModelKnowledgeThinkingTypes;
};

/** Detailed service-tier declaration carrying optional wire body patch and input token cap. */
export type ModelKnowledgeServiceTierEntry = {
  readonly body?: Readonly<Record<string, unknown>>;
  readonly maxInputTokens?: number;
};

/** Service-tier declaration: either a list of tier IDs or a map keyed by tier ID. */
export type ModelKnowledgeServiceTiers =
  | readonly string[]
  | Readonly<Record<string, ModelKnowledgeServiceTierEntry>>;

/**
 * Validated, strongly typed model-knowledge declaration payload.
 * Declared as a type alias (not an interface) so it remains structurally assignable to
 * `Readonly<Record<string, unknown>>` for legacy consumers while providing full compile-time safety.
 */
export type ModelKnowledgeDeclaration = {
  readonly applyPatch?: boolean;
  readonly capabilities?: readonly ModelCapability[];
  readonly displayName?: string;
  readonly description?: string;
  readonly contextLength?: number;
  readonly outputLimit?: number;
  readonly pricing?: ModelPricingProfile;
  readonly effortSemantics?: ModelKnowledgeEffortSemantics;
  readonly supportedEfforts?: readonly EffortToken[];
  readonly supportedReasoningEfforts?: readonly EffortToken[];
  readonly defaultEffort?: EffortToken;
  readonly reasoningEffort?: EffortToken;
  readonly supportedReasoningModes?: readonly string[];
  readonly thinkingCapabilities?: ModelKnowledgeThinkingCapabilities;
  readonly supportsThinkingType?: "only";
  readonly supportsThinkingSwitch?: boolean;
  readonly thinkingSwitch?: ModelKnowledgeThinkingSwitch;
  readonly serviceTiers?: ModelKnowledgeServiceTiers;
};

/** A loaded record with its compiled, start-anchored regex; record order is match priority. */
export interface CompiledModelKnowledgeRecord {
  match: string;
  regex: RegExp;
  declare: ModelKnowledgeDeclaration;
}

export interface CompiledModelKnowledgeSource {
  readonly records: readonly CompiledModelKnowledgeRecord[];
  readonly defaults?: CompiledModelKnowledgeRecord;
}
