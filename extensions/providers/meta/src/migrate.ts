import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEFAULT_META_BASE_URL = "https://api.meta.ai/v1";

export type MetaProtocol = "openai-responses" | "openai-chat" | "anthropic";

export function readMetaProtocol(config: JsonObject): MetaProtocol {
  const raw = config.protocol;
  if (raw === "openai-responses" || raw === "openai-chat" || raw === "anthropic") {
    return raw;
  }
  return "openai-responses";
}

export function resolveMetaBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return DEFAULT_META_BASE_URL;
}

export function migrateLegacyMetaConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  let protocol: MetaProtocol = "openai-responses";
  if (input.transportKind === "anthropic") {
    protocol = "anthropic";
  } else if (input.transportKind === "openai-compatible") {
    protocol = "openai-chat";
  }

  const config: JsonObject = {
    protocol,
    webSearchEnabled: true,
    ...(normalizedBase && normalizedBase !== DEFAULT_META_BASE_URL
      ? { baseUrl: normalizedBase }
      : {}),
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
        key === "reasoningSummary" ||
        key === "responsesFileUpload" ||
        key === "chatMediaValidation"
      ) {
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
