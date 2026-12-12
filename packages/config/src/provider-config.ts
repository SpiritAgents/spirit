import {
  EFFORT_TOKENS,
  isJsonObject,
  isModelCapability,
  type EffortToken,
  type JsonObject,
  type ModelProfileOverride,
} from "@spiritagent/provider";

import {
  SPIRIT_CONFIG_SCHEMA_VERSION,
  SpiritConfigSchemaError,
  type ModelRef,
  type ProviderKeyringReference,
} from "./schema-base.js";

/** One credential channel declaration stored under `providers[].credentials[slot]`. */
export interface ProviderCredentialChannel {
  value?: string;
  env?: string;
  keyring?: ProviderKeyringReference;
}

/** User-declared manual model entry persisted under `providers[].manualModels[]`. */
export interface ProviderManualModelEntry {
  name: string;
  profile?: ModelProfileOverride;
}

/** Per-model user preferences persisted under `providers[].modelPreferences[modelName]`. */
export interface ProviderModelPreferences {
  effort?: EffortToken;
  thinkingEnabled?: boolean;
  serviceTier?: string;
  mode?: string;
  profile?: ModelProfileOverride;
}

/**
 * Field-level patch for a model's persisted `ProviderModelPreferences`.
 * For each field: omitted/`undefined` leaves the existing value unchanged, `null` clears it,
 * and a non-null value sets it.
 */
export interface ProviderModelPreferencesPatch {
  effort?: EffortToken | null;
  thinkingEnabled?: boolean | null;
  serviceTier?: string | null;
  mode?: string | null;
  profile?: ModelProfileOverride | null;
}

/** Extension-backed provider instance entry persisted in `config.json` (`schemaVersion: 1`). */
export interface ProviderInstanceConfigEntry {
  id: string;
  extensionId: string;
  provider: string;
  label?: string;
  enabled?: boolean;
  config: JsonObject;
  credentials?: Record<string, ProviderCredentialChannel>;
  manualModels?: ProviderManualModelEntry[];
  modelPreferences?: Record<string, ProviderModelPreferences>;
}

/** Core extension-provider `config.json` shape (`schemaVersion: 1`). */
export interface ExtensionSpiritConfigCore {
  schemaVersion: typeof SPIRIT_CONFIG_SCHEMA_VERSION;
  providers: ProviderInstanceConfigEntry[];
  activeModel?: ModelRef;
  secondaryLanguageModel?: ModelRef;
  imageGenerationModel?: ModelRef;
  videoGenerationModel?: ModelRef;
}

/** Unrelated top-level `config.json` sections (`permission`, `agents`, `webHost`, ...) pass through. */
export interface ExtensionSpiritConfigFile extends ExtensionSpiritConfigCore {
  [key: string]: unknown;
}

const EFFORT_TOKEN_SET: ReadonlySet<string> = new Set(EFFORT_TOKENS);

const INSTANCE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "id",
  "extensionId",
  "provider",
  "label",
  "enabled",
  "config",
  "credentials",
  "manualModels",
  "modelPreferences",
]);

