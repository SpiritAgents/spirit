import type { ConcreteEffortToken } from "./profile.js";
import type { JsonObject, JsonPrimitive, JsonValue } from "./types.js";

export const PROVIDER_MANIFEST_CAPABILITIES = ["chat", "harness", "jsonSchema", "catalog"] as const;

export type ProviderManifestCapability = (typeof PROVIDER_MANIFEST_CAPABILITIES)[number];

export const CONNECT_FORM_FIELD_KINDS = [
  "string",
  "secret",
  "select",
  "boolean",
  "number",
  "url",
  "text",
] as const;

export type ConnectFormFieldKind = (typeof CONNECT_FORM_FIELD_KINDS)[number];

/** Localized message reference inside an extension manifest (`{ message: "key" }`). */
export interface LocalizableMessageRef {
  message: string;
}

export type ConnectFormText = string | LocalizableMessageRef;

export interface ConnectFormSelectOption {
  value: string;
  label: ConnectFormText;
  description?: ConnectFormText;
  /** Controls available when this option is selected as a manual model's protocol. */
  modelControls?: {
    thinking: "effort" | "switch";
    /** Omitting the list allows every concrete effort level. */
    efforts?: readonly ConcreteEffortToken[];
  };
}

/** Declarative visibility predicate evaluated against other connectForm field values. */
export interface ConnectFormVisibleWhen {
  field: string;
  equals?: JsonPrimitive;
  in?: readonly JsonPrimitive[];
}

export interface ConnectFormField {
  key: string;
  kind: ConnectFormFieldKind;
  target: "config" | "credential";
  label: ConnectFormText;
  description?: ConnectFormText;
  placeholder?: ConnectFormText;
  required?: boolean;
  default?: JsonPrimitive;
  options?: readonly ConnectFormSelectOption[];
  helpUrl?: string;
  visibleWhen?: ConnectFormVisibleWhen;
  /** Optional environment variable hint when `target === "credential"`. */
  envHint?: string;
}

/** Declarative connect form shared by Desktop, Web Host, Rust CLI/TUI, and ACP `--setup`. */
export interface ConnectFormDefinition {
  /** Config select whose choices may also be set on individual manual models. */
  modelProtocolField?: string;
  fields: readonly ConnectFormField[];
}

export interface ProviderCredentialSlotDeclaration {
  key: string;
  envHint?: string;
  required?: boolean;
}

/** Static JSON-Schema subset for validating instance `config` without activating the extension. */
export interface ProviderConfigSchemaProperty {
  description?: string;
  type: "string" | "boolean" | "number" | "integer" | "object" | "array";
  enum?: readonly JsonPrimitive[];
  default?: JsonValue;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
  format?: "uri" | "url";
  additionalProperties?: boolean | ProviderConfigSchemaProperty;
}

export interface ProviderConfigSchema {
  type: "object";
  properties?: Record<string, ProviderConfigSchemaProperty>;
  required?: readonly string[];
  additionalProperties?: boolean;
}

/** The host resumes an install request only with its matching, single-use confirmation. */
export type InstallConfirmation = { confirmInstall: string };

/**
 * Request a user-level CLI install on the daemon machine. Use a fresh requestId for
 * every attempt, including retries. The command is a display name, never shell input.
 * Check the yielded reply before installing and emit installing before starting work.
 */
export type ProviderInstallStep =
  | { type: "install-required"; requestId: string; name: string; command: string; error?: string }
  | { type: "installing"; name: string };

export type AuthorizationStep =
  | ProviderInstallStep
  | { type: "waiting"; message?: string }
  | { type: "authorization-code"; url: string; message?: string }
  | {
      type: "open-url";
      url: string;
      /** True when completion relies on a same-host loopback HTTP callback. */
      requiresLoopback?: boolean;
      message?: string;
    }
  | {
      type: "device-code";
      verificationUrl: string;
      userCode: string;
      expiresInSeconds?: number;
      message?: string;
    }
  | {
      type: "completed";
      accountLabel?: string;
      credentials: Record<string, string>;
      configPatch?: JsonObject;
    }
  | {
      type: "failed";
      message: string;
      code?: string;
    };

