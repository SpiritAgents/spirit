import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import type {
  SpiritDesktopActionContext,
  SpiritDesktopViewSession,
  SpiritExtensionContext,
} from "@spiritagent/extension-sdk";

import type { OAuthAuthorizationState } from "./ui.js";

export const OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT = "oauthCredentials";
export const OAUTH_MCP_MAX_REFRESH_WINDOW_MS = 10 * 60 * 1000;
export const OAUTH_MCP_MIN_REFRESH_WINDOW_MS = 1_000;
/** Abandoned browser sessions must not hold the loopback port forever. */
export const OAUTH_MCP_DEFAULT_AUTHORIZATION_TIMEOUT_MS = 10 * 60 * 1000;

const DEFAULT_REDIRECT_HOST = "127.0.0.1";
const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);
const DEFAULT_REDIRECT_PATH = "/callback";
const DEFAULT_TOKEN_REQUEST_TIMEOUT_MS = 30_000;
const INITIAL_RETRY_DELAY_MS = 60_000;
const MAX_RETRY_DELAY_MS = 15 * 60_000;
/** Node's `setTimeout` clamps delays above signed 32-bit max (`2^31 - 1`) to 1ms. */
const MAX_TIMEOUT_MS = 2_147_483_647;

export interface OAuthMcpConfig {
  displayName: string;
  clientId: string;
  authorizationUrl: string;
  tokenUrl: string;
  revocationUrl?: string;
  /** Some endpoints accept only a refresh_token form field and revoke the entire grant. */
  revocationFormat?: "rfc7009" | "refresh_token";
  /** Requires an optional MCP secret reference so omitting an expired token enables keyless access. */
  allowKeylessFallback?: boolean;
  maxRefreshLeadMs?: number;
  issuer: string;
  issPolicy: "required" | "optional";
  scope: string;
  resource?: string;
  redirectHost?: string;
  redirectPath?: string;
  credentialSlot?: string;
  tokenRequestTimeoutMs?: number;
  authorizationTimeoutMs?: number;
  extractAccountLabel?: (token: OAuthMcpTokenResponse) => string | undefined;
}

export class OAuthMcpError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "OAuthMcpError";
  }
}

export class InvalidOAuthMcpCredentialsError extends Error {
  constructor(displayName = "OAuth") {
    super(`Stored ${displayName} authorization is invalid. Disconnect and authorize again.`);
    this.name = "InvalidOAuthMcpCredentialsError";
  }
}

class KeylessRefreshError extends OAuthMcpError {
  constructor(
    error: unknown,
    readonly retryBy?: number,
  ) {
    super(
      error instanceof Error ? error.message : String(error),
      error instanceof OAuthMcpError ? error.status : undefined,
    );
  }
}

export interface OAuthMcpTokenResponse {
  access_token: string;
  refresh_token?: string;
  /** Returned by OIDC-capable servers on the authorization code grant; refresh responses omit it. */
  id_token?: string;
  expires_in?: number;
  token_type?: string;
  scope?: string;
}

export interface OAuthMcpAuthorizationRequest {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
}

export interface OAuthMcpAuthorizationCallback {
  redirectUri: string;
  /** Settles once: with the code, a denial, an issuer mismatch, or cancellation. The listener then closes. */
  code: Promise<string>;
}

export interface OAuthMcpCredentials {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
  refreshLeadMs?: number;
  accountLabel?: string;
}

type StoredOAuthMcpCredentials =
  | OAuthMcpCredentials
  | (Omit<OAuthMcpCredentials, "accessToken"> & { accessToken?: never });

export interface OAuthMcpExtensionDependencies {
  fetch?: typeof fetch;
  openExternal?: (url: string) => Promise<void>;
  startBackgroundRefresh?: boolean;
  now?: () => number;
  authorizationTimeoutMs?: number;
}

type OAuthMcpSecrets = Pick<SpiritExtensionContext["secrets"], "get" | "set" | "update" | "delete">;

export function createOAuthMcpAuthorizationRequest(): OAuthMcpAuthorizationRequest {
  const codeVerifier = randomBytes(32).toString("base64url");
  return {
    state: randomBytes(16).toString("base64url"),
    codeVerifier,
    codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"),
  };
}

