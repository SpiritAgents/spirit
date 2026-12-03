import type { JsonObject } from "@spiritagent/provider";

export const KIMI_CODE_INTL_OPENAI_BASE_URL = "https://api.kimi.ai/coding/v1";
export const KIMI_CODE_CN_OPENAI_BASE_URL = "https://api.kimi.com/coding/v1";

export type KimiCodeSite = "intl" | "cn";

export function readKimiCodeSite(config: JsonObject): KimiCodeSite {
  return config.site === "cn" ? "cn" : "intl";
}

export function defaultKimiCodeBaseUrl(site: KimiCodeSite): string {
  return site === "cn" ? KIMI_CODE_CN_OPENAI_BASE_URL : KIMI_CODE_INTL_OPENAI_BASE_URL;
}

export function resolveKimiCodeBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return defaultKimiCodeBaseUrl(readKimiCodeSite(config));
}
