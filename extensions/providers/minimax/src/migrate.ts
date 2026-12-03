import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const MINIMAX_INTL_ANTHROPIC_BASE_URL = "https://api.minimax.io/anthropic/v1";
export const MINIMAX_INTL_OPENAI_BASE_URL = "https://api.minimax.io/v1";
export const MINIMAX_CN_ANTHROPIC_BASE_URL = "https://api.minimax.cn/anthropic/v1";
export const MINIMAX_CN_OPENAI_BASE_URL = "https://api.minimax.cn/v1";

export type MiniMaxSite = "intl" | "cn";
export type MiniMaxProtocol = "anthropic" | "openai-chat";

export function readMiniMaxSite(config: JsonObject): MiniMaxSite {
  return config.site === "cn" ? "cn" : "intl";
}

export function readMiniMaxProtocol(config: JsonObject): MiniMaxProtocol {
  return config.protocol === "openai-chat" ? "openai-chat" : "anthropic";
}

export function defaultMiniMaxBaseUrl(site: MiniMaxSite, protocol: MiniMaxProtocol): string {
  if (site === "cn") {
    return protocol === "openai-chat" ? MINIMAX_CN_OPENAI_BASE_URL : MINIMAX_CN_ANTHROPIC_BASE_URL;
  }
  return protocol === "openai-chat"
    ? MINIMAX_INTL_OPENAI_BASE_URL
    : MINIMAX_INTL_ANTHROPIC_BASE_URL;
}

export function resolveMiniMaxBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return defaultMiniMaxBaseUrl(readMiniMaxSite(config), readMiniMaxProtocol(config));
}

/**
 * MiniMax lists models via OpenAI-compatible `GET /v1/models` on the same site origin even when
 * chat runs over `/anthropic/v1`.
 */
export function resolveMiniMaxOpenAiBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    const trimmed = customBaseUrl.replace(/\/+$/u, "");
    const withoutAnthropic = trimmed.replace(/\/anthropic\/v1$/iu, "/v1");
    if (withoutAnthropic !== trimmed) {
      return withoutAnthropic;
    }
    return trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
  }
  return defaultMiniMaxBaseUrl(readMiniMaxSite(config), "openai-chat");
}

export function resolveMiniMaxFileUploadUrl(config: JsonObject): string {
  return `${resolveMiniMaxOpenAiBaseUrl(config)}/files/upload`;
}

export function migrateLegacyMiniMaxConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  const isCn = /minimax\.cn/iu.test(normalizedBase);
  const site: MiniMaxSite = isCn ? "cn" : "intl";
  const protocol: MiniMaxProtocol =
    input.transportKind === "openai-compatible" ||
    (/\/v1$/iu.test(normalizedBase) && !/\/anthropic\/v1$/iu.test(normalizedBase))
      ? "openai-chat"
      : "anthropic";

  const expectedDefault = defaultMiniMaxBaseUrl(site, protocol);
  const config: JsonObject = {
    site,
    protocol,
    webSearchEnabled: true,
  };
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
