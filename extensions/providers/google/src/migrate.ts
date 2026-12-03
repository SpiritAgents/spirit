import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEFAULT_GOOGLE_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

export function migrateLegacyGoogleConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const rawBase = input.apiBase.trim().replace(/\/+$/u, "");
  // Legacy OpenAI-compat URLs ended with `/openai`; normalize back to native `/v1beta`.
  const normalizedBase = rawBase.replace(/\/openai$/iu, "") || DEFAULT_GOOGLE_BASE_URL;
  const config: JsonObject = {
    baseUrl: normalizedBase,
  };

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
