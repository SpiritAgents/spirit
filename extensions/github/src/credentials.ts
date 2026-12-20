import type { SpiritExtensionContext } from "@spiritagent/extension-sdk";

import { GITHUB_OAUTH_ACCESS_TOKEN_URL } from "./oauth-config.js";
import { githubFetchDetached } from "./github-fetch.js";
import { GitHubOAuthError } from "./oauth.js";
import { isGitHubFetchAbortError, isRetriableGitHubHttpStatus } from "./oauth-fetch-retry.js";
import type { GitHubOAuthTokenResponse } from "./types.js";

export const GITHUB_CREDENTIAL_SLOT = "oauthCredentials";
export const GITHUB_ACCESS_TOKEN_REFRESH_WINDOW_MS = 10 * 60 * 1000;
const GITHUB_REFRESH_REQUEST_TIMEOUT_MS = 30_000;

export interface GitHubCredentials {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
  refreshTokenExpiresAt: number;
  login: string;
}

export class InvalidGitHubCredentialsError extends Error {
  constructor() {
    super("Stored GitHub authorization is invalid. Disconnect and authorize again.");
    this.name = "InvalidGitHubCredentialsError";
  }
}

type GitHubSecrets = Pick<SpiritExtensionContext["secrets"], "get" | "set" | "update" | "delete">;

export function gitHubCredentialsFromTokenResponse(
  response: GitHubOAuthTokenResponse,
  login: string,
  now: number,
): GitHubCredentials {
  if (
    !response.access_token.trim() ||
    !response.refresh_token?.trim() ||
    !isPositiveFiniteNumber(response.expires_in) ||
    !isPositiveFiniteNumber(response.refresh_token_expires_in) ||
    !login.trim()
  ) {
    throw new GitHubOAuthError(
      "GitHub did not return complete refreshable credentials. Authorize GitHub again.",
    );
  }
  return {
    accessToken: response.access_token,
    refreshToken: response.refresh_token,
    accessTokenExpiresAt: now + response.expires_in * 1000,
    refreshTokenExpiresAt: now + response.refresh_token_expires_in * 1000,
    login,
  };
}

export function createGitHubCredentialManager(options: {
  secrets: GitHubSecrets;
  clientId: string;
  now?: () => number;
  onAuthorizationChange?: () => void;
}) {
  const now = () => options.now?.() ?? Date.now();
  let cachedCredentials: GitHubCredentials | undefined;
  let cacheGeneration = 0;

  function invalidateCache(): void {
    cacheGeneration += 1;
    cachedCredentials = undefined;
  }

  async function readStored(): Promise<GitHubCredentials | undefined> {
    if (cachedCredentials !== undefined) {
      return cachedCredentials;
    }
    const generation = cacheGeneration;
    const raw = await options.secrets.get(GITHUB_CREDENTIAL_SLOT);
    if (raw === undefined) return undefined;
    const parsed = parseStoredCredentials(raw);
    if (generation === cacheGeneration) {
      cachedCredentials = parsed;
    }
    return parsed;
  }

  async function read(
    options: { allowValidTokenOnRefreshFailure?: boolean } = {},
  ): Promise<GitHubCredentials | undefined> {
    const stored = await readStored();
    if (!stored) return undefined;
    if (!gitHubAccessTokenNeedsRefresh(stored, now())) return stored;
    try {
      return await refresh({ expectedAccessToken: stored.accessToken, force: false });
    } catch (error) {
      if (
        options.allowValidTokenOnRefreshFailure !== false &&
        stored.accessTokenExpiresAt > now() &&
        !(error instanceof InvalidGitHubCredentialsError) &&
        !(error instanceof GitHubOAuthError && error.status === 401)
      ) {
        return stored;
      }
      throw error;
    }
  }

  async function refresh(input: {
    expectedAccessToken?: string;
    force: boolean;
  }): Promise<GitHubCredentials | undefined> {
    invalidateCache();
    const updateGeneration = cacheGeneration;
    let terminalError: GitHubOAuthError | undefined;
    const raw = await options.secrets.update(GITHUB_CREDENTIAL_SLOT, async (stored) => {
      if (stored === undefined) return undefined;
      const current = parseStoredCredentials(stored);
      if (
        input.expectedAccessToken !== undefined &&
        current.accessToken !== input.expectedAccessToken
      ) {
        return stored;
      }
      if (!input.force && !gitHubAccessTokenNeedsRefresh(current, now())) return stored;
      if (current.refreshTokenExpiresAt <= now()) {
        terminalError = new GitHubOAuthError(
          "GitHub authorization expired. Authorize GitHub again.",
          401,
        );
        return undefined;
      }
      try {
        const response = await refreshGitHubAccessToken({
          clientId: options.clientId,
          refreshToken: current.refreshToken,
        });
        return JSON.stringify(gitHubCredentialsFromTokenResponse(response, current.login, now()));
      } catch (error) {
        if (error instanceof GitHubOAuthError && error.status === 401) {
          terminalError = error;
          return undefined;
        }
        throw error;
      }
    });
    if (terminalError) {
      invalidateCache();
      // Invalidate dependent UI only after the secret transaction has committed.
      options.onAuthorizationChange?.();
      throw terminalError;
    }
    if (raw === undefined) {
      if (updateGeneration === cacheGeneration) {
        cacheGeneration += 1;
        cachedCredentials = undefined;
      }
      return undefined;
    }
    const parsed = parseStoredCredentials(raw);
    if (updateGeneration === cacheGeneration) {
      cacheGeneration += 1;
      cachedCredentials = parsed;
    }
    return parsed;
  }

  return {
    read,
    invalidateCache,
    hasCachedCredentials(): boolean {
      return cachedCredentials !== undefined;
    },
    async token(): Promise<string | undefined> {
      return (await read())?.accessToken;
    },
    async status() {
      try {
        const credentials = await read();
        return credentials
          ? { connected: true as const, login: credentials.login }
          : { connected: false as const };
      } catch (error) {
        if (error instanceof GitHubOAuthError && error.status === 401) {
          return { connected: false as const };
        }
        throw error;
      }
    },
    refreshAfterRejected(rejectedAccessToken: string): Promise<string | undefined> {
      return refresh({ expectedAccessToken: rejectedAccessToken, force: true }).then(
        (credentials) => credentials?.accessToken,
      );
    },
    async store(response: GitHubOAuthTokenResponse, login: string): Promise<GitHubCredentials> {
      const credentials = gitHubCredentialsFromTokenResponse(response, login, now());
      invalidateCache();
      const storeGeneration = cacheGeneration;
      await options.secrets.set(GITHUB_CREDENTIAL_SLOT, JSON.stringify(credentials));
      if (storeGeneration === cacheGeneration) {
        cacheGeneration += 1;
        cachedCredentials = credentials;
      }
      options.onAuthorizationChange?.();
      return credentials;
    },
    async clear(): Promise<void> {
      invalidateCache();
      try {
        await options.secrets.delete(GITHUB_CREDENTIAL_SLOT);
      } finally {
        invalidateCache();
      }
      options.onAuthorizationChange?.();
    },
  };
}

