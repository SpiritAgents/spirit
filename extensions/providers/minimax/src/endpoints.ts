import type { JsonObject } from "@spiritagent/provider";

export const MINIMAX_INTL_ANTHROPIC_BASE_URL = "https://api.minimax.io/anthropic/v1";
export const MINIMAX_INTL_OPENAI_BASE_URL = "https://api.minimax.io/v1";
export const MINIMAX_CN_ANTHROPIC_BASE_URL = "https://api.minimax.cn/anthropic/v1";
export const MINIMAX_CN_OPENAI_BASE_URL = "https://api.minimax.cn/v1";

export type MiniMaxSite = "intl" | "cn";

export function readMiniMaxSite(config: JsonObject): MiniMaxSite {
  return config.site === "cn" ? "cn" : "intl";
}

export function defaultMiniMaxBaseUrl(site: MiniMaxSite): string {
  return site === "cn" ? MINIMAX_CN_ANTHROPIC_BASE_URL : MINIMAX_INTL_ANTHROPIC_BASE_URL;
}

export function resolveMiniMaxBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return defaultMiniMaxBaseUrl(readMiniMaxSite(config));
}

/**
 * MiniMax lists models via OpenAI-compatible `GET /v1/models` on the same site origin while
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
  return readMiniMaxSite(config) === "cn"
    ? MINIMAX_CN_OPENAI_BASE_URL
    : MINIMAX_INTL_OPENAI_BASE_URL;
}

export function resolveMiniMaxFileUploadUrl(config: JsonObject): string {
  return `${resolveMiniMaxOpenAiBaseUrl(config)}/files/upload`;
}
