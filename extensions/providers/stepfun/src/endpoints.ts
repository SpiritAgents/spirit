import type { JsonObject } from "@spiritagent/provider";
import { readBaseUrl } from "@spiritagent/provider/helpers";

export const STEPFUN_INTL_OPENAI_BASE_URL = "https://api.stepfun.ai/v1";
export const STEPFUN_CN_OPENAI_BASE_URL = "https://api.stepfun.com/v1";
export const STEPFUN_PLAN_OPENAI_BASE_URL = "https://api.stepfun.com/step_plan/v1";

export type StepFunSite = "intl" | "cn";
export type StepFunBillingPlan = "standard" | "step-plan";

export function readStepFunBillingPlan(config: JsonObject): StepFunBillingPlan {
  return config.billingPlan === "step-plan" ? "step-plan" : "standard";
}

export function readStepFunSite(config: JsonObject): StepFunSite {
  return config.site === "cn" ? "cn" : "intl";
}

export function defaultStepFunBaseUrl(billingPlan: StepFunBillingPlan, site: StepFunSite): string {
  if (billingPlan === "step-plan") {
    return STEPFUN_PLAN_OPENAI_BASE_URL;
  }
  return site === "cn" ? STEPFUN_CN_OPENAI_BASE_URL : STEPFUN_INTL_OPENAI_BASE_URL;
}

export function resolveStepFunBaseUrl(config: JsonObject): string {
  return readBaseUrl(
    config,
    defaultStepFunBaseUrl(readStepFunBillingPlan(config), readStepFunSite(config)),
  );
}