const CREDENTIAL_CHANNEL_ALLOWED_KEYS: ReadonlySet<string> = new Set(["value", "env", "keyring"]);
const KEYRING_REF_ALLOWED_KEYS: ReadonlySet<string> = new Set(["service", "account"]);
const MANUAL_MODEL_ALLOWED_KEYS: ReadonlySet<string> = new Set(["name", "profile"]);
const MODEL_PREFERENCES_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "effort",
  "thinkingEnabled",
  "serviceTier",
  "mode",
  "profile",
]);
const MODEL_PREFERENCES_PATCH_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "effort",
  "thinkingEnabled",
  "serviceTier",
  "mode",
  "profile",
]);
const MODEL_PROFILE_OVERRIDE_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "displayName",
  "description",
  "capabilities",
  "contextLength",
  "outputLimit",
  "effort",
  "thinking",
  "serviceTiers",
  "modes",
  "applyPatch",
  "dataPolicy",
  "audioInputSupport",
  "pricing",
]);
const MODEL_PRICING_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "inputPerTokenUsd",
  "outputPerTokenUsd",
  "cachedInputPerTokenUsd",
  "imagePerUnitUsd",
  "requestPerCallUsd",
  "additionalPricing",
  "imagePerMegapixelUsd",
  "imageExamplePricing",
  "videoExamplePricing",
  "videoDurationPricing",
]);
const MODEL_PRICING_STRING_KEYS = [
  "inputPerTokenUsd",
  "outputPerTokenUsd",
  "cachedInputPerTokenUsd",
  "imagePerUnitUsd",
  "requestPerCallUsd",
  "imagePerMegapixelUsd",
] as const;
const MODEL_EXAMPLE_PRICING_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "priceUsd",
  "description",
]);
const MODEL_VIDEO_DURATION_PRICING_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  "resolution",
  "audio",
  "costPerSecondUsd",
]);
const MODEL_REF_ALLOWED_KEYS: ReadonlySet<string> = new Set(["providerId", "name"]);

const ROLE_MODEL_REF_KEYS = [
  "activeModel",
  "secondaryLanguageModel",
  "imageGenerationModel",
  "videoGenerationModel",
] as const;

type UnknownRecord = Record<string, unknown>;

function isPlainRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertAllowedKeys(
  record: UnknownRecord,
  allowed: ReadonlySet<string>,
  context: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) {
      throw new SpiritConfigSchemaError(`${context}: unknown key ${JSON.stringify(key)}.`);
    }
  }
}

function assertRequiredNonBlankString(record: UnknownRecord, key: string, context: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new SpiritConfigSchemaError(
      `${context}: ${JSON.stringify(key)} must be a non-empty string.`,
    );
  }
  return value;
}

function assertJsonValue(value: unknown, context: string): void {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    (typeof value === "number" && Number.isFinite(value))
  ) {
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertJsonValue(item, `${context}[${index}]`));
    return;
  }
  if (isPlainRecord(value)) {
    for (const [key, nested] of Object.entries(value)) {
      if (nested === undefined) {
        continue;
      }
      assertJsonValue(nested, `${context}.${key}`);
    }
    return;
  }
  throw new SpiritConfigSchemaError(`${context} must be a JSON-serializable value.`);
}

function validateCredentialChannel(value: unknown, context: string): void {
  if (!isPlainRecord(value)) {
    throw new SpiritConfigSchemaError(`${context} must be an object.`);
  }
  assertAllowedKeys(value, CREDENTIAL_CHANNEL_ALLOWED_KEYS, context);
  if (value["value"] !== undefined && typeof value["value"] !== "string") {
    throw new SpiritConfigSchemaError(`${context}: "value" must be a string.`);
  }
  if (value["env"] !== undefined && typeof value["env"] !== "string") {
    throw new SpiritConfigSchemaError(`${context}: "env" must be a string.`);
  }
  const keyring = value["keyring"];
  if (keyring !== undefined) {
    if (!isPlainRecord(keyring)) {
      throw new SpiritConfigSchemaError(
        `${context}.keyring must be an object with "service" and "account".`,
      );
    }
    assertAllowedKeys(keyring, KEYRING_REF_ALLOWED_KEYS, `${context}.keyring`);
    assertRequiredNonBlankString(keyring, "service", `${context}.keyring`);
    assertRequiredNonBlankString(keyring, "account", `${context}.keyring`);
  }
}

