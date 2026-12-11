import type { JsonObject } from "@spiritagent/provider";
import { readBaseUrl } from "@spiritagent/provider/helpers";

export const Z_AI_STANDARD_BASE_URL = "https://api.z.ai/api/paas/v4";
export const Z_AI_CODING_PLAN_BASE_URL = "https://api.z.ai/api/coding/paas/v4";

export type ZAiBillingPlan = "standard" | "glm-coding-plan";

export function readZAiBillingPlan(config: JsonObject): ZAiBillingPlan {
  return config.billingPlan === "glm-coding-plan" ? "glm-coding-plan" : "standard";
}

export function resolveZAiBaseUrl(config: JsonObject): string {
  return readBaseUrl(
    config,
    readZAiBillingPlan(config) === "glm-coding-plan"
      ? Z_AI_CODING_PLAN_BASE_URL
      : Z_AI_STANDARD_BASE_URL,
  );
}
