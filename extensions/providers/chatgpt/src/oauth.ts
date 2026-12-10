import {
  constants as cryptoConstants,
  createHash,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  verify as verifySignature,
} from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";

import {
  ProviderContractError,
  type AuthorizationStep,
  type ProviderAuthorizationContext,
  type ProviderCredentialsAccessor,
} from "@spiritagent/provider";

export const CHATGPT_OAUTH_ISSUER = "https://auth.openai.com";
export const CHATGPT_OAUTH_AUTHORIZATION_URL = "https://auth.openai.com/api/accounts/authorize";
export const CHATGPT_OAUTH_TOKEN_URL = "https://auth.openai.com/api/accounts/oauth/token";
export const CHATGPT_OAUTH_JWKS_URL = "https://auth.openai.com/.well-known/jwks.json";
export const CHATGPT_OAUTH_RESOURCE = "https://api.openai.com/v1";

/** Entrypoint sentinel for first-time dynamic client registration; never saved as an issued client_id. */
export const CHATGPT_OAUTH_DYNAMIC_CLIENT_ID = "dynamic_agent_client";
export const CHATGPT_OAUTH_AGENT_NAME_HINT = "Spirit";
export const CHATGPT_OAUTH_REDIRECT_HOST = "127.0.0.1";
export const CHATGPT_OAUTH_REDIRECT_PATH = "/auth/callback";

export const CHATGPT_PLAN_USAGE_SCOPE = "chatgpt.tokens.use.direct";
export const CHATGPT_OAUTH_SCOPES = [
  "openid",
  "profile",
  "email",
  "offline_access",
  CHATGPT_PLAN_USAGE_SCOPE,
  "resource.invoke",
] as const;

export const CHATGPT_OAUTH_ACCESS_TOKEN_REFRESH_WINDOW_MS = 5 * 60 * 1000;
export const CHATGPT_OAUTH_REFRESH_TOKEN_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;
export const CHATGPT_OAUTH_AUTHORIZATION_TIMEOUT_MS = 10 * 60 * 1000;

const TOKEN_REQUEST_TIMEOUT_MS = 30_000;
const JWKS_CACHE_TTL_MS = 10 * 60 * 1000;
const JWT_CLOCK_SKEW_SECONDS = 60;
const HOST_ID_FILENAME = "chatgpt-host-id";

/** Error codes where the stored OAuth refresh token or client registration is terminally unusable. */
export const CHATGPT_TERMINAL_REFRESH_ERROR_CODES: ReadonlySet<string> = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
  "invalid_client",
]);

export interface ChatGptOAuthEndpoints {
  issuer: string;
  authorizationUrl: string;
  tokenUrl: string;
  jwksUrl: string;
  resource: string;
}

export const DEFAULT_CHATGPT_OAUTH_ENDPOINTS: ChatGptOAuthEndpoints = {
  issuer: CHATGPT_OAUTH_ISSUER,
  authorizationUrl: CHATGPT_OAUTH_AUTHORIZATION_URL,
  tokenUrl: CHATGPT_OAUTH_TOKEN_URL,
  jwksUrl: CHATGPT_OAUTH_JWKS_URL,
  resource: CHATGPT_OAUTH_RESOURCE,
};

let endpointsOverrideForTests: ChatGptOAuthEndpoints | undefined;

/** @internal Test hook to route ChatGPT OAuth against a local loopback mock server. */
export function setChatGptOAuthEndpointsForTests(
  endpoints: ChatGptOAuthEndpoints | undefined,
): void {
  endpointsOverrideForTests = endpoints;
  jwksCache.clear();
}

export function resolveChatGptOAuthEndpoints(
  override?: Partial<ChatGptOAuthEndpoints>,
): ChatGptOAuthEndpoints {
  const base = endpointsOverrideForTests ?? DEFAULT_CHATGPT_OAUTH_ENDPOINTS;
  return {
    issuer: override?.issuer ?? base.issuer,
    authorizationUrl: override?.authorizationUrl ?? base.authorizationUrl,
    tokenUrl: override?.tokenUrl ?? base.tokenUrl,
    jwksUrl: override?.jwksUrl ?? base.jwksUrl,
    resource: override?.resource ?? base.resource,
  };
}

export class ChatGptOAuthError extends Error {
  readonly code?: string;
  readonly status?: number;

