import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export type CustomProtocol = "openai-chat" | "openai-responses" | "anthropic";

export function normalizeLegacyProtocol(transportKind: string | undefined): CustomProtocol {
  switch (transportKind) {
    case "open-responses":
    case "openai-responses":
      return "openai-responses";
    case "anthropic":
      return "anthropic";
    default:
      return "openai-chat";
  }
}

export function migrateLegacyCustomConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const protocol = normalizeLegacyProtocol(input.transportKind);
  const config: JsonObject = {
    protocol,
    baseUrl: input.apiBase.trim(),
  };

  if (input.headers && Object.keys(input.headers).length > 0) {
    config.headersJson = JSON.stringify(input.headers);
  }

  const unmappedFields: string[] = [];
  if (input.body && Object.keys(input.body).length > 0) {
    unmappedFields.push("body");
  }
  if (input.options && Object.keys(input.options).length > 0) {
    for (const key of Object.keys(input.options)) {
      unmappedFields.push(`options.${key}`);
    }
  }
  if (input.imageApi) {
    unmappedFields.push("imageApi");
  }
  if (input.videoApi) {
    unmappedFields.push("videoApi");
  }

  return {
    config,
    ...(unmappedFields.length > 0 ? { unmappedFields } : {}),
  };
}