export function validateModelProfileOverride(
  value: unknown,
  context = "profile",
): ModelProfileOverride {
  if (!isPlainRecord(value)) {
    throw new SpiritConfigSchemaError(`${context} must be an object.`);
  }
  assertAllowedKeys(value, MODEL_PROFILE_OVERRIDE_ALLOWED_KEYS, context);
  if (value["displayName"] !== undefined && typeof value["displayName"] !== "string") {
    throw new SpiritConfigSchemaError(`${context}: "displayName" must be a string.`);
  }
  if (value["description"] !== undefined && typeof value["description"] !== "string") {
    throw new SpiritConfigSchemaError(`${context}: "description" must be a string.`);
  }
  if (
    value["dataPolicy"] !== undefined &&
    value["dataPolicy"] !== "standard" &&
    value["dataPolicy"] !== "contributor"
  ) {
    throw new SpiritConfigSchemaError(
      `${context}: "dataPolicy" must be "standard" or "contributor".`,
    );
  }
  if (value["audioInputSupport"] !== undefined && value["audioInputSupport"] !== "partial") {
    throw new SpiritConfigSchemaError(`${context}: "audioInputSupport" must be "partial".`);
  }
  if (value["capabilities"] !== undefined) {
    if (!Array.isArray(value["capabilities"])) {
      throw new SpiritConfigSchemaError(`${context}: "capabilities" must be an array.`);
    }
    for (const cap of value["capabilities"]) {
      if (!isModelCapability(cap)) {
        throw new SpiritConfigSchemaError(`${context}: invalid capability ${JSON.stringify(cap)}.`);
      }
    }
  }
  for (const numKey of ["contextLength", "outputLimit"] as const) {
    const num = value[numKey];
    if (num !== undefined && (typeof num !== "number" || !Number.isFinite(num) || num <= 0)) {
      throw new SpiritConfigSchemaError(
        `${context}: ${JSON.stringify(numKey)} must be a positive number.`,
      );
    }
  }
  if (value["effort"] !== undefined) {
    const effort = value["effort"];
    if (!isPlainRecord(effort)) {
      throw new SpiritConfigSchemaError(`${context}.effort must be an object.`);
    }
    assertAllowedKeys(effort, new Set(["values", "default"]), `${context}.effort`);
    if (!Array.isArray(effort["values"])) {
      throw new SpiritConfigSchemaError(`${context}.effort: "values" must be an array.`);
    }
    for (const token of effort["values"]) {
      if (typeof token !== "string" || !EFFORT_TOKEN_SET.has(token)) {
        throw new SpiritConfigSchemaError(
          `${context}.effort: invalid effort token ${JSON.stringify(token)}.`,
        );
      }
    }
    if (
      effort["default"] !== undefined &&
      (typeof effort["default"] !== "string" || !EFFORT_TOKEN_SET.has(effort["default"]))
    ) {
      throw new SpiritConfigSchemaError(
        `${context}.effort: invalid default effort ${JSON.stringify(effort["default"])}.`,
      );
    }
  }
  if (value["thinking"] !== undefined) {
    const thinking = value["thinking"];
    if (!isPlainRecord(thinking)) {
      throw new SpiritConfigSchemaError(`${context}.thinking must be an object.`);
    }
    if (thinking["always"] === true) {
      assertAllowedKeys(thinking, new Set(["always"]), `${context}.thinking`);
    } else if (thinking["switchable"] === true) {
      assertAllowedKeys(
        thinking,
        new Set(["switchable", "defaultState", "blockedEfforts"]),
        `${context}.thinking`,
      );
      if (
        thinking["defaultState"] !== undefined &&
        thinking["defaultState"] !== "on" &&
        thinking["defaultState"] !== "off"
      ) {
        throw new SpiritConfigSchemaError(
          `${context}.thinking: "defaultState" must be "on" or "off".`,
        );
      }
      if (thinking["blockedEfforts"] !== undefined) {
        if (!Array.isArray(thinking["blockedEfforts"])) {
          throw new SpiritConfigSchemaError(
            `${context}.thinking: "blockedEfforts" must be an array.`,
          );
        }
        for (const token of thinking["blockedEfforts"]) {
          if (typeof token !== "string" || !EFFORT_TOKEN_SET.has(token)) {
            throw new SpiritConfigSchemaError(
              `${context}.thinking: invalid blocked effort ${JSON.stringify(token)}.`,
            );
          }
        }
      }
    } else {
      throw new SpiritConfigSchemaError(
        `${context}.thinking must declare either { always: true } or { switchable: true }.`,
      );
    }
  }
  if (value["serviceTiers"] !== undefined) {
    if (!Array.isArray(value["serviceTiers"])) {
      throw new SpiritConfigSchemaError(`${context}: "serviceTiers" must be an array.`);
    }
    value["serviceTiers"].forEach((tier, index) => {
      const tierContext = `${context}.serviceTiers[${index}]`;
      if (!isPlainRecord(tier)) {
        throw new SpiritConfigSchemaError(`${tierContext} must be an object.`);
      }
      assertAllowedKeys(
        tier,
        new Set(["id", "displayName", "description", "maxInputTokens"]),
        tierContext,
      );
      assertRequiredNonBlankString(tier, "id", tierContext);
      if (tier["displayName"] !== undefined && typeof tier["displayName"] !== "string") {
        throw new SpiritConfigSchemaError(`${tierContext}: "displayName" must be a string.`);
      }
      if (tier["description"] !== undefined && typeof tier["description"] !== "string") {
        throw new SpiritConfigSchemaError(`${tierContext}: "description" must be a string.`);
      }
      const maxInput = tier["maxInputTokens"];
      if (
        maxInput !== undefined &&
        (typeof maxInput !== "number" || !Number.isInteger(maxInput) || maxInput <= 0)
      ) {
        throw new SpiritConfigSchemaError(
          `${tierContext}: "maxInputTokens" must be a positive integer.`,
        );
      }
    });
  }
  if (value["modes"] !== undefined) {
    if (!Array.isArray(value["modes"])) {
      throw new SpiritConfigSchemaError(`${context}: "modes" must be an array.`);
    }
    for (const mode of value["modes"]) {
      if (typeof mode !== "string" || mode.trim().length === 0) {
        throw new SpiritConfigSchemaError(`${context}: "modes" items must be non-empty strings.`);
      }
    }
  }
  if (value["applyPatch"] !== undefined && typeof value["applyPatch"] !== "boolean") {
    throw new SpiritConfigSchemaError(`${context}: "applyPatch" must be a boolean.`);
  }
  if (value["pricing"] !== undefined) {
    validateModelPricingProfile(value["pricing"], `${context}.pricing`);
  }
  return value as ModelProfileOverride;
}