  constructor(
    message: string,
    options?: {
      code?: string;
      status?: number;
      cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "ChatGptOAuthError";
    if (options?.code !== undefined) this.code = options.code;
    if (options?.status !== undefined) this.status = options.status;
  }
}

export interface ChatGptOAuthTokenResponse {
  access_token: string;
  refresh_token?: string;
  id_token?: string;
  token_type?: string;
  expires_in?: number;
  scope?: string;
  earliest_refresh_at?: string | number;
}

export interface ChatGptOAuthCredentials {
  clientId: string;
  extAgentHostId: string;
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: number;
  refreshTokenExpiresAt: number;
  earliestRefreshAt?: number;
  idToken?: string;
  subject: string;
  email?: string;
  workspaceId?: string;
  scopes: string[];
  savedAt: number;
}

export interface ChatGptAuthorizationRequest {
  state: string;
  nonce: string;
  codeVerifier: string;
  codeChallenge: string;
}

export interface ChatGptAuthorizationCallbackResult {
  code: string;
  clientId: string;
  scope?: string;
}

export interface VerifiedChatGptIdTokenClaims {
  subject: string;
  email?: string;
  emailVerified?: boolean;
  name?: string;
  workspaceId?: string;
}

async function writeFileAtomicPrivate(filePath: string, content: string): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.${randomBytes(8).toString("hex")}.tmp`;
  await writeFile(tempPath, content, { encoding: "utf8", mode: 0o600 });
  await rename(tempPath, filePath);
}

/**
 * Generates an RFC 9278 JWK thumbprint URI (`urn:ietf:params:oauth:jwk-thumbprint:sha-256:...`)
 * derived from a fresh P-256 public key for `ext_agent_host_id`.
 */
export function generateChatGptExtAgentHostId(): string {
  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" }) as {
    crv: string;
    kty: string;
    x: string;
    y: string;
  };
  const canonical = JSON.stringify({
    crv: jwk.crv,
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y,
  });
  const thumbprint = createHash("sha256").update(canonical).digest("base64url");
  return `urn:ietf:params:oauth:jwk-thumbprint:sha-256:${thumbprint}`;
}

/** Reads or creates the persisted opaque `ext_agent_host_id` inside `dataDir`. */
export async function getOrCreateChatGptExtAgentHostId(dataDir: string): Promise<string> {
  const filePath = join(dataDir, HOST_ID_FILENAME);
  if (existsSync(filePath)) {
    try {
      const existing = readFileSync(filePath, "utf8").trim();
      if (existing.length > 0) {
        return existing;
      }
    } catch {
      // Regenerate if unreadable.
    }
  }
  const hostId = generateChatGptExtAgentHostId();
  await writeFileAtomicPrivate(filePath, `${hostId}\n`);
  return hostId;
}

export function createChatGptAuthorizationRequest(): ChatGptAuthorizationRequest {
  const codeVerifier = randomBytes(32).toString("base64url");
  return {
    state: randomBytes(16).toString("base64url"),
    nonce: randomBytes(16).toString("base64url"),
    codeVerifier,
    codeChallenge: createHash("sha256").update(codeVerifier).digest("base64url"),
  };
}

export function buildChatGptAuthorizationUrl(input: {
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
  extAgentHostId: string;
  clientId?: string;
  idTokenHint?: string;
  loginHint?: string;
  promptConsent?: boolean;
  endpoints?: Partial<ChatGptOAuthEndpoints>;
}): string {
  const endpoints = resolveChatGptOAuthEndpoints(input.endpoints);
  const url = new URL(endpoints.authorizationUrl);
  const params = new URLSearchParams({
    response_type: "code",
    client_id: input.clientId?.trim() || CHATGPT_OAUTH_DYNAMIC_CLIENT_ID,
    redirect_uri: input.redirectUri,
    scope: CHATGPT_OAUTH_SCOPES.join(" "),
    state: input.state,
    nonce: input.nonce,
    code_challenge: input.codeChallenge,
    code_challenge_method: "S256",
    resource: endpoints.resource,
    ext_agent_host_id: input.extAgentHostId,
    agent_name_hint: CHATGPT_OAUTH_AGENT_NAME_HINT,
  });
  if (input.idTokenHint?.trim()) {
    params.set("id_token_hint", input.idTokenHint.trim());
  }
  if (input.loginHint?.trim()) {
    params.set("login_hint", input.loginHint.trim());
  }
  if (input.promptConsent) {
    params.set("prompt", "consent");
  }
  url.search = params.toString();
  return url.href;
}

export function parseScopeList(scope: string | undefined): string[] {
  if (!scope) {
    return [];
  }
  return [
    ...new Set(
      scope
        .split(/\s+/u)
        .map((item) => item.trim())
        .filter((item) => item.length > 0),
    ),
  ];
}

export function hasChatGptPlanUsageScope(scopes: readonly string[] | string | undefined): boolean {
  const list = typeof scopes === "string" ? parseScopeList(scopes) : (scopes ?? []);
  return list.includes(CHATGPT_PLAN_USAGE_SCOPE);
}

function respondPlainText(response: ServerResponse, status: number, message: string): void {
  response.writeHead(status, {
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "close",
  });
  response.end(`${message}\n`);
}

export async function listenForChatGptAuthorizationCallback(input: {
  state: string;
  expectedClientId?: string;
  signal: AbortSignal;
}): Promise<{
  redirectUri: string;
  result: Promise<ChatGptAuthorizationCallbackResult>;
  close: () => void;
}> {
  input.signal.throwIfAborted();
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, CHATGPT_OAUTH_REDIRECT_HOST, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const { port } = server.address() as AddressInfo;
  const redirectUri = `http://${CHATGPT_OAUTH_REDIRECT_HOST}:${port}${CHATGPT_OAUTH_REDIRECT_PATH}`;

  let settled = false;
  let forceClose = () => {
    server.close();
    server.closeIdleConnections();
  };

