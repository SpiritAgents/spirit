import type { SpiritExtensionContext } from "@spiritagent/extension-toolkit/desktop-ui";
import {
  createOAuthMcpExtension,
  type OAuthMcpExtensionDependencies,
} from "@spiritagent/extension-toolkit/oauth-mcp";

import { VERCEL_OAUTH_CONFIG } from "./oauth-config.js";

export type { OAuthAuthorizationState as VercelAuthorizationState } from "@spiritagent/extension-toolkit/desktop-ui";
export type VercelExtensionDependencies = OAuthMcpExtensionDependencies;

export function createVercelExtension(
  context: SpiritExtensionContext,
  dependencies: VercelExtensionDependencies = {},
) {
  return createOAuthMcpExtension(VERCEL_OAUTH_CONFIG, context, dependencies);
}

export function activate(context: SpiritExtensionContext) {
  return createVercelExtension(context, { startBackgroundRefresh: true });
}
