import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const ZHIPU_AI_STANDARD_BASE_URL = "https://open.bigmodel.cn/api/paas/v4";
export const ZHIPU_AI_CODING_PLAN_BASE_URL = "https://open.bigmodel.cn/api/coding/paas/v4";

export type ZhipuAiBillingPlan = "standard" | "glm-coding-plan";

export function readZhipuAiBillingPlan(config: JsonObject): ZhipuAiBillingPlan {
  return config.billingPlan === "glm-coding-plan" ? "glm-coding-plan" : "standard";
}

export function resolveZhipuAiBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return readZhipuAiBillingPlan(config) === "glm-coding-plan"
    ? ZHIPU_AI_CODING_PLAN_BASE_URL
    : ZHIPU_AI_STANDARD_BASE_URL;
}

export function migrateLegacyZhipuAiConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  const isCodingPlan = /\/coding\/paas\/v4$/iu.test(normalizedBase);
  const billingPlan: ZhipuAiBillingPlan = isCodingPlan ? "glm-coding-plan" : "standard";
  const expectedDefault = isCodingPlan ? ZHIPU_AI_CODING_PLAN_BASE_URL : ZHIPU_AI_STANDARD_BASE_URL;

  const config: JsonObject = { billingPlan };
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
