import {
  OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT,
  readUsernameFromIdToken,
  type OAuthMcpConfig,
} from "@spiritagent/oauth";

const issuer = "https://huggingface.co";
const clientId = "https://spirit.dev/oauth/client-metadata.json";

export const HUGGING_FACE_OAUTH_CONFIG: OAuthMcpConfig = {
  displayName: "Hugging Face",
  clientId,
  issuer,
  authorizationUrl: `${issuer}/oauth/authorize`,
  tokenUrl: `${issuer}/oauth/token`,
  // Discovery does not advertise RFC 9207. Validate iss whenever it is present.
  issPolicy: "optional",
  // Request all scopes advertised by the MCP resource. Public tools also work anonymously.
  scope: "openid profile read-mcp read-repos contribute-repos write-repos jobs",
  // The PTC query parameter selects tools, not a different OAuth resource.
  resource: `${issuer}/mcp`,
  credentialSlot: OAUTH_MCP_DEFAULT_CREDENTIAL_SLOT,
  extractAccountLabel: ({ id_token }) => readUsernameFromIdToken(id_token, { issuer, clientId }),
};