/**
 * Canonical emptiness predicate shared by `connectForm` submission validation and `configSchema`
 * required-field validation: `undefined`, `null`, and whitespace-only strings are treated as empty.
 */
export function isEmptyProviderConfigValue(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim().length === 0)
  );
}

export function validateRequiredProviderConfigField(
  key: string,
  value: unknown,
): string | undefined {
  return isEmptyProviderConfigValue(value) ? `Missing required config field "${key}".` : undefined;
}

/**
 * Seeds a visibility-evaluation map with any undeclared config keys (keys present in `config`
 * that are not declared in `fields`), so both default injection and form validation evaluate
 * `visibleWhen` chains identically.
 */
export function seedConnectFormVisibleValues(
  fields: readonly Pick<ConnectFormField, "key">[],
  config: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const declaredKeys = new Set(fields.map((field) => field.key));
  const visibleValues: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(config)) {
    if (!declaredKeys.has(key) && value !== undefined) {
      visibleValues[key] = value;
    }
  }
  return visibleValues;
}

/**
 * Evaluates `connectForm` fields in declaration order, injecting declared `default` values only
 * for visible `target === "config"` fields whose value is currently `undefined`.
 */
export function applyConnectFormDefaults(
  connectForm: {
    readonly fields: readonly Pick<
      ConnectFormField,
      "key" | "target" | "default" | "visibleWhen"
    >[];
  },
  inputConfig: JsonObject,
): JsonObject {
  const config: JsonObject = structuredClone(inputConfig);
  const visibleValues = seedConnectFormVisibleValues(connectForm.fields, config);

  for (const field of connectForm.fields) {
    if (!isConnectFormFieldVisible(field, visibleValues)) {
      continue;
    }
    if (field.target === "config") {
      if (config[field.key] === undefined && field.default !== undefined) {
        config[field.key] = field.default;
      }
      if (config[field.key] !== undefined) {
        visibleValues[field.key] = config[field.key];
      }
    }
  }
  return config;
}

/**
 * Reconnecting replaces all form-managed fields so hidden or cleared values stay cleared.
 * Preserve unmanaged settings such as custom headers unless explicitly overridden.
 */
export function resolveConnectProviderConfig(
  connectForm: {
    readonly fields: readonly Pick<
      ConnectFormField,
      "key" | "target" | "default" | "visibleWhen"
    >[];
  },
  submittedConfig: JsonObject | undefined,
  existingConfig?: JsonObject,
): JsonObject {
  const managedConfigKeys = new Set<string>();
  for (const field of connectForm.fields) {
    if (field.target === "config") {
      managedConfigKeys.add(field.key);
    }
  }

  const merged: JsonObject = {};
  if (existingConfig) {
    for (const [key, value] of Object.entries(existingConfig)) {
      if (!managedConfigKeys.has(key) && value !== undefined) {
        merged[key] = structuredClone(value);
      }
    }
  }
  if (submittedConfig) {
    for (const [key, value] of Object.entries(submittedConfig)) {
      if (value !== undefined) {
        merged[key] = structuredClone(value);
      }
    }
  }

  return applyConnectFormDefaults(connectForm, merged);
}

export function isConnectFormFieldVisible(
  field: Pick<ConnectFormField, "visibleWhen">,
  values: Readonly<Record<string, unknown>>,
): boolean {
  const rule = field.visibleWhen;
  if (!rule) {
    return true;
  }
  const actual = values[rule.field];
  if (rule.equals !== undefined) {
    return actual === rule.equals;
  }
  if (rule.in !== undefined) {
    return rule.in.some((candidate) => candidate === actual);
  }
  return true;
}

/** Validate extension options before updating a thread or contacting the selected provider. */
export function validateModelCapabilityOptions(
  capability: { id: string; optionsSchema?: ProviderConfigSchema },
  options: JsonObject,
): void {
  const errors = validateProviderConfigAgainstSchema(
    capability.optionsSchema ?? { type: "object", additionalProperties: false },
    options,
  );
  if (errors.length) throw new Error(`Invalid options for ${capability.id}. ${errors.join(" ")}`);
}