export function buildOAuthMcpAuthorizationUrl(
  config: Pick<OAuthMcpConfig, "authorizationUrl" | "clientId" | "scope" | "resource">,
  input: {
    redirectUri: string;
    state: string;
    codeChallenge: string;
  },
): string {
  const url = new URL(config.authorizationUrl);
  url.search = new URLSearchParams({
    response_type: "code",
    client_id: config.clientId,
    redirect_uri: input.redirectUri,
    scope: config.scope,
    state: input.state,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
    ...(config.resource ? { resource: config.resource } : {}),
  }).toString();
  return url.href;
}

/**
 * Receives the authorization response on an ephemeral loopback port. Unrelated requests whose
 * state does not match are rejected with HTTP 400 without ending the wait. RFC 9207 `iss`
 * validation enforces exact issuer matching (and rejects duplicate `iss` parameters) per
 * `config.issPolicy`.
 */
export async function listenForOAuthMcpAuthorizationCode(
  config: Pick<
    OAuthMcpConfig,
    "displayName" | "issuer" | "issPolicy" | "redirectHost" | "redirectPath"
  >,
  input: {
    state: string;
    signal: AbortSignal;
  },
): Promise<OAuthMcpAuthorizationCallback> {
  input.signal.throwIfAborted();
  const redirectHost = config.redirectHost ?? DEFAULT_REDIRECT_HOST;
  if (!ALLOWED_LOOPBACK_HOSTS.has(redirectHost)) {
    throw new OAuthMcpError(
      `${config.displayName} authorization redirectHost must be a loopback address (127.0.0.1, ::1, or localhost).`,
    );
  }
  const redirectPath = config.redirectPath ?? DEFAULT_REDIRECT_PATH;
  if (
    !redirectPath.startsWith("/") ||
    redirectPath.startsWith("//") ||
    /[?#\s]/u.test(redirectPath)
  ) {
    throw new OAuthMcpError(
      `${config.displayName} authorization redirectPath must be an absolute path starting with a single "/".`,
    );
  }
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, redirectHost, () => {
      server.off("error", reject);
      resolve();
    });
  });
  const { port } = server.address() as AddressInfo;
  const formattedHost = redirectHost.includes(":") ? `[${redirectHost}]` : redirectHost;
  const redirectUri = `http://${formattedHost}:${port}${redirectPath}`;
  if (new URL(redirectUri).pathname !== redirectPath) {
    server.close();
    throw new OAuthMcpError(
      `${config.displayName} authorization redirectPath produced a mismatched redirect URI.`,
    );
  }

  const code = new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (result: { code: string } | { error: OAuthMcpError }) => {
      if (settled) return;
      settled = true;
      input.signal.removeEventListener("abort", abort);
      server.close();
      server.closeIdleConnections();
      if ("code" in result) resolve(result.code);
      else reject(result.error);
    };
    const abort = () =>
      finish({ error: new OAuthMcpError(`${config.displayName} authorization was cancelled.`) });
    input.signal.addEventListener("abort", abort, { once: true });
    if (input.signal.aborted) abort();

    server.on("request", (request, response) => {
      let url: URL;
      try {
        url = new URL(request.url ?? "/", redirectUri);
      } catch {
        respondPlainText(response, 400, "Bad request.");
        return;
      }
      if (settled || request.method !== "GET" || url.pathname !== redirectPath) {
        respondPlainText(response, 404, "Not found.");
        return;
      }
      const states = url.searchParams.getAll("state");
      if (states.length !== 1 || !safeEqualUtf8(states[0] ?? "", input.state)) {
        respondPlainText(
          response,
          400,
          `This response does not match the pending ${config.displayName} authorization.`,
        );
        return;
      }
      const issuers = url.searchParams.getAll("iss");
      const issuerValid =
        config.issPolicy === "required"
          ? issuers.length === 1 && issuers[0] === config.issuer
          : issuers.length === 0 || (issuers.length === 1 && issuers[0] === config.issuer);
      if (!issuerValid) {
        respondPlainText(
          response,
          400,
          `${config.displayName} authorization returned an unexpected issuer. You can close this tab.`,
        );
        finish({
          error: new OAuthMcpError(
            `${config.displayName} authorization returned an unexpected issuer.`,
          ),
        });
        return;
      }
      const error = url.searchParams.get("error");
      const authorizationCode = url.searchParams.get("code");
      if (error || !authorizationCode) {
        respondPlainText(
          response,
          400,
          `${config.displayName} authorization was not completed. You can close this tab.`,
        );
        const detail = url.searchParams.get("error_description") || error || "no code was returned";
        finish({
          error: new OAuthMcpError(
            error === "access_denied"
              ? `${config.displayName} authorization was denied.`
              : `${config.displayName} authorization failed: ${detail}`,
          ),
        });
        return;
      }
      respondPlainText(
        response,
        200,
        `${config.displayName} is connected. You can close this tab.`,
      );
      finish({ code: authorizationCode });
    });
  });

  return { redirectUri, code };
}

