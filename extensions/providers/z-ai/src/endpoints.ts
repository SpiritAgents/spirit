import type { JsonObject } from "@spiritagent/provider";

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
