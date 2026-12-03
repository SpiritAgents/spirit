import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEFAULT_XIAOMI_OPENAI_BASE_URL = "https://api.xiaomimimo.com/v1";
export const DEFAULT_XIAOMI_ANTHROPIC_BASE_URL = "https://api.xiaomimimo.com/anthropic";

export type XiaomiProtocol = "openai-chat" | "anthropic" | "openai-responses";

export function defaultXiaomiBaseUrl(protocol: XiaomiProtocol): string {
  return protocol === "anthropic"
    ? DEFAULT_XIAOMI_ANTHROPIC_BASE_URL
    : DEFAULT_XIAOMI_OPENAI_BASE_URL;
}

export function migrateLegacyXiaomiConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const protocol: XiaomiProtocol =
    input.transportKind === "anthropic"
      ? "anthropic"
      : input.transportKind === "open-responses" || input.transportKind === "openai-responses"
        ? "openai-responses"
        : "openai-chat";

  const trimmedBase = input.apiBase.trim().replace(/\/+$/u, "");
  const defaultBase = defaultXiaomiBaseUrl(protocol);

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
  if (input.options) {
    for (const key of Object.keys(input.options)) {
      if (key === "maxInlineMediaBytes" || key === "reasoningSummary") {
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