function validateModelPricingProfile(value: unknown, context: string): void {
  if (!isPlainRecord(value)) {
    throw new SpiritConfigSchemaError(`${context} must be an object.`);
  }
  assertAllowedKeys(value, MODEL_PRICING_ALLOWED_KEYS, context);
  for (const strKey of MODEL_PRICING_STRING_KEYS) {
    if (value[strKey] !== undefined && typeof value[strKey] !== "string") {
      throw new SpiritConfigSchemaError(`${context}: ${JSON.stringify(strKey)} must be a string.`);
    }
  }
  if (value["additionalPricing"] !== undefined) {
    const additional = value["additionalPricing"];
    if (!isPlainRecord(additional)) {
      throw new SpiritConfigSchemaError(`${context}.additionalPricing must be an object.`);
    }
    for (const [k, v] of Object.entries(additional)) {
      if (v !== undefined && typeof v !== "string") {
        throw new SpiritConfigSchemaError(`${context}.additionalPricing.${k} must be a string.`);
      }
    }
  }
  for (const exampleKey of ["imageExamplePricing", "videoExamplePricing"] as const) {
    const example = value[exampleKey];
    if (example !== undefined) {
      const exampleContext = `${context}.${exampleKey}`;
      if (!isPlainRecord(example)) {
        throw new SpiritConfigSchemaError(`${exampleContext} must be an object.`);
      }
      assertAllowedKeys(example, MODEL_EXAMPLE_PRICING_ALLOWED_KEYS, exampleContext);
      if (example["priceUsd"] !== undefined && typeof example["priceUsd"] !== "string") {
        throw new SpiritConfigSchemaError(`${exampleContext}: "priceUsd" must be a string.`);
      }
      if (example["description"] !== undefined && typeof example["description"] !== "string") {
        throw new SpiritConfigSchemaError(`${exampleContext}: "description" must be a string.`);
      }
    }
  }
  if (value["videoDurationPricing"] !== undefined) {
    if (!Array.isArray(value["videoDurationPricing"])) {
      throw new SpiritConfigSchemaError(`${context}: "videoDurationPricing" must be an array.`);
    }
    value["videoDurationPricing"].forEach((entry, index) => {
      const entryContext = `${context}.videoDurationPricing[${index}]`;
      if (!isPlainRecord(entry)) {
        throw new SpiritConfigSchemaError(`${entryContext} must be an object.`);
      }
      assertAllowedKeys(entry, MODEL_VIDEO_DURATION_PRICING_ALLOWED_KEYS, entryContext);
      assertRequiredNonBlankString(entry, "resolution", entryContext);
      if (entry["audio"] !== undefined && typeof entry["audio"] !== "boolean") {
        throw new SpiritConfigSchemaError(`${entryContext}: "audio" must be a boolean.`);
      }
      if (
        entry["costPerSecondUsd"] !== undefined &&
        typeof entry["costPerSecondUsd"] !== "string"
      ) {
        throw new SpiritConfigSchemaError(`${entryContext}: "costPerSecondUsd" must be a string.`);
      }
    });
  }
}

