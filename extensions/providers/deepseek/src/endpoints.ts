import type { JsonObject } from "@spiritagent/provider";

export const DEEPSEEK_OPENAI_CHAT_BASE_URL = "https://api.deepseek.com/v1";

export function resolveDeepSeekBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return DEEPSEEK_OPENAI_CHAT_BASE_URL;
}
