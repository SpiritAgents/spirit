import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const SILICONFLOW_INTL_BASE_URL = "https://api.siliconflow.com/v1";
export const SILICONFLOW_CN_BASE_URL = "https://api.siliconflow.cn/v1";

export type SiliconFlowSite = "intl" | "cn";
export type SiliconFlowProtocol = "openai-chat" | "anthropic";

export function normalizeSiliconFlowProtocol(
  transportKind: string | undefined,
): SiliconFlowProtocol {
  return transportKind === "anthropic" ? "anthropic" : "openai-chat";
}

export function resolveSiliconFlowBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return config.site === "cn" ? SILICONFLOW_CN_BASE_URL : SILICONFLOW_INTL_BASE_URL;
}

export function migrateLegacySiliconFlowConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  const isCn = /siliconflow\.cn/iu.test(normalizedBase);
  const site: SiliconFlowSite = isCn ? "cn" : "intl";
  const protocol = normalizeSiliconFlowProtocol(input.transportKind);
  const expectedDefault = isCn ? SILICONFLOW_CN_BASE_URL : SILICONFLOW_INTL_BASE_URL;

  const config: JsonObject = { site, protocol };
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