export function gitHubAccessTokenNeedsRefresh(
  credentials: Pick<GitHubCredentials, "accessTokenExpiresAt">,
  now: number,
): boolean {
  return now >= credentials.accessTokenExpiresAt - GITHUB_ACCESS_TOKEN_REFRESH_WINDOW_MS;
}

async function refreshGitHubAccessToken(input: {
  clientId: string;
  refreshToken: string;
}): Promise<GitHubOAuthTokenResponse> {
  let response: Response;
  try {
    response = await githubFetchDetached(GITHUB_OAUTH_ACCESS_TOKEN_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: input.clientId,
        grant_type: "refresh_token",
        refresh_token: input.refreshToken,
      }),
      signal: AbortSignal.timeout(GITHUB_REFRESH_REQUEST_TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof GitHubOAuthError || isGitHubFetchAbortError(error)) throw error;
    throw new GitHubOAuthError("GitHub token refresh could not reach GitHub. Try again.");
  }
  const payload = (await response.json().catch(() => undefined)) as
    | (GitHubOAuthTokenResponse & { error?: string })
    | undefined;
  const error = payload?.error?.trim();
  if (error === "invalid_grant" || error === "expired_token" || error === "bad_refresh_token") {
    throw new GitHubOAuthError("GitHub authorization expired. Authorize GitHub again.", 401);
  }
  if (isRetriableGitHubHttpStatus(response.status)) {
    throw new GitHubOAuthError("GitHub token refresh is temporarily unavailable.", response.status);
  }
  if (!response.ok || error || !payload?.access_token) {
    throw new GitHubOAuthError(
      `GitHub token refresh failed: HTTP ${response.status}`,
      response.status,
    );
  }
  return payload;
}

function parseStoredCredentials(raw: string): GitHubCredentials {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new InvalidGitHubCredentialsError();
  }
  if (!value || typeof value !== "object") {
    throw new InvalidGitHubCredentialsError();
  }
  const record = value as Record<string, unknown>;
  if (
    typeof record.accessToken !== "string" ||
    !record.accessToken.trim() ||
    typeof record.login !== "string" ||
    !record.login.trim() ||
    typeof record.refreshToken !== "string" ||
    !record.refreshToken.trim() ||
    !isNonNegativeFiniteNumber(record.accessTokenExpiresAt) ||
    !isNonNegativeFiniteNumber(record.refreshTokenExpiresAt)
  ) {
    throw new InvalidGitHubCredentialsError();
  }
  return {
    accessToken: record.accessToken,
    refreshToken: record.refreshToken,
    accessTokenExpiresAt: record.accessTokenExpiresAt,
    refreshTokenExpiresAt: record.refreshTokenExpiresAt,
    login: record.login,
  };
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isNonNegativeFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
