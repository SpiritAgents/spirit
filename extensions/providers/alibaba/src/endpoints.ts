import { ProviderContractError, type JsonObject } from "@spiritagent/provider";
import { readNonEmptyString, stripTrailingSlashes } from "@spiritagent/provider/helpers";

export const ALIBABA_CN_BEIJING_OPENAI_BASE_URL =
  "https://dashscope.aliyuncs.com/compatible-mode/v1";
export const ALIBABA_US_VIRGINIA_OPENAI_BASE_URL =
  "https://dashscope-us.aliyuncs.com/compatible-mode/v1";
export const ALIBABA_TOKEN_PLAN_OPENAI_BASE_URL =
  "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";

export type AlibabaSite = "cn-beijing" | "ap-southeast-1" | "us-virginia" | "eu-central-1";
export type AlibabaBillingPlan = "standard" | "token-plan";

export function readAlibabaBillingPlan(config: JsonObject): AlibabaBillingPlan {
  return config.billingPlan === "token-plan" ? "token-plan" : "standard";
}

export function readAlibabaSite(config: JsonObject): AlibabaSite {
  const raw = config.site;
  if (
    raw === "cn-beijing" ||
    raw === "ap-southeast-1" ||
    raw === "us-virginia" ||
    raw === "eu-central-1"
  ) {
    return raw;
  }
  return "cn-beijing";
}

export function readAlibabaWorkspaceId(config: JsonObject): string | undefined {
  return readNonEmptyString(config.workspaceId);
}

export function defaultAlibabaBaseUrl(input: {
  billingPlan: AlibabaBillingPlan;
  site: AlibabaSite;
  workspaceId?: string;
}): string {
  if (input.billingPlan === "token-plan") {
    return ALIBABA_TOKEN_PLAN_OPENAI_BASE_URL;
  }

  if (input.site === "us-virginia") {
    return ALIBABA_US_VIRGINIA_OPENAI_BASE_URL;
  }

  const workspaceId = input.workspaceId?.trim();
  if (workspaceId) {
    return `https://${workspaceId}.${input.site}.maas.aliyuncs.com/compatible-mode/v1`;
  }

  switch (input.site) {
    case "cn-beijing":
      return ALIBABA_CN_BEIJING_OPENAI_BASE_URL;
    case "ap-southeast-1":
    case "eu-central-1":
      throw new ProviderContractError({
        kind: "invalid-request",
        retryable: false,
        message: `Alibaba region "${input.site}" requires a workspaceId.`,
      });
    default: {
      const exhaustive: never = input.site;
      throw new ProviderContractError({
        kind: "invalid-request",
        retryable: false,
        message: `Unsupported Alibaba region "${String(exhaustive)}".`,
      });
    }
  }
}

export function resolveAlibabaBaseUrl(config: JsonObject): string {
  const customBaseUrl = readNonEmptyString(config.baseUrl);
  if (customBaseUrl) {
    return stripTrailingSlashes(customBaseUrl);
  }
  return defaultAlibabaBaseUrl({
    billingPlan: readAlibabaBillingPlan(config),
    site: readAlibabaSite(config),
    workspaceId: readAlibabaWorkspaceId(config),
  });
}
