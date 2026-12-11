import type { JsonObject } from "@spiritagent/provider";
import { readBaseUrl } from "@spiritagent/provider/helpers";

export const TENCENT_TOKENHUB_CN_BASE_URL = "https://tokenhub.tencentmaas.com/v1";
export const TENCENT_TOKENHUB_INTL_BASE_URL = "https://tokenhub-intl.tencentmaas.com/v1";

export function resolveTencentTokenHubBaseUrl(config: JsonObject): string {
  const defaultUrl =
    config.site === "intl" ? TENCENT_TOKENHUB_INTL_BASE_URL : TENCENT_TOKENHUB_CN_BASE_URL;
  return readBaseUrl(config, defaultUrl);
}