function setOwnProperty<T>(target: Record<string, T>, key: string, value: T): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function cloneModelProfileOverride(
  profile: ModelProfileOverride | undefined,
): ModelProfileOverride | undefined {
  if (!profile || Object.keys(profile).length === 0) {
    return undefined;
  }
  return structuredClone(profile);
}

/** Safely reads `entry.modelPreferences[modelName]` without prototype chain interference. */
export function getProviderModelPreferences(
  entry: Pick<ProviderInstanceConfigEntry, "modelPreferences"> | undefined,
  modelName: string,
): ProviderModelPreferences | undefined {
  const prefs = entry?.modelPreferences;
  if (!prefs || !Object.prototype.hasOwnProperty.call(prefs, modelName)) {
    return undefined;
  }
  return prefs[modelName];
}

/** Returns true when a `ProviderModelPreferences` object has no meaningful fields set. */
export function isEmptyProviderModelPreferences(
  preferences: ProviderModelPreferences | undefined,
): boolean {
  if (!preferences) {
    return true;
  }
  if (
    preferences.effort !== undefined ||
    preferences.thinkingEnabled !== undefined ||
    preferences.serviceTier !== undefined ||
    preferences.mode !== undefined
  ) {
    return false;
  }
  return !preferences.profile || Object.keys(preferences.profile).length === 0;
}

/**
 * Returns a new `modelPreferences` record with `modelName` set to `preferences` (or removed when
 * `preferences` is `undefined`/empty). Returns `undefined` when the resulting map is empty.
 * Safe for prototype property names such as `"__proto__"`, `"constructor"`, and `"toString"`.
 */
export function withProviderModelPreferences(
  existingMap: Readonly<Record<string, ProviderModelPreferences>> | undefined,
  modelName: string,
  preferences: ProviderModelPreferences | undefined,
): Record<string, ProviderModelPreferences> | undefined {
  const next: Record<string, ProviderModelPreferences> = {};
  if (existingMap) {
    for (const key of Object.keys(existingMap)) {
      if (key === modelName) {
        continue;
      }
      const value = existingMap[key];
      if (value && !isEmptyProviderModelPreferences(value)) {
        setOwnProperty(next, key, structuredClone(value));
      }
    }
  }
  if (preferences && !isEmptyProviderModelPreferences(preferences)) {
    const cleaned = structuredClone(preferences);
    if (cleaned.profile && Object.keys(cleaned.profile).length === 0) {
      delete cleaned.profile;
    }
    setOwnProperty(next, modelName, cleaned);
  }
  return Object.keys(next).length > 0 ? next : undefined;
}

