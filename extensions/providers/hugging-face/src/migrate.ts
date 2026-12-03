import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEFAULT_HUGGING_FACE_BASE_URL = "https://router.huggingface.co/v1";

export function migrateLegacyHuggingFaceConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const baseUrl = input.apiBase.trim().replace(/\/+$/u, "") || DEFAULT_HUGGING_FACE_BASE_URL;
  const config: JsonObject = {
    baseUrl,
  };

  if (
    typeof input.options?.inferenceProvider === "string" &&
    input.options.inferenceProvider.trim()
  ) {
    config.inferenceProvider = input.options.inferenceProvider.trim();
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
      if (key === "reasoningSummary" || key === "inferenceProvider") {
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
