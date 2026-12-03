import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEFAULT_BYTEPLUS_BASE_URL = "https://ark.ap-southeast.bytepluses.com/api/v3";

export type BytePlusProtocol = "openai-chat" | "openai-responses";

export function migrateLegacyBytePlusConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const protocol: BytePlusProtocol =
    input.transportKind === "open-responses" || input.transportKind === "openai-responses"
      ? "openai-responses"
      : "openai-chat";
  const baseUrl = input.apiBase.trim().replace(/\/+$/u, "") || DEFAULT_BYTEPLUS_BASE_URL;

  const config: JsonObject = {
    protocol,
    baseUrl,
  };

  const unmappedFields: string[] = [];
  if (input.headers && Object.keys(input.headers).length > 0) {
    unmappedFields.push("headers");
  }
  if (input.body) {
    for (const key of Object.keys(input.body)) {
      if (key === "stream_options") continue;
      unmappedFields.push(`body.${key}`);
    }
  }
  if (input.options) {
    for (const key of Object.keys(input.options)) {
      if (key === "defaultInputItemStatus" || key === "storedState") {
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
