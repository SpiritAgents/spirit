import { createHash, createHmac } from "node:crypto";
import { fromIni } from "@aws-sdk/credential-providers";

import { ProviderContractError, type ProviderInstanceContext } from "@spiritagent/provider";

import { normalizeAwsRegion, type BedrockAuthMode } from "./endpoints.js";

const BEDROCK_SIGV4_SERVICE = "bedrock";
const BEDROCK_TOKEN_EXPIRES_SECONDS = 43_200; // 12h max for Bedrock short-term API keys
const BEDROCK_TOKEN_REFRESH_MARGIN_MS = 10 * 60 * 1000;

/** Matches Bedrock Mantle OpenAI model IDs (frontier and OSS, e.g. `openai.gpt-5.5`, `openai.gpt-oss-120b`). */
export function isBedrockMantleOpenAiModel(modelId: string): boolean {
  return /^openai\.gpt-/iu.test(modelId.trim());
}

/** Derives the default Bedrock Mantle OpenAI-compatible Responses base URL for an AWS region. */
export function bedrockMantleApiBaseFromRegion(region: string): string {
  const normalized = normalizeAwsRegion(region);
  return `https://bedrock-mantle.${normalized}.api.aws/openai/v1`;
}

/**
 * Resolves the Bedrock Mantle `/openai/v1` base URL. If a custom non-Bedrock-Runtime base URL
 * (such as a local proxy or test server) is configured, appends `/openai/v1` unless already present.
 */
export function resolveBedrockMantleBaseUrl(region: string, configuredBaseUrl?: string): string {
  const trimmed = configuredBaseUrl?.trim().replace(/\/+$/u, "");
  if (!trimmed) {
    return bedrockMantleApiBaseFromRegion(region);
  }
  try {
    const parsed = new URL(trimmed);
    if (/^bedrock-runtime\.[^.]+\.amazonaws\.com$/iu.test(parsed.hostname)) {
      return bedrockMantleApiBaseFromRegion(region);
    }
  } catch {
    return bedrockMantleApiBaseFromRegion(region);
  }
  return trimmed.endsWith("/openai/v1") ? trimmed : `${trimmed}/openai/v1`;
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/gu,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

function formatAmzDate(date: Date): { amzDate: string; dateStamp: string } {
  const iso = date.toISOString().replace(/[:-]|\.\d{3}/gu, "");
  return {
    amzDate: iso,
    dateStamp: iso.slice(0, 8),
  };
}

export interface BedrockSigV4Credentials {
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
}

/**
 * Generates an AWS Bedrock short-term Bearer token (`bedrock-api-key-<base64>`) by SigV4-presigning
 * `POST https://bedrock.<region>.amazonaws.com/?Action=CallWithBearerToken` per AWS's Bedrock
 * token-generator specification, using only Node's built-in `node:crypto`.
 */
export function generateBedrockSigV4BearerToken(
  input: BedrockSigV4Credentials & { now?: Date; expiresSeconds?: number },
): string {
  const region = normalizeAwsRegion(input.region);
  const accessKeyId = input.accessKeyId.trim();
  const secretAccessKey = input.secretAccessKey.trim();
  const sessionToken = input.sessionToken?.trim();
  const expiresSeconds = input.expiresSeconds ?? BEDROCK_TOKEN_EXPIRES_SECONDS;
  const host = `bedrock.${region}.amazonaws.com`;
  const { amzDate, dateStamp } = formatAmzDate(input.now ?? new Date());
  const credentialScope = `${dateStamp}/${region}/${BEDROCK_SIGV4_SERVICE}/aws4_request`;

  const queryParams: Array<[string, string]> = [
    ["Action", "CallWithBearerToken"],
    ["X-Amz-Algorithm", "AWS4-HMAC-SHA256"],
    ["X-Amz-Credential", `${accessKeyId}/${credentialScope}`],
    ["X-Amz-Date", amzDate],
    ["X-Amz-Expires", String(expiresSeconds)],
    ...(sessionToken ? ([["X-Amz-Security-Token", sessionToken]] as Array<[string, string]>) : []),
    ["X-Amz-SignedHeaders", "host"],
  ];
  queryParams.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const canonicalQuery = queryParams
    .map(([key, val]) => `${encodeRfc3986(key)}=${encodeRfc3986(val)}`)
    .join("&");
  const canonicalRequest = [
    "POST",
    "/",
    canonicalQuery,
    `host:${host}\n`,
    "host",
    "UNSIGNED-PAYLOAD",
  ].join("\n");

  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, BEDROCK_SIGV4_SERVICE);
  const kSigning = hmacSha256(kService, "aws4_request");
  const signature = hmacSha256(kSigning, stringToSign).toString("hex");

  const presignedWithoutScheme = `${host}/?${canonicalQuery}&X-Amz-Signature=${signature}&Version=1`;
  return `bedrock-api-key-${Buffer.from(presignedWithoutScheme, "utf8").toString("base64")}`;
}

/**
 * Resolves a Bearer token for Bedrock Mantle Responses requests:
 * - `bearer` mode: uses the stored `bearerToken` credential directly
 * - `iam` / `profile` mode: mints and caches a SigV4-presigned `bedrock-api-key-...` token
 */
export function createBedrockMantleTokenResolver(
  ctx: ProviderInstanceContext,
  options: {
    authMode: BedrockAuthMode;
    awsRegion: string;
    awsProfile?: string;
  },
): () => Promise<string> {
  let cached: { cacheKey: string; token: string; expiresAtMs: number } | undefined;

  return async () => {
    if (options.authMode === "bearer") {
      const bearerToken = (await ctx.credentials.get("bearerToken"))?.trim();
      if (!bearerToken) {
        throw new ProviderContractError({
          kind: "auth",
          retryable: false,
          message: "Amazon Bedrock Bearer token is not configured.",
        });
      }
      return bearerToken;
    }

    let accessKeyId: string | undefined;
    let secretAccessKey: string | undefined;
    let sessionToken: string | undefined;

    if (options.authMode === "profile") {
      const resolved = await fromIni(options.awsProfile ? { profile: options.awsProfile } : {})();
      accessKeyId = resolved.accessKeyId?.trim();
      secretAccessKey = resolved.secretAccessKey?.trim();
      sessionToken = resolved.sessionToken?.trim();
    } else {
      const [rawKey, rawSecret, rawSession] = await Promise.all([
        ctx.credentials.get("accessKeyId"),
        ctx.credentials.get("secretAccessKey"),
        ctx.credentials.get("sessionToken"),
      ]);
      accessKeyId = rawKey?.trim();
      secretAccessKey = rawSecret?.trim();
      sessionToken = rawSession?.trim();
    }

    if (!accessKeyId || !secretAccessKey) {
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message: "Amazon Bedrock IAM authentication requires Access Key ID and Secret Access Key.",
      });
    }

    const nowMs = Date.now();
    const cacheKey = `${options.awsRegion}\0${accessKeyId}\0${secretAccessKey}\0${sessionToken ?? ""}`;
    if (
      cached &&
      cached.cacheKey === cacheKey &&
      nowMs < cached.expiresAtMs - BEDROCK_TOKEN_REFRESH_MARGIN_MS
    ) {
      return cached.token;
    }

    const token = generateBedrockSigV4BearerToken({
      region: options.awsRegion,
      accessKeyId,
      secretAccessKey,
      ...(sessionToken ? { sessionToken } : {}),
      now: new Date(nowMs),
    });
    cached = {
      cacheKey,
      token,
      expiresAtMs: nowMs + BEDROCK_TOKEN_EXPIRES_SECONDS * 1000,
    };
    return token;
  };
}
