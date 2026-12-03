import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEFAULT_MEITUAN_OPENAI_BASE_URL = "https://api.longcat.chat/openai/v1";
export const DEFAULT_MEITUAN_ANTHROPIC_BASE_URL = "https://api.longcat.chat/anthropic/v1";

export type MeituanProtocol = "openai-chat" | "anthropic";

export function defaultMeituanBaseUrl(protocol: MeituanProtocol): string {
  return protocol === "anthropic"
    ? DEFAULT_MEITUAN_ANTHROPIC_BASE_URL
    : DEFAULT_MEITUAN_OPENAI_BASE_URL;
}

export function migrateLegacyMeituanConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const protocol: MeituanProtocol =
    input.transportKind === "anthropic" ? "anthropic" : "openai-chat";
  const trimmedBase = input.apiBase.trim().replace(/\/+$/u, "");
  const defaultBase = defaultMeituanBaseUrl(protocol);

  const config: JsonObject = {
    protocol,
    ...(trimmedBase && trimmedBase !== defaultBase ? { baseUrl: trimmedBase } : {}),
  };

  const unmappedFields: string[] = [];
  if (input.headers && Object.keys(input.headers).length > 0) {
    unmappedFields.push("headers");
  }
  if (input.body && Object.keys(input.body).length > 0) {
    unmappedFields.push("body");
  }
  if (input.options && Object.keys(input.options).length > 0) {
    for (const key of Object.keys(input.options)) {
      unmappedFields.push(`options.${key}`);
    }
  }

  return {
    config,
    ...(unmappedFields.length > 0 ? { unmappedFields } : {}),
  };
}
