import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const KIMI_CODE_INTL_OPENAI_BASE_URL = "https://api.kimi.ai/coding/v1";
export const KIMI_CODE_INTL_ANTHROPIC_BASE_URL = "https://api.kimi.ai/coding";
export const KIMI_CODE_CN_OPENAI_BASE_URL = "https://api.kimi.com/coding/v1";
export const KIMI_CODE_CN_ANTHROPIC_BASE_URL = "https://api.kimi.com/coding";

export type KimiCodeSite = "intl" | "cn";
export type KimiCodeProtocol = "openai-chat" | "anthropic";

export function readKimiCodeSite(config: JsonObject): KimiCodeSite {
  return config.site === "cn" ? "cn" : "intl";
}

export function readKimiCodeProtocol(config: JsonObject): KimiCodeProtocol {
  return config.protocol === "anthropic" ? "anthropic" : "openai-chat";
}

export function defaultKimiCodeBaseUrl(site: KimiCodeSite, protocol: KimiCodeProtocol): string {
  if (site === "cn") {
    return protocol === "anthropic"
      ? KIMI_CODE_CN_ANTHROPIC_BASE_URL
      : KIMI_CODE_CN_OPENAI_BASE_URL;
  }
  return protocol === "anthropic"
    ? KIMI_CODE_INTL_ANTHROPIC_BASE_URL
    : KIMI_CODE_INTL_OPENAI_BASE_URL;
}

export function resolveKimiCodeBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return defaultKimiCodeBaseUrl(readKimiCodeSite(config), readKimiCodeProtocol(config));
}

/**
 * Resolves the OpenAI-compatible `/coding/v1` base URL used for `/models`, `/files`, and `/search`
 * even when the chat transport uses Anthropic Messages (`/coding`).
 */
export function resolveKimiCodeOpenAiBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    const trimmed = customBaseUrl.replace(/\/+$/u, "");
    if (/\/anthropic$/iu.test(trimmed)) {
      return `${trimmed.slice(0, -"/anthropic".length)}/v1`;
    }
    if (/\/coding$/iu.test(trimmed)) {
      return `${trimmed}/v1`;
    }
    return trimmed;
  }
  return defaultKimiCodeBaseUrl(readKimiCodeSite(config), "openai-chat");
}

export function migrateLegacyKimiCodeConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  const isCn = /api\.kimi\.com/iu.test(normalizedBase);
  const site: KimiCodeSite = isCn ? "cn" : "intl";
  const protocol: KimiCodeProtocol =
    input.transportKind === "anthropic" || /\/coding(?:\/anthropic)?$/iu.test(normalizedBase)
      ? "anthropic"
      : "openai-chat";

  const expectedDefault = defaultKimiCodeBaseUrl(site, protocol);
  const config: JsonObject = { site, protocol };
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
