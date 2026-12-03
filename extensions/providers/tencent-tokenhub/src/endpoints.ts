import type { JsonObject } from "@spiritagent/provider";

export const TENCENT_TOKENHUB_CN_BASE_URL = "https://tokenhub.tencentmaas.com/v1";
export const TENCENT_TOKENHUB_INTL_BASE_URL = "https://tokenhub-intl.tencentmaas.com/v1";

export type TencentTokenHubSite = "cn" | "intl";

export function resolveTencentTokenHubBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return config.site === "intl" ? TENCENT_TOKENHUB_INTL_BASE_URL : TENCENT_TOKENHUB_CN_BASE_URL;
}
