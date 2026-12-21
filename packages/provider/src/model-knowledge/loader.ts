import {
  isModelCapability,
  normalizeEffortToken,
  type EffortToken,
  type ModelCapability,
  type ModelPricingProfile,
} from "../profile.js";
import type {
  CompiledModelKnowledgeRecord,
  CompiledModelKnowledgeSource,
  ModelKnowledgeDeclaration,
  ModelKnowledgeServiceTierEntry,
  ModelKnowledgeServiceTiers,
  ModelKnowledgeThinkingBodyConfig,
  ModelKnowledgeThinkingCapabilities,
  ModelKnowledgeThinkingConfig,
  ModelKnowledgeThinkingSwitch,
  ModelKnowledgeThinkingSwitchBranch,
  ModelKnowledgeThinkingType,
  ModelKnowledgeThinkingTypes,
} from "./types.js";

export class ModelKnowledgeLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelKnowledgeLoadError";
  }
}

const ALLOWED_DECLARATION_KEYS: ReadonlySet<string> = new Set([
  "applyPatch",
  "capabilities",
  "displayName",
  "description",
  "contextLength",
  "outputLimit",
  "pricing",
  "effortSemantics",
  "supportedEfforts",
  "supportedReasoningEfforts",
  "defaultEffort",
  "reasoningEffort",
  "supportedReasoningModes",
  "thinkingCapabilities",
  "supportsThinkingType",
  "supportsThinkingSwitch",
  "thinkingSwitch",
  "serviceTiers",
]);

const ALLOWED_THINKING_TYPES: ReadonlySet<string> = new Set([
  "adaptive",
  "enabled",
  "disabled",
  "between_tools",
]);

const ALLOWED_THINKING_CAP_KEYS: ReadonlySet<string> = new Set(["supported", "types"]);
const ALLOWED_THINKING_TYPES_KEYS: ReadonlySet<string> = new Set([
  "adaptive",
  "betweenTools",
  "disabled",
  "enabled",
]);
const ALLOWED_THINKING_SWITCH_KEYS: ReadonlySet<string> = new Set([
  "defaultState",
  "offBlockedEfforts",
  "on",
  "off",
]);
const ALLOWED_THINKING_BRANCH_KEYS: ReadonlySet<string> = new Set([
  "thinking",
  "body",
  "providerOptions",
]);
const ALLOWED_SERVICE_TIER_ENTRY_KEYS: ReadonlySet<string> = new Set(["body", "maxInputTokens"]);

/**
 * Strips the aggregator routing prefix from a model ID: a single-slash ID is treated as
 * `<route>/<canonical-id>` (`openai/gpt-5.5` → `gpt-5.5`). IDs without a slash, and path-like IDs
 * with several slashes (Vertex `publishers/google/models/…`), are not simple aggregator routes and
 * are returned unchanged.
 */
export function stripModelIdAggregatorPrefix(modelId: string): string {
  const trimmed = modelId.trim();
  const slashIndex = trimmed.indexOf("/");
  if (slashIndex <= 0 || slashIndex !== trimmed.lastIndexOf("/")) {
    return trimmed;
  }
  const stripped = trimmed.slice(slashIndex + 1).trim();
  return stripped.length > 0 ? stripped : trimmed;
}

/** Normalization applied before matching: route prefix and Vercel Batch/Fast suffix stripped, then lowercase folding. */
export function normalizeModelKnowledgeModelId(modelId: string): string {
  const trimmed = modelId.trim();
  const withoutRoutingSuffix = trimmed.endsWith(")")
    ? trimmed.replace(/\s+\((?:batch|fast)\)$/i, "")
    : trimmed;
  return stripModelIdAggregatorPrefix(withoutRoutingSuffix).toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertAllowedKeys(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  context: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new ModelKnowledgeLoadError(`${context}: unknown key ${JSON.stringify(key)}.`);
    }
  }
}

function parseBoolean(value: unknown, context: string): boolean {
  if (typeof value !== "boolean") {
    throw new ModelKnowledgeLoadError(`${context} must be a boolean.`);
  }
  return value;
}

