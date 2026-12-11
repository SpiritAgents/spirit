import {
  OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT,
  type OAuthMcpConfig,
} from "@spiritagent/extension-toolkit/oauth-mcp";

/**
 * Spirit's Client ID Metadata Document, published by apps/site. The URL is the extension author's
 * OAuth identity, so it is not exposed to other extensions as a host capability.
 */
export const EXA_OAUTH_CLIENT_ID = "https://spirit.dev/oauth/client-metadata.json";

export const EXA_OAUTH_AUTHORIZATION_URL = "https://auth.exa.ai/oauth/authorize";
export const EXA_OAUTH_TOKEN_URL = "https://auth.exa.ai/api/oauth/token";
export const EXA_OAUTH_REVOCATION_URL = "https://auth.exa.ai/api/oauth/revoke";

export const EXA_OAUTH_ISSUER = "https://auth.exa.ai";

/** Exa MCP OAuth scope advertised by https://mcp.exa.ai/.well-known/oauth-protected-resource. */
export const EXA_OAUTH_SCOPE = "mcp:tools";

/** RFC 8707 resource indicator; must match the MCP protected resource metadata exactly. */
export const EXA_MCP_RESOURCE = "https://mcp.exa.ai/mcp";

/** Registered without a port; Exa accepts the runtime loopback port (RFC 8252 section 7.3). */
export const EXA_OAUTH_REDIRECT_HOST = "127.0.0.1";
export const EXA_OAUTH_REDIRECT_PATH = "/callback";

export const EXA_CREDENTIAL_SLOT = OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT;

/**
 * Exa does not advertise RFC 9207 `authorization_response_iss_parameter_supported`, so an omitted
 * `iss` is accepted while a present `iss` must equal `EXA_OAUTH_ISSUER`.
 */
export const EXA_OAUTH_CONFIG: OAuthMcpConfig = {
  displayName: "Exa",
  clientId: EXA_OAUTH_CLIENT_ID,
  authorizationUrl: EXA_OAUTH_AUTHORIZATION_URL,
  tokenUrl: EXA_OAUTH_TOKEN_URL,
  revocationUrl: EXA_OAUTH_REVOCATION_URL,
  issuer: EXA_OAUTH_ISSUER,
  issPolicy: "optional",
  scope: EXA_OAUTH_SCOPE,
  resource: EXA_MCP_RESOURCE,
  redirectHost: EXA_OAUTH_REDIRECT_HOST,
  redirectPath: EXA_OAUTH_REDIRECT_PATH,
  credentialSlot: EXA_CREDENTIAL_SLOT,
};
