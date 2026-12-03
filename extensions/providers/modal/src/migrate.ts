import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEFAULT_MODAL_BASE_URL = "https://inference.us-west.modal.direct/v1";

export type ModalProtocol = "openai-chat" | "openai-responses" | "anthropic";

export function normalizeModalProtocol(value: unknown): ModalProtocol {
  switch (value) {
    case "open-responses":
    case "openai-responses":
      return "openai-responses";
    case "anthropic":
      return "anthropic";
    default:
      return "openai-chat";
  }
}

export function migrateLegacyModalConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const protocol = normalizeModalProtocol(input.transportKind);
  const baseUrl = input.apiBase.trim().replace(/\/+$/u, "") || DEFAULT_MODAL_BASE_URL;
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
