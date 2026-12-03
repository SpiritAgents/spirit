import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const Z_AI_STANDARD_BASE_URL = "https://api.z.ai/api/paas/v4";
export const Z_AI_CODING_PLAN_BASE_URL = "https://api.z.ai/api/coding/paas/v4";

export type ZAiBillingPlan = "standard" | "glm-coding-plan";

export function readZAiBillingPlan(config: JsonObject): ZAiBillingPlan {
  return config.billingPlan === "glm-coding-plan" ? "glm-coding-plan" : "standard";
}

export function resolveZAiBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return readZAiBillingPlan(config) === "glm-coding-plan"
    ? Z_AI_CODING_PLAN_BASE_URL
    : Z_AI_STANDARD_BASE_URL;
}

export function migrateLegacyZAiConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  const isCodingPlan = /\/coding\/paas\/v4$/iu.test(normalizedBase);
  const billingPlan: ZAiBillingPlan = isCodingPlan ? "glm-coding-plan" : "standard";
  const expectedDefault = isCodingPlan ? Z_AI_CODING_PLAN_BASE_URL : Z_AI_STANDARD_BASE_URL;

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
