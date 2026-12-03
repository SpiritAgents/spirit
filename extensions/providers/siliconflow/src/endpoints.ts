import type { JsonObject } from "@spiritagent/provider";

export const SILICONFLOW_INTL_BASE_URL = "https://api.siliconflow.com/v1";
export const SILICONFLOW_CN_BASE_URL = "https://api.siliconflow.cn/v1";

export type SiliconFlowSite = "intl" | "cn";
export type SiliconFlowProtocol = "chat-completions" | "messages";

export function normalizeSiliconFlowProtocol(protocol: string | undefined): SiliconFlowProtocol {
  return protocol === "messages" ? "messages" : "chat-completions";
}

export function resolveSiliconFlowBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return config.site === "cn" ? SILICONFLOW_CN_BASE_URL : SILICONFLOW_INTL_BASE_URL;
}