  const result = new Promise<ChatGptAuthorizationCallbackResult>((resolve, reject) => {
    const finish = (
      outcome:
        | { ok: true; value: ChatGptAuthorizationCallbackResult }
        | { ok: false; error: ChatGptOAuthError },
    ) => {
      if (settled) return;
      settled = true;
      input.signal.removeEventListener("abort", abort);
      server.close();
      server.closeIdleConnections();
      if (outcome.ok) resolve(outcome.value);
      else reject(outcome.error);
    };

    const abort = () => {
      const reason = input.signal.reason;
      const isTimeout = reason instanceof Error && reason.name === "TimeoutError";
      finish({
        ok: false,
        error: new ChatGptOAuthError(
          isTimeout
            ? "ChatGPT authorization timed out. Try again."
            : "ChatGPT authorization was cancelled.",
          {
            code: isTimeout ? "timeout" : "cancelled",
          },
        ),
      });
    };
    forceClose = abort;
    input.signal.addEventListener("abort", abort, { once: true });
    if (input.signal.aborted) {
      abort();
      return;
    }

    server.on("request", (request, response) => {
      const url = new URL(request.url ?? "/", redirectUri);
      if (settled || request.method !== "GET" || url.pathname !== CHATGPT_OAUTH_REDIRECT_PATH) {
        respondPlainText(response, 404, "Not found.");
        return;
      }
      if (url.searchParams.get("state") !== input.state) {
        respondPlainText(
          response,
          400,
          "This response does not match the pending ChatGPT authorization.",
        );
        return;
      }

      const errorParam = url.searchParams.get("error")?.trim();
      const authorizationCode = url.searchParams.get("code")?.trim();
      if (errorParam || !authorizationCode) {
        respondPlainText(
          response,
          400,
          "ChatGPT authorization was not completed. You can close this tab.",
        );
        const detail =
          url.searchParams.get("error_description")?.trim() || errorParam || "no code was returned";
        finish({
          ok: false,
          error: new ChatGptOAuthError(
            errorParam === "access_denied"
              ? "ChatGPT authorization was declined."
              : `ChatGPT authorization failed: ${detail}`,
            { code: errorParam || "authorization_failed" },
          ),
        });
        return;
      }

      const returnedClientId = url.searchParams.get("client_id")?.trim() || undefined;
      let resolvedClientId: string;
      if (input.expectedClientId) {
        if (returnedClientId && returnedClientId !== input.expectedClientId) {
          respondPlainText(
            response,
            400,
            "ChatGPT returned a mismatched client registration. You can close this tab.",
          );
          finish({
            ok: false,
            error: new ChatGptOAuthError(
              "ChatGPT authorization returned a different client ID than the saved registration.",
              { code: "invalid_client" },
            ),
          });
          return;
        }
        resolvedClientId = input.expectedClientId;
      } else {
        if (!returnedClientId || returnedClientId === CHATGPT_OAUTH_DYNAMIC_CLIENT_ID) {
          respondPlainText(
            response,
            400,
            "ChatGPT did not issue a valid client registration. You can close this tab.",
          );
          finish({
            ok: false,
            error: new ChatGptOAuthError(
              "ChatGPT authorization did not return an issued client ID.",
              { code: "invalid_client" },
            ),
          });
          return;
        }
        resolvedClientId = returnedClientId;
      }

      const scope = url.searchParams.get("scope")?.trim() || undefined;
      respondPlainText(response, 200, "ChatGPT is connected. You can close this tab.");
      finish({
        ok: true,
        value: {
          code: authorizationCode,
          clientId: resolvedClientId,
          ...(scope ? { scope } : {}),
        },
      });
    });
  });

  return { redirectUri, result, close: () => forceClose() };
}

function readTokenEndpointError(
  payload: unknown,
  status: number,
): { code?: string; message: string } {
  if (payload && typeof payload === "object") {
    const record = payload as Record<string, unknown>;
    const nested =
      record.error && typeof record.error === "object"
        ? (record.error as Record<string, unknown>)
        : undefined;
    const code =
      (typeof nested?.code === "string" && nested.code.trim()) ||
      (typeof record.error === "string" && record.error.trim()) ||
      (typeof record.code === "string" && record.code.trim()) ||
      undefined;
    const message =
      (typeof nested?.message === "string" && nested.message.trim()) ||
      (typeof record.error_description === "string" && record.error_description.trim()) ||
      (typeof record.message === "string" && record.message.trim()) ||
      code ||
      `ChatGPT token request failed (HTTP ${status}).`;
    return { ...(code ? { code } : {}), message };
  }
  return { message: `ChatGPT token request failed (HTTP ${status}).` };
}

async function requestChatGptToken(input: {
  body: Record<string, string>;
  endpoints?: Partial<ChatGptOAuthEndpoints>;
  fetch: typeof globalThis.fetch;
  signal?: AbortSignal;
}): Promise<ChatGptOAuthTokenResponse> {
  const endpoints = resolveChatGptOAuthEndpoints(input.endpoints);
  const timeout = AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;

  const response = await input.fetch(endpoints.tokenUrl, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams(input.body).toString(),
    signal,
  });

  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }

  if (!response.ok) {
    const { code, message } = readTokenEndpointError(parsed, response.status);
    throw new ChatGptOAuthError(message, {
      ...(code ? { code } : {}),
      status: response.status,
    });
  }

  if (
    !parsed ||
    typeof parsed !== "object" ||
    typeof (parsed as { access_token?: unknown }).access_token !== "string" ||
    !(parsed as { access_token: string }).access_token.trim()
  ) {
    throw new ChatGptOAuthError("ChatGPT token endpoint returned an incomplete response.", {
      code: "invalid_token_response",
      status: response.status,
    });
  }

  return parsed as ChatGptOAuthTokenResponse;
}

