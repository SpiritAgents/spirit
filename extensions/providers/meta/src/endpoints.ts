import type { JsonObject } from "@spiritagent/provider";

export const DEFAULT_META_BASE_URL = "https://api.meta.ai/v1";

export function resolveMetaBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return DEFAULT_META_BASE_URL;
}
