import { createHash } from "node:crypto";
import { GoogleAuth, type AuthClient, type GoogleAuthOptions } from "google-auth-library";

import { ProviderContractError } from "@spiritagent/provider";

const VERTEX_CLOUD_PLATFORM_SCOPES = ["https://www.googleapis.com/auth/cloud-platform"];
const MAX_CACHED_VERTEX_AUTH_ENTRIES = 16;

export interface VertexAuthCacheInput {
  project?: string;
  clientEmail?: string;
  privateKey?: string;
}

const googleAuthCache = new Map<string, GoogleAuth>();

function hashSecretMaterial(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function normalizePrivateKey(privateKey: string): string {
  return privateKey.trim().replace(/\\n/gu, "\n");
}

export function buildVertexAuthCacheKey(input: VertexAuthCacheInput): string {
  const project = input.project?.trim() ?? "";
  const clientEmail = input.clientEmail?.trim();
  const privateKey = input.privateKey?.trim();
  if (clientEmail && privateKey) {
    const normalizedKey = normalizePrivateKey(privateKey);
    return `sa\0${hashSecretMaterial(`${project}\0${clientEmail}\0${normalizedKey}`)}`;
  }
  const adcEnvPath =
    process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.google_application_credentials || "";
  const cloudSdkConfig = process.env.CLOUDSDK_CONFIG ?? "";
  const quotaProject = process.env.GOOGLE_CLOUD_QUOTA_PROJECT ?? "";
  return `adc\0${project}\0${adcEnvPath}\0${cloudSdkConfig}\0${quotaProject}`;
}

export function getOrCreateVertexGoogleAuth(input: VertexAuthCacheInput): {
  cacheKey: string;
  auth: GoogleAuth;
} {
  const cacheKey = buildVertexAuthCacheKey(input);
  const existing = googleAuthCache.get(cacheKey);
  if (existing) {
    googleAuthCache.delete(cacheKey);
    googleAuthCache.set(cacheKey, existing);
    return { cacheKey, auth: existing };
  }

  const project = input.project?.trim();
  const clientEmail = input.clientEmail?.trim();
  const privateKey = input.privateKey?.trim();

  const authOptions: GoogleAuthOptions = {
    scopes: VERTEX_CLOUD_PLATFORM_SCOPES,
    ...(project ? { projectId: project } : {}),
    ...(clientEmail && privateKey
      ? {
          credentials: {
            client_email: clientEmail,
            private_key: normalizePrivateKey(privateKey),
          },
        }
      : {}),
  };

  const auth = new GoogleAuth(authOptions);
  googleAuthCache.set(cacheKey, auth);
  while (googleAuthCache.size > MAX_CACHED_VERTEX_AUTH_ENTRIES) {
    const oldest = googleAuthCache.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    googleAuthCache.delete(oldest);
  }
  return { cacheKey, auth };
}

export function isVertexGoogleAuthActive(cacheKey: string, auth: GoogleAuth): boolean {
  return googleAuthCache.get(cacheKey) === auth;
}

export function evictVertexGoogleAuth(cacheKey: string, expectedAuth?: GoogleAuth): void {
  if (expectedAuth !== undefined && googleAuthCache.get(cacheKey) !== expectedAuth) {
    return;
  }
  googleAuthCache.delete(cacheKey);
}

export function clearVertexGoogleAuthCache(): void {
  googleAuthCache.clear();
}

export async function resolveCachedVertexAuthClient(
  input: VertexAuthCacheInput,
): Promise<{ cacheKey: string; auth: GoogleAuth; client: AuthClient }> {
  const { cacheKey, auth } = getOrCreateVertexGoogleAuth(input);
  try {
    const client = await auth.getClient();
    return { cacheKey, auth, client };
  } catch (error) {
    evictVertexGoogleAuth(cacheKey, auth);
    throw error;
  }
}

export async function resolveCachedVertexAccessTokenWithAuth(
  input: VertexAuthCacheInput,
): Promise<{ token: string; cacheKey: string; auth: GoogleAuth }> {
  const { cacheKey, auth } = getOrCreateVertexGoogleAuth(input);
  try {
    const client = await auth.getClient();
    const tokenResponse = await client.getAccessToken();
    const token = tokenResponse?.token?.trim();
    if (!token) {
      evictVertexGoogleAuth(cacheKey, auth);
      throw new ProviderContractError({
        kind: "auth",
        retryable: false,
        message:
          "Could not obtain a Google Vertex access token. Check ADC or service account credentials.",
      });
    }
    return { token, cacheKey, auth };
  } catch (error) {
    evictVertexGoogleAuth(cacheKey, auth);
    if (error instanceof ProviderContractError) {
      throw error;
    }
    throw new ProviderContractError(
      {
        kind: "auth",
        retryable: false,
        message: `Google Vertex authentication failed: ${error instanceof Error ? error.message : String(error)}`,
      },
      { cause: error },
    );
  }
}

export async function resolveCachedVertexAccessToken(input: VertexAuthCacheInput): Promise<string> {
  const resolved = await resolveCachedVertexAccessTokenWithAuth(input);
  return resolved.token;
}