export function exchangeChatGptAuthorizationCode(input: {
  clientId: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  endpoints?: Partial<ChatGptOAuthEndpoints>;
  fetch: typeof globalThis.fetch;
  signal?: AbortSignal;
}): Promise<ChatGptOAuthTokenResponse> {
  if (!input.clientId.trim() || input.clientId.trim() === CHATGPT_OAUTH_DYNAMIC_CLIENT_ID) {
    throw new ChatGptOAuthError("Token exchange requires an issued ChatGPT client ID.", {
      code: "invalid_client",
    });
  }
  const endpoints = resolveChatGptOAuthEndpoints(input.endpoints);
  return requestChatGptToken({
    body: {
      grant_type: "authorization_code",
      client_id: input.clientId.trim(),
      code: input.code,
      code_verifier: input.codeVerifier,
      redirect_uri: input.redirectUri,
      resource: endpoints.resource,
    },
    ...(input.endpoints ? { endpoints: input.endpoints } : {}),
    fetch: input.fetch,
    ...(input.signal ? { signal: input.signal } : {}),
  });
}

export function refreshChatGptAccessToken(input: {
  clientId: string;
  refreshToken: string;
  endpoints?: Partial<ChatGptOAuthEndpoints>;
  fetch: typeof globalThis.fetch;
  signal?: AbortSignal;
}): Promise<ChatGptOAuthTokenResponse> {
  const endpoints = resolveChatGptOAuthEndpoints(input.endpoints);
  return requestChatGptToken({
    body: {
      grant_type: "refresh_token",
      client_id: input.clientId.trim(),
      refresh_token: input.refreshToken,
      resource: endpoints.resource,
    },
    ...(input.endpoints ? { endpoints: input.endpoints } : {}),
    fetch: input.fetch,
    ...(input.signal ? { signal: input.signal } : {}),
  });
}

interface JwkWithKid {
  kid?: string;
  kty?: string;
  alg?: string;
  use?: string;
  [key: string]: unknown;
}

const jwksCache = new Map<string, { fetchedAt: number; keys: JwkWithKid[] }>();

async function fetchJwksKeys(input: {
  jwksUrl: string;
  fetch: typeof globalThis.fetch;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}): Promise<JwkWithKid[]> {
  const now = Date.now();
  const cached = jwksCache.get(input.jwksUrl);
  if (!input.forceRefresh && cached && now - cached.fetchedAt < JWKS_CACHE_TTL_MS) {
    return cached.keys;
  }

  const timeout = AbortSignal.timeout(TOKEN_REQUEST_TIMEOUT_MS);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  const response = await input.fetch(input.jwksUrl, {
    headers: { Accept: "application/json" },
    signal,
  });
  if (!response.ok) {
    throw new ChatGptOAuthError(`Failed to fetch OpenAI JWKS (HTTP ${response.status}).`, {
      code: "jwks_fetch_failed",
      status: response.status,
    });
  }
  const payload = (await response.json()) as { keys?: unknown };
  if (!payload || !Array.isArray(payload.keys)) {
    throw new ChatGptOAuthError("OpenAI JWKS response did not contain a keys array.", {
      code: "jwks_invalid",
    });
  }
  const keys = payload.keys.filter(
    (entry): entry is JwkWithKid => typeof entry === "object" && entry !== null,
  );
  jwksCache.set(input.jwksUrl, { fetchedAt: now, keys });
  return keys;
}

function verifyJwtSignatureWithJwk(
  signingInput: string,
  signature: Buffer,
  alg: string,
  jwk: JwkWithKid,
): boolean {
  const publicKey = createPublicKey({ key: jwk as never, format: "jwk" });
  const data = Buffer.from(signingInput, "utf8");
  switch (alg) {
    case "RS256":
      return verifySignature("sha256", data, publicKey, signature);
    case "RS384":
      return verifySignature("sha384", data, publicKey, signature);
    case "RS512":
      return verifySignature("sha512", data, publicKey, signature);
    case "PS256":
      return verifySignature(
        "sha256",
        data,
        {
          key: publicKey,
          padding: cryptoConstants.RSA_PKCS1_PSS_PADDING,
          saltLength: cryptoConstants.RSA_PSS_SALTLEN_DIGEST,
        },
        signature,
      );
    case "ES256":
      return verifySignature(
        "sha256",
        data,
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        signature,
      );
    case "ES384":
      return verifySignature(
        "sha384",
        data,
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        signature,
      );
    default:
      return false;
  }
}

