import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEFAULT_OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1";

export type OpenRouterProtocol = "openai-chat" | "openai-responses" | "anthropic";

export function normalizeOpenRouterProtocol(transportKind: string | undefined): OpenRouterProtocol {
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

export function migrateLegacyOpenRouterConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const protocol = normalizeOpenRouterProtocol(input.transportKind);
  const baseUrl = input.apiBase.trim().replace(/\/+$/u, "") || DEFAULT_OPENROUTER_BASE_URL;
  const config: JsonObject = {
    protocol,
    baseUrl,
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
      if (key === "reasoningSummary" || key === "openRouterAnthropicReasoning") {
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
