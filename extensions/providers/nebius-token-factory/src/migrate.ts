import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEFAULT_NEBIUS_BASE_URL = "https://api.tokenfactory.nebius.com/v1";

export type NebiusProtocol = "openai-chat" | "openai-responses";

export function normalizeNebiusProtocol(value: unknown): NebiusProtocol {
  switch (value) {
    case "open-responses":
    case "openai-responses":
      return "openai-responses";
    default:
      return "openai-chat";
  }
}

export function migrateLegacyNebiusConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const protocol = normalizeNebiusProtocol(input.transportKind);
  const baseUrl = input.apiBase.trim().replace(/\/+$/u, "") || DEFAULT_NEBIUS_BASE_URL;
  const config: JsonObject = { protocol, baseUrl };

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
