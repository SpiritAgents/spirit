import type { EffortToken, ModelCapability, ModelPricingProfile } from "../profile.js";

export type ModelKnowledgeEffortSemantics = "output" | "reasoning";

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

export type ModelKnowledgeThinkingSwitchBranch = {
  /** The loader normalizes provider wire fields to camelCase here. */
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

export type ModelKnowledgeThinkingSwitch = {
  readonly defaultState?: "on" | "off";
  readonly offBlockedEfforts?: readonly EffortToken[];
  readonly on?: ModelKnowledgeThinkingSwitchBranch;
  readonly off?: "omit" | ModelKnowledgeThinkingSwitchBranch;
};

export type ModelKnowledgeThinkingTypes = {
  readonly adaptive?: boolean;
  readonly betweenTools?: boolean;
  readonly disabled?: boolean;
  readonly enabled?: boolean;
};

export type ModelKnowledgeThinkingCapabilities = {
  readonly supported: boolean;
  readonly types?: ModelKnowledgeThinkingTypes;
};

export type ModelKnowledgeServiceTierEntry = {
  readonly body?: Readonly<Record<string, unknown>>;
  readonly maxInputTokens?: number;
};

export type ModelKnowledgeServiceTiers =
  | readonly string[]
  | Readonly<Record<string, ModelKnowledgeServiceTierEntry>>;

/** Use a type alias to keep declarations assignable to Readonly<Record<string, unknown>>. */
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
