import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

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

export function migrateLegacyMoonshotConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  const isCn = /moonshot\.cn/iu.test(normalizedBase);
  const site: MoonshotSite = isCn ? "cn" : "intl";
  const expectedDefault = isCn ? MOONSHOT_CN_BASE_URL : MOONSHOT_INTL_BASE_URL;

  const config: JsonObject = { site };
  if (normalizedBase && normalizedBase !== expectedDefault) {
    config.baseUrl = normalizedBase;
  }

  const unmappedFields: string[] = [];
  if (input.headers && Object.keys(input.headers).length > 0) {
    unmappedFields.push("headers");
  }
  if (input.body && Object.keys(input.body).length > 0) {
    unmappedFields.push("body");
  }
  if (input.options && Object.keys(input.options).length > 0) {
    for (const key of Object.keys(input.options)) {
      unmappedFields.push(`options.${key}`);
    }
  }

  return {
    config,
    ...(unmappedFields.length > 0 ? { unmappedFields } : {}),
  };
}