function parseNonEmptyString(value: unknown, context: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ModelKnowledgeLoadError(`${context} must be a non-empty string.`);
  }
  return value.trim();
}

function parsePositiveNumber(value: unknown, context: string): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new ModelKnowledgeLoadError(`${context} must be a finite positive number.`);
  }
  return value;
}

function parseEffortToken(value: unknown, context: string): EffortToken {
  const token = normalizeEffortToken(value);
  if (token === undefined) {
    throw new ModelKnowledgeLoadError(`${context} must be a valid effort token.`);
  }
  return token;
}

function parseEffortArray(value: unknown, context: string): readonly EffortToken[] {
  if (!Array.isArray(value)) {
    throw new ModelKnowledgeLoadError(`${context} must be an array of effort tokens.`);
  }
  const result: EffortToken[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const token = parseEffortToken(value[index], `${context}[${index}]`);
    if (!result.includes(token)) {
      result.push(token);
    }
  }
  return result;
}

function parseNonEmptyStringArray(value: unknown, context: string): readonly string[] {
  if (!Array.isArray(value)) {
    throw new ModelKnowledgeLoadError(`${context} must be an array of strings.`);
  }
  return value.map((item, index) => parseNonEmptyString(item, `${context}[${index}]`));
}

function parseCapabilitiesArray(value: unknown, context: string): readonly ModelCapability[] {
  if (!Array.isArray(value)) {
    throw new ModelKnowledgeLoadError(`${context} must be an array of model capabilities.`);
  }
  const result: ModelCapability[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const item = value[index];
    if (!isModelCapability(item)) {
      throw new ModelKnowledgeLoadError(`${context}[${index}] must be a valid model capability.`);
    }
    if (!result.includes(item)) {
      result.push(item);
    }
  }
  return result;
}

function parseThinkingType(value: unknown, context: string): ModelKnowledgeThinkingType {
  if (typeof value !== "string" || !ALLOWED_THINKING_TYPES.has(value)) {
    throw new ModelKnowledgeLoadError(
      `${context} must be one of "adaptive", "enabled", "disabled", or "between_tools".`,
    );
  }
  return value as ModelKnowledgeThinkingType;
}

const ALLOWED_THINKING_CONFIG_KEYS = new Set(["type", "display", "budgetTokens", "budget_tokens"]);

function parseNormalizedThinkingConfig(
  value: unknown,
  context: string,
): ModelKnowledgeThinkingConfig {
  if (!isRecord(value)) {
    throw new ModelKnowledgeLoadError(`${context} must be an object.`);
  }
  assertAllowedKeys(value, ALLOWED_THINKING_CONFIG_KEYS, context);
  const type = parseThinkingType(value.type, `${context}.type`);
  let display: string | undefined;
  if (value.display !== undefined) {
    display = parseNonEmptyString(value.display, `${context}.display`);
  }
  let budgetTokens: number | undefined;
  if (value.budgetTokens !== undefined) {
    budgetTokens = parsePositiveNumber(value.budgetTokens, `${context}.budgetTokens`);
  }
  if (value.budget_tokens !== undefined) {
    const parsedSnake = parsePositiveNumber(value.budget_tokens, `${context}.budget_tokens`);
    if (budgetTokens !== undefined && budgetTokens !== parsedSnake) {
      throw new ModelKnowledgeLoadError(
        `${context} defines conflicting "budgetTokens" and "budget_tokens".`,
      );
    }
    budgetTokens = parsedSnake;
  }
  return {
    type,
    ...(display !== undefined ? { display } : {}),
    ...(budgetTokens !== undefined ? { budgetTokens } : {}),
  };
}

function toBodyThinkingConfig(
  config: ModelKnowledgeThinkingConfig,
): ModelKnowledgeThinkingBodyConfig {
  return {
    type: config.type,
    ...(config.display !== undefined ? { display: config.display } : {}),
    ...(config.budgetTokens !== undefined ? { budget_tokens: config.budgetTokens } : {}),
  };
}