function decodeBase64UrlJson(segment: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(Buffer.from(segment, "base64url").toString("utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

export async function verifyChatGptIdToken(input: {
  idToken: string;
  expectedClientId: string;
  expectedNonce?: string;
  endpoints?: Partial<ChatGptOAuthEndpoints>;
  fetch: typeof globalThis.fetch;
  now?: () => number;
  signal?: AbortSignal;
}): Promise<VerifiedChatGptIdTokenClaims> {
  const parts = input.idToken.split(".");
  if (parts.length !== 3) {
    throw new ChatGptOAuthError("Invalid ChatGPT ID token format.", { code: "invalid_id_token" });
  }
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = decodeBase64UrlJson(headerPart);
  const claims = decodeBase64UrlJson(payloadPart);
  if (!header || !claims) {
    throw new ChatGptOAuthError("Unable to decode ChatGPT ID token.", { code: "invalid_id_token" });
  }

  const alg = typeof header.alg === "string" ? header.alg : "";
  const kid = typeof header.kid === "string" ? header.kid : undefined;
  if (!alg || alg === "none") {
    throw new ChatGptOAuthError("Unsupported ChatGPT ID token signature algorithm.", {
      code: "invalid_id_token",
    });
  }

  const endpoints = resolveChatGptOAuthEndpoints(input.endpoints);
  const signingInput = `${headerPart}.${payloadPart}`;
  const signature = Buffer.from(signaturePart, "base64url");

  const findCandidates = (keys: JwkWithKid[]) =>
    kid
      ? keys.filter((key) => key.kid === kid)
      : keys.filter((key) => !key.use || key.use === "sig");

  let keys = await fetchJwksKeys({
    jwksUrl: endpoints.jwksUrl,
    fetch: input.fetch,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  let candidates = findCandidates(keys);
  if (candidates.length === 0) {
    keys = await fetchJwksKeys({
      jwksUrl: endpoints.jwksUrl,
      fetch: input.fetch,
      forceRefresh: true,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    candidates = findCandidates(keys);
  }

  const verified = candidates.some((jwk) => {
    try {
      return verifyJwtSignatureWithJwk(signingInput, signature, alg, jwk);
    } catch {
      return false;
    }
  });
  if (!verified) {
    throw new ChatGptOAuthError("ChatGPT ID token signature verification failed.", {
      code: "invalid_id_token",
    });
  }

  const issuer = typeof claims.iss === "string" ? claims.iss.replace(/\/+$/u, "") : "";
  const expectedIssuer = endpoints.issuer.replace(/\/+$/u, "");
  if (issuer !== expectedIssuer) {
    throw new ChatGptOAuthError("ChatGPT ID token issuer mismatch.", { code: "invalid_id_token" });
  }

  const aud = claims.aud;
  const audiences = Array.isArray(aud) ? aud : typeof aud === "string" ? [aud] : [];
  if (!audiences.includes(input.expectedClientId)) {
    throw new ChatGptOAuthError("ChatGPT ID token audience mismatch.", {
      code: "invalid_id_token",
    });
  }

  if (input.expectedNonce && claims.nonce !== input.expectedNonce) {
    throw new ChatGptOAuthError("ChatGPT ID token nonce mismatch.", { code: "invalid_id_token" });
  }

  const nowSeconds = Math.floor((input.now?.() ?? Date.now()) / 1000);
  if (typeof claims.exp === "number" && claims.exp + JWT_CLOCK_SKEW_SECONDS < nowSeconds) {
    throw new ChatGptOAuthError("ChatGPT ID token has expired.", { code: "token_expired" });
  }

  const subject = typeof claims.sub === "string" ? claims.sub.trim() : "";
  if (!subject) {
    throw new ChatGptOAuthError("ChatGPT ID token is missing a subject claim.", {
      code: "invalid_id_token",
    });
  }

  const email =
    typeof claims.email === "string" && claims.email.trim() ? claims.email.trim() : undefined;
  const emailVerified =
    typeof claims.email_verified === "boolean" ? claims.email_verified : undefined;
  const name =
    typeof claims.name === "string" && claims.name.trim() ? claims.name.trim() : undefined;
  const authClaim =
    claims["https://api.openai.com/auth"] &&
    typeof claims["https://api.openai.com/auth"] === "object"
      ? (claims["https://api.openai.com/auth"] as Record<string, unknown>)
      : undefined;
  const workspaceId =
    (typeof authClaim?.chatgpt_account_id === "string" && authClaim.chatgpt_account_id.trim()) ||
    (typeof claims.chatgpt_account_id === "string" && claims.chatgpt_account_id.trim()) ||
    undefined;

  return {
    subject,
    ...(email ? { email } : {}),
    ...(emailVerified !== undefined ? { emailVerified } : {}),
    ...(name ? { name } : {}),
    ...(workspaceId ? { workspaceId } : {}),
  };
}

function isPositiveFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function parseEarliestRefreshAtMs(value: string | number | undefined): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 1_000_000_000_000 ? value * 1000 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const asNumber = Number(value.trim());
    if (Number.isFinite(asNumber) && asNumber > 0) {
      return asNumber < 1_000_000_000_000 ? asNumber * 1000 : asNumber;
    }
    const parsed = Date.parse(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return undefined;
}

export function chatGptCredentialsFromTokenResponse(input: {
  response: ChatGptOAuthTokenResponse;
  clientId: string;
  extAgentHostId: string;
  claims: VerifiedChatGptIdTokenClaims;
  previous?: ChatGptOAuthCredentials;
  now: number;
}): ChatGptOAuthCredentials {
  const accessToken = input.response.access_token?.trim() ?? "";
  const refreshToken = input.response.refresh_token?.trim() || input.previous?.refreshToken || "";
  const expiresInSeconds = isPositiveFiniteNumber(input.response.expires_in)
    ? input.response.expires_in
    : 3600;
  if (!accessToken || !refreshToken) {
    throw new ChatGptOAuthError(
      "ChatGPT did not return complete refreshable credentials. Authorize ChatGPT again.",
      { code: "invalid_token_response" },
    );
  }

  const scopes = input.response.scope
    ? parseScopeList(input.response.scope)
    : (input.previous?.scopes ?? []);
  const parsedEarliestRefreshAt = parseEarliestRefreshAtMs(input.response.earliest_refresh_at);
  const previousEarliestRefreshAt =
    input.previous?.earliestRefreshAt !== undefined && input.previous.earliestRefreshAt > input.now
      ? input.previous.earliestRefreshAt
      : undefined;
  const earliestRefreshAt = parsedEarliestRefreshAt ?? previousEarliestRefreshAt;
  const idToken = input.response.id_token?.trim() || input.previous?.idToken;

  const email = input.claims.email ?? input.previous?.email;
  const workspaceId = input.claims.workspaceId ?? input.previous?.workspaceId;

  return {
    clientId: input.clientId,
    extAgentHostId: input.extAgentHostId,
    accessToken,
    refreshToken,
    accessTokenExpiresAt: input.now + expiresInSeconds * 1000,
    refreshTokenExpiresAt: input.now + CHATGPT_OAUTH_REFRESH_TOKEN_LIFETIME_MS,
    ...(earliestRefreshAt !== undefined ? { earliestRefreshAt } : {}),
    ...(idToken ? { idToken } : {}),
    subject: input.claims.subject,
    ...(email ? { email } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    scopes,
    savedAt: input.now,
  };
}

export function parseStoredChatGptCredentials(
  raw: string | undefined,
): ChatGptOAuthCredentials | undefined {
  if (!raw) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    const record = parsed as Record<string, unknown>;
    if (
      typeof record.clientId !== "string" ||
      !record.clientId.trim() ||
      typeof record.extAgentHostId !== "string" ||
      !record.extAgentHostId.trim() ||
      typeof record.accessToken !== "string" ||
      !record.accessToken.trim() ||
      typeof record.refreshToken !== "string" ||
      !record.refreshToken.trim() ||
      !isPositiveFiniteNumber(record.accessTokenExpiresAt) ||
      !isPositiveFiniteNumber(record.refreshTokenExpiresAt) ||
      typeof record.subject !== "string" ||
      !record.subject.trim()
    ) {
      return undefined;
    }
    const scopes = Array.isArray(record.scopes)
      ? record.scopes.filter((item): item is string => typeof item === "string")
      : [];
    return {
      clientId: record.clientId,
      extAgentHostId: record.extAgentHostId,
      accessToken: record.accessToken,
      refreshToken: record.refreshToken,
      accessTokenExpiresAt: record.accessTokenExpiresAt,
      refreshTokenExpiresAt: record.refreshTokenExpiresAt,
      ...(isPositiveFiniteNumber(record.earliestRefreshAt)
        ? { earliestRefreshAt: record.earliestRefreshAt }
        : {}),
      ...(typeof record.idToken === "string" && record.idToken.trim()
        ? { idToken: record.idToken.trim() }
        : {}),
      subject: record.subject,
      ...(typeof record.email === "string" && record.email.trim()
        ? { email: record.email.trim() }
        : {}),
      ...(typeof record.workspaceId === "string" && record.workspaceId.trim()
        ? { workspaceId: record.workspaceId.trim() }
        : {}),
      scopes,
      savedAt: isPositiveFiniteNumber(record.savedAt) ? record.savedAt : Date.now(),
    };
  } catch {
    return undefined;
  }
}

export function chatGptAccessTokenNeedsRefresh(
  credentials: Pick<ChatGptOAuthCredentials, "accessTokenExpiresAt" | "earliestRefreshAt">,
  now: number,
): boolean {
  if (now >= credentials.accessTokenExpiresAt) {
    return true;
  }
  const withinWindow =
    credentials.accessTokenExpiresAt - now <= CHATGPT_OAUTH_ACCESS_TOKEN_REFRESH_WINDOW_MS;
  if (!withinWindow) {
    return false;
  }
  if (credentials.earliestRefreshAt !== undefined && now < credentials.earliestRefreshAt) {
    return false;
  }
  return true;
}

export function isTerminalRefreshError(error: unknown): boolean {
  if (!(error instanceof ChatGptOAuthError)) {
    return false;
  }
  return Boolean(error.code && CHATGPT_TERMINAL_REFRESH_ERROR_CODES.has(error.code));
}

function toAuthContractError(error: unknown, instanceId: string): ProviderContractError {
  if (error instanceof ProviderContractError) {
    return error;
  }
  if (error instanceof ChatGptOAuthError) {
    return new ProviderContractError(
      {
        kind: "auth",
        retryable: false,
        message: error.message,
        detail: {
          ...(error.code ? { code: error.code } : {}),
          status: error.status ?? 401,
          providerId: instanceId,
        },
      },
      { cause: error },
    );
  }
  return new ProviderContractError(
    {
      kind: "auth",
      retryable: false,
      message: error instanceof Error ? error.message : String(error),
      detail: { providerId: instanceId },
    },
    { cause: error },
  );
}

/**
 * Creates a ChatGPT OAuth token manager backed by `ctx.credentials.update("oauth", ...)`,
 * relying on the host's cross-process credential lock so concurrent refreshes across Daemon
 * and ACP never race on rotating refresh tokens, and terminal `refresh_token_reused` errors
 * atomically wipe the stored credential slot.
 */
export function createChatGptCredentialManager(options: {
  instanceId: string;
  credentials: ProviderCredentialsAccessor;
  fetch: typeof globalThis.fetch;
  endpoints?: Partial<ChatGptOAuthEndpoints>;
  now?: () => number;
}) {
  const now = () => options.now?.() ?? Date.now();

  async function refreshLocked(input: {
    expectedAccessToken?: string;
    force: boolean;
  }): Promise<ChatGptOAuthCredentials> {
    let resolved: ChatGptOAuthCredentials | undefined;
    let deferredError: unknown;

    await options.credentials.update("oauth", async (currentRaw) => {
      const current = parseStoredChatGptCredentials(currentRaw);
      if (!current) {
        deferredError = new ChatGptOAuthError("ChatGPT is not connected. Sign in again.", {
          code: "subscription_sharing_invalid_user",
          status: 401,
        });
        return currentRaw;
      }

      if (
        input.expectedAccessToken !== undefined &&
        current.accessToken !== input.expectedAccessToken
      ) {
        resolved = current;
        return currentRaw;
      }

      if (!input.force && !chatGptAccessTokenNeedsRefresh(current, now())) {
        resolved = current;
        return currentRaw;
      }

      if (current.refreshTokenExpiresAt <= now()) {
        deferredError = new ChatGptOAuthError("ChatGPT authorization has expired. Sign in again.", {
          code: "refresh_token_expired",
          status: 401,
        });
        return undefined;
      }

      try {
        const response = await refreshChatGptAccessToken({
          clientId: current.clientId,
          refreshToken: current.refreshToken,
          ...(options.endpoints ? { endpoints: options.endpoints } : {}),
          fetch: options.fetch,
        });
        const next = chatGptCredentialsFromTokenResponse({
          response,
          clientId: current.clientId,
          extAgentHostId: current.extAgentHostId,
          claims: {
            subject: current.subject,
            ...(current.email ? { email: current.email } : {}),
            ...(current.workspaceId ? { workspaceId: current.workspaceId } : {}),
          },
          previous: current,
          now: now(),
        });
        if (!hasChatGptPlanUsageScope(next.scopes)) {
          deferredError = new ChatGptOAuthError(
            "ChatGPT plan usage permission is no longer granted. Sign in again to enable it.",
            {
              code: "chatpass_v2_scope_not_authorized",
              status: 403,
            },
          );
          return undefined;
        }
        resolved = next;
        return JSON.stringify(next);
      } catch (error) {
        deferredError = error;
        if (isTerminalRefreshError(error)) {
          return undefined;
        }
        return currentRaw;
      }
    });

    if (deferredError !== undefined) {
      throw toAuthContractError(deferredError, options.instanceId);
    }
    if (!resolved) {
      throw toAuthContractError(
        new ChatGptOAuthError("ChatGPT credentials could not be refreshed.", { status: 401 }),
        options.instanceId,
      );
    }
    return resolved;
  }

  return {
    async getAccessToken(): Promise<string> {
      const stored = parseStoredChatGptCredentials(await options.credentials.get("oauth"));
      if (!stored) {
        throw toAuthContractError(
          new ChatGptOAuthError("ChatGPT is not connected. Sign in again.", {
            code: "subscription_sharing_invalid_user",
            status: 401,
          }),
          options.instanceId,
        );
      }
      if (!chatGptAccessTokenNeedsRefresh(stored, now())) {
        return stored.accessToken;
      }
      try {
        const refreshed = await refreshLocked({
          expectedAccessToken: stored.accessToken,
          force: false,
        });
        return refreshed.accessToken;
      } catch (error) {
        if (
          stored.accessTokenExpiresAt > now() &&
          !(
            error instanceof ProviderContractError &&
            error.detail?.code &&
            CHATGPT_TERMINAL_REFRESH_ERROR_CODES.has(error.detail.code)
          )
        ) {
          return stored.accessToken;
        }
        throw error;
      }
    },
    async refreshAfterUnauthorized(rejectedAccessToken: string): Promise<string> {
      const refreshed = await refreshLocked({
        expectedAccessToken: rejectedAccessToken,
        force: true,
      });
      return refreshed.accessToken;
    },
  };
}

function normalizeAuthorizationErrorCode(code: string): string {
  if (code === "chatpass_v2_scope_not_authorized") {
    return "scope_not_authorized";
  }
  return code;
}

function resolveAuthorizationFailure(
  error: unknown,
  signals: { timedOut: boolean; cancelled: boolean },
): { code: string; message: string } {
  if (signals.timedOut && !signals.cancelled) {
    return {
      code: "timeout",
      message: "ChatGPT authorization timed out. Try again.",
    };
  }
  if (signals.cancelled) {
    return {
      code: "cancelled",
      message: "ChatGPT authorization was cancelled.",
    };
  }
  if (error instanceof ChatGptOAuthError && error.code) {
    return {
      code: normalizeAuthorizationErrorCode(error.code),
      message: error.message,
    };
  }
  if (error instanceof Error && error.name === "TimeoutError") {
    return {
      code: "timeout",
      message: "ChatGPT authorization timed out. Try again.",
    };
  }
  return {
    code: "authorization_failed",
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Headless provider-instance OAuth generator for `ProviderImplementation.authorize(ctx)`.
 * Yields `open-url` with `requiresLoopback: true`, waits for the loopback callback, verifies
 * the OIDC ID token against JWKS, and completes with serialized credentials for the `oauth` slot.
 */
export async function* runChatGptAuthorization(
  ctx: ProviderAuthorizationContext,
  options?: { timeoutMs?: number },
): AsyncIterable<AuthorizationStep> {
  if (!ctx.loopbackAvailable) {
    yield {
      type: "failed",
      code: "loopback_unavailable",
      message:
        "ChatGPT sign-in requires a browser on the same machine as Spirit to complete the loopback callback.",
    };
    return;
  }

  const existing = parseStoredChatGptCredentials(await ctx.credentials.get("oauth"));
  const authRequest = createChatGptAuthorizationRequest();
  const extAgentHostId =
    existing?.extAgentHostId ?? (await getOrCreateChatGptExtAgentHostId(ctx.dataDir));

  const timeoutSignal = AbortSignal.timeout(
    options?.timeoutMs ?? CHATGPT_OAUTH_AUTHORIZATION_TIMEOUT_MS,
  );
  const combinedSignal = AbortSignal.any([ctx.signal, timeoutSignal]);

  let listener:
    | {
        redirectUri: string;
        result: Promise<ChatGptAuthorizationCallbackResult>;
        close: () => void;
      }
    | undefined;

  try {
    listener = await listenForChatGptAuthorizationCallback({
      state: authRequest.state,
      ...(existing?.clientId ? { expectedClientId: existing.clientId } : {}),
      signal: combinedSignal,
    });
    // Mark listener.result as handled before yielding `open-url` so an early callback error,
    // timeout, or abort while the generator is paused never triggers Node's unhandledRejection.
    listener.result.catch(() => undefined);

    const url = buildChatGptAuthorizationUrl({
      redirectUri: listener.redirectUri,
      state: authRequest.state,
      nonce: authRequest.nonce,
      codeChallenge: authRequest.codeChallenge,
      extAgentHostId,
      ...(existing?.clientId ? { clientId: existing.clientId } : {}),
      ...(existing?.idToken ? { idTokenHint: existing.idToken } : {}),
      ...(existing?.email ? { loginHint: existing.email } : {}),
    });

    yield {
      type: "open-url",
      url,
      requiresLoopback: true,
    };

    const callback = await listener.result;
    const tokenResponse = await exchangeChatGptAuthorizationCode({
      clientId: callback.clientId,
      code: callback.code,
      codeVerifier: authRequest.codeVerifier,
      redirectUri: listener.redirectUri,
      fetch: ctx.fetch,
      signal: combinedSignal,
    });

    if (!tokenResponse.id_token?.trim()) {
      throw new ChatGptOAuthError("ChatGPT token response did not include an ID token.", {
        code: "invalid_id_token",
      });
    }

    const claims = await verifyChatGptIdToken({
      idToken: tokenResponse.id_token.trim(),
      expectedClientId: callback.clientId,
      expectedNonce: authRequest.nonce,
      fetch: ctx.fetch,
      signal: combinedSignal,
    });

    const credentials = chatGptCredentialsFromTokenResponse({
      response: {
        ...tokenResponse,
        ...(tokenResponse.scope === undefined && callback.scope ? { scope: callback.scope } : {}),
      },
      clientId: callback.clientId,
      extAgentHostId,
      claims,
      ...(existing ? { previous: existing } : {}),
      now: Date.now(),
    });

    if (!hasChatGptPlanUsageScope(credentials.scopes)) {
      throw new ChatGptOAuthError(
        "ChatGPT plan usage permission was not granted. Sign in again and allow plan usage.",
        { code: "chatpass_v2_scope_not_authorized", status: 403 },
      );
    }

    yield {
      type: "completed",
      accountLabel: claims.email ?? claims.name ?? claims.subject,
      credentials: {
        oauth: JSON.stringify(credentials),
      },
    };
  } catch (error) {
    listener?.close();
    const failure = resolveAuthorizationFailure(error, {
      timedOut: timeoutSignal.aborted,
      cancelled: ctx.signal.aborted,
    });
    yield {
      type: "failed",
      code: failure.code,
      message: failure.message,
    };
  }
}
