import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEFAULT_FIREWORKS_BASE_URL = "https://api.fireworks.ai/inference/v1";
export const DEFAULT_FIREWORKS_ANTHROPIC_BASE_URL = "https://api.fireworks.ai/inference";

export type FireworksProtocol = "chat-completions" | "responses" | "messages";

export function normalizeFireworksProtocol(value: unknown): FireworksProtocol {
  switch (value) {
    case "responses":
      return "responses";
    case "messages":
      return "messages";
    default:
      return "chat-completions";
  }
}

export function defaultFireworksBaseUrl(protocol: FireworksProtocol): string {
  return protocol === "messages"
    ? DEFAULT_FIREWORKS_ANTHROPIC_BASE_URL
    : DEFAULT_FIREWORKS_BASE_URL;
}

export function resolveFireworksBaseUrl(config: JsonObject): {
  protocol: FireworksProtocol;
  baseUrl: string;
} {
  const protocol = normalizeFireworksProtocol(config.protocol);
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  const baseUrl = (customBaseUrl || defaultFireworksBaseUrl(protocol)).replace(/\/+$/u, "");
  return { protocol, baseUrl };
}

export function migrateLegacyFireworksConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const protocol = normalizeFireworksProtocol(input.transportKind);
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  const expectedDefault = defaultFireworksBaseUrl(protocol);

  const config: JsonObject = { protocol };
  if (normalizedBase && normalizedBase !== expectedDefault) {
    config.baseUrl = normalizedBase;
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
      if (key === "reasoningSummary") {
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
