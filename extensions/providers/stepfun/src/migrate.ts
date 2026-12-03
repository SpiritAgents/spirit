import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const STEPFUN_INTL_OPENAI_BASE_URL = "https://api.stepfun.ai/v1";
export const STEPFUN_INTL_ANTHROPIC_BASE_URL = "https://api.stepfun.ai";
export const STEPFUN_CN_OPENAI_BASE_URL = "https://api.stepfun.com/v1";
export const STEPFUN_CN_ANTHROPIC_BASE_URL = "https://api.stepfun.com";
export const STEPFUN_PLAN_OPENAI_BASE_URL = "https://api.stepfun.com/step_plan/v1";
export const STEPFUN_PLAN_ANTHROPIC_BASE_URL = "https://api.stepfun.com/step_plan";

export type StepFunSite = "intl" | "cn";
export type StepFunBillingPlan = "standard" | "step-plan";
export type StepFunProtocol = "openai-chat" | "openai-responses" | "anthropic";

export function readStepFunBillingPlan(config: JsonObject): StepFunBillingPlan {
  return config.billingPlan === "step-plan" ? "step-plan" : "standard";
}

export function readStepFunSite(config: JsonObject): StepFunSite {
  return config.site === "cn" ? "cn" : "intl";
}

export function readStepFunProtocol(config: JsonObject): StepFunProtocol {
  const raw = config.protocol;
  if (raw === "openai-responses" || raw === "anthropic" || raw === "openai-chat") {
    return raw;
  }
  return "openai-chat";
}

export function defaultStepFunBaseUrl(
  billingPlan: StepFunBillingPlan,
  site: StepFunSite,
  protocol: StepFunProtocol,
): string {
  if (billingPlan === "step-plan") {
    return protocol === "anthropic"
      ? STEPFUN_PLAN_ANTHROPIC_BASE_URL
      : STEPFUN_PLAN_OPENAI_BASE_URL;
  }
  if (site === "cn") {
    return protocol === "anthropic" ? STEPFUN_CN_ANTHROPIC_BASE_URL : STEPFUN_CN_OPENAI_BASE_URL;
  }
  return protocol === "anthropic" ? STEPFUN_INTL_ANTHROPIC_BASE_URL : STEPFUN_INTL_OPENAI_BASE_URL;
}

export function resolveStepFunBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return defaultStepFunBaseUrl(
    readStepFunBillingPlan(config),
    readStepFunSite(config),
    readStepFunProtocol(config),
  );
}

/**
 * Resolves the OpenAI-style base URL used for `/models`, `/files`, and `/search` even when the
 * active chat protocol is Anthropic Messages.
 */
export function resolveStepFunOpenAiBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    const trimmed = customBaseUrl.replace(/\/+$/u, "");
    if (/\/v1$/iu.test(trimmed)) {
      return trimmed;
    }
    return `${trimmed}/v1`;
  }
  return defaultStepFunBaseUrl(
    readStepFunBillingPlan(config),
    readStepFunSite(config),
    "openai-chat",
  );
}

export function migrateLegacyStepFunConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  const isStepPlan = /\/step_plan(?:\/|$)/iu.test(normalizedBase);
  const billingPlan: StepFunBillingPlan = isStepPlan ? "step-plan" : "standard";
  const isCn = /stepfun\.com/iu.test(normalizedBase);
  const site: StepFunSite = isCn ? "cn" : "intl";

  let protocol: StepFunProtocol = "openai-chat";
  if (input.transportKind === "anthropic" || (!/\/v1$/iu.test(normalizedBase) && normalizedBase)) {
    protocol = "anthropic";
  } else if (input.transportKind === "open-responses") {
    protocol = "openai-responses";
  }

  const expectedDefault = defaultStepFunBaseUrl(billingPlan, site, protocol);
  const config: JsonObject = { billingPlan, site, protocol };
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