function safeEqualUtf8(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  return leftBuf.length === rightBuf.length && timingSafeEqual(leftBuf, rightBuf);
}

function respondPlainText(response: ServerResponse, status: number, message: string): void {
  // Plain text so nothing from the query string can be rendered as markup on this origin.
  response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "close",
  });
  response.end(`${message}\n`);
}

export function isRetriableOAuthMcpHttpStatus(status: number): boolean {
  return [408, 429, 500, 502, 503, 504].includes(status);
}

export function exchangeOAuthMcpAuthorizationCode(
  config: Pick<
    OAuthMcpConfig,
    "displayName" | "clientId" | "tokenUrl" | "resource" | "tokenRequestTimeoutMs"
  >,
  input: {
    fetch: typeof fetch;
    code: string;
    redirectUri: string;
    codeVerifier: string;
    signal?: AbortSignal;
  },
): Promise<OAuthMcpTokenResponse> {
  return requestOAuthMcpToken(
    config,
    input.fetch,
    {
      grant_type: "authorization_code",
      code: input.code,
      redirect_uri: input.redirectUri,
      code_verifier: input.codeVerifier,
    },
    input.signal,
  );
}

export function refreshOAuthMcpAccessToken(
  config: Pick<
    OAuthMcpConfig,
    "displayName" | "clientId" | "tokenUrl" | "resource" | "tokenRequestTimeoutMs"
  >,
  input: {
    fetch: typeof fetch;
    refreshToken: string;
    signal?: AbortSignal;
  },
): Promise<OAuthMcpTokenResponse> {
  return requestOAuthMcpToken(
    config,
    input.fetch,
    {
      grant_type: "refresh_token",
      refresh_token: input.refreshToken,
    },
    input.signal,
  );
}

/** Revokes a token after local removal. RFC 7009 is the default wire format. */
export async function revokeOAuthMcpToken(
  config: Pick<
    OAuthMcpConfig,
    "displayName" | "clientId" | "revocationUrl" | "revocationFormat" | "tokenRequestTimeoutMs"
  >,
  input: {
    fetch: typeof fetch;
    token: string;
    hint: "access_token" | "refresh_token";
  },
): Promise<void> {
  const refreshOnly = config.revocationFormat === "refresh_token";
  if (!config.revocationUrl || (refreshOnly && input.hint !== "refresh_token")) {
    return;
  }
  const response = await input.fetch(config.revocationUrl, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(
      refreshOnly
        ? { refresh_token: input.token }
        : {
            client_id: config.clientId,
            token: input.token,
            token_type_hint: input.hint,
          },
    ),
    signal: AbortSignal.timeout(config.tokenRequestTimeoutMs ?? DEFAULT_TOKEN_REQUEST_TIMEOUT_MS),
  });
  await response.body?.cancel();
  if (!response.ok) {
    throw new OAuthMcpError(
      `${config.displayName} token revocation failed: HTTP ${response.status}`,
      response.status,
    );
  }
}