function parseThinkingCapabilities(
  value: unknown,
  context: string,
): ModelKnowledgeThinkingCapabilities {
  if (!isRecord(value)) {
    throw new ModelKnowledgeLoadError(`${context} must be an object.`);
  }
  assertAllowedKeys(value, ALLOWED_THINKING_CAP_KEYS, context);
  const supported = parseBoolean(value.supported, `${context}.supported`);
  if (value.types === undefined) {
    return { supported };
  }
  if (!isRecord(value.types)) {
    throw new ModelKnowledgeLoadError(`${context}.types must be an object.`);
  }
  assertAllowedKeys(value.types, ALLOWED_THINKING_TYPES_KEYS, `${context}.types`);
  const types: {
    adaptive?: boolean;
    betweenTools?: boolean;
    disabled?: boolean;
    enabled?: boolean;
  } = {};
  if (value.types.adaptive !== undefined) {
    types.adaptive = parseBoolean(value.types.adaptive, `${context}.types.adaptive`);
  }
  if (value.types.betweenTools !== undefined) {
    types.betweenTools = parseBoolean(value.types.betweenTools, `${context}.types.betweenTools`);
  }
  if (value.types.disabled !== undefined) {
    types.disabled = parseBoolean(value.types.disabled, `${context}.types.disabled`);
  }
  if (value.types.enabled !== undefined) {
    types.enabled = parseBoolean(value.types.enabled, `${context}.types.enabled`);
  }
  return { supported, types: types as ModelKnowledgeThinkingTypes };
}

