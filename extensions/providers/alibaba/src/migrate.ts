import {
  ProviderContractError,
  type JsonObject,
  type ProviderLegacyMigrationInput,
  type ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export const ALIBABA_LEGACY_OPENAI_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";
export const ALIBABA_LEGACY_ANTHROPIC_BASE_URL = "https://dashscope.aliyuncs.com/apps/anthropic";
export const ALIBABA_US_VIRGINIA_OPENAI_BASE_URL =
  "https://dashscope-us.aliyuncs.com/compatible-mode/v1";
export const ALIBABA_US_VIRGINIA_ANTHROPIC_BASE_URL =
  "https://dashscope-us.aliyuncs.com/apps/anthropic";
export const ALIBABA_TOKEN_PLAN_OPENAI_BASE_URL =
  "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";
export const ALIBABA_TOKEN_PLAN_ANTHROPIC_BASE_URL =
  "https://token-plan.cn-beijing.maas.aliyuncs.com/apps/anthropic";

export type AlibabaSite = "cn-beijing" | "ap-southeast-1" | "us-virginia" | "eu-central-1";
export type AlibabaBillingPlan = "standard" | "token-plan";
export type AlibabaProtocol = "openai-chat" | "anthropic" | "openai-responses";

const WORKSPACE_REQUIRED_SITES = new Set<AlibabaSite>([
  "cn-beijing",
  "ap-southeast-1",
  "eu-central-1",
]);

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

export function readAlibabaProtocol(config: JsonObject): AlibabaProtocol {
  const raw = config.protocol;
  if (raw === "anthropic" || raw === "openai-responses" || raw === "openai-chat") {
    return raw;
  }
  return "openai-chat";
}

export function readAlibabaWorkspaceId(config: JsonObject): string | undefined {
  const raw = typeof config.workspaceId === "string" ? config.workspaceId.trim() : "";
  return raw.length > 0 ? raw : undefined;
}

export function defaultAlibabaBaseUrl(input: {
  billingPlan: AlibabaBillingPlan;
  site: AlibabaSite;
  protocol: AlibabaProtocol;
  workspaceId?: string;
}): string {
  const isAnthropic = input.protocol === "anthropic";
  const pathSuffix = isAnthropic ? "/apps/anthropic" : "/compatible-mode/v1";

  if (input.billingPlan === "token-plan") {
    return isAnthropic ? ALIBABA_TOKEN_PLAN_ANTHROPIC_BASE_URL : ALIBABA_TOKEN_PLAN_OPENAI_BASE_URL;
  }

  if (input.site === "us-virginia") {
    return isAnthropic
      ? ALIBABA_US_VIRGINIA_ANTHROPIC_BASE_URL
      : ALIBABA_US_VIRGINIA_OPENAI_BASE_URL;
  }

  const workspaceId = input.workspaceId?.trim();
  if (workspaceId) {
    return `https://${workspaceId}.${input.site}.maas.aliyuncs.com${pathSuffix}`;
  }

  if (input.site === "cn-beijing") {
    return isAnthropic ? ALIBABA_LEGACY_ANTHROPIC_BASE_URL : ALIBABA_LEGACY_OPENAI_BASE_URL;
  }

  if (WORKSPACE_REQUIRED_SITES.has(input.site)) {
    throw new ProviderContractError({
      kind: "invalid-request",
      retryable: false,
      message: `Alibaba region "${input.site}" requires a workspaceId.`,
    });
  }

  return isAnthropic ? ALIBABA_LEGACY_ANTHROPIC_BASE_URL : ALIBABA_LEGACY_OPENAI_BASE_URL;
}

export function resolveAlibabaBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    return customBaseUrl.replace(/\/+$/u, "");
  }
  return defaultAlibabaBaseUrl({
    billingPlan: readAlibabaBillingPlan(config),
    site: readAlibabaSite(config),
    protocol: readAlibabaProtocol(config),
    workspaceId: readAlibabaWorkspaceId(config),
  });
}

export function resolveAlibabaOpenAiBaseUrl(config: JsonObject): string {
  const customBaseUrl = typeof config.baseUrl === "string" ? config.baseUrl.trim() : "";
  if (customBaseUrl) {
    const trimmed = customBaseUrl.replace(/\/+$/u, "");
    if (/\/apps\/anthropic$/iu.test(trimmed)) {
      return `${trimmed.slice(0, -"/apps/anthropic".length)}/compatible-mode/v1`;
    }
    return trimmed;
  }
  return defaultAlibabaBaseUrl({
    billingPlan: readAlibabaBillingPlan(config),
    site: readAlibabaSite(config),
    protocol: "openai-chat",
    workspaceId: readAlibabaWorkspaceId(config),
  });
}

export function migrateLegacyAlibabaConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const normalizedBase = input.apiBase.trim().replace(/\/+$/u, "");
  let protocol: AlibabaProtocol = "openai-chat";
  if (input.transportKind === "anthropic" || /\/apps\/anthropic$/iu.test(normalizedBase)) {
    protocol = "anthropic";
  } else if (input.transportKind === "open-responses") {
    protocol = "openai-responses";
  }

  let billingPlan: AlibabaBillingPlan = "standard";
  let site: AlibabaSite = "cn-beijing";
  let workspaceId: string | undefined;

  const maasMatch =
    /^https:\/\/([^.]+)\.(cn-beijing|ap-southeast-1|eu-central-1)\.maas\.aliyuncs\.com(?:\/|$)/iu.exec(
      normalizedBase,
    );
  if (maasMatch) {
    const sub = maasMatch[1]!.toLowerCase();
    const region = maasMatch[2]!.toLowerCase() as AlibabaSite;
    if (sub === "token-plan" && region === "cn-beijing") {
      billingPlan = "token-plan";
    } else {
      site = region;
      workspaceId = maasMatch[1]!;
    }
  } else if (/dashscope-us\.aliyuncs\.com/iu.test(normalizedBase)) {
    site = "us-virginia";
  }

  const expectedDefault = defaultAlibabaBaseUrl({ billingPlan, site, protocol, workspaceId });
  const config: JsonObject = {
    billingPlan,
    site,
    protocol,
    webSearchEnabled: true,
    codeInterpreterEnabled: false,
    ...(workspaceId ? { workspaceId } : {}),
  };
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
      if (key === "reasoningSummary" || key === "storedState") {
        continue;
      }
      unmappedFields.push(`options.${key}`);
    }
  }

  return {
    config,
    ...(unmappedFields.length > 0 ? { unmappedFields } : {}),
  };
}