function validateManualModelEntry(entry: unknown, context: string): ProviderManualModelEntry {
  if (!isPlainRecord(entry)) {
    throw new SpiritConfigSchemaError(`${context} must be an object.`);
  }
  assertAllowedKeys(entry, MANUAL_MODEL_ALLOWED_KEYS, context);
  const name = assertRequiredNonBlankString(entry, "name", context);
  let profile: ModelProfileOverride | undefined;
  if (entry["profile"] !== undefined) {
    profile = cloneModelProfileOverride(
      validateModelProfileOverride(entry["profile"], `${context}.profile`),
    );
  }
  return {
    name,
    ...(profile !== undefined ? { profile } : {}),
  };
}

function validateModelPreferences(
  entry: unknown,
  context: string,
): ProviderModelPreferences | undefined {
  if (!isPlainRecord(entry)) {
    throw new SpiritConfigSchemaError(`${context} must be an object.`);
  }
  assertAllowedKeys(entry, MODEL_PREFERENCES_ALLOWED_KEYS, context);
  const normalized: ProviderModelPreferences = {};
  if (entry["effort"] !== undefined) {
    if (typeof entry["effort"] !== "string" || !EFFORT_TOKEN_SET.has(entry["effort"])) {
      throw new SpiritConfigSchemaError(
        `${context}: "effort" must be one of: ${EFFORT_TOKENS.join(", ")}.`,
      );
    }
    normalized.effort = entry["effort"] as EffortToken;
  }
  if (entry["thinkingEnabled"] !== undefined) {
    if (typeof entry["thinkingEnabled"] !== "boolean") {
      throw new SpiritConfigSchemaError(`${context}: "thinkingEnabled" must be a boolean.`);
    }
    normalized.thinkingEnabled = entry["thinkingEnabled"];
  }
  if (entry["serviceTier"] !== undefined) {
    if (typeof entry["serviceTier"] !== "string" || entry["serviceTier"].trim().length === 0) {
      throw new SpiritConfigSchemaError(`${context}: "serviceTier" must be a non-empty string.`);
    }
    normalized.serviceTier = entry["serviceTier"];
  }
  if (entry["mode"] !== undefined) {
    if (typeof entry["mode"] !== "string" || entry["mode"].trim().length === 0) {
      throw new SpiritConfigSchemaError(`${context}: "mode" must be a non-empty string.`);
    }
    normalized.mode = entry["mode"];
  }
  if (entry["profile"] !== undefined) {
    const profile = cloneModelProfileOverride(
      validateModelProfileOverride(entry["profile"], `${context}.profile`),
    );
    if (profile !== undefined) {
      normalized.profile = profile;
    }
  }
  return isEmptyProviderModelPreferences(normalized) ? undefined : normalized;
}

/**
 * Merges a field-level `ProviderModelPreferencesPatch` into an existing `ProviderModelPreferences`
 * entry (or `undefined` for first-time preference writes). Omitted or `undefined` keys preserve
 * existing values, `null` clears the field, and non-null values replace that single field.
 * Returns `undefined` when all preference fields are cleared so empty entries are never persisted.
 */
export function applyProviderModelPreferencesPatch(
  existing: ProviderModelPreferences | undefined,
  patch: unknown,
  context = "patch",
): ProviderModelPreferences | undefined {
  if (!isPlainRecord(patch)) {
    throw new SpiritConfigSchemaError(`${context} must be an object.`);
  }
  assertAllowedKeys(patch, MODEL_PREFERENCES_PATCH_ALLOWED_KEYS, context);

  const next: UnknownRecord = existing
    ? (structuredClone(existing) as unknown as UnknownRecord)
    : {};
  for (const key of MODEL_PREFERENCES_PATCH_ALLOWED_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(patch, key)) {
      continue;
    }
    const value = patch[key];
    if (value === undefined) {
      continue;
    }
    if (value === null) {
      delete next[key];
    } else {
      next[key] = structuredClone(value);
    }
  }

  return validateModelPreferences(next, context);
}

