import type {
  JsonObject,
  ProviderLegacyMigrationInput,
  ProviderLegacyMigrationResult,
} from "@spiritagent/provider";

export type BedrockAuthMode = "iam" | "bearer" | "profile";

export const DEFAULT_AWS_REGION = "us-east-1";

export function normalizeAwsRegion(region: string | undefined): string {
  const normalized = region?.trim().toLowerCase() ?? "";
  return normalized || DEFAULT_AWS_REGION;
}

export function extractAwsRegionFromBedrockApiBase(
  baseUrl: string | undefined,
): string | undefined {
  if (!baseUrl) {
    return undefined;
  }
  const normalized = baseUrl.trim().replace(/\/+$/u, "");
  const match = normalized.match(/^https:\/\/bedrock\.([a-z0-9-]+)\.amazonaws\.com$/iu);
  return match?.[1]?.toLowerCase();
}

export function migrateLegacyBedrockConfig(
  input: ProviderLegacyMigrationInput,
): ProviderLegacyMigrationResult {
  const optionRegion =
    typeof input.options?.awsRegion === "string" ? input.options.awsRegion.trim() : undefined;
  const awsRegion = normalizeAwsRegion(
    optionRegion || extractAwsRegionFromBedrockApiBase(input.apiBase),
  );

  const authOption =
    typeof input.options?.auth === "string" ? input.options.auth.trim().toLowerCase() : undefined;
  const authMode: BedrockAuthMode =
    authOption === "bearer" ? "bearer" : authOption === "profile" ? "profile" : "iam";

  const config: JsonObject = {
    authMode,
    awsRegion,
  };

  if (typeof input.options?.awsProfile === "string" && input.options.awsProfile.trim()) {
    config.awsProfile = input.options.awsProfile.trim();
  }

  const trimmedBase = input.apiBase.trim().replace(/\/+$/u, "");
  if (trimmedBase && !/^https:\/\/bedrock\.[a-z0-9-]+\.amazonaws\.com$/iu.test(trimmedBase)) {
    config.baseUrl = trimmedBase;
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
      if (key === "awsRegion" || key === "auth" || key === "awsProfile") {
        continue;
      }
      unmappedFields.push(`options.${key}`);
    }
  }

  return {
    config,
    credentialSlotRename: {
      apiKey: "bearerToken",
      awsAccessKeyId: "accessKeyId",
      awsSecretAccessKey: "secretAccessKey",
      awsSessionToken: "sessionToken",
    },
    ...(unmappedFields.length > 0 ? { unmappedFields } : {}),
  };
}
