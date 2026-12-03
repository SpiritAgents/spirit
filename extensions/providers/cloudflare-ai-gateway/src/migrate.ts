import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

import {
  CLOUDFLARE_GATEWAY_ID_HEADER,
  extractCloudflareAccountIdFromApiBase,
  isValidCloudflareAccountId,
  isValidCloudflareGatewayId,
  normalizeCloudflareAccountId,
  normalizeCloudflareGatewayId,
} from "./cloudflare-ai-gateway-resource.js";

export type CloudflareGatewayProtocol = "openai-chat" | "openai-responses" | "anthropic";

export function protocolFromLegacyTransport(
  transportKind: string | undefined,
): CloudflareGatewayProtocol {
  if (transportKind === "open-responses" || transportKind === "openai-responses") {
    return "openai-responses";
  }
  if (transportKind === "anthropic") {
    return "anthropic";
  }
  return "openai-chat";
}

export function migrateLegacyCloudflareGatewayConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const protocol = protocolFromLegacyTransport(input.transportKind);
  const optionAccount =
    typeof input.options?.accountId === "string"
      ? normalizeCloudflareAccountId(input.options.accountId)
      : undefined;
  const extractedAccount = extractCloudflareAccountIdFromApiBase(input.apiBase);
  const accountId =
    optionAccount && isValidCloudflareAccountId(optionAccount) ? optionAccount : extractedAccount;

  let gatewayId: string | undefined;
  const remainingHeaderKeys: string[] = [];
  if (input.headers) {
    for (const [key, value] of Object.entries(input.headers)) {
      if (key.toLowerCase() === CLOUDFLARE_GATEWAY_ID_HEADER) {
        const candidate = normalizeCloudflareGatewayId(value);
        if (candidate && isValidCloudflareGatewayId(candidate)) {
          gatewayId = candidate;
        }
      } else {
        remainingHeaderKeys.push(key);
      }
    }
  }

  const config: JsonObject = {
    protocol,
    ...(accountId ? { accountId } : {}),
    ...(gatewayId ? { gatewayId } : {}),
  };

  const trimmedBase = input.apiBase.trim().replace(/\/+$/u, "");
  if (trimmedBase && !extractedAccount) {
    config.baseUrl = trimmedBase;
  }

  const unmappedFields: string[] = [];
  if (remainingHeaderKeys.length > 0) {
    unmappedFields.push("headers");
  }
  if (input.body && Object.keys(input.body).length > 0) {
    unmappedFields.push("body");
  }
  if (input.options) {
    for (const key of Object.keys(input.options)) {
      if (
        key === "accountId" ||
        key === "toolsRejectReasoningEffort" ||
        key === "reasoningSummary"
      ) {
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
