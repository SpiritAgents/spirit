import type { SpiritExtensionContext } from "@spiritagent/extension-toolkit/desktop-ui";
import {
  createOAuthMcpExtension,
  type OAuthMcpExtensionDependencies,
} from "@spiritagent/extension-toolkit/oauth-mcp";

import { LINEAR_OAUTH_CONFIG } from "./oauth-config.js";

export type { OAuthAuthorizationState as LinearAuthorizationState } from "@spiritagent/extension-toolkit/desktop-ui";
export type LinearExtensionDependencies = OAuthMcpExtensionDependencies;

export function createLinearExtension(
  context: SpiritExtensionContext,
  dependencies: LinearExtensionDependencies = {},
) {
  return createOAuthMcpExtension(LINEAR_OAUTH_CONFIG, context, dependencies);
}

export function activate(context: SpiritExtensionContext) {
  return createLinearExtension(context, { startBackgroundRefresh: true });
}
