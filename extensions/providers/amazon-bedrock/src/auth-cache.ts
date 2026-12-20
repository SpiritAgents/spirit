import { fromIni } from "@aws-sdk/credential-providers";

export const AWS_PROFILE_STATIC_CREDENTIAL_TTL_MS = 5 * 60 * 1000;
export const AWS_PROFILE_EXPIRATION_MARGIN_MS = 5 * 60 * 1000;

export interface BedrockAwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  expiration?: Date;
}

export type BedrockAwsCredentialProvider = () => Promise<BedrockAwsCredentials>;

export interface CachedIniCredentialProvider {
  getCredentials: BedrockAwsCredentialProvider;
  invalidate: () => void;
}

export function readAwsIniEnvFingerprint(awsProfile?: string): string {
  return [
    awsProfile ?? "",
    process.env.AWS_PROFILE ?? "",
    process.env.AWS_SHARED_CREDENTIALS_FILE ?? "",
    process.env.AWS_CONFIG_FILE ?? "",
  ].join("\0");
}

/**
 * Wraps `@aws-sdk/credential-providers`'s `fromIni` with expiry-aware caching and in-flight
 * deduplication. `fromIni()` itself re-reads `~/.aws` files and re-runs SSO/STS on every call, so
 * caching avoids repeated disk I/O and token exchanges across turns while honoring STS expiration,
 * AWS environment variable changes, and explicit auth-error invalidation.
 */
export function createCachedIniCredentialProvider(
  awsProfile?: string,
  options?: {
    loader?: BedrockAwsCredentialProvider;
    now?: () => number;
  },
): CachedIniCredentialProvider {
  const loader: BedrockAwsCredentialProvider =
    options?.loader ??
    (() => fromIni(awsProfile ? { profile: awsProfile } : {})() as Promise<BedrockAwsCredentials>);
  const getNow = options?.now ?? Date.now;

  let generation = 0;
  let cached:
    | {
        envFingerprint: string;
        credentials: BedrockAwsCredentials;
        expiresAtMs: number;
      }
    | undefined;
  let inFlight:
    | {
        generation: number;
        envFingerprint: string;
        promise: Promise<BedrockAwsCredentials>;
      }
    | undefined;

  const invalidate = () => {
    generation += 1;
    cached = undefined;
    inFlight = undefined;
  };

  const getCredentials: BedrockAwsCredentialProvider = async () => {
    const envFingerprint = readAwsIniEnvFingerprint(awsProfile);
    const nowMs = getNow();

    if (cached && cached.envFingerprint === envFingerprint && nowMs < cached.expiresAtMs) {
      return cached.credentials;
    }

    if (
      inFlight &&
      inFlight.generation === generation &&
      inFlight.envFingerprint === envFingerprint
    ) {
      return inFlight.promise;
    }

    const requestGeneration = generation;
    const loadPromise = loader().then((credentials) => {
      if (generation === requestGeneration) {
        const resolvedAtMs = getNow();
        const expirationMs =
          credentials.expiration instanceof Date &&
          Number.isFinite(credentials.expiration.getTime())
            ? credentials.expiration.getTime()
            : undefined;
        const expiresAtMs =
          expirationMs !== undefined
            ? expirationMs - AWS_PROFILE_EXPIRATION_MARGIN_MS
            : resolvedAtMs + AWS_PROFILE_STATIC_CREDENTIAL_TTL_MS;
        cached = {
          envFingerprint,
          credentials,
          expiresAtMs,
        };
      }
      return credentials;
    });

    const tracked = {
      generation: requestGeneration,
      envFingerprint,
      promise: loadPromise,
    };
    inFlight = tracked;

    try {
      return await loadPromise;
    } finally {
      if (inFlight === tracked) {
        inFlight = undefined;
      }
    }
  };

  return { getCredentials, invalidate };
}
