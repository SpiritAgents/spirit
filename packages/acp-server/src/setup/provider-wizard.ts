import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import type { ProviderContributionSummaryDto } from "@spiritagent/api/types";
import {
  isConnectFormFieldVisible,
  validateProviderConfigAgainstSchema,
  type ConnectFormField,
  type ConnectFormText,
  type JsonPrimitive,
  type ModelCapability,
  type ModelProfile,
  type ModelProfileOverride,
  type ProviderConfigSchema,
} from "@spiritagent/provider";

export function connectFormTextToString(text: ConnectFormText): string {
  return typeof text === "string" ? text : text.message;
}

export interface TextFieldResolveOptions {
  readFileText?: (filePath: string) => string;
}

export type ResolvedTextFieldResult = { ok: true; value: string } | { ok: false; error: string };

export function validateModelName(modelName: string): string | undefined {
  const trimmed = modelName.trim();
  if (!trimmed) {
    return "Model name is required.";
  }
  return undefined;
}

/**
 * Resolves a `text` connectForm input: a value starting with `@` (e.g. `@/path/to/file` or
 * `@~/key.pem`) reads UTF-8 file contents; all other inputs are used inline as entered.
 */
export function resolveTextFieldValue(
  raw: string,
  options: TextFieldResolveOptions = {},
): ResolvedTextFieldResult {
  const trimmed = raw.trim();
  if (trimmed.startsWith("@") && trimmed.length > 1) {
    const rawPath = trimmed.slice(1).trim();
    if (!rawPath) {
      return { ok: false, error: "File path after '@' cannot be empty." };
    }
    const expandedPath =
      rawPath === "~"
        ? homedir()
        : rawPath.startsWith("~/") || rawPath.startsWith("~\\")
          ? path.join(homedir(), rawPath.slice(2))
          : rawPath;
    const readText = options.readFileText ?? ((filePath: string) => readFileSync(filePath, "utf8"));
    try {
      return { ok: true, value: readText(expandedPath) };
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return { ok: false, error: `Could not read file "${expandedPath}": ${detail}` };
    }
  }
  return { ok: true, value: raw };
}

/**
 * Parses a validated raw terminal prompt answer into its typed JSON primitive according to the
 * `connectForm` field kind. Empty optional inputs return `undefined` so they are omitted.
 */
export function parseConnectFormFieldValue(
  field: Pick<ConnectFormField, "kind">,
  rawValue: string | boolean,
  options: TextFieldResolveOptions = {},
): JsonPrimitive | undefined {
  if (field.kind === "boolean") {
    return Boolean(rawValue);
  }

  const rawText = typeof rawValue === "string" ? rawValue : String(rawValue);
  if (field.kind === "number") {
    const trimmed = rawText.trim();
    if (!trimmed) {
      return undefined;
    }
    return Number(trimmed);
  }

  if (field.kind === "text") {
    const resolved = resolveTextFieldValue(rawText, options);
    if (!resolved.ok) {
      throw new Error(resolved.error);
    }
    return resolved.value.trim().length > 0 ? resolved.value : undefined;
  }

  const trimmed = rawText.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Validates one `connectForm` field value against its `required` flag, field `kind` constraints,
 * and matching property in the contribution's static `configSchema`.
 */
export function validateConnectFormField(
  field: ConnectFormField,
  rawValue: string | boolean,
  configSchema?: ProviderConfigSchema,
  options: TextFieldResolveOptions = {},
): string | undefined {
  const label = connectFormTextToString(field.label);
  if (field.kind === "boolean") {
    return typeof rawValue === "boolean" ? undefined : `${label} must be a boolean.`;
  }

  const rawText = typeof rawValue === "string" ? rawValue : String(rawValue);
  const trimmed = rawText.trim();

  if (field.kind === "select") {
    if (!trimmed) {
      return field.required ? `${label} is required.` : undefined;
    }
    if (field.options && field.options.length > 0) {
      const allowed = field.options.some((option) => option.value === trimmed);
      if (!allowed) {
        return `${label} must be one of the available options.`;
      }
    }
    return validateFieldAgainstConfigSchema(field, trimmed, configSchema);
  }

  if (field.kind === "number") {
    if (!trimmed) {
      return field.required ? `${label} is required.` : undefined;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return `${label} must be a valid number.`;
    }
    const schemaProp = configSchema?.properties?.[field.key];
    if (schemaProp?.type === "integer" && !Number.isInteger(parsed)) {
      return `${label} must be an integer.`;
    }
    return validateFieldAgainstConfigSchema(field, parsed, configSchema);
  }

  if (field.kind === "url") {
    if (!trimmed) {
      return field.required ? `${label} is required.` : undefined;
    }
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return `${label} must be an http or https URL.`;
      }
    } catch {
      return `${label} must be a valid URL.`;
    }
    return validateFieldAgainstConfigSchema(field, trimmed, configSchema);
  }

  if (field.kind === "text") {
    const resolved = resolveTextFieldValue(rawText, options);
    if (!resolved.ok) {
      return resolved.error;
    }
    if (resolved.value.trim().length === 0) {
      return field.required ? `${label} is required.` : undefined;
    }
    return validateFieldAgainstConfigSchema(field, resolved.value, configSchema);
  }

  // `string` and `secret`
  if (!trimmed) {
    return field.required ? `${label} is required.` : undefined;
  }
  return validateFieldAgainstConfigSchema(field, trimmed, configSchema);
}

