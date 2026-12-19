import type { JsonObject } from "@spiritagent/provider";
import { readBaseUrl } from "@spiritagent/provider/helpers";

export const ZHIPU_AI_BASE_URL = "https://open.bigmodel.cn/api/paas/v4";

export function resolveZhipuAiBaseUrl(config: JsonObject): string {
  return readBaseUrl(config, ZHIPU_AI_BASE_URL);
}
