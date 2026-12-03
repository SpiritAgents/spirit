import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEFAULT_DEEPINFRA_BASE_URL = "https://api.deepinfra.com/v1/openai";

export function migrateLegacyDeepInfraConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const baseUrl = input.apiBase.trim().replace(/\/+$/u, "") || DEFAULT_DEEPINFRA_BASE_URL;
  const config: JsonObject = { baseUrl };

  const unmappedFields: string[] = [];
  if (input.headers && Object.keys(input.headers).length > 0) {
    unmappedFields.push("headers");
  }
  if (input.body && Object.keys(input.body).length > 0) {
    unmappedFields.push("body");
  }
  if (input.options) {
    for (const key of Object.keys(input.options)) {
      unmappedFields.push(`options.${key}`);
    }
  }

  return {
    config,
    ...(unmappedFields.length > 0 ? { unmappedFields } : {}),
  };
}
