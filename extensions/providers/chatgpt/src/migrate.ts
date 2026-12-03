import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export function migrateLegacyChatGptConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const config: JsonObject = {
    webSearchEnabled: true,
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
      if (
        key === "auth" ||
        key === "applyPatch" ||
        key === "reasoningSummary" ||
        key === "statelessStreamingResponses"
      ) {
        continue;
      }
      unmappedFields.push(`options.${key}`);
    }
  }

  return {
    config,
    credentialSlotRename: { oauth: "oauth" },
    ...(unmappedFields.length > 0 ? { unmappedFields } : {}),
  };
}
