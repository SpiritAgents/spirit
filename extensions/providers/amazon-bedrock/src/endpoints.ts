export type BedrockAuthMode = "iam" | "bearer" | "profile";

export const DEFAULT_AWS_REGION = "us-east-1";

export function normalizeAwsRegion(region: string | undefined): string {
  const normalized = region?.trim().toLowerCase() ?? "";
  return normalized || DEFAULT_AWS_REGION;
}