function parseThinkingSwitchBranch(
  value: unknown,
  context: string,
): ModelKnowledgeThinkingSwitchBranch {
  if (!isRecord(value)) {
    throw new ModelKnowledgeLoadError(`${context} must be an object.`);
  }
  assertAllowedKeys(value, ALLOWED_THINKING_BRANCH_KEYS, context);

  let canonicalThinking: ModelKnowledgeThinkingConfig | undefined;
  if (value.thinking !== undefined) {
    canonicalThinking = parseNormalizedThinkingConfig(value.thinking, `${context}.thinking`);
  }

  let providerOptions:
    | Record<string, Record<string, unknown> & { readonly thinking?: ModelKnowledgeThinkingConfig }>
    | undefined;
  let anthropicProviderThinking: ModelKnowledgeThinkingConfig | undefined;
  let firstNamespaceThinking: ModelKnowledgeThinkingConfig | undefined;

  if (value.providerOptions !== undefined) {
    if (!isRecord(value.providerOptions)) {
      throw new ModelKnowledgeLoadError(`${context}.providerOptions must be an object.`);
    }
    providerOptions = {};
    for (const [namespace, nsValue] of Object.entries(value.providerOptions)) {
      if (!isRecord(nsValue)) {
        throw new ModelKnowledgeLoadError(
          `${context}.providerOptions.${namespace} must be an object.`,
        );
      }
      const normalizedNs: Record<string, unknown> = { ...nsValue };
      if (nsValue.thinking !== undefined) {
        const parsedThinking = parseNormalizedThinkingConfig(
          nsValue.thinking,
          `${context}.providerOptions.${namespace}.thinking`,
        );
        normalizedNs.thinking = parsedThinking;
        if (namespace === "anthropic") {
          anthropicProviderThinking = parsedThinking;
        }
        firstNamespaceThinking ??= parsedThinking;
      }
      providerOptions[namespace] = normalizedNs;
    }
  }

  let body:
    | (Record<string, unknown> & { readonly thinking?: ModelKnowledgeThinkingBodyConfig })
    | undefined;
  let bodyThinking: ModelKnowledgeThinkingConfig | undefined;

  if (value.body !== undefined) {
    if (!isRecord(value.body)) {
      throw new ModelKnowledgeLoadError(`${context}.body must be an object.`);
    }
    const normalizedBody: Record<string, unknown> = { ...value.body };
    if (value.body.thinking !== undefined) {
      bodyThinking = parseNormalizedThinkingConfig(value.body.thinking, `${context}.body.thinking`);
      normalizedBody.thinking = toBodyThinkingConfig(bodyThinking);
    }
    body = normalizedBody;
  }

  const thinking =
    canonicalThinking ?? anthropicProviderThinking ?? firstNamespaceThinking ?? bodyThinking;

  return {
    ...(thinking !== undefined ? { thinking } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(providerOptions !== undefined ? { providerOptions } : {}),
  };
}

function parseThinkingSwitch(value: unknown, context: string): ModelKnowledgeThinkingSwitch {
  if (!isRecord(value)) {
    throw new ModelKnowledgeLoadError(`${context} must be an object.`);
  }
  assertAllowedKeys(value, ALLOWED_THINKING_SWITCH_KEYS, context);

  let defaultState: "on" | "off" | undefined;
  if (value.defaultState !== undefined) {
    if (value.defaultState !== "on" && value.defaultState !== "off") {
      throw new ModelKnowledgeLoadError(`${context}.defaultState must be "on" or "off".`);
    }
    defaultState = value.defaultState;
  }

  let offBlockedEfforts: readonly EffortToken[] | undefined;
  if (value.offBlockedEfforts !== undefined) {
    offBlockedEfforts = parseEffortArray(value.offBlockedEfforts, `${context}.offBlockedEfforts`);
  }

  let on: ModelKnowledgeThinkingSwitchBranch | undefined;
  if (value.on !== undefined) {
    on = parseThinkingSwitchBranch(value.on, `${context}.on`);
  }

  let off: "omit" | ModelKnowledgeThinkingSwitchBranch | undefined;
  if (value.off !== undefined) {
    off = value.off === "omit" ? "omit" : parseThinkingSwitchBranch(value.off, `${context}.off`);
  }

  return {
    ...(defaultState !== undefined ? { defaultState } : {}),
    ...(offBlockedEfforts !== undefined ? { offBlockedEfforts } : {}),
    ...(on !== undefined ? { on } : {}),
    ...(off !== undefined ? { off } : {}),
  };
}

function parseServiceTiers(value: unknown, context: string): ModelKnowledgeServiceTiers {
  if (Array.isArray(value)) {
    return parseNonEmptyStringArray(value, context);
  }
  if (!isRecord(value)) {
    throw new ModelKnowledgeLoadError(`${context} must be an array of strings or an object map.`);
  }
  const result: Record<string, ModelKnowledgeServiceTierEntry> = {};
  for (const [tierId, rawEntry] of Object.entries(value)) {
    const trimmedId = parseNonEmptyString(tierId, `${context} key`);
    if (!isRecord(rawEntry)) {
      throw new ModelKnowledgeLoadError(`${context}.${trimmedId} must be an object.`);
    }
    assertAllowedKeys(rawEntry, ALLOWED_SERVICE_TIER_ENTRY_KEYS, `${context}.${trimmedId}`);
    let body: Readonly<Record<string, unknown>> | undefined;
    if (rawEntry.body !== undefined) {
      if (!isRecord(rawEntry.body)) {
        throw new ModelKnowledgeLoadError(`${context}.${trimmedId}.body must be an object.`);
      }
      body = { ...rawEntry.body };
    }
    let maxInputTokens: number | undefined;
    if (rawEntry.maxInputTokens !== undefined) {
      maxInputTokens = parsePositiveNumber(
        rawEntry.maxInputTokens,
        `${context}.${trimmedId}.maxInputTokens`,
      );
    }
    result[trimmedId] = {
      ...(body !== undefined ? { body } : {}),
      ...(maxInputTokens !== undefined ? { maxInputTokens } : {}),
    };
  }
  return result;
}

export function validateModelKnowledgeDeclaration(
  value: unknown,
  context = "model-knowledge declare",
): ModelKnowledgeDeclaration {
  if (!isRecord(value)) {
    throw new ModelKnowledgeLoadError(`${context} requires a "declare" object.`);
  }
  assertAllowedKeys(value, ALLOWED_DECLARATION_KEYS, context);

  const out: {
    applyPatch?: boolean;
    capabilities?: readonly ModelCapability[];
    displayName?: string;
    description?: string;
    contextLength?: number;
    outputLimit?: number;
    pricing?: ModelPricingProfile;
    effortSemantics?: "output" | "reasoning";
    supportedEfforts?: readonly EffortToken[];
    supportedReasoningEfforts?: readonly EffortToken[];
    defaultEffort?: EffortToken;
    reasoningEffort?: EffortToken;
    supportedReasoningModes?: readonly string[];
    thinkingCapabilities?: ModelKnowledgeThinkingCapabilities;
    supportsThinkingType?: "only";
    supportsThinkingSwitch?: boolean;
    thinkingSwitch?: ModelKnowledgeThinkingSwitch;
    serviceTiers?: ModelKnowledgeServiceTiers;
  } = {};

  if (value.applyPatch !== undefined) {
    out.applyPatch = parseBoolean(value.applyPatch, `${context}.applyPatch`);
  }
  if (value.capabilities !== undefined) {
    out.capabilities = parseCapabilitiesArray(value.capabilities, `${context}.capabilities`);
  }
  if (value.displayName !== undefined) {
    out.displayName = parseNonEmptyString(value.displayName, `${context}.displayName`);
  }
  if (value.description !== undefined) {
    out.description = parseNonEmptyString(value.description, `${context}.description`);
  }
  if (value.contextLength !== undefined) {
    out.contextLength = parsePositiveNumber(value.contextLength, `${context}.contextLength`);
  }
  if (value.outputLimit !== undefined) {
    out.outputLimit = parsePositiveNumber(value.outputLimit, `${context}.outputLimit`);
  }
  if (value.pricing !== undefined) {
    if (!isRecord(value.pricing)) {
      throw new ModelKnowledgeLoadError(`${context}.pricing must be an object.`);
    }
    out.pricing = value.pricing as ModelPricingProfile;
  }
  if (value.effortSemantics !== undefined) {
    if (value.effortSemantics !== "output" && value.effortSemantics !== "reasoning") {
      throw new ModelKnowledgeLoadError(
        `${context}.effortSemantics must be "output" or "reasoning".`,
      );
    }
    out.effortSemantics = value.effortSemantics;
  }
  if (value.supportedEfforts !== undefined) {
    out.supportedEfforts = parseEffortArray(value.supportedEfforts, `${context}.supportedEfforts`);
  }
  if (value.supportedReasoningEfforts !== undefined) {
    out.supportedReasoningEfforts = parseEffortArray(
      value.supportedReasoningEfforts,
      `${context}.supportedReasoningEfforts`,
    );
  }
  if (value.defaultEffort !== undefined) {
    out.defaultEffort = parseEffortToken(value.defaultEffort, `${context}.defaultEffort`);
  }
  if (value.reasoningEffort !== undefined) {
    out.reasoningEffort = parseEffortToken(value.reasoningEffort, `${context}.reasoningEffort`);
  }
  if (value.supportedReasoningModes !== undefined) {
    out.supportedReasoningModes = parseNonEmptyStringArray(
      value.supportedReasoningModes,
      `${context}.supportedReasoningModes`,
    );
  }
  if (value.thinkingCapabilities !== undefined) {
    out.thinkingCapabilities = parseThinkingCapabilities(
      value.thinkingCapabilities,
      `${context}.thinkingCapabilities`,
    );
  }
  if (value.supportsThinkingType !== undefined) {
    if (value.supportsThinkingType !== "only") {
      throw new ModelKnowledgeLoadError(`${context}.supportsThinkingType must be "only".`);
    }
    out.supportsThinkingType = value.supportsThinkingType;
  }
  if (value.supportsThinkingSwitch !== undefined) {
    out.supportsThinkingSwitch = parseBoolean(
      value.supportsThinkingSwitch,
      `${context}.supportsThinkingSwitch`,
    );
  }
  if (value.thinkingSwitch !== undefined) {
    out.thinkingSwitch = parseThinkingSwitch(value.thinkingSwitch, `${context}.thinkingSwitch`);
  }
  if (value.serviceTiers !== undefined) {
    out.serviceTiers = parseServiceTiers(value.serviceTiers, `${context}.serviceTiers`);
  }

  return out;
}

/**
 * Loads and validates model-knowledge data (`{ models: [{ match, declare }] }`). Regexes are
 * compiled start-anchored; an invalid regex or malformed record fails the whole load.
 */
export function loadModelKnowledgeRecords(
  data: unknown,
  source = "model-knowledge",
): CompiledModelKnowledgeRecord[] {
  if (!isRecord(data) || !Array.isArray(data.models)) {
    throw new ModelKnowledgeLoadError(`${source}: expected an object with a "models" array.`);
  }

  return data.models.map((record: unknown, index: number) =>
    compileModelKnowledgeRecord(record, `${source} models[${index}]`),
  );
}

function compileModelKnowledgeRecord(
  value: unknown,
  context: string,
): CompiledModelKnowledgeRecord {
  if (!isRecord(value)) {
    throw new ModelKnowledgeLoadError(`${context} must be an object.`);
  }
  const match = value.match;
  if (typeof match !== "string" || match.trim().length === 0) {
    throw new ModelKnowledgeLoadError(`${context} requires a non-empty "match" regex string.`);
  }
  const declared = validateModelKnowledgeDeclaration(value.declare, context);
  let regex: RegExp;
  try {
    regex = new RegExp(`^(?:${match})`);
  } catch (error) {
    throw new ModelKnowledgeLoadError(
      `${context} has an invalid "match" regex ${JSON.stringify(match)}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { match, regex, declare: declared };
}

export function loadModelKnowledgeSource(
  data: unknown,
  source = "model-knowledge",
): CompiledModelKnowledgeSource {
  const records = loadModelKnowledgeRecords(data, source);
  if (!isRecord(data) || (data.match === undefined && data.defaults === undefined)) {
    return { records };
  }
  if (data.match === undefined || data.defaults === undefined) {
    throw new ModelKnowledgeLoadError(`${source}: family "match" and "defaults" must be paired.`);
  }
  return {
    records,
    defaults: compileModelKnowledgeRecord(
      { match: data.match, declare: data.defaults },
      `${source} defaults`,
    ),
  };
}

/** First record whose regex matches at the start of an already-normalized model ID wins. */
export function lookupModelKnowledgeRecordNormalized(
  records: readonly CompiledModelKnowledgeRecord[],
  normalizedModelId: string,
): ModelKnowledgeDeclaration | undefined {
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i]!;
    if (record.regex.test(normalizedModelId)) {
      return record.declare;
    }
  }
  return undefined;
}

/** First record whose regex matches at the start of the normalized model ID wins. */
export function lookupModelKnowledgeRecord(
  records: readonly CompiledModelKnowledgeRecord[],
  modelId: string,
): ModelKnowledgeDeclaration | undefined {
  return lookupModelKnowledgeRecordNormalized(records, normalizeModelKnowledgeModelId(modelId));
}

/** Family defaults fold first over an already-normalized model ID; specific record wins on conflicts. */
export function lookupModelKnowledgeSourceNormalized(
  source: CompiledModelKnowledgeSource,
  normalizedModelId: string,
): ModelKnowledgeDeclaration | undefined {
  const specific = lookupModelKnowledgeRecordNormalized(source.records, normalizedModelId);
  const defaults = source.defaults?.regex.test(normalizedModelId)
    ? source.defaults.declare
    : undefined;
  if (specific === undefined && defaults === undefined) {
    return undefined;
  }
  if (defaults === undefined) {
    return specific;
  }
  if (specific === undefined) {
    return defaults;
  }
  return { ...defaults, ...specific };
}

/** Family defaults fold first; the more specific record still wins on conflicting keys. */
export function lookupModelKnowledgeSource(
  source: CompiledModelKnowledgeSource,
  modelId: string,
): ModelKnowledgeDeclaration | undefined {
  const normalized = normalizeModelKnowledgeModelId(modelId);
  const resolved = lookupModelKnowledgeSourceNormalized(source, normalized);
  return resolved !== undefined ? { ...resolved } : undefined;
}
