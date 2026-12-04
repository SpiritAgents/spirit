import type { JsonObject, JsonPrimitive, JsonValue } from "./types.js";

/** Capability facets a provider contribution can statically declare in its manifest. */
export const PROVIDER_MANIFEST_CAPABILITIES = [
  "chat",
  "jsonSchema",
  "imageGeneration",
  "videoGeneration",
  "catalog",
] as const;

export type ProviderManifestCapability = (typeof PROVIDER_MANIFEST_CAPABILITIES)[number];

/** Field kinds supported by the cross-client headless connectForm (Desktop / Web / Rust TUI / ACP). */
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
}

/** Declarative visibility predicate evaluated against other connectForm field values. */
export interface ConnectFormVisibleWhen {
  field: string;
  equals?: JsonPrimitive;
  in?: readonly JsonPrimitive[];
}

/** One field in a provider contribution's declarative `connectForm`. */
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
  fields: readonly ConnectFormField[];
}

/** Credential slot declaration in a provider manifest. */
export interface ProviderCredentialSlotDeclaration {
  key: string;
  envHint?: string;
  required?: boolean;
}

/** Static JSON-Schema subset for validating instance `config` without activating the extension. */
export interface ProviderConfigSchemaProperty {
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

/** Headless authorization step yielded by a provider-instance authorization flow. */
export type AuthorizationStep =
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

/** Evaluates a `visibleWhen` condition against the current form values map. */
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
    const value = config[requiredKey];
    if (value === undefined || value === null || value === "") {
      errors.push(`Missing required config field "${requiredKey}".`);
    }
  }

  for (const [key, value] of Object.entries(config)) {
    if (value === undefined) {
      continue;
    }
    const prop = properties[key];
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
