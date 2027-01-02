import type { SpiritExtensionContext } from "@spiritagent/extension-sdk";
import { createOAuthMcpExtension, type OAuthMcpExtensionDependencies } from "@spiritagent/oauth";

import { PARALLEL_OAUTH_CONFIG } from "./oauth-config.js";

export type { OAuthAuthorizationState as ParallelAuthorizationState } from "@spiritagent/oauth/ui";
export type ParallelExtensionDependencies = OAuthMcpExtensionDependencies;

export function createParallelExtension(
  context: SpiritExtensionContext,
  dependencies: ParallelExtensionDependencies = {},
) {
  return createOAuthMcpExtension(PARALLEL_OAUTH_CONFIG, context, dependencies);
}

export function activate(context: SpiritExtensionContext) {
  return createParallelExtension(context, { startBackgroundRefresh: true });
}
