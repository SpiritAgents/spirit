import type { SpiritExtensionContext } from "@spiritagent/extension-sdk";
import { createOAuthMcpExtension, type OAuthMcpExtensionDependencies } from "@spiritagent/oauth";

import { VERCEL_OAUTH_CONFIG } from "./oauth-config.js";

export type { OAuthAuthorizationState as VercelAuthorizationState } from "@spiritagent/oauth/ui";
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
