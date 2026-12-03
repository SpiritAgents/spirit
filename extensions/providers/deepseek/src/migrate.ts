import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const DEEPSEEK_OPENAI_CHAT_BASE_URL = "https://api.deepseek.com/v1";
export const DEEPSEEK_ANTHROPIC_BASE_URL = "https://api.deepseek.com/anthropic";
export const DEEPSEEK_RESPONSES_BASE_URL = "https://api.deepseek.com";

export type DeepSeekProtocol = "openai-chat" | "anthropic" | "openai-responses";

export function readDeepSeekProtocol(config: JsonObject): DeepSeekProtocol {
  const raw = config.protocol;
  if (raw === "anthropic" || raw === "openai-responses" || raw === "openai-chat") {
    return raw;
  }
  return "openai-chat";
}

export function defaultDeepSeekBaseUrl(protocol: DeepSeekProtocol): string {
  switch (protocol) {
    case "anthropic":
      return DEEPSEEK_ANTHROPIC_BASE_URL;
    case "openai-responses":
      return DEEPSEEK_RESPONSES_BASE_URL;
    default:
      return DEEPSEEK_OPENAI_CHAT_BASE_URL;
  }
}

export function resolveDeepSeekBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return defaultDeepSeekBaseUrl(readDeepSeekProtocol(config));
}

/**
 * Resolves the OpenAI-style base URL used for `/models` and `/tools/search` regardless of whether
 * the instance is configured on Chat Completions, Anthropic Messages, or Responses.
 */
export function resolveDeepSeekOpenAiBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    const trimmed = customBaseUrl.replace(/\/+$/u, "");
    if (/\/anthropic$/iu.test(trimmed)) {
      return `${trimmed.slice(0, -"/anthropic".length)}/v1`;
    }
    return trimmed;
  }
  return DEEPSEEK_OPENAI_CHAT_BASE_URL;
}

export function migrateLegacyDeepSeekConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  let protocol: DeepSeekProtocol = "openai-chat";
  if (input.transportKind === "anthropic" || /\/anthropic$/iu.test(normalizedBase)) {
    protocol = "anthropic";
  } else if (
    input.transportKind === "open-responses" ||
    normalizedBase === DEEPSEEK_RESPONSES_BASE_URL
  ) {
    protocol = "openai-responses";
  }

  const expectedDefault = defaultDeepSeekBaseUrl(protocol);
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