async function requestOAuthMcpToken(
  config: Pick<
    OAuthMcpConfig,
    "displayName" | "clientId" | "tokenUrl" | "resource" | "tokenRequestTimeoutMs"
  >,
  fetchImpl: typeof fetch,
  values: Record<string, string>,
  signal?: AbortSignal,
): Promise<OAuthMcpTokenResponse> {
  const timeout = AbortSignal.timeout(
    config.tokenRequestTimeoutMs ?? DEFAULT_TOKEN_REQUEST_TIMEOUT_MS,
  );
  let response: Response;
  try {
    response = await fetchImpl(config.tokenUrl, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({
        client_id: config.clientId,
        ...(config.resource ? { resource: config.resource } : {}),
        ...values,
      }),
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch {
    if (signal?.aborted) {
      throw new OAuthMcpError(`${config.displayName} authorization was cancelled.`);
    }
    throw new OAuthMcpError(
      `Could not reach ${config.displayName}. Check the network connection and try again.`,
    );
  }
  const payload = (await response.json().catch(() => undefined)) as
    | (Partial<OAuthMcpTokenResponse> & { error?: string; error_description?: string })
    | undefined;
  if (response.status === 401 || (response.status === 400 && payload?.error === "invalid_grant")) {
    throw new OAuthMcpError(
      `${config.displayName} authorization expired. Authorize ${config.displayName} again.`,
      401,
    );
  }
  if (isRetriableOAuthMcpHttpStatus(response.status)) {
    throw new OAuthMcpError(
      `${config.displayName} is temporarily unavailable. Try again.`,
      response.status,
    );
  }
  if (!response.ok || payload?.error || typeof payload?.access_token !== "string") {
    const detail = payload?.error_description || payload?.error || `HTTP ${response.status}`;
    throw new OAuthMcpError(
      `${config.displayName} token request failed: ${detail}`,
      response.status,
    );
  }
  return payload as OAuthMcpTokenResponse;
}

/**
 * Reads `preferred_username` from an ID token received directly from the token endpoint over TLS
 * (OpenID Connect Core 3.1.3.7). It only labels the connection, so the signature is not verified;
 * the issuer and audience must still match the expected issuer and client ID.
 */
export function readUsernameFromIdToken(
  idToken: string | undefined,
  options: { issuer: string; clientId: string },
): string | undefined {
  const payload = idToken?.split(".")[1];
  if (!payload) return undefined;
  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
  if (!claims || typeof claims !== "object" || Array.isArray(claims)) return undefined;
  const { iss, aud, preferred_username } = claims as Record<string, unknown>;
  const audiences = Array.isArray(aud) ? aud : [aud];
  if (iss !== options.issuer || !audiences.includes(options.clientId)) return undefined;
  return typeof preferred_username === "string" && preferred_username.trim()
    ? preferred_username.trim()
    : undefined;
}

/**
 * Computes a bounded refresh lead window from a token's `expires_in` seconds so short-lived
 * access tokens never trigger an immediate refresh loop while long-lived tokens refresh up to
 * ten minutes ahead of expiry.
 */
export function computeOAuthMcpRefreshLeadMs(
  expiresInSeconds: number,
  maxRefreshLeadMs = OAUTH_MCP_MAX_REFRESH_WINDOW_MS,
): number {
  if (!Number.isFinite(maxRefreshLeadMs) || maxRefreshLeadMs < OAUTH_MCP_MIN_REFRESH_WINDOW_MS) {
    throw new OAuthMcpError("maxRefreshLeadMs must be at least one second.");
  }
  const lifetimeMs = expiresInSeconds * 1000;
  const proportional = Math.floor(lifetimeMs / 5);
  const bounded = Math.min(OAUTH_MCP_MAX_REFRESH_WINDOW_MS, maxRefreshLeadMs, proportional);
  return Math.min(Math.floor(lifetimeMs / 2), Math.max(OAUTH_MCP_MIN_REFRESH_WINDOW_MS, bounded));
}

export function oauthMcpCredentialRefreshLeadMs(
  credentials: Pick<OAuthMcpCredentials, "refreshLeadMs">,
): number {
  return credentials.refreshLeadMs ?? OAUTH_MCP_MAX_REFRESH_WINDOW_MS;
}

export function oauthMcpCredentialsFromTokenResponse(
  config: Pick<OAuthMcpConfig, "displayName" | "extractAccountLabel" | "maxRefreshLeadMs">,
  response: OAuthMcpTokenResponse,
  now: number,
  fallback?: { refreshToken?: string; accountLabel?: string },
): OAuthMcpCredentials {
  const refreshToken = response.refresh_token?.trim()
    ? response.refresh_token
    : fallback?.refreshToken;
  if (
    !response.access_token.trim() ||
    !refreshToken?.trim() ||
    typeof response.expires_in !== "number" ||
    !Number.isFinite(response.expires_in) ||
    response.expires_in <= 0
  ) {
    throw new OAuthMcpError(
      `${config.displayName} did not return refreshable credentials. Authorize ${config.displayName} again.`,
    );
  }
  const extractedLabel = config.extractAccountLabel?.(response)?.trim();
  const accountLabel = extractedLabel || fallback?.accountLabel?.trim() || undefined;
  return {
    accessToken: response.access_token,
    refreshToken,
    accessTokenExpiresAt: now + response.expires_in * 1000,
    refreshLeadMs: computeOAuthMcpRefreshLeadMs(response.expires_in, config.maxRefreshLeadMs),
    ...(accountLabel ? { accountLabel } : {}),
  };
}

export function oauthMcpAccessTokenNeedsRefresh(
  credentials: Pick<OAuthMcpCredentials, "accessTokenExpiresAt" | "refreshLeadMs">,
  now: number,
): boolean {
  return now >= credentials.accessTokenExpiresAt - oauthMcpCredentialRefreshLeadMs(credentials);
}

export function createOAuthMcpCredentialManager(
  config: Pick<
    OAuthMcpConfig,
    | "displayName"
    | "clientId"
    | "tokenUrl"
    | "resource"
    | "credentialSlot"
    | "tokenRequestTimeoutMs"
    | "extractAccountLabel"
    | "allowKeylessFallback"
    | "maxRefreshLeadMs"
  >,
  options: {
    secrets: OAuthMcpSecrets;
    fetch: typeof fetch;
    now?: () => number;
  },
) {
  const slot = config.credentialSlot ?? OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT;
  const now = () => options.now?.() ?? Date.now();
  let cached: OAuthMcpCredentials | undefined;
  let mutationGeneration = 0;

  async function read(
    readOptions: { allowValidTokenOnRefreshFailure?: boolean; bypassCache?: boolean } = {},
  ): Promise<OAuthMcpCredentials | undefined> {
    if (
      !readOptions.bypassCache &&
      cached !== undefined &&
      !oauthMcpAccessTokenNeedsRefresh(cached, now())
    ) {
      return { ...cached };
    }
    const readGeneration = mutationGeneration;
    const raw = await options.secrets.get(slot);
    if (raw === undefined) {
      if (mutationGeneration === readGeneration) {
        cached = undefined;
      }
      return undefined;
    }
    const stored = parseStoredCredentials(raw, config.allowKeylessFallback);
    if (!stored) {
      if (mutationGeneration === readGeneration) {
        cached = undefined;
      }
      throw new InvalidOAuthMcpCredentialsError(config.displayName);
    }
    if (stored.accessToken !== undefined && !oauthMcpAccessTokenNeedsRefresh(stored, now())) {
      if (mutationGeneration === readGeneration) {
        cached = stored;
      }
      return { ...stored };
    }
    try {
      return await refresh(stored.accessToken);
    } catch (error) {
      if (
        error instanceof InvalidOAuthMcpCredentialsError ||
        (error instanceof OAuthMcpError && error.status === 401)
      ) {
        cached = undefined;
        throw error;
      }
      if (
        readOptions.allowValidTokenOnRefreshFailure !== false &&
        stored.accessToken !== undefined &&
        stored.accessTokenExpiresAt > now()
      ) {
        if (mutationGeneration === readGeneration) {
          cached = undefined;
        }
        return { ...stored };
      }
      throw error;
    }
  }

  /**
   * Runs token refresh inside the atomic Secret update so concurrent extension-host processes
   * never spend the same refresh token. A peer that already refreshed leaves a different access
   * token, which is kept. If the server omits `refresh_token` in a refresh response, the existing
   * stored refresh token is retained.
   */
  async function refresh(
    expectedAccessToken: string | undefined,
  ): Promise<OAuthMcpCredentials | undefined> {
    const startGeneration = mutationGeneration;
    let committedError: OAuthMcpError | undefined;
    const raw = await options.secrets.update(slot, async (current) => {
      if (current === undefined) return undefined;
      const stored = parseStoredCredentials(current, config.allowKeylessFallback);
      if (!stored) throw new InvalidOAuthMcpCredentialsError(config.displayName);
      if (stored.accessToken !== undefined) {
        if (stored.accessToken !== expectedAccessToken) return current;
        if (!oauthMcpAccessTokenNeedsRefresh(stored, now())) return current;
      }
      try {
        const response = await refreshOAuthMcpAccessToken(config, {
          fetch: options.fetch,
          refreshToken: stored.refreshToken,
        });
        return JSON.stringify(
          oauthMcpCredentialsFromTokenResponse(config, response, now(), {
            refreshToken: stored.refreshToken,
            ...(stored.accountLabel ? { accountLabel: stored.accountLabel } : {}),
          }),
        );
      } catch (error) {
        if (error instanceof OAuthMcpError && error.status === 401) {
          committedError = error;
          return undefined;
        }
        if (config.allowKeylessFallback) {
          if (stored.accessToken === undefined) throw new KeylessRefreshError(error);
          if (stored.accessTokenExpiresAt > now()) {
            throw new KeylessRefreshError(error, stored.accessTokenExpiresAt);
          }
          // Commit the omission under the refresh lock before reporting the failure to the scheduler.
          committedError = new KeylessRefreshError(error);
          return JSON.stringify({ ...stored, accessToken: undefined });
        }
        throw error;
      }
    });
    if (committedError) {
      mutationGeneration += 1;
      cached = undefined;
      throw committedError;
    }
    if (raw === undefined) {
      if (mutationGeneration === startGeneration) {
        cached = undefined;
      }
      return undefined;
    }
    const credentials = parseStoredCredentials(raw);
    if (credentials?.accessToken === undefined) {
      mutationGeneration += 1;
      cached = undefined;
      throw new InvalidOAuthMcpCredentialsError(config.displayName);
    }
    if (mutationGeneration === startGeneration) {
      cached = credentials;
    }
    return { ...credentials };
  }

  return {
    read,
    invalidate() {
      mutationGeneration += 1;
      cached = undefined;
    },
    async store(response: OAuthMcpTokenResponse): Promise<OAuthMcpCredentials> {
      const credentials = oauthMcpCredentialsFromTokenResponse(config, response, now());
      const storeGeneration = ++mutationGeneration;
      cached = undefined;
      try {
        await options.secrets.set(slot, JSON.stringify(credentials));
      } catch (error) {
        mutationGeneration += 1;
        cached = undefined;
        throw error;
      }
      if (mutationGeneration === storeGeneration) {
        // Bump after the write settles so any concurrent read() started before secrets.set
        // completed cannot overwrite `cached` with the pre-write token.
        mutationGeneration += 1;
        cached = credentials;
      }
      return { ...credentials };
    },
    /**
     * Removes the credential under the same Secret lock as refresh, so an in-flight refresh commits
     * first and the returned credentials are the ones still valid at the server, ready for revocation.
     */
    async clear(): Promise<StoredOAuthMcpCredentials | undefined> {
      mutationGeneration += 1;
      cached = undefined;
      let removed: StoredOAuthMcpCredentials | undefined;
      try {
        await options.secrets.update(slot, (current) => {
          mutationGeneration += 1;
          cached = undefined;
          removed =
            current === undefined
              ? undefined
              : parseStoredCredentials(current, config.allowKeylessFallback);
          return undefined;
        });
      } finally {
        // Bump after storage deletion completes so any lock-free read() that observed the
        // pre-delete secret cannot resurrect it into `cached`.
        mutationGeneration += 1;
        cached = undefined;
      }
      return removed;
    },
  };
}

function parseStoredCredentials(
  raw: string,
  allowKeylessFallback = false,
): StoredOAuthMcpCredentials | undefined {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    (record.accessToken !== undefined &&
      (typeof record.accessToken !== "string" || !record.accessToken.trim())) ||
    typeof record.refreshToken !== "string" ||
    !record.refreshToken.trim() ||
    typeof record.accessTokenExpiresAt !== "number" ||
    !Number.isFinite(record.accessTokenExpiresAt) ||
    record.accessTokenExpiresAt < 0 ||
    (record.refreshLeadMs !== undefined &&
      (typeof record.refreshLeadMs !== "number" ||
        !Number.isFinite(record.refreshLeadMs) ||
        record.refreshLeadMs < 0)) ||
    (record.accountLabel !== undefined &&
      (typeof record.accountLabel !== "string" || !record.accountLabel.trim()))
  ) {
    return undefined;
  }
  const credentials = {
    refreshToken: record.refreshToken,
    accessTokenExpiresAt: record.accessTokenExpiresAt,
    ...(typeof record.refreshLeadMs === "number" ? { refreshLeadMs: record.refreshLeadMs } : {}),
    ...(typeof record.accountLabel === "string" ? { accountLabel: record.accountLabel } : {}),
  };
  if (record.accessToken === undefined) return allowKeylessFallback ? credentials : undefined;
  return { ...credentials, accessToken: record.accessToken };
}

/**
 * Keeps the MCP access token fresh. The MCP contribution reads the token from the Secret slot, so
 * a refresh only has to commit the refreshed credential; the host propagates the new header.
 */
export function createOAuthMcpRefreshScheduler(
  config: Pick<OAuthMcpConfig, "displayName">,
  options: {
    signal: AbortSignal;
    read: () => Promise<OAuthMcpCredentials | undefined>;
    now?: () => number;
    log?: (message: string) => void;
  },
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let retryDelay = INITIAL_RETRY_DELAY_MS;
  const now = () => options.now?.() ?? Date.now();

  function clear() {
    generation += 1;
    if (timer) clearTimeout(timer);
    timer = undefined;
  }

  options.signal.addEventListener("abort", clear, { once: true });

  function arm(delay: number, run: () => void | Promise<void>) {
    const currentGeneration = generation;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (options.signal.aborted || currentGeneration !== generation) return;
        void run();
      },
      Math.min(MAX_TIMEOUT_MS, Math.max(0, delay)),
    );
    timer.unref();
  }

  async function read() {
    const readGeneration = generation;
    try {
      const credentials = await options.read();
      if (readGeneration !== generation || options.signal.aborted) return;
      retryDelay = INITIAL_RETRY_DELAY_MS;
      if (!credentials) {
        // Stay idle while disconnected instead of polling the OS keyring every 60s.
        // Re-authorizing calls `refreshScheduler.start()` to resume background refresh.
        return;
      }
      arm(
        credentials.accessTokenExpiresAt - oauthMcpCredentialRefreshLeadMs(credentials) - now(),
        read,
      );
    } catch (error) {
      if (
        readGeneration !== generation ||
        options.signal.aborted ||
        error instanceof InvalidOAuthMcpCredentialsError ||
        (error instanceof OAuthMcpError && error.status === 401)
      ) {
        return;
      }
      options.log?.(
        `${config.displayName} access token refresh failed; retrying in the background.`,
      );
      // Do not let exponential backoff leave an expired Bearer token in an optional MCP header.
      const delay =
        error instanceof KeylessRefreshError && error.retryBy !== undefined
          ? Math.min(retryDelay, error.retryBy - now())
          : retryDelay;
      arm(delay, read);
      retryDelay = Math.min(retryDelay * 2, MAX_RETRY_DELAY_MS);
    }
  }

  return {
    start() {
      clear();
      if (!options.signal.aborted) arm(0, read);
    },
    clear,
    dispose() {
      options.signal.removeEventListener("abort", clear);
      clear();
    },
  };
}