function validateInstanceEntry(entry: unknown, context: string): ProviderInstanceConfigEntry {
  if (!isPlainRecord(entry)) {
    throw new SpiritConfigSchemaError(`${context} must be an object.`);
  }
  assertAllowedKeys(entry, INSTANCE_ALLOWED_KEYS, context);
  const id = assertRequiredNonBlankString(entry, "id", context);
  const extensionId = assertRequiredNonBlankString(entry, "extensionId", context);
  const provider = assertRequiredNonBlankString(entry, "provider", context);
  if (entry["label"] !== undefined && typeof entry["label"] !== "string") {
    throw new SpiritConfigSchemaError(`${context}: "label" must be a string.`);
  }
  if (entry["enabled"] !== undefined && typeof entry["enabled"] !== "boolean") {
    throw new SpiritConfigSchemaError(`${context}: "enabled" must be a boolean.`);
  }
  const configValue = entry["config"];
  if (!isJsonObject(configValue)) {
    throw new SpiritConfigSchemaError(`${context}: "config" must be a JSON object.`);
  }
  assertJsonValue(configValue, `${context}.config`);

  const credentials = entry["credentials"];
  if (credentials !== undefined) {
    if (!isPlainRecord(credentials)) {
      throw new SpiritConfigSchemaError(`${context}: "credentials" must be an object.`);
    }
    for (const [slot, channel] of Object.entries(credentials)) {
      if (slot.trim().length === 0) {
        throw new SpiritConfigSchemaError(`${context}.credentials: slot key must be non-empty.`);
      }
      validateCredentialChannel(channel, `${context}.credentials.${slot}`);
    }
  }

  let normalizedManualModels: ProviderManualModelEntry[] | undefined;
  if (entry["manualModels"] !== undefined) {
    const manualModels = entry["manualModels"];
    if (!Array.isArray(manualModels)) {
      throw new SpiritConfigSchemaError(`${context}: "manualModels" must be an array.`);
    }
    const manualNames = new Set<string>();
    const validatedManual: ProviderManualModelEntry[] = [];
    manualModels.forEach((model, index) => {
      const validated = validateManualModelEntry(model, `${context}.manualModels[${index}]`);
      if (manualNames.has(validated.name)) {
        throw new SpiritConfigSchemaError(
          `${context}.manualModels: duplicate model name ${JSON.stringify(validated.name)}.`,
        );
      }
      manualNames.add(validated.name);
      validatedManual.push(validated);
    });
    if (validatedManual.length > 0) {
      normalizedManualModels = validatedManual;
    }
  }

  let normalizedPreferences: Record<string, ProviderModelPreferences> | undefined;
  if (entry["modelPreferences"] !== undefined) {
    const prefsRecord = entry["modelPreferences"];
    if (!isPlainRecord(prefsRecord)) {
      throw new SpiritConfigSchemaError(`${context}: "modelPreferences" must be an object.`);
    }
    const cleanedPrefs: Record<string, ProviderModelPreferences> = {};
    for (const modelName of Object.keys(prefsRecord)) {
      if (modelName.trim().length === 0) {
        throw new SpiritConfigSchemaError(
          `${context}.modelPreferences: model name key must be non-empty.`,
        );
      }
      const validated = validateModelPreferences(
        prefsRecord[modelName],
        `${context}.modelPreferences[${JSON.stringify(modelName)}]`,
      );
      if (validated !== undefined) {
        setOwnProperty(cleanedPrefs, modelName, validated);
      }
    }
    if (Object.keys(cleanedPrefs).length > 0) {
      normalizedPreferences = cleanedPrefs;
    }
  }

  return {
    id,
    extensionId,
    provider,
    ...(entry["label"] !== undefined ? { label: entry["label"] as string } : {}),
    ...(entry["enabled"] !== undefined ? { enabled: entry["enabled"] as boolean } : {}),
    config: configValue,
    ...(credentials !== undefined
      ? { credentials: credentials as Record<string, ProviderCredentialChannel> }
      : {}),
    ...(normalizedManualModels !== undefined ? { manualModels: normalizedManualModels } : {}),
    ...(normalizedPreferences !== undefined ? { modelPreferences: normalizedPreferences } : {}),
  };
}

