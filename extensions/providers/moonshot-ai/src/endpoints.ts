import type { JsonObject } from "@spiritagent/provider";
import { readBaseUrl } from "@spiritagent/provider/helpers";

export const MOONSHOT_INTL_BASE_URL = "https://api.moonshot.ai/v1";
export const MOONSHOT_CN_BASE_URL = "https://api.moonshot.cn/v1";

export function resolveMoonshotBaseUrl(config: JsonObject): string {
  return readBaseUrl(config, config.site === "cn" ? MOONSHOT_CN_BASE_URL : MOONSHOT_INTL_BASE_URL);
}
