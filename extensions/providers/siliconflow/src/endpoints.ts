import type { JsonObject } from "@spiritagent/provider";
import { readBaseUrl } from "@spiritagent/provider/helpers";

export const SILICONFLOW_INTL_BASE_URL = "https://api.siliconflow.com/v1";
export const SILICONFLOW_CN_BASE_URL = "https://api.siliconflow.cn/v1";

export type SiliconFlowProtocol = "chat-completions" | "messages";

export function normalizeSiliconFlowProtocol(protocol: string | undefined): SiliconFlowProtocol {
  return protocol === "messages" ? "messages" : "chat-completions";
}

export function resolveSiliconFlowBaseUrl(config: JsonObject): string {
  const defaultUrl = config.site === "cn" ? SILICONFLOW_CN_BASE_URL : SILICONFLOW_INTL_BASE_URL;
  return readBaseUrl(config, defaultUrl);
}