function validateRoleModelRef(
  value: unknown,
  key: string,
  instanceIds: ReadonlySet<string>,
): ModelRef | undefined {
  if (value === undefined) {
    return undefined;
  }
  if (!isPlainRecord(value)) {
    throw new SpiritConfigSchemaError(
      `config.json: ${JSON.stringify(key)} must be a ModelRef object.`,
    );
  }
  assertAllowedKeys(value, MODEL_REF_ALLOWED_KEYS, `config.json.${key}`);
  if (key === "activeModel" && value["providerId"] === "" && value["name"] === "") {
    return undefined;
  }
  const providerId = assertRequiredNonBlankString(value, "providerId", `config.json.${key}`);
  const name = assertRequiredNonBlankString(value, "name", `config.json.${key}`);
  if (!instanceIds.has(providerId)) {
    throw new SpiritConfigSchemaError(
      `config.json.${key}: provider instance ${JSON.stringify(providerId)} does not exist in "providers".`,
    );
  }
  return { providerId, name };
}

/**
 * Validates ONLY the extension-provider `config.json` shell (`schemaVersion === 1`, unique
 * instance IDs, field types, and role `ModelRef`s referencing existing provider instances).
 * Model availability is resolved dynamically by `@spiritagent/provider-host` from valid provider
 * catalogs plus explicit `manualModels`, so role references are NOT checked against a persisted
 * model list here.
 * Does NOT fail on unknown `extensionId` values or opaque `config` fields.
 */
export function validateExtensionProviderConfigShell(raw: unknown): ExtensionSpiritConfigFile {
  if (!isPlainRecord(raw)) {
    throw new SpiritConfigSchemaError("config.json must be a JSON object.");
  }
  if (raw["schemaVersion"] !== SPIRIT_CONFIG_SCHEMA_VERSION) {
    throw new SpiritConfigSchemaError(
      `config.json must be schemaVersion ${SPIRIT_CONFIG_SCHEMA_VERSION}.`,
    );
  }
  const providers = raw["providers"];
  if (!Array.isArray(providers)) {
    throw new SpiritConfigSchemaError('config.json: "providers" must be an array.');
  }

  const instanceIds = new Set<string>();
  const validatedProviders: ProviderInstanceConfigEntry[] = [];
  providers.forEach((entry, index) => {
    const validated = validateInstanceEntry(entry, `providers[${index}]`);
    if (instanceIds.has(validated.id)) {
      throw new SpiritConfigSchemaError(
        `providers: duplicate provider instance id ${JSON.stringify(validated.id)}.`,
      );
    }
    instanceIds.add(validated.id);
    validatedProviders.push(validated);
  });

  const validatedRoles: Partial<Record<(typeof ROLE_MODEL_REF_KEYS)[number], ModelRef>> = {};
  for (const roleKey of ROLE_MODEL_REF_KEYS) {
    const ref = validateRoleModelRef(raw[roleKey], roleKey, instanceIds);
    if (ref !== undefined) {
      validatedRoles[roleKey] = ref;
    }
  }

  return {
    ...raw,
    schemaVersion: SPIRIT_CONFIG_SCHEMA_VERSION,
    providers: validatedProviders,
    ...validatedRoles,
  };
}
