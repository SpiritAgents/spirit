import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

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

export function migrateLegacyTencentTokenHubConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  const isIntl = /tokenhub-intl\.tencentmaas\.com/iu.test(normalizedBase);
  const site: TencentTokenHubSite = isIntl ? "intl" : "cn";
  const expectedDefault = isIntl ? TENCENT_TOKENHUB_INTL_BASE_URL : TENCENT_TOKENHUB_CN_BASE_URL;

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
  if (input.options) {
    for (const key of Object.keys(input.options)) {
      unmappedFields.push(`options.${key}`);
    }
  }

  return {
    config,
    ...(unmappedFields.length > 0 ? { unmappedFields } : {}),
  };
}