export function createOAuthMcpExtension(
  config: OAuthMcpConfig,
  context: SpiritExtensionContext,
  dependencies: OAuthMcpExtensionDependencies = {},
) {
  let authorization: Promise<unknown> | undefined;
  let pendingView: SpiritDesktopViewSession | undefined;
  let pendingController: AbortController | undefined;
  const transport = dependencies.fetch ?? globalThis.fetch;
  // Disabling or removing the extension cancels every request it started.
  const fetchForLifetime: typeof fetch = (input, init) =>
    transport(input, {
      ...init,
      signal: init?.signal ? AbortSignal.any([context.signal, init.signal]) : context.signal,
    });
  const credentialManager = createOAuthMcpCredentialManager(config, {
    secrets: context.secrets,
    fetch: fetchForLifetime,
    ...(dependencies.now ? { now: dependencies.now } : {}),
  });
  const refreshScheduler = createOAuthMcpRefreshScheduler(config, {
    signal: context.signal,
    read: () => credentialManager.read({ allowValidTokenOnRefreshFailure: false }),
    log: context.log,
    ...(dependencies.now ? { now: dependencies.now } : {}),
  });
  if (dependencies.startBackgroundRefresh) refreshScheduler.start();

  async function disconnect() {
    refreshScheduler.clear();
    const removed = await credentialManager.clear();
    if (removed && config.revocationUrl) await revoke(removed);
  }

  async function revoke(credentials: StoredOAuthMcpCredentials) {
    // Local removal is the authoritative disconnect; failed revocations are logged without
    // restoring the credential.
    for (const [token, hint] of [
      [credentials.refreshToken, "refresh_token"],
      [credentials.accessToken, "access_token"],
    ] as const) {
      if (token === undefined) continue;
      try {
        await revokeOAuthMcpToken(config, { fetch: fetchForLifetime, token, hint });
      } catch {
        context.log(
          `${config.displayName} ${hint} revocation failed; the local credential was removed.`,
        );
      }
    }
  }

  async function authorize(action: SpiritDesktopActionContext): Promise<unknown> {
    action.signal.throwIfAborted();
    let credentials: OAuthMcpCredentials | undefined;
    let credentialError: Error | undefined;
    try {
      credentials = await credentialManager.read({ bypassCache: true });
    } catch (error) {
      context.signal.throwIfAborted();
      if (
        error instanceof InvalidOAuthMcpCredentialsError ||
        error instanceof KeylessRefreshError
      ) {
        credentialError = error;
      } else if (!(error instanceof OAuthMcpError && error.status === 401)) {
        throw error;
      }
    }
    action.signal.throwIfAborted();
    const controller = new AbortController();
    const timeout = AbortSignal.timeout(
      dependencies.authorizationTimeoutMs ??
        config.authorizationTimeoutMs ??
        OAUTH_MCP_DEFAULT_AUTHORIZATION_TIMEOUT_MS,
    );
    const signal = AbortSignal.any([context.signal, action.signal, controller.signal, timeout]);
    pendingController = controller;
    const initialState: OAuthAuthorizationState = credentialError
      ? { phase: "error", message: credentialError.message, canDisconnect: true }
      : credentials
        ? {
            phase: "connected",
            ...(credentials.accountLabel ? { accountLabel: credentials.accountLabel } : {}),
          }
        : { phase: "loading" };
    const view = await action.host.ui.open("authorize", initialState);
    pendingView = view;
    void view.result.then(
      () => controller.abort(),
      () => controller.abort(),
    );
    const listenerController = new AbortController();
    try {
      if (signal.aborted) {
        view.close({ dismissed: true });
        return { connected: false };
      }
      if (credentials || credentialError) {
        const result = (await view.result) as { disconnect?: boolean } | undefined;
        if (result?.disconnect) await disconnect();
        return { connected: Boolean(credentials) && !result?.disconnect };
      }
      try {
        const request = createOAuthMcpAuthorizationRequest();
        const callback = await listenForOAuthMcpAuthorizationCode(config, {
          state: request.state,
          signal: AbortSignal.any([signal, listenerController.signal]),
        });
        // Prevent unhandled rejection if a synchronous or openExternal failure happens before awaiting callback.code.
        void callback.code.catch(() => undefined);
        const authorizationUrl = buildOAuthMcpAuthorizationUrl(config, {
          redirectUri: callback.redirectUri,
          state: request.state,
          codeChallenge: request.codeChallenge,
        });
        view.update({ phase: "waiting", authorizationUrl } satisfies OAuthAuthorizationState);
        await (dependencies.openExternal ?? action.host.openExternal)(authorizationUrl);
        const code = await callback.code;
        const token = await exchangeOAuthMcpAuthorizationCode(config, {
          fetch: transport,
          code,
          redirectUri: callback.redirectUri,
          codeVerifier: request.codeVerifier,
          signal,
        });
        signal.throwIfAborted();
        await credentialManager.store(token);
        if (dependencies.startBackgroundRefresh) refreshScheduler.start();
        view.close({ connected: true });
        return { connected: true };
      } catch (error) {
        listenerController.abort();
        if (signal.aborted && !timeout.aborted) {
          view.close({ dismissed: true });
          return { connected: false };
        }
        view.update({
          phase: "error",
          message: timeout.aborted
            ? `${config.displayName} authorization timed out. Try again.`
            : error instanceof Error
              ? error.message
              : String(error),
        } satisfies OAuthAuthorizationState);
        await view.result;
        return { connected: false };
      }
    } finally {
      listenerController.abort();
      controller.abort();
      if (pendingView === view) pendingView = undefined;
      if (pendingController === controller) pendingController = undefined;
    }
  }

  return {
    actions: {
      authorize(action: SpiritDesktopActionContext) {
        authorization ??= authorize(action).finally(() => {
          authorization = undefined;
        });
        return authorization;
      },
    },
    dispose() {
      refreshScheduler.dispose();
      pendingController?.abort();
      pendingView?.close({ dismissed: true });
    },
  };
}
