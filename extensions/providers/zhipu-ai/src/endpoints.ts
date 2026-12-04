import type { JsonObject } from "@spiritagent/provider";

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
