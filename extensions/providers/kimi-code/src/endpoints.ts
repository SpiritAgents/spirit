import type { JsonObject } from "@spiritagent/provider";
import { readBaseUrl } from "@spiritagent/provider/helpers";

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
  return readBaseUrl(config, defaultKimiCodeBaseUrl(readKimiCodeSite(config)));
}
