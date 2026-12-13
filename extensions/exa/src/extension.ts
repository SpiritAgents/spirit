import type { SpiritExtensionContext } from "@spiritagent/extension-sdk";
import { createOAuthMcpExtension, type OAuthMcpExtensionDependencies } from "@spiritagent/oauth";

import { EXA_OAUTH_CONFIG } from "./oauth-config.js";

export type { OAuthAuthorizationState as ExaAuthorizationState } from "@spiritagent/oauth/ui";
export type ExaExtensionDependencies = OAuthMcpExtensionDependencies;

export function createExaExtension(
  context: SpiritExtensionContext,
  dependencies: ExaExtensionDependencies = {},
) {
  return createOAuthMcpExtension(EXA_OAUTH_CONFIG, context, dependencies);
}

export function activate(context: SpiritExtensionContext) {
  return createExaExtension(context, { startBackgroundRefresh: true });
}