/** Validates an opaque instance `config` object against a static `ProviderConfigSchema`. */
export function validateProviderConfigAgainstSchema(
  schema: ProviderConfigSchema | undefined,
  config: JsonObject,
): string[] {
  if (!schema) {
    return [];
  }

  const errors: string[] = [];
  const properties = schema.properties ?? {};

  for (const requiredKey of schema.required ?? []) {
    const missingError = validateRequiredProviderConfigField(requiredKey, config[requiredKey]);
    if (missingError !== undefined) {
      errors.push(missingError);
    }
  }

  for (const [key, value] of Object.entries(config)) {
    if (value === undefined) {
      continue;
    }
    const prop = Object.hasOwn(properties, key) ? properties[key] : undefined;
    if (!prop) {
      if (schema.additionalProperties === false) {
        errors.push(`Unknown config field "${key}".`);
      }
      continue;
    }
    validateSchemaProperty(key, value, prop, errors);
  }

  return errors;
}

function validateSchemaProperty(
  key: string,
  value: JsonValue,
  prop: ProviderConfigSchemaProperty,
  errors: string[],
): void {
  switch (prop.type) {
    case "string": {
      if (typeof value !== "string") {
        errors.push(`Config field "${key}" must be a string.`);
        return;
      }
      if (prop.minLength !== undefined && value.length < prop.minLength) {
        errors.push(`Config field "${key}" must be at least ${prop.minLength} characters.`);
      }
      if (prop.maxLength !== undefined && value.length > prop.maxLength) {
        errors.push(`Config field "${key}" must be at most ${prop.maxLength} characters.`);
      }
      if (prop.pattern !== undefined) {
        try {
          if (!new RegExp(prop.pattern).test(value)) {
            errors.push(`Config field "${key}" does not match required format.`);
          }
        } catch {
          errors.push(`Config schema for "${key}" has an invalid pattern.`);
        }
      }
      if (prop.format === "url" || prop.format === "uri") {
        try {
          const parsed = new URL(value);
          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            errors.push(`Config field "${key}" must be an http or https URL.`);
          }
        } catch {
          errors.push(`Config field "${key}" must be a valid URL.`);
        }
      }
      break;
    }
    case "boolean": {
      if (typeof value !== "boolean") {
        errors.push(`Config field "${key}" must be a boolean.`);
        return;
      }
      break;
    }
    case "number":
    case "integer": {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        errors.push(`Config field "${key}" must be a number.`);
        return;
      }
      if (prop.type === "integer" && !Number.isInteger(value)) {
        errors.push(`Config field "${key}" must be an integer.`);
      }
      if (prop.minimum !== undefined && value < prop.minimum) {
        errors.push(`Config field "${key}" must be >= ${prop.minimum}.`);
      }
      if (prop.maximum !== undefined && value > prop.maximum) {
        errors.push(`Config field "${key}" must be <= ${prop.maximum}.`);
      }
      break;
    }
    case "array": {
      if (!Array.isArray(value)) {
        errors.push(`Config field "${key}" must be an array.`);
        return;
      }
      break;
    }
    case "object": {
      if (typeof value !== "object" || value === null || Array.isArray(value)) {
        errors.push(`Config field "${key}" must be an object.`);
        return;
      }
      if (prop.additionalProperties === false) {
        for (const [nestedKey, nestedValue] of Object.entries(value)) {
          if (nestedValue !== undefined) {
            errors.push(`Unknown config field "${key}.${nestedKey}".`);
          }
        }
      } else if (
        typeof prop.additionalProperties === "object" &&
        prop.additionalProperties !== null
      ) {
        for (const [nestedKey, nestedValue] of Object.entries(value)) {
          if (nestedValue === undefined) {
            continue;
          }
          validateSchemaProperty(
            `${key}.${nestedKey}`,
            nestedValue,
            prop.additionalProperties,
            errors,
          );
        }
      }
      break;
    }
  }

  if (prop.enum !== undefined && !prop.enum.some((entry) => entry === value)) {
    errors.push(
      `Config field "${key}" must be one of: ${prop.enum.map((v) => String(v)).join(", ")}.`,
    );
  }
}
