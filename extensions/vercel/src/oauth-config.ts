import {
  OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT,
  readUsernameFromIdToken,
  type OAuthMcpConfig,
} from "@spiritagent/extension-toolkit/oauth-mcp";

/**
 * Spirit's Client ID Metadata Document, published by apps/site. The URL is the extension author's
 * OAuth identity, so it is not exposed to other extensions as a host capability.
 */
export const VERCEL_OAUTH_CLIENT_ID = "https://spirit.dev/oauth/client-metadata.json";

export const VERCEL_OAUTH_AUTHORIZATION_URL = "https://vercel.com/oauth/authorize";
export const VERCEL_OAUTH_TOKEN_URL = "https://api.vercel.com/login/oauth/token";
export const VERCEL_OAUTH_REVOCATION_URL = "https://api.vercel.com/login/oauth/token/revoke";

export const VERCEL_OAUTH_ISSUER = "https://vercel.com";

/**
 * The MCP resource metadata lists only openid. profile adds preferred_username to the ID token for
 * the account label, and offline_access is what makes Vercel issue a refresh token.
 */
export const VERCEL_OAUTH_SCOPE = "openid profile offline_access";

/** RFC 8707 resource indicator; must match the MCP protected resource metadata exactly. */
export const VERCEL_MCP_RESOURCE = "https://mcp.vercel.com/";

/** Registered without a port; Vercel accepts the runtime loopback port (RFC 8252 section 7.3). */
export const VERCEL_OAUTH_REDIRECT_HOST = "127.0.0.1";
export const VERCEL_OAUTH_REDIRECT_PATH = "/callback";

export const VERCEL_CREDENTIAL_SLOT = OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT;

export function extractVercelAccountLabel(token: { id_token?: string }): string | undefined {
  return readUsernameFromIdToken(token.id_token, {
    issuer: VERCEL_OAUTH_ISSUER,
    clientId: VERCEL_OAUTH_CLIENT_ID,
  });
}

/**
 * Vercel does not require RFC 9207 `iss` in authorization callbacks, so an omitted `iss` is
 * accepted while a present `iss` must equal `VERCEL_OAUTH_ISSUER`.
 */
export const VERCEL_OAUTH_CONFIG: OAuthMcpConfig = {
  displayName: "Vercel",
  clientId: VERCEL_OAUTH_CLIENT_ID,
  authorizationUrl: VERCEL_OAUTH_AUTHORIZATION_URL,
  tokenUrl: VERCEL_OAUTH_TOKEN_URL,
  revocationUrl: VERCEL_OAUTH_REVOCATION_URL,
  issuer: VERCEL_OAUTH_ISSUER,
  issPolicy: "optional",
  scope: VERCEL_OAUTH_SCOPE,
  resource: VERCEL_MCP_RESOURCE,
  redirectHost: VERCEL_OAUTH_REDIRECT_HOST,
  redirectPath: VERCEL_OAUTH_REDIRECT_PATH,
  credentialSlot: VERCEL_CREDENTIAL_SLOT,
  extractAccountLabel: extractVercelAccountLabel,
};
