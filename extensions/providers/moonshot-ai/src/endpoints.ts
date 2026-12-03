import type { JsonObject } from "@spiritagent/provider";

export const MOONSHOT_INTL_BASE_URL = "https://api.moonshot.ai/v1";
export const MOONSHOT_CN_BASE_URL = "https://api.moonshot.cn/v1";

export type MoonshotSite = "intl" | "cn";

export function resolveMoonshotBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return config.site === "cn" ? MOONSHOT_CN_BASE_URL : MOONSHOT_INTL_BASE_URL;
}
