import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

import {
  extractAzureResourceNameFromApiBase,
  isValidAzureResourceName,
  normalizeAzureResourceName,
} from "./azure-resource.js";

export function migrateLegacyAzureConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const optionResource =
    typeof input.options?.resourceName === "string"
      ? normalizeAzureResourceName(input.options.resourceName)
      : undefined;
  const extractedResource = extractAzureResourceNameFromApiBase(input.apiBase);
  const resourceName =
    optionResource && isValidAzureResourceName(optionResource) ? optionResource : extractedResource;

  const config: JsonObject = {};
  if (resourceName) {
    config.resourceName = resourceName;
  }

  const trimmedBase = input.apiBase.trim().replace(/\/+$/u, "");
  if (trimmedBase && !extractedResource) {
    config.baseUrl = trimmedBase;
  }

  const unmappedFields: string[] = [];
  if (input.headers && Object.keys(input.headers).length > 0) {
    unmappedFields.push("headers");
  }
  if (input.body && Object.keys(input.body).length > 0) {
    unmappedFields.push("body");
  }
  if (input.options) {
    for (const key of Object.keys(input.options)) {
      if (key === "resourceName" || key === "reasoningSummary") {
        continue;
      }
      unmappedFields.push(`options.${key}`);
    }
  }

  return {
    config,
    ...(unmappedFields.length > 0 ? { unmappedFields } : {}),
  };
}
