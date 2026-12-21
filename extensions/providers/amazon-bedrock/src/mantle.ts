import { createHash, createHmac } from "node:crypto";

import { ProviderContractError, type ProviderInstanceContext } from "@spiritagent/provider";
import {
  readNonEmptyString,
  requireCredential,
  stripTrailingSlashes,
} from "@spiritagent/provider/helpers";

import {
  AWS_PROFILE_EXPIRATION_MARGIN_MS,
  AWS_PROFILE_STATIC_CREDENTIAL_TTL_MS,
  createCachedIniCredentialProvider,
  readAwsIniEnvFingerprint,
  type BedrockAwsCredentialProvider,
} from "./auth-cache.js";
import { normalizeAwsRegion, type BedrockAuthMode } from "./endpoints.js";

const BEDROCK_SIGV4_SERVICE = "bedrock";
const BEDROCK_TOKEN_EXPIRES_SECONDS = 43_200; // 12h max for Bedrock short-term API keys
const BEDROCK_TOKEN_REFRESH_MARGIN_MS = 10 * 60 * 1000;

export function isBedrockMantleOpenAiModel(modelId: string): boolean {
  return /^openai\.gpt-/iu.test(modelId.trim());
}

export function bedrockMantleApiBaseFromRegion(region: string): string {
  const normalized = normalizeAwsRegion(region);
  return `https://bedrock-mantle.${normalized}.api.aws/openai/v1`;
}

/**
 * Resolves the Bedrock Mantle `/openai/v1` base URL. If a custom non-Bedrock-Runtime base URL
 * (such as a local proxy or test server) is configured, appends `/openai/v1` unless already present.
 */
export function resolveBedrockMantleBaseUrl(region: string, configuredBaseUrl?: string): string {
  const raw = readNonEmptyString(configuredBaseUrl);
  const trimmed = raw ? stripTrailingSlashes(raw) : undefined;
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

export interface BedrockMantleTokenResolver {
  (): Promise<string>;
  invalidate: () => void;
}

/**
 * Resolves a Bearer token for Bedrock Mantle Responses requests:
 * - `bearer` mode: uses the stored `bearerToken` credential directly
 * - `iam` / `profile` mode: mints and caches a SigV4-presigned `bedrock-api-key-...` token,
 *   returning the cached token before re-reading OS keyring or `~/.aws` INI files.
 */
export function createBedrockMantleTokenResolver(
  ctx: ProviderInstanceContext,
  options: {
    authMode: BedrockAuthMode;
    awsRegion: string;
    awsProfile?: string;
    profileCredentialProvider?: BedrockAwsCredentialProvider;
    now?: () => number;
  },
): BedrockMantleTokenResolver {
  const getNow = options.now ?? Date.now;
  const ownedIniProvider =
    options.authMode === "profile" && !options.profileCredentialProvider
      ? createCachedIniCredentialProvider(options.awsProfile, { now: getNow })
      : undefined;
  const loadProfileCredentials =
    options.profileCredentialProvider ?? ownedIniProvider?.getCredentials;

  let generation = 0;
  let cached:
    | {
        envFingerprint: string;
        credFingerprint: string;
        token: string;
        refreshAtMs: number;
        revalidateAtMs: number;
      }
    | undefined;
  let inFlight:
    | { generation: number; envFingerprint: string; promise: Promise<string> }
    | undefined;

  const invalidate = () => {
    generation += 1;
    cached = undefined;
    inFlight = undefined;
    ownedIniProvider?.invalidate();
  };

  const resolve = (async (): Promise<string> => {
    if (options.authMode === "bearer") {
      return requireCredential(
        ctx,
        "bearerToken",
        "Amazon Bedrock Bearer token is not configured.",
      );
    }

    const envFingerprint =
      options.authMode === "profile" ? readAwsIniEnvFingerprint(options.awsProfile) : "iam";
    const nowMs = getNow();

    if (
      cached &&
      cached.envFingerprint === envFingerprint &&
      nowMs < cached.refreshAtMs &&
      nowMs < cached.revalidateAtMs
    ) {
      return cached.token;
    }

    if (
      inFlight &&
      inFlight.generation === generation &&
      inFlight.envFingerprint === envFingerprint
    ) {
      return inFlight.promise;
    }

    const requestGeneration = generation;
    const mintPromise = (async (): Promise<string> => {
      let accessKeyId: string | undefined;
      let secretAccessKey: string | undefined;
      let sessionToken: string | undefined;
      let credentialExpirationMs: number | undefined;

      if (options.authMode === "profile") {
        const resolved = await loadProfileCredentials!();
        accessKeyId = resolved.accessKeyId?.trim();
        secretAccessKey = resolved.secretAccessKey?.trim();
        sessionToken = resolved.sessionToken?.trim();
        if (resolved.expiration instanceof Date && Number.isFinite(resolved.expiration.getTime())) {
          credentialExpirationMs = resolved.expiration.getTime();
        }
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
          message:
            "Amazon Bedrock IAM authentication requires Access Key ID and Secret Access Key.",
        });
      }

      const credFingerprint = sha256Hex(
        `${options.awsRegion}\0${accessKeyId}\0${secretAccessKey}\0${sessionToken ?? ""}`,
      );
      const mintNowMs = getNow();

      // Revalidation hit: underlying credentials did not change and the cached SigV4 token is
      // still within its lifetime, so extend revalidation without re-minting.
      if (
        generation === requestGeneration &&
        cached &&
        cached.envFingerprint === envFingerprint &&
        cached.credFingerprint === credFingerprint &&
        mintNowMs < cached.refreshAtMs
      ) {
        cached = {
          ...cached,
          revalidateAtMs:
            credentialExpirationMs === undefined
              ? Math.min(cached.refreshAtMs, mintNowMs + AWS_PROFILE_STATIC_CREDENTIAL_TTL_MS)
              : cached.refreshAtMs,
        };
        return cached.token;
      }

      const token = generateBedrockSigV4BearerToken({
        region: options.awsRegion,
        accessKeyId,
        secretAccessKey,
        ...(sessionToken ? { sessionToken } : {}),
        now: new Date(mintNowMs),
      });

      const defaultRefreshAtMs =
        mintNowMs + BEDROCK_TOKEN_EXPIRES_SECONDS * 1000 - BEDROCK_TOKEN_REFRESH_MARGIN_MS;
      // Align STS-capped refresh with AWS_PROFILE_EXPIRATION_MARGIN_MS so Mantle and the
      // underlying INI cache refresh in lockstep instead of re-minting in a loop.
      const refreshAtMs =
        credentialExpirationMs !== undefined
          ? Math.min(defaultRefreshAtMs, credentialExpirationMs - AWS_PROFILE_EXPIRATION_MARGIN_MS)
          : defaultRefreshAtMs;
      const revalidateAtMs =
        credentialExpirationMs === undefined
          ? Math.min(refreshAtMs, mintNowMs + AWS_PROFILE_STATIC_CREDENTIAL_TTL_MS)
          : refreshAtMs;

      if (generation === requestGeneration) {
        cached = {
          envFingerprint,
          credFingerprint,
          token,
          refreshAtMs,
          revalidateAtMs,
        };
      }
      return token;
    })();

    const tracked = {
      generation: requestGeneration,
      envFingerprint,
      promise: mintPromise,
    };
    inFlight = tracked;

    try {
      return await mintPromise;
    } finally {
      if (inFlight === tracked) {
        inFlight = undefined;
      }
    }
  }) as BedrockMantleTokenResolver;

  resolve.invalidate = invalidate;
  return resolve;
}