function validateFieldAgainstConfigSchema(
  field: Pick<ConnectFormField, "key" | "target">,
  parsedValue: JsonPrimitive,
  configSchema: ProviderConfigSchema | undefined,
): string | undefined {
  if (field.target !== "config" || !configSchema?.properties?.[field.key]) {
    return undefined;
  }
  const singleFieldSchema: ProviderConfigSchema = {
    type: "object",
    properties: {
      [field.key]: configSchema.properties[field.key]!,
    },
  };
  const errors = validateProviderConfigAgainstSchema(singleFieldSchema, {
    [field.key]: parsedValue,
  });
  return errors[0];
}

/** Resolves the environment variable hint declared on a credential field or its matching slot. */
export function resolveFieldEnvHint(
  contribution: Pick<ProviderContributionSummaryDto, "credentialSlots">,
  field: Pick<ConnectFormField, "key" | "envHint">,
): string | undefined {
  const fromField = field.envHint?.trim();
  if (fromField) {
    return fromField;
  }
  const fromSlot = contribution.credentialSlots
    .find((slot) => slot.key === field.key)
    ?.envHint?.trim();
  return fromSlot || undefined;
}

/** Formats the interactive prompt message for one `connectForm` field. */
export function formatFieldPromptMessage(
  field: Pick<ConnectFormField, "kind" | "label" | "placeholder" | "required">,
): string {
  const label = connectFormTextToString(field.label);
  const hints: string[] = [];
  if (field.kind === "text") {
    hints.push("inline or @path/to/file");
  }
  if (!field.required && field.kind !== "boolean" && field.kind !== "select") {
    hints.push("optional");
  }
  if (hints.length === 0) {
    return label;
  }
  return `${label} (${hints.join(", ")})`;
}

/**
 * Builds the `models[].profile` override persisted for a manually added model, carrying any
 * non-capability metadata from `describeModel` while applying the user's selected capabilities.
 */
export function buildManualModelProfileOverride(
  capabilities: readonly ModelCapability[],
  described?: ModelProfile,
): ModelProfileOverride {
  const override: ModelProfileOverride = {
    capabilities: [...capabilities],
  };
  if (described) {
    if (described.displayName !== undefined) override.displayName = described.displayName;
    if (described.contextLength !== undefined) override.contextLength = described.contextLength;
    if (described.outputLimit !== undefined) override.outputLimit = described.outputLimit;
    if (described.effort !== undefined) override.effort = described.effort;
    if (described.thinking !== undefined) override.thinking = described.thinking;
    if (described.serviceTiers !== undefined) override.serviceTiers = described.serviceTiers;
    if (described.modes !== undefined) override.modes = described.modes;
    if (described.applyPatch !== undefined) override.applyPatch = described.applyPatch;
    if (described.pricing !== undefined) override.pricing = described.pricing;
  }
  return override;
}

export { isConnectFormFieldVisible };
